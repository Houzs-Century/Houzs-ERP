import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { fieldText } from "../../../shared/src/lib/ai-approval-words";
import { AI_CONNECTOR_VIA } from "./audit-session";
import { readRecord } from "./mcp-current-value";
import { matchRoute, routeClosed, type CatalogRoute } from "./mcp-route-catalog";
import { AWAITING_APPROVAL, randomToken, type PendingAction } from "./mcp-store";
import { fieldValue, proposeRouteChange, ROUTE_ACTION_KIND, show, switchRefusal, switchTierOf, type RouteWriteDeps } from "./mcp-route-writes";
import { routeBlocksUndo } from "./mcp-route-catalog";

type Db = Env["DB"];
type Obj = Record<string, unknown>;

/** How long after an AI change its Undo is offered. */
export const UNDO_WINDOW_MS = 7 * 86_400_000;
/** How long a prepared undo waits on the approval list. */
export const UNDO_WAIT_MS = 24 * 3_600_000;
/** The token id of an undo prepared in the ERP: no AI connection proposed it, so no AI token can claim it. */
export const UNDO_TOKEN_ID = "erp-undo";
const LIST_DAYS = 30;

/** A route write that just ran, as confirmRouteAction saw it. */
export type DoneChange = { route: CatalogRoute; tier: string; company: string | null; before: unknown; after: unknown; body: Obj };

/** What it takes to put a change back: one field edit of one record that can be read again. */
export type UndoPlan = {
  method: string;
  path: string;
  company: string | null;
  beforePath: string;
  fields: { key: string; before: unknown; after: unknown }[];
};

export type UndoStatus = "open" | "window_passed" | "cannot" | "undo_waiting" | "undone" | "is_undo";

export type AiChangeRow = {
  id: string;
  at: string;
  userId: number;
  name: string;
  module: string;
  title: string;
  tier: string;
  status: UndoStatus;
  reason: string;
  putBack: string;
  undoOf: string;
  canUndo: boolean;
};

const plain = (v: unknown): boolean => v === null || (typeof v !== "object" && typeof v !== "function" && typeof v !== "undefined" && typeof v !== "symbol" && typeof v !== "bigint");

/**
 * Can this change be put back, and how? Only a PUT / PATCH of one existing record that the person can read
 * again, every field sent a plain top-level value whose value before the change is known. Anything else gets
 * the reason it is done in the ERP.
 */
export function undoPlanFor(row: PendingAction, done: DoneChange): { plan: UndoPlan } | { reason: string } {
  const p = row.payload;
  if (typeof p.undoOf === "string" && p.undoOf) return { reason: "This is an undo." };
  const method = String(p.method ?? "");
  if (method !== "PUT" && method !== "PATCH") return { reason: "It was an action or created a record, not a field edit: nothing is deleted through the AI, so change it in the ERP." };
  const beforePath = typeof p.beforePath === "string" ? p.beforePath : "";
  if (!beforePath) return { reason: "The record cannot be read back, so it cannot be checked." };
  const r = done.route;
  if (routeBlocksUndo(r, done.body)) return { reason: "It was a reviewed or several-part change: put it back in the ERP." };
  const keys = Object.keys(done.body);
  if (!keys.length) return { reason: "Nothing to put back." };
  const fields: UndoPlan["fields"] = [];
  for (const key of keys) {
    const before = fieldValue(done.before, key);
    const after = fieldValue(done.after, key);
    if (before === undefined) return { reason: `The value of ${key} before the change is not known.` };
    if (!plain(before) || !plain(done.body[key]) || (after !== undefined && !plain(after))) return { reason: "It changed lines or a list: put it back in the ERP." };
    fields.push({ key, before, after: after === undefined ? done.body[key] : after });
  }
  return { plan: { method, path: String(p.path ?? ""), company: done.company, beforePath, fields } };
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : "");
const text = (r: Obj, k: string): string => (r[k] === null || r[k] === undefined ? "" : String(r[k]));

