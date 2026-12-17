-- 20261217T1300_mcp_approval_delegations.sql
-- AI Connector "Away? Let someone approve for you" (W3, owner 2026-12-17, as in Hookka).
-- A person hands their waiting high-risk AI changes to ONE colleague until the end
-- of a day at most 30 days ahead. The stand-in runs each change in their own name
-- and permissions; payroll, pay and payment vouchers are never handed over
-- (backend/src/services/mcp-delegation.ts). Rows are never deleted: a Stop sets
-- stopped_at / stopped_by.
--
--   mcp_approval_delegations  one hand-over: owner, stand-in, last moment, note.
--   mcp_delegated_decisions   one Approve / Reject a stand-in made for the owner.
--
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS public.mcp_delegated_decisions;
--   DROP TABLE IF EXISTS public.mcp_approval_delegations;
--   Revert the code first (routes/mcpAdmin-approvals.ts reads the tables). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS public.mcp_approval_delegations (
  id          text        PRIMARY KEY,
  owner_id    bigint      NOT NULL,
  delegate_id bigint      NOT NULL,
  note        text,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  stopped_at  timestamptz,
  stopped_by  bigint,
  CONSTRAINT mcp_approval_delegations_not_self CHECK (owner_id <> delegate_id)
);
CREATE INDEX IF NOT EXISTS mcp_approval_delegations_owner_idx ON public.mcp_approval_delegations (owner_id, stopped_at);
CREATE INDEX IF NOT EXISTS mcp_approval_delegations_delegate_idx ON public.mcp_approval_delegations (delegate_id, stopped_at);

CREATE TABLE IF NOT EXISTS public.mcp_delegated_decisions (
  id            text        PRIMARY KEY,
  delegation_id text        NOT NULL,
  action_id     text        NOT NULL,
  owner_id      bigint      NOT NULL,
  delegate_id   bigint      NOT NULL,
  decision      text        NOT NULL CHECK (decision IN ('approve', 'reject')),
  ok            boolean     NOT NULL,
  status        integer,
  title         text,
  note          text,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_delegated_decisions_owner_idx ON public.mcp_delegated_decisions (owner_id, at);
