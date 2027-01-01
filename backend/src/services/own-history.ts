import { classifyAuditAuthor } from "../scm/shared/audit-author";
import { hasPermission } from "./permissions";

/** SQL: a change that touches who may sign in, what they may do, or money. */
export const SENSITIVE_ACTIONS =
  "(action LIKE 'user.disable%' OR action LIKE 'user.delete%' OR action LIKE 'user.reset_password%' OR action LIKE 'role.%' OR action LIKE 'user.totp%' OR action = 'finance.update')";

/** Only a Super Admin lists everybody's changes; anyone else lists the changes they made themselves. */
export function seesAllHistory(user: { permissions?: readonly string[] | null; permissions_set?: ReadonlySet<string> | null } | null | undefined): boolean {
  const granted = user?.permissions_set ?? user?.permissions;
  return !!granted && hasPermission(granted as Set<string>, "*");
}

/** audit_events rows this person made themselves (a "log in as" row belongs to the person behind it). Bind the user id. */
export const ownEventSql = (alias: "" | "a."): string => `${alias}actor_id = ? AND ${alias}impersonator_id IS NULL`;

/** How this person's rows are recognised in the two SCM trails: the login id on the row. Rows from before it was kept: their staff id, else their name when nobody else carries it. */
export type TrailOwner = { userId: number; staffId: string | null; name: string | null };

type Db = { prepare(sql: string): { bind(...args: unknown[]): { all<T = unknown>(): Promise<{ results: T[] }> } } };

const LOGIN_AS = "[login-as by ";
const lower = (v: unknown): string => String(v ?? "").trim().toLowerCase();
const likeText = (v: string): string => v.replace(/[\\%_]/g, "\\$&");

export async function trailOwnerOf(db: Db, user: { id: number; name?: string | null; email?: string | null }): Promise<TrailOwner> {
  const name = lower(user.name || user.email);
  let staffId: string | null = null;
  let unique = false;
  try {
    const r = await db.prepare("SELECT id FROM scm.staff WHERE user_id = ?").bind(user.id).all<{ id: string }>();
    staffId = r.results[0]?.id ?? null;
  } catch (e) {
    console.error("[own-history] staff lookup failed", e instanceof Error ? e.message : e);
  }
  if (name && classifyAuditAuthor({ actor_name_snapshot: name }) === "person") {
    try {
      const r = await db.prepare("SELECT id FROM users WHERE lower(trim(COALESCE(NULLIF(name, ''), email))) = ?").bind(name).all<{ id: number }>();
      unique = r.results.every((x) => Number(x.id) === Number(user.id));
    } catch (e) {
      console.error("[own-history] name lookup failed", e instanceof Error ? e.message : e);
    }
  }
  return { userId: user.id, staffId, name: unique ? name : null };
}

/** The rule for one SCM trail row. */
export function isOwnTrailRow(owner: TrailOwner, row: { actor_user_id?: unknown; actor_id?: unknown; actor_name_snapshot?: unknown }): boolean {
  if (row.actor_user_id != null) return Number(row.actor_user_id) === owner.userId;
  const n = lower(row.actor_name_snapshot);
  if (n.includes(LOGIN_AS)) return false;
  if (owner.staffId && row.actor_id === owner.staffId) return true;
  return !!owner.name && (n === owner.name || n.startsWith(`${owner.name} [acting: `));
}

/** The same rule as a SQL condition on scm.entity_audit_log / scm.mfg_so_audit_log, so a row cap never cuts a person's own rows. */
export function ownTrailSql(owner: TrailOwner): { sql: string; binds: unknown[] } {
  const any: string[] = [];
  const binds: unknown[] = [];
  if (owner.staffId) {
    any.push("actor_id = ?");
    binds.push(owner.staffId);
  }
  if (owner.name) {
    any.push("lower(trim(actor_name_snapshot)) = ?", "lower(trim(actor_name_snapshot)) LIKE ? ESCAPE '\\'");
    binds.push(owner.name, `${likeText(owner.name)} [acting: %`);
  }
  if (!any.length) return { sql: " AND actor_user_id = ?", binds: [owner.userId] };
  return {
    sql: ` AND (actor_user_id = ? OR (actor_user_id IS NULL AND (${any.join(" OR ")}) AND lower(COALESCE(actor_name_snapshot, '')) NOT LIKE ?))`,
    binds: [owner.userId, ...binds, `%${LOGIN_AS}%`],
  };
}

/** The same rule as a PostgREST `or=` filter (narrows the read; isOwnTrailRow then decides). */
export function ownTrailOr(owner: TrailOwner): string {
  const quoted = (v: string) => `"${v.replace(/[\\"]/g, "\\$&")}"`;
  const any = [`actor_user_id.eq.${owner.userId}`];
  if (owner.staffId) any.push(`actor_id.eq.${owner.staffId}`);
  if (owner.name) any.push(`actor_name_snapshot.ilike.${quoted(likeText(owner.name))}`, `actor_name_snapshot.ilike.${quoted(`${likeText(owner.name)} [acting: %`)}`);
  return any.join(",");
}
