-- 20261226T0600_scm_history_actor_user_id.sql
-- REVERSAL:
--   ALTER TABLE scm.entity_audit_log DROP COLUMN IF EXISTS actor_user_id;
--   ALTER TABLE scm.mfg_so_audit_log DROP COLUMN IF EXISTS actor_user_id;
--   Revert the code first: scm/lib/entity-audit.ts and scm/lib/so-audit.ts write it.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHAT THIS CHANGES: one nullable column on each table, no default, no backfill.
-- Existing rows read NULL, which means "written before the login id was kept".
--
-- WHY (owner 2026-12-26): each person lists only their own changes. The login id
-- says whose a row is; a display name does not.
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

ALTER TABLE scm.entity_audit_log ADD COLUMN IF NOT EXISTS actor_user_id bigint;

DO $$
BEGIN
  IF to_regclass('scm.mfg_so_audit_log') IS NOT NULL THEN
    ALTER TABLE scm.mfg_so_audit_log ADD COLUMN IF NOT EXISTS actor_user_id bigint;
  END IF;
END $$;
