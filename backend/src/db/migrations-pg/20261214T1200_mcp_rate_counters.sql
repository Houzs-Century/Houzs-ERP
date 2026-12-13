-- 20261214T1200_mcp_rate_counters.sql
--
-- WHY. Owner security review 2026-12-14 (item 7): the AI connector counted calls
-- from its own log, written later via waitUntil, so parallel calls slipped past
-- 60 a minute, a failed count let the call through, and all_pages / export_excel
-- counted as one call while making up to ~40 inner reads. One row per subject
-- (a person "u:<id>", or "oauth-register:<addr>" / "oauth-authorize:<addr>") and
-- bucket (a minute or a day), bumped atomically with
-- INSERT ... ON CONFLICT DO UPDATE ... RETURNING (services/mcp-ratelimit.ts).
--
-- Additive, idempotent, no data. Rows expire on their own (expires_at) and are
-- deleted by the counter itself. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS public.mcp_rate_counters;
--   Revert the code first (services/mcp-ratelimit.ts reads it on every call). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS public.mcp_rate_counters (
  subject    text        NOT NULL,
  bucket     text        NOT NULL,
  n          integer     NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (subject, bucket)
);
CREATE INDEX IF NOT EXISTS mcp_rate_counters_expires_idx ON public.mcp_rate_counters (expires_at);
