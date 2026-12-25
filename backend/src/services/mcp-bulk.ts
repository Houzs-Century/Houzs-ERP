import { chatCard } from "./mcp-chat-card";
import type { PendingAction } from "./mcp-store";
import { NOT_SENT, cutKeepingNumbers, OUTCOME_UNKNOWN, PLEASE_CHECK, isPartly, rowsNote } from "./mcp-outcome";
import type { RouteOut, RouteWriteDeps, RouteWriteRequest } from "./mcp-route-writes";
import { PENDING_TTL_MS } from "./mcp-actions";
import { BULK_MAX, BULK_STALL_MS, bulkProgress, type BulkRowResult } from "./mcp-bulk-store";
import { fillRelay, isDeleteAction, matchRoute, routeBlocksUndo, sendsFor } from "./mcp-route-catalog";
import { dateStop, dateWriteBefore, isSittingPayload, sittingOutcome } from "./mcp-sitting";
import { createdId, relayFillRefusal, relayLine, relayOf, relayParam, relayStepOf } from "./mcp-relay";

export { BULK_MAX } from "./mcp-bulk-store";

type Obj = Record<string, unknown>;
const isPlain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export const BULK_TOOL = "propose_bulk_change";
/** The tool that proposes one card holding the several steps of one piece of work (owner 2026-12-24). */
export const JOB_TOOL = "propose_job";
/** The most steps one job card may hold: a person has to read every one of them before approving. */
export const JOB_MAX = 8;

/** What one part of a stored change is called to the person: a bulk change has rows, a job has steps, a scheduler's sitting has orders with up to two writes each. */
export type PartKind = "row" | "step" | "order";
const word = (kind: PartKind): string => (kind === "step" ? "Step" : "Row");
const PREPARE_AT_ONCE = 5;
/** Rows whose fields the chat summary spells out; the approval page lists every row. */
export const SUMMARY_ROWS = 30;

const refuse = (text: string, status: number, note: string): RouteOut => ({ text, isError: true, status, note, target: BULK_TOOL });

export type ProposeOne = (deps: RouteWriteDeps, req: RouteWriteRequest) => Promise<RouteOut>;
type Prepared = { payload: Obj; summary: string };
type Refused = { at: number; out: RouteOut };

const firstLine = (s: string): string => s.split("\n")[0] ?? "";

/** True when a stored route row is a bulk change rather than one record's write. A job is stored this way too. */
export const isBulkPayload = (p: Obj): boolean => p.bulk === true;

/** True when a stored row is one card holding the several steps of one piece of work. */
export const isJobPayload = (p: Obj): boolean => p.bulk === true && p.job === true;

/** What a job card is called to the person. */
export const partOf = (p: Obj): PartKind => (isJobPayload(p) ? "step" : isSittingPayload(p) ? "order" : "row");

/** The stored rows of a bulk change. */
export const bulkRowsOf = (p: Obj): Obj[] => (Array.isArray(p.rows) ? p.rows.filter(isPlain) : []);

async function prepareRow(deps: RouteWriteDeps, one: unknown, at: number, company: string | null, proposeOne: ProposeOne, kind: PartKind = "row", relay: number = 0): Promise<Prepared | Refused> {
  const no = at + 1;
  const Part = word(kind);
  if (!isPlain(one) || !str(one.method) || !str(one.path)) return { at, out: refuse(`${Part} ${no}: must be {method, path, body}.`, 400, "bad row") };
  /* Owner 2026-12-22: a removal is proposed one at a time, so the person reads each row before it goes; the
     approval page still lets them tick several. */
  if (isDeleteAction(str(one.method), str(one.path))) return { at, out: refuse(`${Part} ${no}: taking something away is proposed one at a time, not in a batch.`, 400, "delete in a batch") };
  const caught: Prepared[] = [];
  const dry: RouteWriteDeps = {
    ...deps,
    createPending: async (payload, summary) => {
      caught.push({ payload, summary: str(payload.summary) || summary });
      return "captured";
    },
  };
  const out = await proposeOne(dry, { method: str(one.method), path: str(one.path), body: one.body ?? {}, company: (typeof one.company === "number" ? String(one.company) : str(one.company)).trim() || company, beforePath: null, title: null, ...(relay ? { relay: { step: relay } } : {}) });
  if (out.isError || caught.length === 0) return { at, out: refuse(`${Part} ${no}: ${out.isError ? out.text : "could not be prepared."}`, out.isError ? out.status : 400, out.note || "row refused") };
  /* A bulk change edits existing records only, so every row has a before value to show. A job may open with a
     create (owner 2026-12-24: a customer complaint starts by opening the service case). */
  if (kind !== "step" && !isPlain(caught[0].payload.fingerprint)) return { at, out: refuse(`Row ${no}: a bulk change edits existing records only. Create records one by one with propose_change.`, 400, "not an existing record") };
  return caught[0];
}

