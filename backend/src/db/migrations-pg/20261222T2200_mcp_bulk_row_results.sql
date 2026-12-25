-- WHY. The AI Connector's bulk change (Hookka #1827, #1831, #1782, brought
-- to Houzs 2026-12-22) runs in parts of about 18 seconds, so a change of
-- hundreds of rows is never cut off by the request limit.
--
--   mcp_bulk_row_results  one row per record of an approved bulk change.
--                   id = the change's id (mcp_pending_actions.id). It is
--                   written BEFORE the record is changed (started_at) and
--                   completed right after (done_at, ok, status, result), so a
--                   record is never changed twice and a run that stopped can go
--                   on from where it was.
--   mcp_pending_actions.weight      what the change counts as against the
--                   person's daily limit: 1, or one per 10 rows of a bulk.
--   mcp_pending_actions.retried_as  the new change a Retry made out of an
--                   expired or failed one (each can be sent again once).
--
-- Row level security is on with no policy (as for mcp_ai_changes): the anon and
-- authenticated roles read and write nothing; the backend's own role and
-- service_role are not affected.
--
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   Revert the code first (services/mcp-bulk-store.ts, mcp-store.ts and mcp-retry.ts read and write these).
--   DROP TABLE IF EXISTS public.mcp_bulk_row_results;
--   ALTER TABLE public.mcp_pending_actions DROP COLUMN IF EXISTS weight, DROP COLUMN IF EXISTS retried_as;
--   GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS public.mcp_bulk_row_results (
  id         text        NOT NULL,
  row_no     integer     NOT NULL,
  user_id    bigint      NOT NULL,
  record     text        NOT NULL,
  total      integer     NOT NULL,
  started_at timestamptz NOT NULL,
  done_at    timestamptz,
  ok         boolean,
  status     integer,
  result     text,
  PRIMARY KEY (id, row_no)
);

ALTER TABLE public.mcp_bulk_row_results ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.mcp_pending_actions ADD COLUMN IF NOT EXISTS weight integer NOT NULL DEFAULT 1;
ALTER TABLE public.mcp_pending_actions ADD COLUMN IF NOT EXISTS retried_as text;
