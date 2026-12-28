import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { HIDDEN_VALUE, neverShownField, scrubShown } from "./audit-modules";
import { moneyKeyHidden, redactMoney, type MoneySight } from "./mcp-access";
import { fieldParts } from "./mcp-list-diff";
import { approvalView, type ApprovalView } from "./mcp-approvals";
import { matchRoute } from "./mcp-route-catalog";
import { gatesPass } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";
import { UNDO_TOKEN_ID } from "./mcp-undo";

type Db = Env["DB"];
type Obj = Record<string, unknown>;

/** The longest hand-over: the last day is at most 30 days ahead. */
export const MAX_DELEGATION_DAYS = 30;
/** The longest note the owner leaves for the stand-in. */
export const NOTE_MAX = 300;

const s = (v: unknown): string => (v === undefined || v === null ? "" : v instanceof Date ? v.toISOString() : String(v));
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** One hand-over: the owner's high-risk AI changes may be decided by the delegate until endsAt, unless stopped. */
export type Delegation = { id: string; ownerId: number; delegateId: number; note: string; startsAt: string; endsAt: string; createdAt: string; stoppedAt: string; stoppedBy: number | null };

const COLS = "id, owner_id, delegate_id, note, starts_at, ends_at, created_at, stopped_at, stopped_by";

function rowToDelegation(r: Obj): Delegation {
  return {
    id: s(r.id),
    ownerId: Number(r.owner_id),
    delegateId: Number(r.delegate_id),
    note: s(r.note),
    startsAt: s(r.starts_at),
    endsAt: s(r.ends_at),
    createdAt: s(r.created_at),
    stoppedAt: s(r.stopped_at),
    stoppedBy: r.stopped_by === null || r.stopped_by === undefined ? null : Number(r.stopped_by),
  };
}

function newId(prefix: string): string {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The owner's hand-over active at `now` (not stopped, not past its last day), or null. Read again on every decision, so a Stop is immediate. */
export async function activeDelegationOf(db: Db, ownerId: number, now: number): Promise<Delegation | null> {
  const iso = new Date(now).toISOString();
  const r = await db
    .prepare(`SELECT ${COLS} FROM mcp_approval_delegations WHERE owner_id = ? AND stopped_at IS NULL AND starts_at <= ? AND ends_at > ? ORDER BY created_at DESC LIMIT 1`)
    .bind(ownerId, iso, iso)
    .first<Obj>();
  return r ? rowToDelegation(r) : null;
}

/** The hand-overs active at `now` in which this person is the stand-in. */
export async function delegationsToMe(db: Db, delegateId: number, now: number): Promise<Delegation[]> {
  const iso = new Date(now).toISOString();
  const r = await db
    .prepare(`SELECT ${COLS} FROM mcp_approval_delegations WHERE delegate_id = ? AND stopped_at IS NULL AND starts_at <= ? AND ends_at > ? ORDER BY created_at DESC LIMIT 20`)
    .bind(delegateId, iso, iso)
    .all<Obj>();
  return r.results.map(rowToDelegation);
}

/** Today in Malaysia (UTC+8), YYYY-MM-DD. */
export const myToday = (now: number): string => new Date(now + 8 * 3600_000).toISOString().slice(0, 10);

/** The last day of a hand-over: today or later, at most 30 days ahead; it ends at the end of that day, Malaysia time. */
export function endOfDayMy(ymd: string, now: number): { ok: true; endsAt: string } | { ok: false; error: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) !== ymd) return { ok: false, error: "Pick the last day (YYYY-MM-DD)." };
  const today = myToday(now);
  if (ymd < today) return { ok: false, error: "The last day cannot be in the past." };
  const last = new Date(Date.parse(`${today}T00:00:00Z`) + MAX_DELEGATION_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (ymd > last) return { ok: false, error: `At most ${MAX_DELEGATION_DAYS} days ahead (until ${last} at the latest).` };
  return { ok: true, endsAt: new Date(Date.parse(`${ymd}T00:00:00+08:00`) + 86_400_000).toISOString() };
}