function stepHungOnOrWhyNot(one: unknown, i: number, total: number): number | string {
  if (!isPlain(one)) return 0;
  const r = relayOf(str(one.path), i + 1);
  if (r === null) return 0;
  if ("why" in r) return r.why;
  if (total < 2) return "a job of one step cannot hang on another step.";
  return r.step;
}

function recordKeys(p: Obj, kind: PartKind): string[] {
  if (kind === "order") return [`path:${str(p.path)}`];
  if (/\{step\d+\}/.test(str(p.path))) return [`path:${str(p.method)} ${str(p.path)}`];
  if (typeof p.recordKey === "string") return [`record:${str(p.path)}|${p.recordKey}`];
  return [`path:${str(p.path)}`, ...(str(p.beforePath) ? [`read:${str(p.beforePath)}`] : []), ...(str(p.alsoHolds) ? [`holds:${str(p.alsoHolds)}`] : [])];
}

/** Every row through the one propose pipeline. Strict: the first refusal ends it. Lenient (Retry): a refused row is left out and named. */
export async function prepareRows(deps: RouteWriteDeps, list: readonly unknown[], company: string | null, proposeOne: ProposeOne, lenient: boolean, kind: PartKind = "row"): Promise<{ rows: (Prepared & { at: number })[]; refused: Refused[] }> {
  let sw: ReturnType<RouteWriteDeps["switches"]> | null = null;
  const shared: RouteWriteDeps = { ...deps, switches: () => (sw ??= deps.switches()) };
  const rows: (Prepared & { at: number })[] = [];
  const refused: Refused[] = [];
  const seen = new Set<string>();
  /* A step that hangs on an earlier one has to be checked after it, so a job holding a step reference is prepared
     one step at a time. Five at a time is for a 500-row bulk change; a job has at most eight (owner 2026-12-24). */
  const relays = kind === "step" ? list.map((one, i) => stepHungOnOrWhyNot(one, i, list.length)) : list.map(() => 0);
  const badRelay = relays.findIndex((r) => typeof r === "string");
  if (badRelay >= 0) return { rows: [], refused: [{ at: badRelay, out: refuse(`Step ${badRelay + 1}: ${relays[badRelay] as string}`, 400, "bad step reference") }] };
  const atOnce = relays.some((r) => r) ? 1 : PREPARE_AT_ONCE;
  for (let i = 0; i < list.length; i += atOnce) {
    const hangs = list.slice(i, i + atOnce).map((_, k) => {
      const n = relays[i + k] as number;
      if (!n) return 0;
      const src = rows.find((r) => r.at === n - 1);
      return src && !str(src.payload.beforePath) && str(src.payload.method).toUpperCase() === "POST" ? n : -n;
    });
    const stop = hangs.findIndex((h) => h < 0);
    if (stop >= 0) {
      const n = -hangs[stop];
      return { rows, refused: [{ at: i + stop, out: refuse(`Step ${i + stop + 1}: it hangs on step ${n}, but step ${n} does not open a new record, so there is no new number for this step to use. Give this step the record's own id.`, 400, "relay source opens nothing") }] };
    }
    const part = await Promise.all(list.slice(i, i + atOnce).map((one, k) => prepareRow(shared, one, i + k, company, proposeOne, kind, hangs[k])));
    for (const [k, r] of part.entries()) {
      let bad = "out" in r ? r : null;
      if (!("out" in r)) {
        const keys = recordKeys(r.payload, kind);
        if (keys.some((x) => seen.has(x)))
          bad = {
            at: i + k,
            out: refuse(
              kind === "step"
                ? (str(r.payload.beforePath)
                    ? `Step ${i + k + 1}: ${str(r.payload.path)} is already changed by an earlier step of this job. One step per record: a later step would show a before value the earlier step has already changed. Put all its fields in one step.`
                    : `Step ${i + k + 1}: this job already opens a ${str(r.payload.path)} record. One card opens one of each: to open two, ask for them as two cards.`)
                : `Row ${i + k + 1}: ${str(r.payload.path)} is already in this bulk change. One row per record: put all its fields in one row.`,
              400,
              "duplicate record",
            ),
          };
        if (bad && !keys.some((x) => !x.startsWith("holds:") && seen.has(x)))
          bad.out = refuse(`${word(kind)} ${i + k + 1}: it is about the same ${str(r.payload.alsoHolds).split(" ")[0]} as an earlier ${kind}, and that one changes what this one does. Send it on its own after the first is approved.`, 400, "same record behind");
        if (!bad) {
          for (const x of keys) seen.add(x);
          rows.push({ ...r, at: i + k });
        }
      }
      if (bad) refused.push(bad);
      if (bad && !lenient) return { rows, refused };
    }
  }
  return { rows, refused };
}

