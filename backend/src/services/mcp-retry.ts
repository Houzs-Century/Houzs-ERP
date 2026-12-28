import type { Env } from "../types";
import { AI_CONNECTOR_VIA } from "./audit-session";
import { bulkPayload, bulkRowsOf, isJobPayload, JOB_TOOL, jobPayload, prepareRows, type ProposeOne } from "./mcp-bulk";
import { actionWeight, BULK_CONTINUE_MS, bulkProgress, bulkRowsFor, bulkRunState, type BulkRowResult } from "./mcp-bulk-store";
import { sittingPayload } from "./mcp-reschedule";
import { isSittingPayload, sittingOrders, sittingOutcome } from "./mcp-sitting";
import { sameStored } from "./mcp-list-diff";
import { fillRelay, matchRoute, relayToken, type CatalogRoute } from "./mcp-route-catalog";
import { relayFillRefusal, relayStepOf } from "./mcp-relay";
import { proposeRouteChange, ROUTE_ACTION_KIND, type RouteWriteDeps } from "./mcp-route-writes";
import { AWAITING_APPROVAL, AWAITING_APPROVAL_TTL_MS, connectionLive, randomToken } from "./mcp-store";

type Db = Env["DB"];
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (v === undefined || v === null ? "" : v instanceof Date ? v.toISOString() : String(v));

export type RetryOutcome = { ok: boolean; status: number; text: string; approvalId?: string };
const refuse = (text: string, status = 409): RetryOutcome => ({ ok: false, status, text });

const parsed = (raw: unknown): unknown => {
  try {
    return JSON.parse(s(raw));
  } catch {
    return undefined;
  }
};

/** What Retry looks at on a stored change: the row as read, its payload and, for a bulk change, its saved rows. */
export type RetryView = { outcome: string; usedAt: string; expiresAt: string; retriedAs: string; payload: Obj; rows: readonly BulkRowResult[] };

/** Why this change cannot be sent again, or "" when it can. The page offers Retry, and the server allows it, by this one rule. */
export function whyNoRetry(v: RetryView, now: number): string {
  const p = v.payload;
  if (v.retriedAs) return "This change was already sent again: look under Waiting.";
  if (p.undoOf) return "This was an Undo: press Undo again on the change itself.";
  if (p.upload) return "This one carries a file. Give the file to the AI again.";
  if (p.bulk === true ? !bulkRowsOf(p).length : !s(p.method) || !s(p.path)) return "The details of this change can no longer be read. Ask the AI to prepare it again.";
  if (v.outcome === "rejected" || v.outcome === "cancelled") return "This change was rejected. Ask the AI to prepare it again if you want it after all.";
  if (v.outcome === AWAITING_APPROVAL) return !v.usedAt && Date.parse(v.expiresAt) > now ? "This change still waits for your Approve." : "";
  if (v.outcome === "failed") return "";
  if (p.bulk !== true) return "This change is done. There is nothing to retry.";
  const left = bulkProgress(bulkRowsOf(p).length, v.rows);
  if (!left.failed.length && !left.uncertain.length && !left.notRun.length) return "This change ran on every row. There is nothing to retry.";
  if (v.outcome === "done") return "";
  if (v.outcome !== "approved") return "This change cannot be sent again.";
  if (bulkRunState(v.usedAt, v.rows, now) === "running") return "This change may still be running. Look again in a few minutes.";
  return Date.parse(v.usedAt) > now - BULK_CONTINUE_MS ? "This change stopped part way: press Continue." : "";
}

const holdsList = (v: unknown): boolean => Array.isArray(v) || (!!v && typeof v === "object" && Object.values(v).some(holdsList));

function movedList(route: CatalogRoute | undefined, was: Obj, now: Obj): string | null {
  const before = obj(was.fingerprint);
  const after = obj(now.fingerprint);
  if (!Object.keys(before).length) return null;
  const body = obj(now.body);
  return Object.keys(body).find((k) => holdsList(body[k]) && !route?.newLists?.includes(k) && !route?.inputLists?.includes(k) && before[k] !== after[k]) ?? null;
}

/** The schedule route saves the date and only then moves the lorry run, so a date already there does not prove the write finished (review of #6827). */
const movesRun = (p: Obj): boolean => s(p.path).endsWith("/schedule");

function alreadyHolds(p: Obj): boolean {
  const body = obj(p.body);
  const now = obj(p.fingerprint);
  const keys = Object.keys(body);
  return keys.length > 0 && keys.every((k) => typeof now[k] === "string" && sameStored(parsed(now[k]), body[k]));
}

