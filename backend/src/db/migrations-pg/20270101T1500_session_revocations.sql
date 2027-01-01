-- 20270101T1500_session_revocations.sql
-- When each member's signed passes were last ended (role change, switched off,
-- password changed), so the sign-in check reads it on the request's own
-- database connection. One new table, no existing row or column changes.
--
-- REVERSAL: deploy the previous Worker first (it does not read this table), then:
--     DROP TABLE IF EXISTS public.session_revocations;
--   GRANTS: none, the Worker reaches it over Hyperdrive as the owner.
-- RE-RUN: no-op.

CREATE TABLE IF NOT EXISTS public.session_revocations (
  user_id       bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  revoked_at_ms bigint NOT NULL
);

ALTER TABLE public.session_revocations ENABLE ROW LEVEL SECURITY;