const rowNotesOf = (r: Prepared, cardCompany: string | null): string[] => {
  const own = str(r.payload.company);
  const plain = `Company: ${own || "your current company"}`;
  const hangs = relayStepOf(r.payload);
  const elsewhere = [str(r.payload.twin), hangs ? relayLine(hangs) : "", "Changes:"];
  return r.summary.split("\n").slice(1).filter((l) => l && !elsewhere.includes(l) && !/^(- |Module: )/.test(l) && !(l.startsWith(plain) && own === str(cardCompany) && !l.includes("could not be read")));
};

const storedRow = (r: Prepared, cardCompany: string | null): Obj => ({ ...r.payload, summary: undefined, rowSummary: firstLine(r.summary), rowNotes: rowNotesOf(r, cardCompany) });

/** What each row's own card said besides its changes (which lorry, which notice, who is told), for the approval page: a line every row shares is shown once. */
export function rowNoteLines(rows: readonly Obj[], part: PartKind): string[] {
  const notes = rows.map((r) => (Array.isArray(r.rowNotes) ? r.rowNotes.filter((x): x is string => typeof x === "string") : []));
  const shared = rows.length > 1 ? [...new Set(notes[0])].filter((l) => notes.every((n) => n.includes(l))) : [];
  const word = part === "step" ? "Step" : "Row";
  return [...shared.map((l) => `Every ${part}: ${l}`), ...notes.flatMap((n, i) => n.filter((l) => !shared.includes(l)).map((l) => `${word} ${i + 1}: ${l}`))];
}

/** The stored bulk change for prepared rows: always high risk, every row with its own checks and before values. */
export function bulkPayload(rows: readonly Prepared[], given: string, company: string | null): Obj {
  const modules = [...new Set(rows.map((r) => str(r.payload.module) || "several"))];
  const name = given.trim().slice(0, 120);
  const shown = rows.slice(0, SUMMARY_ROWS);
  const summary = [
    `Bulk change: ${name || `${rows.length} records`} (${rows.length} rows).`,
    `Module: ${modules.join(", ")}; risk: high (bulk change): it is finished only by your own Approve click on the approval list in the ERP`,
    "Each row is checked again when you approve: a row whose record changed since is skipped, the rest still run, and every row is logged on its own.",
    ...shown.map((r, i) => {
      const [head, ...rest] = r.summary.split("\n");
      return `Row ${i + 1}: ${head}\n${rest.map((l) => `  ${l}`).join("\n")}`.trim();
    }),
    ...(rows.length > shown.length ? [`and ${rows.length - shown.length} more rows. The approval page lists every row before -> after and downloads them as Excel.`] : []),
  ].join("\n");
  return {
    bulk: true,
    method: "BULK",
    path: "",
    company,
    module: modules.length === 1 ? modules[0] : "several",
    tier: "high",
    title: name,
    summary,
    rows: rows.map((r) => storedRow(r, company)),
  };
}

/**
 * A job card's own risk. ALWAYS high: one card changes several records at once, so it belongs on the approval
 * page where the person sees every step before -> after, and only an approved card can be continued when a run
 * is cut off part way or sent again with Retry (both read `outcome = 'approved'`). The reason names the highest
 * step, because any high-risk step makes the whole card high-risk (owner 2026-12-24).
 */
export function jobTierOf(tiers: readonly string[]): { tier: "high"; reason: string } {
  return { tier: "high", reason: tiers.some((t) => t === "high") ? "one of its steps is high-risk, so the whole card is" : `${tiers.length} record${tiers.length === 1 ? "" : "s"} changed by one card` };
}