type Rebuilt = { payload: Obj; summary: string; note: string } | { nothing: string } | RetryOutcome;

const UNCLEAR = "The first try got no clear answer and may have gone through: check the record before you approve.";

async function rebuiltOne(deps: RouteWriteDeps, old: Obj, note: string, proposeOne: ProposeOne): Promise<Rebuilt> {
  let made: { payload: Obj; summary: string } | null = null;
  const dry: RouteWriteDeps = {
    ...deps,
    createPending: async (payload, summary) => {
      made = { payload, summary };
      return "captured";
    },
  };
  const title = s(old.summary).split("\n")[0].slice(0, 300);
  const out = await proposeOne(dry, { method: s(old.method), path: s(old.path), body: old.body ?? {}, company: s(old.company) || null, beforePath: s(old.beforePath) || null, title: title || null, minTier: "high" });
  const got = made as { payload: Obj; summary: string } | null;
  if (out.isError || !got) return refuse(out.text.replace(/^Not proposed: /, "Cannot send it again: "), out.status);
  const list = movedList(matchRoute(s(old.method), s(old.path))?.route, old, got.payload);
  if (list) return refuse(`The list in this record (${list}) changed in the ERP since. Ask the AI to prepare it again from what it holds now.`);
  const payload = /^HTTP 5\d\d/.test(note) ? { ...got.payload, summary: `${s(got.payload.summary)}\n${UNCLEAR}` } : got.payload;
  return { payload, summary: got.summary, note: "" };
}

const count = (n: number, part = "row"): string => `${n} ${part}${n === 1 ? "" : "s"}`;

/** A step the rebuild is keeping, `at` its place in the list that was asked for. */
export type Kept = { payload: Obj; summary: string; at: number };

/**
 * The kept steps with every step reference pointing at the step's place in THIS card, and the steps whose source
 * did not survive taken out (their original numbers are added to `dropped`, for the person). Dropping can orphan
 * another step, so it repeats until nothing more falls out.
 */
export function renumberRelays(keep: readonly Kept[], want: readonly number[], dropped: number[]): Kept[] {
  let live = [...keep];
  for (;;) {
    const kept = new Set(live.map((r) => want[r.at]));
    const orphan = live.filter((r) => {
      const n = relayStepOf(r.payload);
      return n > 0 && !kept.has(want[n - 1]);
    });
    if (!orphan.length) break;
    for (const r of orphan) dropped.push(want[r.at]);
    live = live.filter((r) => !orphan.includes(r));
  }
  const place = new Map(live.map((r, i) => [want[r.at], i + 1]));
  return live.map((r) => {
    const was = relayStepOf(r.payload);
    if (!was) return r;
    const now = place.get(want[was - 1]) ?? 0;
    if (now === relayStepOf(r.payload) && s(r.payload.path).includes(relayToken(now))) return r;
    const path = fillRelay(s(r.payload.path), was, relayToken(now));
    const beforePath = fillRelay(s(r.payload.beforePath), was, relayToken(now));
    return { ...r, payload: { ...r.payload, path, beforePath, relay: { step: now }, summary: s(r.payload.summary).split(relayToken(was)).join(relayToken(now)) }, summary: r.summary.split(relayToken(was)).join(relayToken(now)) };
  });
}

