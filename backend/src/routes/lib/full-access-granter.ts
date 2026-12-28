import type { Context } from "hono";
import type { Env } from "../../types";
import { hasPermission } from "../../services/permissions";

export const NOT_A_GRANTER = {
  error: "Only a person ticked \"May give full access\" on their member page can do this.",
  code: "full_access_granter_only",
} as const;

/** The member page's "May give full access" tick (owner 2026-12-25), read fresh so an untick counts at once. */
export async function isFullAccessGranter(env: Env, userId: number): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT can_grant_full_access FROM users WHERE id = ? AND status = 'active'`)
    .bind(userId)
    .first<{ can_grant_full_access: number }>();
  return Number(row?.can_grant_full_access) === 1;
}

/**
 * May this caller give someone full access (`*`)? They hold it, they are ticked, and they are acting as
 * themselves, not through "log in as".
 */
export async function mayGiveFullAccess(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const me = c.get("user");
  if (!hasPermission(me.permissions_set, "*")) return false;
  if (me.impersonator) return false;
  return isFullAccessGranter(c.env, me.id);
}