/** The same-record warnings of a job's steps, for the approval page, which does not show each step's own card. */
export const jobTwinLines = (rows: readonly Record<string, unknown>[]): string[] => rows.flatMap((r, i) => (typeof r.twin === "string" && r.twin ? [`Step ${i + 1}: ${r.twin}`] : []));

/** What a job card says about what happens if a step does not go through. Never all-or-nothing: it is not one transaction. */
export const JOB_PARTIAL_LINES: readonly string[] = [
  "These steps are NOT all-or-nothing. They run one after another, each as its own change under your name.",
  "If one step does not go through, or goes through only in part, the job STOPS there. The steps before it STAY DONE: each is logged on its own, and nothing is quietly rolled back. The steps after it are not attempted, so you can look at what happened and decide yourself whether to send the rest again.",
  "The step that did not go through tells you the ERP's own reason.",
  "Putting a step back is not the same for every step. A step that only changes fields on a record you can read can usually be undone from the Undo list for 7 days. Every step that can NEVER be put back through the AI is marked below with the reason; to reverse one of those you have to do it in the ERP yourself.",
];

/**
 * Why this step can NEVER be put back through the AI, or "" when it is an ordinary field edit that the Undo list
 * can usually reverse. It asks `routeBlocksUndo`, the same predicate `undoPlanFor` refuses on, so the card cannot
 * promise an undo the Undo list will not offer (the earlier copy of the rule left 40 of 323 editable routes unmarked).
 */
export function whyNoUndo(p: Obj): string {
  const method = str(p.method).toUpperCase();
  const hit = matchRoute(method, str(p.path));
  if (method !== "PUT" && method !== "PATCH") return "it opens a record or sends something out";
  if (!str(p.beforePath) || !hit) return "the record cannot be read back afterwards";
  if (sendsFor(hit.route, p.body).length) return "it sends something out to the customer or supplier";
  if (routeBlocksUndo(hit.route, p.body)) return "it changes lines, or the ERP reviews it, so only the ERP can put it back";
  return "";
}

/** A step that can NEVER be put back through the AI. */
export const cannotBeUndone = (p: Obj): boolean => whyNoUndo(p) !== "";

/** The card's own line per step that can never be put back, so "marked below" is true on the page too. */
export function jobUndoLines(rows: readonly Obj[]): string[] {
  return rows.flatMap((p, i) => {
    const why = whyNoUndo(p);
    return why ? [`Step ${i + 1} can NEVER be put back through the AI: ${why}. To reverse it you would have to do it in the ERP yourself.`] : [];
  });
}

/** The card's own line per step that hangs on a record an earlier step opens, so the page says it too. */
export function jobRelayLines(rows: readonly Obj[]): string[] {
  return rows.flatMap((p, i) => {
    const n = relayStepOf(p);
    return n ? [`Step ${i + 1}: ${relayLine(n)}`] : [];
  });
}

/** What a step's line says about putting it back, or "" when it is an ordinary field edit. */
export const undoNote = (p: Obj): string => {
  const why = whyNoUndo(p);
  return why ? `  (${why}: this step can NEVER be put back through the AI)` : "";
};

/** The stored job card for prepared steps: one row, every step with its own checks and before values. */
export function jobPayload(rows: readonly Prepared[], given: string, company: string | null): Obj {
  const modules = [...new Set(rows.map((r) => str(r.payload.module) || "several"))];
  const name = given.trim().slice(0, 120);
  const call = jobTierOf(rows.map((r) => str(r.payload.tier)));
  const summary = [
    `One piece of work in ${rows.length} step${rows.length === 1 ? "" : "s"}: ${name || `${rows.length} step${rows.length === 1 ? "" : "s"}`}.`,
    `Company: ${company ?? "your current company"}`,
    `Module: ${modules.join(", ")}; risk: ${call.tier}${call.reason ? ` (${call.reason})` : ""}: it is finished only by your own Approve click on the approval list in the ERP`,
    ...JOB_PARTIAL_LINES,
    ...rows.map((r, i) => {
      const [head, ...rest] = r.summary.split("\n");
      return `Step ${i + 1}: ${head}${undoNote(r.payload)}\n${rest.map((l) => `  ${l}`).join("\n")}`.trim();
    }),
  ].join("\n");
  return {
    bulk: true,
    job: true,
    method: "JOB",
    path: "",
    company,
    module: modules.length === 1 ? modules[0] : "several",
    tier: call.tier,
    title: name,
    summary,
    rows: rows.map((r) => storedRow(r, company)),
  };
}

