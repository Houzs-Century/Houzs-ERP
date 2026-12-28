import type { Env } from "../types";
import { generateToken } from "./auth";
import { shareLinkInDate } from "./shareLinkLife";

/**
 * The current live token for a contractor, or null. Used by the admin panel so
 * the existing link shows without minting a new one — and so a revoked link
 * stops displaying where it would be copied from.
 */
export async function getActiveShareToken(env: Env, contractor: string): Promise<string | null> {
  const name = contractor.trim();
  if (!name) return null;
  const row = await env.DB.prepare(
    `SELECT token, created_at FROM contractor_share_tokens
      WHERE contractor = ? AND revoked_at IS NULL
      ORDER BY created_at DESC LIMIT 1`
  )
    .bind(name)
    .first<{ token: string; created_at: string | null }>();
  return row && shareLinkInDate(row.created_at, Date.now()) ? row.token : null;
}

/**
 * Get-or-create: reuse the contractor's live token if one exists, otherwise mint
 * a fresh 192-bit one. Idempotent, so repeated "copy link" clicks don't litter
 * the table with dead tokens.
 */
export async function issueShareToken(
  env: Env,
  contractor: string,
  userId: number | null
): Promise<string> {
  const name = contractor.trim();
  const existing = await getActiveShareToken(env, name);
  if (existing) return existing;
  const token = generateToken(24);
  await env.DB.prepare(
    `INSERT INTO contractor_share_tokens (token, contractor, created_by)
     VALUES (?, ?, ?)`
  )
    .bind(token, name, userId)
    .run();
  return token;
}

/**
 * Kill every live link for a contractor. "Regenerate" = revoke then issue, so a
 * leaked link dies the moment the office presses it. Returns void: a revoked
 * count would only invite the wrong "revoked 0 = 404" branch (revoking a
 * never-shared contractor is a legitimate no-op).
 */
export async function revokeShareTokens(env: Env, contractor: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE contractor_share_tokens SET revoked_at = datetime('now')
      WHERE contractor = ? AND revoked_at IS NULL`
  )
    .bind(contractor.trim())
    .run();
}

/**
 * Resolve a token to the contractor NAME it grants a read of, or null when the
 * token is empty, unknown, or revoked. Revoked is folded into the null answer on
 * purpose — a leaked link must not learn that it once worked. The empty-token
 * guard matters because this is the gate for an unauthenticated surface.
 */
export async function resolveShareToken(env: Env, token: string): Promise<string | null> {
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT contractor, revoked_at, created_at FROM contractor_share_tokens WHERE token = ?`
  )
    .bind(token)
    .first<{ contractor: string; revoked_at: string | null; created_at: string | null }>();
  if (!row) return null;
  if (row.revoked_at || !shareLinkInDate(row.created_at, Date.now())) return null;
  return row.contractor;
}