async function rebuiltBulk(deps: RouteWriteDeps, old: Obj, saved: readonly BulkRowResult[], id: string, proposeOne: ProposeOne): Promise<Rebuilt> {
  const job = isJobPayload(old);
  const part = job ? "step" : "row";
  const stored = bulkRowsOf(old);
  const left = bulkProgress(stored.length, saved);
  /* An uncertain step may already have gone through. A bulk row is a field edit guarded by its fingerprint, so
     sending it again is safe; a job's step that OPENS a record has no such guard, and sending it again would
     open the record a second time. Those are left out and named instead (owner 2026-12-24). */
  const opensAgain = job ? left.uncertain.filter((n) => !s(stored[n - 1].beforePath)) : [];
  const asked = [...left.failed, ...left.uncertain.filter((n) => !opensAgain.includes(n)), ...left.notRun].sort((a, b) => a - b);
  /* A step that hangs on an earlier one has to be sent again pointing at the right place. Where the step it hangs
     on already went through, the record exists and its real id goes in, so the new card reads it and shows the
     real number. Where that step goes again too, the reference is renumbered to its place in the new card. Where
     neither holds, the step is left out and named: a dangling reference is never sent (owner 2026-12-24). */
  const madeBy = new Map(saved.flatMap((r) => (r.made ? [[r.row, r.made] as [number, string]] : [])));
  const dangling: number[] = [];
  const sendable = asked.flatMap((n) => {
    const p = stored[n - 1];
    const one = { no: n, method: p.method, path: s(p.path), body: p.body ?? {}, company: p.company };
    const hangs = relayStepOf(p);
    if (!hangs) return [one];
    const real = madeBy.get(hangs);
    if (real && !asked.includes(hangs) && !relayFillRefusal(p, hangs, real)) return [{ ...one, path: fillRelay(one.path, hangs, real) }];
    const at = asked.indexOf(hangs);
    if (at < 0) {
      dangling.push(n);
      return [];
    }
    return [{ ...one, path: fillRelay(one.path, hangs, relayToken(at + 1)) }];
  });
  const want = sendable.map((x) => x.no);
  const list = sendable.map(({ no: _no, ...x }) => x);
  const { rows, refused } = await prepareRows(deps, list, s(old.company) || null, proposeOne, true, isSittingPayload(old) ? "order" : part);
  const keep: typeof rows = [];
  let held = 0;
  let moved = 0;
  for (const r of rows) {
    const no = want[r.at];
    const was = stored[no - 1];
    if (left.uncertain.includes(no) && alreadyHolds(r.payload) && !movesRun(was)) {
      await deps.bulk?.save(id, { row: no, record: s(was.path), ok: true, status: 200, text: "Checked again: the record already holds the new values.", state: "ran", at: "" });
      held += 1;
    } else if (movedList(matchRoute(s(was.method), s(was.path))?.route, was, r.payload)) moved += 1;
    else keep.push(r);
  }
  const why = refused[0]?.out.text.replace(/^(?:Row|Step) \d+: (Not proposed: )?/, "") ?? "";
  const note = [
    held ? `${count(held, part)} already hold${held === 1 ? "s" : ""} the new values.` : "",
    moved ? `${count(moved, part)} left out: the lists in them changed in the ERP since.` : "",
    refused.length ? `${count(refused.length, part)} left out, for example: ${why}` : "",
    opensAgain.length ? `Step${opensAgain.length === 1 ? "" : "s"} ${opensAgain.join(", ")} left out: the first try may already have opened that record, and sending it again could open a second one. Look at it in the ERP, and ask the AI for it again only if it is not there.` : "",
  ].filter(Boolean).join(" ");
  /* The card is built from `keep`, which is shorter than what was asked for whenever a step was refused, already
     held its values, or had a list move under it. A step reference is a POSITION in the card, so it has to be
     renumbered against `keep` and not against what was asked: left alone it pointed at itself or past the end, and
     the person was handed a card whose last step could never run, after a real record had already been opened by
     its first (owner 2026-12-24). A step whose source did not survive is dropped, which can orphan another, so
     this settles. */
  const final = job ? renumberRelays(keep, want, dangling) : keep;
  const whole = [note, dangling.length ? `Step${dangling.length === 1 ? "" : "s"} ${[...dangling].sort((a, b) => a - b).join(", ")} left out: ${dangling.length === 1 ? "it hangs" : "they hang"} on a step that is not in this card, so there is no record to hang ${dangling.length === 1 ? "it" : "them"} on. Ask the AI for that part again from the start.` : ""].filter(Boolean).join(" ");
  if (!final.length) return held && !moved && !refused.length && !opensAgain.length && !dangling.length ? { nothing: `Checked again: ${whole} Nothing is left to do.` } : refuse(`Cannot send it again. ${whole}`);
  const name = s(old.title).replace(/ \(sent again\)$/, "") || "records";
  if (isSittingPayload(old)) {
    const payload = sittingPayload(final.map((r) => ({ ...r, payload: { ...r.payload, about: stored[want[r.at] - 1].about } })), `${name} (sent again)`, s(old.company) || null);
    return { payload, summary: `propose_reschedule ${sittingOrders(payload, []).length} orders, sent again`, note: whole };
  }
  return job
    ? { payload: jobPayload(final, `${name} (sent again)`, s(old.company) || null), summary: `${JOB_TOOL} ${final.length} steps, sent again`, note: whole }
    : { payload: bulkPayload(final, `${name} (sent again)`, s(old.company) || null), summary: `propose_bulk_change ${final.length} rows, sent again`, note: whole };
}

/**
 * Retry of the person's own expired or failed AI change (Hookka #1827, #1831). Nothing is written to a record: the
 * records are read again as the person, every propose check runs again, and what comes out is a NEW change that
 * waits for a new Approve. An old change is sent again once. Of a bulk change only the rows that are not done go
 * again; a row cut off mid-run is read first and left out when it already holds the new values.
 */