/**
 * propose_job: one card for the several steps of one piece of work. Every step goes through the SAME propose
 * pipeline as propose_change (catalogue, never-delete, fence, switches, permission, before-read as the person)
 * and is stored in the SAME shape as a bulk change, so one Approve runs them all and each step is logged,
 * checked again and undone on its own. A step may open a new record; a removal is still proposed on its own.
 */
export async function proposeJob(deps: RouteWriteDeps, args: Obj, company: string | null, proposeOne: ProposeOne): Promise<RouteOut> {
  const list = args.steps;
  if (!Array.isArray(list) || list.length === 0) return refuse("steps must be a list of {method, path, body}: one per step of the work.", 400, "no steps");
  if (list.length < 2) return refuse("A job card is for two or more steps. One change on its own goes through propose_change.", 400, "one step");
  if (list.length > JOB_MAX) return refuse(`At most ${JOB_MAX} steps in one job card (got ${list.length}): the person has to read every one before approving. Split the work.`, 400, "too many steps");
  const { rows, refused } = await prepareRows(deps, list as unknown[], company, proposeOne, false, "step");
  if (refused.length) return refused[0].out;
  const clash = relayKeyClash(rows.map((r) => r.payload));
  if (clash) return refuse(clash, 400, "relay key clash");
  const payload = jobPayload(rows, str(args.title), company);
  const confirmationId = await deps.createPending(payload, `${JOB_TOOL} ${rows.length} steps`, PENDING_TTL_MS);
  const tier = str(payload.tier);
  return {
    text: JSON.stringify({
      confirmationId,
      expiresInMinutes: PENDING_TTL_MS / 60_000,
      tier,
      steps: rows.length,
      summary: chatCard(payload),
      next:
        "Show this summary to the person and ask them to confirm, including the lines about what happens if one step does not go through. Only call confirm_action after they explicitly say yes." +
        (tier === "high" ? " It is high-risk: it then waits for their own Approve on the ERP approval list." : ""),
    }),
    isError: false,
    status: 200,
    note: "",
    target: `${JOB_TOOL} ${rows.length} steps`,
  };
}

const toCheck = (rows: readonly BulkRowResult[], word: PartKind): string[] => {
  const said = rows.filter((r) => r.ok && r.text.includes(PLEASE_CHECK)).map((r) => `${word} ${r.row} ${r.record} (${r.text.slice(r.text.indexOf(PLEASE_CHECK) + PLEASE_CHECK.length)})`);
  return said.length ? [`${PLEASE_CHECK}${said.join("; ")}`] : [];
};

const partlyOf = (rows: readonly BulkRowResult[]): BulkRowResult[] => rows.filter((r) => r.ok && isPartly(r.text)).sort((a, b) => a.row - b.row);

/** What a job came to, from its saved steps: what ran stays done, what failed says why, and nothing is called all-or-nothing. */
export function jobOutcome(total: number, rows: readonly BulkRowResult[]): { text: string; done: number; status: number } {
  const p = bulkProgress(total, rows);
  const done = p.done.length;
  const by = new Map(rows.map((r) => [r.row, r]));
  const failed = p.failed.flatMap((n) => by.get(n) ?? []);
  const part = partlyOf(rows);
  const list = (ns: readonly number[]): string => ns.map((n) => `${n}`).join(", ");
  const mayHaveLanded = p.uncertain;
  const unsure = mayHaveLanded.length;
  const head = done === total && !part.length ? `Done: all ${total} steps went through.` : done ? `Partly done: ${done} of ${total} steps went through${part.length ? `, ${part.length} of them only in part` : ""}.` : unsure ? `No step is known to have gone through, of ${total}.` : `Not done: no step went through. Nothing was changed.`;
  const text = [
    head,
    ...(done && done < total ? [`Done and NOT rolled back: step${p.done.length > 1 ? "s" : ""} ${list(p.done)}. Each is logged on its own.`] : []),
    ...(part.length ? [`Only partly done: ${part.map((r) => `step ${r.row} ${r.record} (${r.text})`).join("; ")}`] : []),
    ...(failed.length ? [`Did not go through: ${failed.map((r) => `step ${r.row} ${r.record} (${r.text.replace(/^Not done:? ?/, "")})`).join("; ")}`] : []),
    ...(unsure ? [`Started but no clear result came back, so it may or may not have gone through: step${unsure > 1 ? "s" : ""} ${list(mayHaveLanded)}. Check ${unsure > 1 ? "those records" : "that record"} in the ERP; ${unsure > 1 ? "they are" : "it is"} never run again by itself.`] : []),
    ...(p.notRun.length ? [`Not attempted: step${p.notRun.length > 1 ? "s" : ""} ${list(p.notRun)}.`] : []),
    ...toCheck(rows, "step"),
    "Every step is logged in the change history under your name, via the AI connector. A step that only changed fields can usually be undone there for 7 days; a step that opened a record or sent something cannot be put back through the AI.",
  ].join("\n");
  return { text, done, status: done === total && !part.length ? 200 : done || unsure ? 207 : failed[0]?.status || 409 };
}

