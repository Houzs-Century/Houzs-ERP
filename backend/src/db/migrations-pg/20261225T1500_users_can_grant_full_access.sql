-- 20261225T1500_users_can_grant_full_access.sql
-- REVERSAL: ALTER TABLE public.users DROP COLUMN IF EXISTS can_grant_full_access;
--   Revert the code first: routes/lib/full-access-granter.ts reads it.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- One new column on users, 0 for everybody, then 1 for one active account
-- (id 5, named by the owner 2026-12-25). That person ticks the next one on the
-- member page. The add and the tick run only when the column is new, so a
-- re-run never re-ticks someone who was unticked since.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'can_grant_full_access'
  ) THEN
    ALTER TABLE public.users ADD COLUMN can_grant_full_access integer NOT NULL DEFAULT 0;
    UPDATE public.users SET can_grant_full_access = 1 WHERE id = 5 AND status = 'active';
  END IF;
END $$;
