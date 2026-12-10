-- 20261210T1600_region_share_tokens.sql
--
-- WHAT THIS CHANGES, and why it is safe to run against production:
--   Creates `region_share_tokens` — the unguessable token behind a REGION's
--   public, no-login calendar share link (owner 2026-12-10: the Sabah/Sarawak
--   transporter needs every confirmed event in those two states, whoever the
--   contractor is; the per-contractor link only shows that contractor's own).
--   Same shape as `brand_share_tokens` (20260908T1500): one live token per
--   region KEY (the keys and their states live in code,
--   services/regionShare.ts), `revoked_at` as the kill switch for a leaked
--   link. Additive + idempotent (CREATE TABLE IF NOT EXISTS); no existing row
--   is touched.
--
-- REVERSAL: DROP TABLE IF EXISTS region_share_tokens;
-- Verified against: the DDL is the brand_share_tokens shape already applied to prod (20260908T1500), column names swapped; not yet executed against prod — deploy.yml applies it on merge.

CREATE TABLE IF NOT EXISTS region_share_tokens (
  token       text PRIMARY KEY,
  region      text NOT NULL,
  revoked_at  text,
  created_by  bigint,
  created_at  text DEFAULT to_char(timezone('UTC'::text, now()), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'::text)
);

CREATE INDEX IF NOT EXISTS idx_region_share_tokens_region
  ON region_share_tokens(region);