/**
 * propose_bulk_change: every row goes through the one propose pipeline (catalog, never-delete, fence, switches,
 * permission, before-read as the person), existing records only, one row per record. The whole proposal is
 * always high risk: it is finished only by the person's own Approve click, which runs each row on its own.
 */
export async function proposeBulkChange(deps: RouteWriteDeps, args: Obj, company: string | null, proposeOne: ProposeOne): Promise<RouteOut> {
  const list = args.changes;
  if (!Array.isArray(list) || list.length === 0) return refuse("changes must be a list of {method, path, body}: one per record.", 400, "no rows");
  if (list.length > BULK_MAX) return refuse(`At most ${BULK_MAX} rows in one bulk change (got ${list.length}). Split it.`, 400, "too many rows");
  const { rows, refused } = await prepareRows(deps, list as unknown[], company, proposeOne, false);
  if (refused.length) return refused[0].out;
  const payload = bulkPayload(rows, str(args.title), company);
  const confirmationId = await deps.createPending(payload, `${BULK_TOOL} ${rows.length} rows`, PENDING_TTL_MS);
  return {
    text: JSON.stringify({
      confirmationId,
      expiresInMinutes: PENDING_TTL_MS / 60_000,
      tier: "high",
      rows: rows.length,
      summary: chatCard(payload),
      next: "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. It is high-risk: it then waits for their own Approve on the ERP approval list.",
    }),
    isError: false,
    status: 200,
    note: "",
    target: `${BULK_TOOL} ${rows.length} rows`,
  };
}

/**
 * Why two steps may not hang on the same step while naming its record differently. Only ONE id is kept per step
 * that opens a record, so a second spelling would fill the other step with the wrong identifier and the route
 * would still match, which `relayFillRefusal` cannot catch (owner 2026-12-24).
 */
export function relayKeyClash(rows: readonly Obj[]): string {
  const want = new Map<number, Map<string, number>>();
  rows.forEach((p, i) => {
    const n = relayStepOf(p);
    if (!n) return;
    const key = relayParam(str(p.method), str(p.path), n) ?? "";
    (want.get(n) ?? want.set(n, new Map()).get(n)!).set(key, i + 1);
  });
  for (const [n, keys] of want) {
    if (keys.size > 1) return `Step${[...keys.values()].map((x) => ` ${x}`).join(" and")} both hang on step ${n} but name its record differently (${[...keys.keys()].join(", ")}). One card keeps one number per step: ask for them as two cards.`;
  }
  return "";
}

/**
 * Which key a later step of this card needs out of step `n`'s answer: the NAME of the path parameter that step
 * writes its reference in (`:docNo` -> `docNo`). "" when no step hangs on step `n`, and then nothing is read out
 * of its answer at all.
 */
export function relayKeyOf(stored: readonly Obj[], n: number): string {
  const dep = stored.findIndex((p) => relayStepOf(p) === n);
  return dep < 0 ? "" : relayParam(str(stored[dep].method), str(stored[dep].path), n) ?? "";
}

/**
 * This step with the earlier step's id put in, or why it cannot run. The id is checked against the very route
 * the step was priced and permission-checked against at propose time, and `relayRead` makes the confirm read the
 * record as the person before it writes: the before-read the ERP asks for is not skipped, only moved to Approve,
 * because the record did not exist when the card was made (owner 2026-12-24).
 */
