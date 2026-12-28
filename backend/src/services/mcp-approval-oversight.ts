import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { neverShownField, scrubShown } from "./audit-modules";
import { bulkRowsFor } from "./mcp-bulk-store";
import { fieldParts } from "./mcp-list-diff";
import { approvalTitle, approvalView, parsed, type ApprovalView } from "./mcp-approvals";
import { hasPermission } from "./permissions";

type Db = Env["DB"];
type Obj = Record<string, unknown>;

const s = (v: unknown): string => (v === undefined || v === null ? "" : v instanceof Date ? v.toISOString() : String(v));

/** Refusal for anyone but a Super Admin (the `*` holder). */
export const SUPER_ADMIN_ONLY = "Only a Super Admin can see or stop other people's AI changes.";
/** How a Super Admin's Stop is marked on the row (followed by their user id). */
export const STOP_NOTE_PREFIX = "Stopped by Super Admin";
/** How far back the Everyone view lists. */
export const EVERYONE_DAYS = 7;

/** The Everyone view and Stop are for the Super Admin (`*`) only. */
export const isSuperAdmin = (u: AuthUser | null | undefined): boolean => !!u && hasPermission(u.permissions_set, "*");

/** One person's high-risk AI change as the Super Admin sees it. Never with an Approve: only Stop while it waits. */
export type EveryoneRow = ApprovalView & {
  ownerId: number;
  ownerName: string;
  decidedBy: string;
  decidedAs: "person" | "stand-in" | "super-admin" | "";
};

/** A view without any never-shown field (bank, IC, passport, secrets), in pairs or lines. */
export function stripNeverShownView(v: ApprovalView): ApprovalView {
  return {
    ...v,
    pairs: v.pairs.filter((p) => !fieldParts(p.field).some(neverShownField)).map((p) => ({ ...p, before: scrubShown(p.before), after: scrubShown(p.after) })),
    lines: v.lines.filter((l) => !neverShownField(l.split(":")[0] ?? "")).map((l) => scrubShown(l)),
  };
}

/** Every person's high-risk AI changes of the last 7 days, newest first, with who decided each. */
export async function everyoneApprovals(db: Db, nameOf: (id: number) => Promise<string>, now: number): Promise<EveryoneRow[]> {
  const since = new Date(now - EVERYONE_DAYS * 86_400_000).toISOString();
  const res = await db
    .prepare(
      `SELECT id, user_id, kind, payload_json, summary, created_at, expires_at, used_at, outcome, outcome_note, retried_as FROM mcp_pending_actions
        WHERE kind = 'route' AND created_at > ? AND outcome IN ('awaiting_approval', 'approved', 'done', 'failed', 'rejected') ORDER BY created_at DESC LIMIT 300`,
    )
    .bind(since)
    .all<Obj>();
  const dec = await db.prepare("SELECT action_id, delegate_id FROM mcp_delegated_decisions WHERE at > ?").bind(since).all<Obj>();
  const standIn = new Map(dec.results.map((r) => [s(r.action_id), Number(r.delegate_id)]));
  const names = new Map<number, string>();
  const name = async (id: number): Promise<string> => {
    if (!names.has(id)) names.set(id, (await nameOf(id)) || `#${id}`);
    return names.get(id) ?? `#${id}`;
  };
  const saved = await bulkRowsFor(db, res.results.filter((r) => r.used_at && /"bulk"\s*:\s*true/.test(s(r.payload_json))).map((r) => s(r.id)));
  const rows: EveryoneRow[] = [];
  for (const r of res.results) {
    const v = approvalView(r, now, saved.get(s(r.id)));
    if (!v) continue;
    const ownerId = Number(r.user_id);
    const note = s(r.outcome_note);
    let decidedBy = "";
    let decidedAs: EveryoneRow["decidedAs"] = "";
    if (v.state !== "waiting" && v.state !== "expired") {
      const by = standIn.get(v.id);
      const stopper = note.startsWith(STOP_NOTE_PREFIX) ? Number(note.slice(STOP_NOTE_PREFIX.length).trim()) : NaN;
      if (by) [decidedBy, decidedAs] = [await name(by), "stand-in"];
      else if (Number.isSafeInteger(stopper)) [decidedBy, decidedAs] = [await name(stopper), "super-admin"];
      else [decidedBy, decidedAs] = [await name(ownerId), "person"];
    }
    const clean = stripNeverShownView(v);
    rows.push({ ...clean, result: decidedAs === "super-admin" ? "Stopped by a Super Admin. Nothing was changed." : clean.result, ownerId, ownerName: await name(ownerId), decidedBy, decidedAs });
  }
  return rows;
}

/** What a Stop needs: the audit row and the owner's in-app notice. */
export type StopDeps = {
  db: Db;
  audit(e: { entityId: string; summary: string; meta: Obj }): Promise<void>;
  notify(ownerId: number, title: string, body: string): Promise<void>;
};

/**
 * A Super Admin stops SOMEONE ELSE's waiting change: it is rejected, nothing runs, the row is kept (no delete), one
 * audit row names both people and the owner gets an in-app notice. A Super Admin never approves another person's
 * change: there is no such path. Their own change is decided in their own list.
 */
export async function stopOthers(deps: StopDeps, me: AuthUser, id: string, now: number): Promise<{ ok: true; ownerId: number } | { ok: false; status: number; error: string }> {
  if (!isSuperAdmin(me)) return { ok: false, status: 403, error: SUPER_ADMIN_ONLY };
  if (!/^mcpx_[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, status: 400, error: "Unknown approval." };
  const iso = new Date(now).toISOString();
  const r = await deps.db
    .prepare(
      `UPDATE mcp_pending_actions SET used_at = ?, outcome = 'rejected', outcome_note = ?
        WHERE id = ? AND user_id <> ? AND kind = 'route' AND used_at IS NULL AND expires_at > ? AND outcome = 'awaiting_approval'
        RETURNING user_id, summary, payload_json`,
    )
    .bind(iso, `${STOP_NOTE_PREFIX} ${me.id}`, id, me.id, iso)
    .first<Obj>();
  if (!r) return { ok: false, status: 404, error: "Nothing to stop: it is no longer waiting, or it is your own (reject it in your own list)." };
  const ownerId = Number(r.user_id);
  const payload = parsed(s(r.payload_json));
  const title = approvalTitle(payload && typeof payload === "object" ? (payload as Obj) : {}, s(r.summary)).slice(0, 200);
  await deps.audit({ entityId: id, summary: `${me.name} (Super Admin) stopped someone else's waiting AI change: ${title}`.slice(0, 500), meta: { confirmationId: id, ownerId, stoppedBy: me.id } });
  try {
    await deps.notify(ownerId, `Your AI change was stopped: ${title}`.slice(0, 160), "A Super Admin stopped it before it ran. Nothing was changed. Ask the AI again if it is still needed.");
  } catch (e) {
    console.warn("[mcp-oversight] notice failed:", e instanceof Error ? e.message : String(e));
  }
  return { ok: true, ownerId };
}