const NEVER_DELEGATED_PATH = /payment-vouchers|pv-lines|payroll|payslip|salary|salaries|wage|commission|pay-rules|trip-pay|\/hr\/(advances|allowances|penalties|hour-deductions|employees|kpi\/tiers|attendance$)/i;
const NEVER_DELEGATED_REASON = /salary|payroll|payslip|penalt|bank account/i;

/** Why only the owner may decide this change (payroll, pay and payment vouchers are never handed over), or "" when a stand-in may. Fails closed. */
export function notDelegableReason(payload: unknown): string {
  const p = obj(payload);
  const path = s(p.path);
  if (!path) return "it has nothing to run";
  if (p.attach) return "a document sent with its PDF is approved by the person themselves";
  if (p.typed) return "a password or PIN is typed by the person themselves";
  if (p.removalPin || p.removesRows === true) return "taking something away is approved by the person themselves";
  if (p.upload !== undefined && p.upload !== null) return "attachments are approved by the person themselves";
  if (/payment-vouchers|pv-lines/i.test(path)) return "payment vouchers are never handed over";
  if (NEVER_DELEGATED_PATH.test(path)) return "payroll and pay changes are never handed over";
  const hit = matchRoute(s(p.method), path);
  if (!hit) return "it is not a change the AI Connector knows";
  if (NEVER_DELEGATED_REASON.test(hit.route.reason)) return "payroll and pay changes are never handed over";
  return "";
}

/** The ERP permission this person lacks to run the change ("" = they hold it), checked as they are now. */
export function permissionGap(user: AuthUser, payload: unknown): string {
  const p = obj(payload);
  const hit = matchRoute(s(p.method), s(p.path));
  if (!hit) return "a change the AI Connector does not know";
  const g = gatesPass(user, hit.route.gates, s(p.method));
  return g.ok ? "" : g.gate;
}

/** An audit row of the AI Connector (the route fills in the person and the entity type). */
export type AuditFn = (e: { action: string; entityId: string; summary: string; meta: Obj }) => Promise<void>;
type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });

/** A colleague the owner may pick: an active account with AI Connector access (the Approve click runs through it). */
export type Colleague = { id: number; name: string; usable: boolean };