function relayStep(p: Obj, step: number, id: string): { payload: Obj } | { why: string } {
  if (!id) return { why: "the ERP did not say which record that step opened, so this step has no number to use" };
  const bad = relayFillRefusal(p, step, id);
  if (bad) return { why: bad };
  return { payload: { ...p, path: fillRelay(str(p.path), step, id), beforePath: fillRelay(str(p.beforePath), step, id), relayRead: true } };
}

type ConfirmOne = (deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, attachment?: string, approvedFor?: number) => Promise<RouteOut>;

const recordOf = (p: Obj): string => [str(p.path), str(p.recordKey)].filter(Boolean).join(" ");

/** What a bulk change came to, from its saved rows. */
export function bulkOutcome(total: number, rows: readonly BulkRowResult[]): { text: string; done: number; status: number } {
  const p = bulkProgress(total, rows);
  const done = p.done.length;
  const by = new Map(rows.map((r) => [r.row, r]));
  const failed = p.failed.flatMap((n) => by.get(n) ?? []);
  const unsure = p.uncertain.flatMap((n) => by.get(n) ?? []);
  const part = partlyOf(rows);
  const text =
    `${done === total && !part.length ? "Done" : done ? "Partly done" : unsure.length ? "Not known" : "Not done"}: ${done} of ${total} rows changed${part.length ? `, ${part.length} of them only in part` : ""}.` +
    (part.length ? `\nOnly in part: ${part.slice(0, 20).map((r) => `row ${r.row} ${r.record} (${r.text.replace(/^Partly done:? ?/, "")})`).join("; ")}${part.length > 20 ? ` and ${part.length - 20} more` : ""}` : "") +
    (failed.length ? `\nNot done: ${failed.slice(0, 20).map((r) => `row ${r.row} ${r.record} (${r.text.replace(/^Not done:? ?/, "")})`).join("; ")}${failed.length > 20 ? ` and ${failed.length - 20} more` : ""}` : "") +
    (unsure.length ? `\nNot known whether these were saved, check each in the ERP: ${unsure.slice(0, 20).map((r) => `row ${r.row} ${r.record}`).join("; ")}${unsure.length > 20 ? ` and ${unsure.length - 20} more` : ""}` : "") +
    toCheck(rows, "row").map((l) => `\n${l}`).join("") +
    "\nEach row is logged in the change history under your name, via the AI connector.";
  return { text, done, status: done === total && !part.length ? 200 : done || unsure.length ? 207 : failed[0]?.status || 409 };
}

/**
 * Approve (or Continue) of a bulk change: each row runs on its own through the single-record confirm (switches,
 * permission, stale re-read, write, audit, undo record), so a row that fails or changed since is skipped and the
 * rest go on. Only the person's own click runs it. A row is marked before it runs and its result saved right
 * after, and a marked row never runs again. After about sliceMs the answer is `more`: the change stays open and
 * the page asks for the next part, so a long change is never cut off by the request limit (Hookka #1827).
 */