/** After an AI change ran: one row, with its reverse plan when it can be put back. Never fails the change. */
export async function recordAiChange(db: Db, user: AuthUser, row: PendingAction, done: DoneChange, now = Date.now()): Promise<void> {
  try {
    const u = undoPlanFor(row, done);
    const undoOf = typeof row.payload.undoOf === "string" ? row.payload.undoOf : null;
    const at = new Date(now).toISOString();
    await db
      .prepare(
        `INSERT INTO mcp_ai_changes (id, user_id, user_name, done_at, module, title, tier, company, plan_json, reason, undo_of)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .bind(row.id, user.id, user.name || user.email, at, done.route.module, row.summary.slice(0, 300), done.tier, done.company, "plan" in u ? JSON.stringify(u.plan) : null, "reason" in u ? u.reason : null, undoOf)
      .run();
    if (undoOf) await db.prepare("UPDATE mcp_ai_changes SET undone_at = ?, undone_by = ? WHERE id = ? AND undone_at IS NULL").bind(at, row.id, undoOf).run();
  } catch (e) {
    console.warn("[mcp-undo] record failed:", e instanceof Error ? e.message : String(e));
  }
}

type Raw = { id: string; userId: number; name: string; at: string; module: string; title: string; tier: string; plan: UndoPlan | null; reason: string; undoOf: string; undoCid: string; undoneAt: string };

function rawOf(r: Obj): Raw {
  let plan: UndoPlan | null = null;
  try {
    plan = r.plan_json ? (JSON.parse(String(r.plan_json)) as UndoPlan) : null;
  } catch {
    plan = null;
  }
  return {
    id: text(r, "id"),
    userId: Number(r.user_id),
    name: text(r, "user_name"),
    at: iso(r.done_at),
    module: text(r, "module"),
    title: text(r, "title"),
    tier: text(r, "tier"),
    plan,
    reason: text(r, "reason"),
    undoOf: text(r, "undo_of"),
    undoCid: text(r, "undo_cid"),
    undoneAt: iso(r.undone_at),
  };
}

async function waitingUndos(db: Db, ids: string[], now: number): Promise<Set<string>> {
  const list = ids.filter(Boolean);
  if (!list.length) return new Set();
  const r = await db
    .prepare(`SELECT id FROM mcp_pending_actions WHERE id IN (${list.map(() => "?").join(", ")}) AND used_at IS NULL AND expires_at > ?`)
    .bind(...list, new Date(now).toISOString())
    .all<Obj>();
  return new Set(r.results.map((x) => text(x, "id")));
}

function statusOf(r: Raw, waiting: Set<string>, now: number): { status: UndoStatus; reason: string } {
  if (r.undoOf) return { status: "is_undo", reason: "" };
  if (r.undoneAt) return { status: "undone", reason: "" };
  if (r.undoCid && waiting.has(r.undoCid)) return { status: "undo_waiting", reason: "" };
  if (now - Date.parse(r.at) > UNDO_WINDOW_MS) return { status: "window_passed", reason: "" };
  if (!r.plan) return { status: "cannot", reason: r.reason || "It cannot be put back automatically." };
  return { status: "open", reason: "" };
}

const putBackText = (plan: UndoPlan | null): string => (plan ? plan.fields.map((f) => `${f.key}: ${show(f.before)}`).join(", ").slice(0, 300) : "");

/** Who may undo: the person who made the change, or a super admin (the `*` wildcard: owner, Super Admin, Managing Director). */
export const mayUndoAny = (u: AuthUser): boolean => u.permissions_set.has("*");

/** The AI changes of the last 30 days, newest first: the viewer's own, or everyone's for a super admin asking for all. */
export async function listAiChanges(db: Db, viewer: AuthUser, all: boolean, now = Date.now()): Promise<AiChangeRow[]> {
  const since = new Date(now - LIST_DAYS * 86_400_000).toISOString();
  const everyone = all && mayUndoAny(viewer);
  const res = everyone
    ? await db.prepare("SELECT * FROM mcp_ai_changes WHERE done_at >= ? ORDER BY done_at DESC LIMIT 200").bind(since).all<Obj>()
    : await db.prepare("SELECT * FROM mcp_ai_changes WHERE done_at >= ? AND user_id = ? ORDER BY done_at DESC LIMIT 200").bind(since, viewer.id).all<Obj>();
  const rows = res.results.map(rawOf);
  const waiting = await waitingUndos(db, rows.map((r) => r.undoCid), now);
  return rows.map((r) => {
    const st = statusOf(r, waiting, now);
    return {
      id: r.id,
      at: r.at,
      userId: r.userId,
      name: r.name,
      module: r.module,
      title: r.title,
      tier: r.tier,
      status: st.status,
      reason: st.reason,
      putBack: putBackText(r.plan),
      undoOf: r.undoOf,
      canUndo: st.status === "open" && (r.userId === viewer.id || mayUndoAny(viewer)),
    };
  });
}

export type UndoOutcome = { ok: boolean; status: number; text: string; approvalId?: string };

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function fileUndo(db: Db, userId: number, payload: Obj, summary: string, now: number): Promise<string> {
  const id = `mcpx_${randomToken(18)}`;
  await db
    .prepare(
      `INSERT INTO mcp_pending_actions (id, token_id, user_id, kind, payload_json, summary, created_at, expires_at, outcome)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '${AWAITING_APPROVAL}')`,
    )
    .bind(id, UNDO_TOKEN_ID, userId, ROUTE_ACTION_KIND, JSON.stringify(payload), summary.slice(0, 500), new Date(now).toISOString(), new Date(now + UNDO_WAIT_MS).toISOString())
    .run();
  return id;
}

/**
 * Undo, from the person's own ERP session (the route refuses an AI token): the person who made the change or
 * a super admin, within 7 days. The reverse is gated at the higher of the original's tier and its own tier
 * (switchTierOf of the reverse body), checked against the switches, then the record is read NOW as the person:
 * if any field is no longer what the AI left, it is refused (stale). Otherwise the reverse goes through the
 * same propose checks as any AI change and is filed on this person's approval list. Nothing runs here and
 * nothing is deleted: the reverse is a new change, run only by the person's Approve.
 */
export async function proposeUndo(db: Db, deps: RouteWriteDeps, id: string, now = Date.now()): Promise<UndoOutcome> {
  const found = await db.prepare("SELECT * FROM mcp_ai_changes WHERE id = ?").bind(id).first<Obj>();
  if (!found) return { ok: false, status: 404, text: "Unknown AI change." };
  const r = rawOf(found);
  if (r.userId !== deps.user.id && !mayUndoAny(deps.user)) return { ok: false, status: 404, text: "Unknown AI change." };
  const st = statusOf(r, await waitingUndos(db, [r.undoCid], now), now);
  if (st.status === "is_undo") return { ok: false, status: 409, text: "This is already an undo. Make a new change in the ERP if needed." };
  if (st.status === "undone") return { ok: false, status: 409, text: "Already undone." };
  if (st.status === "undo_waiting") return { ok: false, status: 409, text: "An undo of this change is already waiting on the approval list." };
  if (st.status === "window_passed") return { ok: false, status: 410, text: "The undo window (7 days) has passed. Change it in the ERP." };
  if (!r.plan) return { ok: false, status: 409, text: `Cannot undo automatically: ${st.reason}` };
  const plan = r.plan;
  const hit = matchRoute(plan.method, plan.path);
  if (!hit || routeClosed(hit.route) || hit.route.tier === "never") return { ok: false, status: 409, text: "Cannot undo: this change is no longer open to the AI connector. Change it in the ERP." };
  const body: Obj = Object.fromEntries(plan.fields.map((f) => [f.key, f.before]));
  const call = switchTierOf(hit.route, { body, tier: r.tier });
  const sw = await deps.switches();
  const off = switchRefusal(hit.route, sw.master, sw.modules, call);
  if (off) return { ok: false, status: 403, text: `Cannot undo: ${off}` };
  const cur = await readRecord(deps.read, hit.route, plan.beforePath, body, plan.company);
  if (!cur.ok) return { ok: false, status: cur.status === 404 ? 404 : 409, text: `Cannot undo: the record could not be read as you.` };
  const moved = plan.fields.filter((f) => !sameValue(fieldValue(cur.value, f.key), f.after));
  if (moved.length) {
    const what = moved.map((f) => `${fieldText(f.key)}: the AI left ${show(f.after)}, now ${show(fieldValue(cur.value, f.key))}`).join("; ");
    return { ok: false, status: 409, text: `Cannot undo: the record was changed after the AI's change (${what}). Change it in the ERP.` };
  }
  let filed = "";
  const undoDeps: RouteWriteDeps = {
    ...deps,
    createPending: async (payload, summary) => {
      const head = `Undo of an AI change made ${r.at.slice(0, 10)} by ${r.name}: it puts back what was there before. The original change stays in the history.`;
      const full = `${head}\n${String(payload.summary ?? "")}`;
      filed = await fileUndo(db, deps.user.id, { ...payload, tier: call.tier, gateTier: call.tier, undoOf: r.id, expiresAt: now + UNDO_WAIT_MS, summary: full }, `Undo: ${summary}`, now);
      return filed;
    },
  };
  const out = await proposeRouteChange(undoDeps, { method: plan.method, path: plan.path, body, company: plan.company, beforePath: plan.beforePath, title: `Undo: ${r.title}` });
  if (out.isError || !filed) return { ok: false, status: out.status, text: out.text.replace(/^Not proposed: /, "Cannot undo: ") };
  await db.prepare("UPDATE mcp_ai_changes SET undo_cid = ? WHERE id = ?").bind(filed, r.id).run();
  await deps.audit({
    action: "ai_connector.undo_prepared",
    entityType: hit.route.module,
    entityId: plan.path.slice(0, 200),
    summary: `Undo of an AI change prepared for the approval list: ${r.title}`.slice(0, 500),
    meta: { via: AI_CONNECTOR_VIA, undoOf: r.id, confirmationId: filed, tier: call.tier },
    actorId: deps.user.id,
    actorEmail: deps.user.email,
  });
  return { ok: true, status: 202, text: "Undo prepared. It waits for your Approve on the approval list.", approvalId: filed };
}
