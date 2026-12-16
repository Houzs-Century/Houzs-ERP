-- WHY. Owner 2026-12-17 (AI Connector item 4, Undo; the pattern is Hookka's
-- mcp_ai_changes): every AI change that ran (confirm_action, or the person's
-- Approve on the ERP approval list) gets one row here: who, when, what, and,
-- when it can be put back, the reverse plan. That plan is the same route and,
-- for each field sent, its value BEFORE the change and the value read back
-- AFTER it. Undo is a REVERSAL only, never a delete:
--   - it is offered within 7 days, to the person who made the change or a
--     super admin;
--   - it is a new change that waits for that person's own Approve;
--   - the original change and its audit row stay.
--
--   mcp_ai_changes  id = the change's confirmation id (mcp_pending_actions.id).
--                   plan_json holds only the changed fields' before / after
--                   values, which the audit row already holds.
--                   undo_of: this row is itself an undo of that change.
--                   undo_cid: the waiting undo's confirmation id.
--                   undone_at / undone_by: when an undo of it ran, and its id.
--
-- Row level security is on with no policy (as for mcp_feedback): the anon and
-- authenticated roles read and write nothing; the backend's own role and
-- service_role are not affected.
--
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS public.mcp_ai_changes;
--   Revert the code first (services/mcp-undo.ts writes it after every AI change). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS public.mcp_ai_changes (
  id         text        PRIMARY KEY,
  user_id    bigint      NOT NULL,
  user_name  text        NOT NULL,
  done_at    timestamptz NOT NULL,
  module     text        NOT NULL,
  title      text        NOT NULL,
  tier       text        NOT NULL,
  company    text,
  plan_json  text,
  reason     text,
  undo_of    text,
  undo_cid   text,
  undone_at  timestamptz,
  undone_by  text
);
CREATE INDEX IF NOT EXISTS mcp_ai_changes_user_done_idx ON public.mcp_ai_changes (user_id, done_at);
CREATE INDEX IF NOT EXISTS mcp_ai_changes_done_idx ON public.mcp_ai_changes (done_at);

ALTER TABLE public.mcp_ai_changes ENABLE ROW LEVEL SECURITY;
