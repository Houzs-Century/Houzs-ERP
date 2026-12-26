import type { Env } from "../types";
import { generateToken } from "./auth";
import { shareLinkInDate } from "./shareLinkLife";

/** A region a calendar link can be issued for: every confirmed event held in
 *  `states`, whoever the contractor or brand is. `states` are lower-case and
 *  matched case-insensitively against `projects.state`. */
export type ShareRegion = { key: string; label: string; states: string[] };

/** The regions the office can share. A new transporter region is one row here;
 *  the token table stores only the key, so the states a live link covers are
 *  always the ones written in this file. */
export const SHARE_REGIONS: ShareRegion[] = [
  { key: "sabah-sarawak", label: "Sabah & Sarawak", states: ["sabah", "sarawak"] },
];

export function shareRegion(key: string): ShareRegion | null {
  return SHARE_REGIONS.find((r) => r.key === key) ?? null;
}

export async function getActiveRegionShareToken(env: Env, region: string): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT token, created_at FROM region_share_tokens
      WHERE region = ? AND revoked_at IS NULL
      ORDER BY created_at DESC LIMIT 1`
  )
    .bind(region)
    .first<{ token: string; created_at: string | null }>();
  return row && shareLinkInDate(row.created_at, Date.now()) ? row.token : null;
}

/** Get-or-create: repeated "copy link" clicks reuse the live token. */
export async function issueRegionShareToken(env: Env, region: string, userId: number | null): Promise<string> {
  const existing = await getActiveRegionShareToken(env, region);
  if (existing) return existing;
  const token = generateToken(24);
  await env.DB.prepare(
    `INSERT INTO region_share_tokens (token, region, created_by)
     VALUES (?, ?, ?)`
  )
    .bind(token, region, userId)
    .run();
  return token;
}

/** Kill every live link for a region. "Regenerate" = revoke, then copy again. */
export async function revokeRegionShareTokens(env: Env, region: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE region_share_tokens SET revoked_at = datetime('now')
      WHERE region = ? AND revoked_at IS NULL`
  )
    .bind(region)
    .run();
}

/**
 * Resolve a token to the region it grants a read of, or null when empty,
 * unknown, revoked, or naming a region that no longer exists in SHARE_REGIONS.
 * Revoked folds into null on purpose — a leaked link must not learn that it
 * once worked.
 */
export async function resolveRegionShareToken(env: Env, token: string): Promise<ShareRegion | null> {
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT region, revoked_at, created_at FROM region_share_tokens WHERE token = ?`
  )
    .bind(token)
    .first<{ region: string; revoked_at: string | null; created_at: string | null }>();
  if (!row) return null;
  if (row.revoked_at || !shareLinkInDate(row.created_at, Date.now())) return null;
  return shareRegion(row.region);
}