/** Hand over the owner's high-risk approvals to one colleague until the end of a day. One hop only: someone away themselves cannot be picked. */
export async function startDelegation(
  deps: { db: Db; audit: AuditFn; colleague: (id: number) => Promise<Colleague | null> },
  ownerId: number,
  args: Obj,
  now: number,
): Promise<{ ok: true; delegation: Delegation } | Fail> {
  const delegateId = Number(args.delegateId);
  if (!Number.isSafeInteger(delegateId) || delegateId <= 0) return fail(400, "Pick the colleague who approves for you.");
  if (delegateId === ownerId) return fail(400, "Pick someone other than yourself.");
  const end = endOfDayMy(s(args.until).trim(), now);
  if (!end.ok) return fail(400, end.error);
  const note = s(args.note).trim().slice(0, NOTE_MAX);
  const who = await deps.colleague(delegateId);
  if (!who?.usable) return fail(400, "That colleague is not an active account with AI Connector access.");
  const theirs = await activeDelegationOf(deps.db, delegateId, now);
  if (theirs) return fail(409, `${who.name} is away too (their approvals go to someone else until ${theirs.endsAt.slice(0, 10)}). Pick someone else.`);
  if (await activeDelegationOf(deps.db, ownerId, now)) return fail(409, "Someone already approves for you. Stop that first.");
  const iso = new Date(now).toISOString();
  const d: Delegation = { id: newId("mcpd_"), ownerId, delegateId, note, startsAt: iso, endsAt: end.endsAt, createdAt: iso, stoppedAt: "", stoppedBy: null };
  await deps.db
    .prepare("INSERT INTO mcp_approval_delegations (id, owner_id, delegate_id, note, starts_at, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(d.id, ownerId, delegateId, note || null, d.startsAt, d.endsAt, d.createdAt)
    .run();
  await deps.audit({ action: "ai_connector.delegation_started", entityId: d.id, summary: `High-risk AI approvals handed over to ${who.name} until ${end.endsAt.slice(0, 10)}`, meta: { ownerId, delegateId, endsAt: d.endsAt, note } });
  return { ok: true, delegation: d };
}

/** The owner's Stop: immediate. Only the owner stops their own; nothing is deleted. */
export async function stopDelegation(deps: { db: Db; audit: AuditFn }, ownerId: number, id: string, now: number): Promise<{ ok: true } | Fail> {
  if (!/^mcpd_[a-f0-9]{24}$/.test(id)) return fail(400, "Unknown hand-over.");
  const iso = new Date(now).toISOString();
  const r = await deps.db
    .prepare("UPDATE mcp_approval_delegations SET stopped_at = ?, stopped_by = ? WHERE id = ? AND owner_id = ? AND stopped_at IS NULL RETURNING delegate_id")
    .bind(iso, ownerId, id, ownerId)
    .first<Obj>();
  if (!r) return fail(404, "Nothing to stop: it already ended, or it is not yours.");
  await deps.audit({ action: "ai_connector.delegation_stopped", entityId: id, summary: "Hand-over of high-risk AI approvals stopped", meta: { ownerId, delegateId: Number(r.delegate_id), stoppedAt: iso } });
  return { ok: true };
}

/** An owner's waiting change as the stand-in sees it. */
export type DelegatedView = ApprovalView & { forOwner: { id: number; name: string }; delegationId: string; blocked: string; valuesHidden: boolean };

const maskRm = (t: string): string => t.replace(/\b(?:RM|MYR)\s?-?[\d,]+(?:\.\d+)?|-?\d[\d,]*(?:\.\d+)?\s?(?:RM|MYR)\b/gi, HIDDEN_VALUE);

function maskInside(shown: string, sight: MoneySight): string {
  if (!/^[[{]/.test(shown)) return shown;
  try {
    const m = redactMoney(JSON.parse(shown), sight);
    return m.removed.size ? JSON.stringify(m.value) : shown;
  } catch {
    return shown;
  }
}

/** What replaces a note the stand-in's own access does not open, so they know something is missing. */
export const HIDDEN_LINE = "A value on this card is hidden: your role may not see it. Ask the owner, or look in the ERP, before you approve.";

const AMOUNT_KEY = /(^|[_ ])(sen|amount|price|total|balance|paid|payment|deposit|value)$|(Sen|Amount|Price|Total|Balance|Paid|Deposit|Value)$/;

const keyHidden = (key: string, sight: MoneySight): boolean =>
  neverShownField(key) || moneyKeyHidden(key.trim().replace(/\s+/g, "_"), sight) || (!sight.finance && AMOUNT_KEY.test(key));

const nameHidden = (words: string, sight: MoneySight): boolean =>
  [...words.matchAll(/[A-Za-z][A-Za-z0-9_]*(?: (?:no|number|account|name|pay|cost|price))?/gi)].some((m) => neverShownField(m[0]) || moneyKeyHidden(m[0].replace(/\s+/g, "_"), sight));

function partForDelegate(part: string, sight: MoneySight): string {
  const m = /^((?:.*?[ ([])??)([A-Za-z][A-Za-z0-9_ ]{0,60}): (.*)$/s.exec(part);
  const [lead, key, value] = m ? [m[1], m[2], m[3]] : ["", "", part];
  if (key && value !== "(empty)" && keyHidden(key, sight)) return `${lead}${key}: ${HIDDEN_VALUE}`;
  const named = /\d/.test(value) && !/^[[{]/.test(value) && nameHidden(value, sight);
  if (named) return key ? `${lead}${key}: ${HIDDEN_VALUE}` : HIDDEN_VALUE;
  const seen = maskInside(scrubShown(value), sight);
  const text = sight.finance ? seen : maskRm(seen);
  return key ? `${lead}${key}: ${text}` : text;
}

const partsOf = (line: string): string[] => line.match(/(?:"(?:[^"\\]|\\.)*"|(?!; ).)+/gs) ?? [line];

const lineForDelegate = (line: string, sight: MoneySight): string =>
  /^(Module|Company): /.test(line) ? line : partsOf(line).map((p, i) => partForDelegate(i ? p.replace(/^ /, "") : p, sight)).join("; ");

/**
 * The owner's change through the stand-in's own access: blocked (lacks the permission) = title, owner and reason only;
 * otherwise a money field their role may not read shows "hidden (no access)", a never-shown field (bank, IC, passport,
 * secrets) is left out, and a card line keeps its other values, with a line saying one is hidden.
 */
export function viewForDelegate(v: ApprovalView, blocked: string, sight: MoneySight): Omit<DelegatedView, "forOwner" | "delegationId"> {
  if (blocked) return { ...v, title: maskRm(v.title), pairs: [], orders: undefined, lines: [], blocked, valuesHidden: true };
  const pairs = v.pairs
    .filter((p) => !fieldParts(p.field).some(neverShownField))
    .map((p) => (fieldParts(p.field).some((f) => moneyKeyHidden(f.replace(/\s+/g, "_"), sight)) ? { ...p, before: HIDDEN_VALUE, after: HIDDEN_VALUE } : { ...p, before: maskInside(scrubShown(p.before), sight), after: maskInside(scrubShown(p.after), sight) }));
  const seen = v.lines.map((l) => lineForDelegate(l, sight));
  const lines = seen.some((l, i) => l !== v.lines[i]) ? [...seen, HIDDEN_LINE] : seen;
  return { ...v, title: sight.finance ? v.title : maskRm(v.title), pairs, lines, blocked: "", valuesHidden: lines.includes(HIDDEN_LINE) || pairs.some((p) => p.after === HIDDEN_VALUE) };
}

const WAITING_SQL = `SELECT id, kind, payload_json, summary, created_at, expires_at, used_at, outcome, outcome_note FROM mcp_pending_actions
  WHERE user_id = ? AND kind = 'route' AND outcome = 'awaiting_approval' AND used_at IS NULL AND expires_at > ? AND (token_id IS NULL OR token_id <> '${UNDO_TOKEN_ID}') ORDER BY created_at`;

/** The owners' waiting changes this person may decide now as a stand-in: one hop, still waiting, handed-over kinds only. */
export async function delegatedWaiting(db: Db, me: AuthUser, sight: MoneySight, nameOf: (id: number) => Promise<string>, now: number): Promise<DelegatedView[]> {
  const out: DelegatedView[] = [];
  for (const d of await delegationsToMe(db, me.id, now)) {
    if (d.ownerId === me.id) continue;
    const name = (await nameOf(d.ownerId)) || `#${d.ownerId}`;
    const r = await db.prepare(WAITING_SQL).bind(d.ownerId, new Date(now).toISOString()).all<Obj>();
    for (const row of r.results) {
      const v = approvalView(row, now);
      let payload: unknown;
      try {
        payload = JSON.parse(s(row.payload_json));
      } catch {
        continue;
      }
      if (!v || v.state !== "waiting" || notDelegableReason(payload)) continue;
      out.push({ ...viewForDelegate(v, permissionGap(me, payload), sight), forOwner: { id: d.ownerId, name }, delegationId: d.id });
    }
  }
  return out;
}

/** What a stand-in's decision needs: take the owner's item once, run an approved one as the stand-in for the owner, audit. */
export type DecideDeps = {
  db: Db;
  take(ownerId: number, id: string, outcome: "approved" | "rejected"): Promise<PendingAction | null>;
  run(row: PendingAction, ownerId: number): Promise<{ ok: boolean; status: number; text: string }>;
  audit: AuditFn;
};

/** How a stand-in's decision ended. */
export type DecideOutcome = { ok: boolean; status: number; text: string };

/**
 * A stand-in's Approve / Reject of an owner's waiting change. Checked again at the click: the item is someone else's
 * and still waiting, the hand-over owner -> this person is active now, the change may be handed over, and (approve)
 * this person holds the ERP permission to run it, before the item is taken, so a refusal leaves it waiting.
 */
export async function decideAsDelegate(deps: DecideDeps, me: AuthUser, id: string, decision: "approve" | "reject", now: number): Promise<DecideOutcome> {
  if (!/^mcpx_[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, status: 400, text: "Unknown approval." };
  const row = await deps.db.prepare("SELECT user_id, kind, token_id, payload_json, summary, used_at, expires_at, outcome FROM mcp_pending_actions WHERE id = ?").bind(id).first<Obj>();
  const waiting = !!row && s(row.kind) === "route" && s(row.outcome) === "awaiting_approval" && !row.used_at && Date.parse(s(row.expires_at)) > now;
  if (!row || !waiting) return { ok: false, status: 404, text: "This change is no longer waiting." };
  const ownerId = Number(row.user_id);
  if (ownerId === me.id) return { ok: false, status: 400, text: "This is your own change: decide it in your own list." };
  if (s(row.token_id) === UNDO_TOKEN_ID) return { ok: false, status: 403, text: "Only the person themselves can decide this: an Undo is never handed over." };
  const d = await activeDelegationOf(deps.db, ownerId, now);
  if (!d || d.delegateId !== me.id) return { ok: false, status: 403, text: "You are not approving for this person (the hand-over was stopped or has ended)." };
  let payload: unknown;
  try {
    payload = JSON.parse(s(row.payload_json));
  } catch {
    payload = null;
  }
  const never = notDelegableReason(payload);
  if (never) return { ok: false, status: 403, text: `Only the person themselves can decide this: ${never}.` };
  if (decision === "approve") {
    const gap = permissionGap(me, payload);
    if (gap) return { ok: false, status: 403, text: `You can't approve this: the ERP requires ${gap}, which you don't hold. It stays waiting for the person.` };
  }
  const taken = await deps.take(ownerId, id, decision === "approve" ? "approved" : "rejected");
  if (!taken) return { ok: false, status: 404, text: "This change is no longer waiting." };
  const ran = decision === "approve" ? await deps.run(taken, ownerId) : { ok: true, status: 200, text: "Rejected. Nothing was changed." };
  const o = !ran.ok && ran.status === 409 ? { ...ran, text: `${ran.text} The record may have changed, or you can't see some of its fields, so the ERP could not confirm it is unchanged. Nothing was changed: ask the person to propose it again and approve it themselves.` } : ran;
  const title = s(obj(payload).summary).split("\n")[0].slice(0, 300) || s(row.summary);
  await deps.db
    .prepare("INSERT INTO mcp_delegated_decisions (id, delegation_id, action_id, owner_id, delegate_id, decision, ok, status, title, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(newId("mcpdd_"), d.id, id, ownerId, me.id, decision, o.ok, o.status, title, o.text.slice(0, 300), new Date(now).toISOString())
    .run();
  if (decision === "reject")
    await deps.audit({ action: "ai_connector.write_rejected", entityId: id, summary: `${me.name} rejected an AI change for the person who proposed it: ${title}`.slice(0, 500), meta: { via: "ai-connector", confirmationId: id, approvedFor: ownerId, approvedBy: me.id, delegationId: d.id } });
  return o;
}

/** A decision a stand-in made for the owner. */
export type DelegatedDecision = { actionId: string; delegateId: number; decision: string; ok: boolean; title: string; note: string; at: string };

/** The owner's view: decisions made for them in the last 30 days, newest first. */
export async function decisionsForOwner(db: Db, ownerId: number, now: number): Promise<DelegatedDecision[]> {
  const r = await db
    .prepare("SELECT action_id, delegate_id, decision, ok, title, note, at FROM mcp_delegated_decisions WHERE owner_id = ? AND at >= ? ORDER BY at DESC LIMIT 50")
    .bind(ownerId, new Date(now - 30 * 86_400_000).toISOString())
    .all<Obj>();
  return r.results.map((x) => ({ actionId: s(x.action_id), delegateId: Number(x.delegate_id), decision: s(x.decision), ok: x.ok === true || x.ok === 1 || x.ok === "t" || x.ok === "true", title: s(x.title), note: s(x.note), at: s(x.at) }));
}