export async function retryChange(db: Db, deps: RouteWriteDeps, id: string, proposeOne: ProposeOne = proposeRouteChange): Promise<RetryOutcome> {
  const r = await db
    .prepare("SELECT user_id, token_id, kind, payload_json, summary, used_at, expires_at, outcome, outcome_note, retried_as FROM mcp_pending_actions WHERE id = ?")
    .bind(id)
    .first<Obj>();
  if (!r || Number(r.user_id) !== deps.user.id || s(r.kind) !== ROUTE_ACTION_KIND) return refuse("Unknown approval.", 404);
  const old = obj(parsed(r.payload_json));
  if (old.tier !== "high") return refuse("Unknown approval.", 404);
  const now = deps.now();
  const saved = old.bulk === true ? ((await bulkRowsFor(db, [id])).get(id) ?? []) : [];
  const no = whyNoRetry({ outcome: s(r.outcome), usedAt: s(r.used_at), expiresAt: s(r.expires_at), retriedAs: s(r.retried_as), payload: old, rows: saved }, now);
  if (no) return refuse(no);
  const tokenId = s(r.token_id);
  if (!tokenId || !(await connectionLive(db, tokenId, deps.user.id))) return refuse("The AI app that proposed this was disconnected. Connect it again and ask it to prepare the change again.", 403);

  const made = old.bulk === true ? await rebuiltBulk(deps, old, saved, id, proposeOne) : await rebuiltOne(deps, old, s(r.outcome_note), proposeOne);
  if ("status" in made) return made;
  const total = bulkRowsOf(old).length;
  const close = async (): Promise<void> => {
    if (old.bulk !== true || s(r.outcome) === AWAITING_APPROVAL) return;
    const now = (await bulkRowsFor(db, [id])).get(id) ?? [];
    const done = bulkProgress(total, now).done.length;
    if (isSittingPayload(old)) {
      const all = sittingOutcome(old, now);
      return deps.finish(id, done ? "done" : "failed", `${all.done} of ${all.total} orders changed in full`);
    }
    await deps.finish(id, done ? "done" : "failed", `${done} of ${total} ${isJobPayload(old) ? "steps" : "rows"} changed`);
  };
  if ("nothing" in made) {
    await close();
    return { ok: true, status: 200, text: made.nothing };
  }

  const freshId = `mcpx_${randomToken(18)}`;
  const taken = await db.prepare("UPDATE mcp_pending_actions SET retried_as = ? WHERE id = ? AND user_id = ? AND retried_as IS NULL RETURNING id").bind(freshId, id, deps.user.id).first<Obj>();
  if (!taken) return refuse("This change was already sent again: look under Waiting.");
  const expires = now + AWAITING_APPROVAL_TTL_MS;
  try {
    await db
      .prepare(
        `INSERT INTO mcp_pending_actions (id, token_id, user_id, kind, payload_json, summary, created_at, expires_at, outcome, weight)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '${AWAITING_APPROVAL}', ?)`,
      )
      .bind(freshId, tokenId, deps.user.id, ROUTE_ACTION_KIND, JSON.stringify({ ...made.payload, tier: "high", expiresAt: expires, retryOf: id }), made.summary.slice(0, 500), new Date(now).toISOString(), new Date(expires).toISOString(), actionWeight(made.payload))
      .run();
  } catch (e) {
    await db.prepare("UPDATE mcp_pending_actions SET retried_as = NULL WHERE id = ? AND retried_as = ?").bind(id, freshId).run();
    throw e;
  }
  await close();
  const rows = bulkRowsOf(made.payload).length;
  const sent = isSittingPayload(made.payload) ? sittingOrders(made.payload, []).length : rows;
  const part = isJobPayload(made.payload) ? "step" : isSittingPayload(made.payload) ? "order" : "row";
  await deps.audit({
    action: "ai_connector.retry_prepared",
    entityType: s(made.payload.module) || "ai_connector",
    entityId: s(made.payload.path).slice(0, 200) || id,
    summary: `An AI change was sent again to the approval list: ${s(made.payload.summary).split("\n")[0]}`.slice(0, 500),
    meta: { via: AI_CONNECTOR_VIA, retryOf: id, confirmationId: freshId, ...(rows ? { [part === "step" ? "steps" : "rows"]: rows } : {}) },
    actorId: deps.user.id,
    actorEmail: deps.user.email,
  });
  return { ok: true, status: 202, approvalId: freshId, text: `${rows ? `${count(sent, part)} ${sent === 1 ? "is" : "are"} ready again.` : "It is ready again."} Look under Waiting and press Approve.${made.note ? ` ${made.note}` : ""}` };
}
