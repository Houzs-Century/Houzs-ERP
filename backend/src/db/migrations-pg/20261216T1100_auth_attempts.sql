-- 20261216T1100_auth_attempts.sql
-- REVERSAL:
--   DROP TABLE IF EXISTS public.auth_attempts;
--   Revert the code first: routes/auth.ts reserves a row here before every
--   password and 2FA check and refuses the sign-in (503) when it cannot.
--   GRANTS: none to restore (the table is new).
--
-- WHAT THIS CHANGES: one new table, no existing table or row is touched.
--
-- WHY (security audit ERP-07 / ERP-08, 2026-12-15). The login limiter lived in
-- KV, keyed on email + client address, read then written. Behind the Pages
-- proxy every visitor shares one address, and a parallel burst or rotating
-- addresses passed it; a correct password also cleared it and minted a fresh
-- 2FA challenge, so 2FA guesses were unlimited per account. This table holds
-- one counter per target (login-email:<email>, totp-user:<id>), counted and
-- compared in one upsert (services/authAttempts.ts), independent of address.
-- window_start is epoch seconds so the same SQL runs on the D1 test mirror.
--
-- Houzs conventions: additive, IF NOT EXISTS, re-runnable; no inner BEGIN/COMMIT.
-- Timestamp is the next free one at write time; RE-PICK IT AT MERGE.
SET search_path = public;

CREATE TABLE IF NOT EXISTS public.auth_attempts (
  key          text    PRIMARY KEY,
  count        integer NOT NULL,
  window_start bigint  NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_attempts_window_start_idx ON public.auth_attempts (window_start);
ALTER TABLE public.auth_attempts ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_attempts TO service_role;
  END IF;
END
$grant$;
