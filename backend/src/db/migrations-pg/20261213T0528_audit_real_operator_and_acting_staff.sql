-- 20261213T0528_audit_real_operator_and_acting_staff.sql
-- REVERSAL:
--   ALTER TABLE public.sessions DROP COLUMN IF EXISTS impersonator_user_id;
--   ALTER TABLE public.sessions DROP COLUMN IF EXISTS acting_staff_name;
--   ALTER TABLE public.audit_events DROP COLUMN IF EXISTS impersonator_id;
--   ALTER TABLE public.audit_events DROP COLUMN IF EXISTS impersonator_email;
--   ALTER TABLE public.audit_events DROP COLUMN IF EXISTS acting_staff_name;
--   ALTER TABLE scm.entity_audit_log DROP COLUMN IF EXISTS impersonator_name;
--   ALTER TABLE scm.entity_audit_log DROP COLUMN IF EXISTS acting_staff_name;
--   ALTER TABLE scm.mfg_so_audit_log DROP COLUMN IF EXISTS impersonator_name;
--   ALTER TABLE scm.mfg_so_audit_log DROP COLUMN IF EXISTS acting_staff_name;
--   Revert the code first: services/auth.ts reads the two session columns on
--   every signed-in request, and services/audit.ts, scm/lib/entity-audit.ts and
--   scm/lib/so-audit.ts write the audit columns.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHAT THIS CHANGES: nine nullable columns, no default, no backfill, no index.
-- Every existing row reads NULL, which means "no login-as, no acting staff".
--
-- WHY (owner 2026-12-13, audit trail): every logged action must say who REALLY
-- did it.
--   sessions.impersonator_user_id  the owner who minted a "log in as" session;
--                                  NULL for an ordinary login.
--   sessions.acting_staff_name     the person really using a shared account
--                                  (HOUZS CENTURY, FINANCE, HR ...). Nothing
--                                  writes it yet: how it is asked for is the
--                                  owner's decision (PR body).
--   audit_events / entity_audit_log / mfg_so_audit_log copy both onto every row
--   written during such a session.
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS impersonator_user_id integer;
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS acting_staff_name text;

ALTER TABLE public.audit_events ADD COLUMN IF NOT EXISTS impersonator_id integer;
ALTER TABLE public.audit_events ADD COLUMN IF NOT EXISTS impersonator_email text;
ALTER TABLE public.audit_events ADD COLUMN IF NOT EXISTS acting_staff_name text;

ALTER TABLE scm.entity_audit_log ADD COLUMN IF NOT EXISTS impersonator_name text;
ALTER TABLE scm.entity_audit_log ADD COLUMN IF NOT EXISTS acting_staff_name text;

DO $$
BEGIN
  IF to_regclass('scm.mfg_so_audit_log') IS NOT NULL THEN
    ALTER TABLE scm.mfg_so_audit_log ADD COLUMN IF NOT EXISTS impersonator_name text;
    ALTER TABLE scm.mfg_so_audit_log ADD COLUMN IF NOT EXISTS acting_staff_name text;
  END IF;
END $$;