export async function runBulkChange(deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, confirmOne: ConfirmOne, approvedFor?: number): Promise<RouteOut> {
  const target = `confirm ${row.summary}`.slice(0, 200);
  const job = isJobPayload(row.payload);
  const sitting = isSittingPayload(row.payload);
  const part = job ? "step" : sitting ? "change" : "row";
  const fail = async (text: string, status: number, note: string): Promise<RouteOut> => {
    await deps.finish(row.id, "failed", note);
    return { text, isError: true, status, note, target };
  };
  if (!approvedInErp) return fail(`Not done: this ${job ? "job" : "bulk change"} runs only from your Approve click on the approval list in the ERP.`, 403, "high risk outside the ERP approval");
  const stored = bulkRowsOf(row.payload);
  const total = stored.length;
  const most = job ? JOB_MAX : BULK_MAX;
  if (!total || total > most) return fail(`Not done: this ${job ? "job" : "bulk change"} is not readable. Propose it again.`, 400, "bad bulk payload");
  const run = deps.bulk;
  if (!run) return fail(`Not done: this ${job ? "job" : "bulk change"} cannot keep its results here. Nothing was changed.`, 500, "no bulk store");
  const quiet: RouteWriteDeps = { ...deps, finish: async () => {} };
  const t0 = deps.now();
  const before = await run.rows(row.id);
  const known = new Set(before.map((r) => r.row));
  const went = new Map(before.map((r) => [r.row, r]));
  /* The id the ERP gave each record an earlier step opened, read back from the saved steps too, so a job cut off
     between steps and continued in a later request still knows what step 1 opened (owner 2026-12-24). */
  const made = new Map<number, string>(before.flatMap((r) => (r.made ? [[r.row, r.made] as [number, string]] : [])));
  let ranHere = 0;
  let cut = false;
  for (let i = 0; i < total; i++) {
    if (known.has(i + 1)) continue;
    if (ranHere > 0 && deps.now() - t0 >= run.sliceMs) {
      cut = true;
      break;
    }
    if (!(await run.open(row.id))) return { text: `Stopped: this change was closed while it ran. Look at its ${part}s on the approval page.`, isError: true, status: 409, note: "closed while running", target };
    const dateAt = sitting ? dateWriteBefore(stored, i) + 1 : 0;
    if (dateAt && went.get(dateAt)?.state !== "ran") for (const r of await run.rows(row.id)) went.set(r.row, r);
    const date = went.get(dateAt);
    if (dateAt && date?.state !== "ran" && (!date || deps.now() - Date.parse(date.at) < BULK_STALL_MS)) continue;
    const hangs = relayStepOf(stored[i]);
    const filled = hangs ? relayStep(stored[i], hangs, made.get(hangs) ?? "") : { payload: stored[i] };
    const payload = "payload" in filled ? filled.payload : stored[i];
    if (!(await run.start(row.id, i + 1, total, recordOf(payload)))) continue;
    let o: RouteOut;
    const sent = { yes: false };
    const watched: RouteWriteDeps = { ...quiet, write: (...a) => ((sent.yes = true), deps.write(...a)) };
    if (dateAt && !(date?.state === "ran" && date.ok)) o = { text: dateStop(date), isError: true, status: 409, note: "date not moved", target };
    else if ("why" in filled) o = { text: `Not done: this step hangs on step ${hangs}, and ${filled.why}. It was not attempted.`, isError: true, status: 409, note: "relay id unusable", target };
    else {
      const sub: PendingAction = { ...row, id: `${row.id}.r${i + 1}`, payload, summary: str(payload.rowSummary) || `${str(payload.method)} ${str(payload.path)}` };
      try {
        o = await confirmOne(watched, sub, clientId, true, undefined, approvedFor);
      } catch (e) {
        o = { text: sent.yes ? OUTCOME_UNKNOWN : NOT_SENT, isError: true, status: 500, note: `row threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`, target };
      }
    }
    const wanted = relayKeyOf(stored, i + 1);
    const opened = wanted && !o.isError && o.created !== undefined ? createdId(wanted, o.created) : null;
    if (opened && "id" in opened) made.set(i + 1, opened.id);
    const result: BulkRowResult = { row: i + 1, record: recordOf(payload), ok: !o.isError, status: o.status, text: cutKeepingNumbers(firstLine(o.text), 300), state: "ran", at: "", ...(opened && "id" in opened ? { made: opened.id } : {}) };
    await run.save(row.id, result);
    went.set(i + 1, result);
    ranHere += 1;
    /* A job's steps are one piece of work in order, so a step that did not go through stops it: a later step
       usually hangs off the record an earlier step was meant to change, and running on would act on a record
       that is not there. The card says so, and whether to send the rest again is the person's call
       (owner 2026-12-24). A bulk change's rows are independent, so it keeps going. */
    if (job && (o.isError || o.partial)) break;
  }
  const rows = await run.rows(row.id);
  const busy = rows.some((r) => r.state === "uncertain" && deps.now() - Date.parse(r.at) < BULK_STALL_MS);
  if (cut || busy || (sitting && rows.length < total)) return { text: `${rows.filter((r) => r.state === "ran").length} of ${total} ${part}s have run so far.`, isError: false, status: 202, note: "", target, more: true };
  if (sitting) {
    const all = sittingOutcome(row.payload, rows);
    const note = `${all.done} of ${all.total} orders changed in full`;
    await deps.finish(row.id, all.wrote ? "done" : "failed", note);
    return { text: all.text, isError: all.wrote === 0, status: all.status, note: all.done === all.total ? "" : note, target };
  }
  const out = job ? jobOutcome(total, rows) : bulkOutcome(total, rows);
  await deps.finish(row.id, out.done > 0 ? "done" : "failed", rowsNote({ done: out.done, total, part, onlyInPart: partlyOf(rows).length, unknown: bulkProgress(total, rows).uncertain.length }));
  return { text: out.text, isError: out.done === 0, status: out.status, note: out.status === 200 ? "" : out.text.slice(0, 120), target };
}
