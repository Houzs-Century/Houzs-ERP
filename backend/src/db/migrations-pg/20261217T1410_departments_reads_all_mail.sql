-- 20261217T1410_departments_reads_all_mail.sql
-- REVERSAL: ALTER TABLE public.departments DROP COLUMN IF EXISTS reads_all_mail;
--   Revert the code first: lib/mail-access.ts isInManagement reads it. The rule
--   it replaced (a department NAMED "management" reads every mailbox) is in git
--   history. GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHAT THIS CHANGES: one new column on departments, 0 for every department, then
-- 1 for the department(s) whose name is "Management" today, so the same people
-- keep reading every mailbox on deploy. The add and the backfill run only when the
-- column is new, so a re-run never re-ticks a department.
--
-- WHY (security audit ERP-10, 2026-12-15): Mail Center gave company-wide mail to
-- anyone whose department was NAMED Management, and users.manage can rename any
-- department. A rename now grants nothing; only this flag does, and no API sets it.
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'departments' AND column_name = 'reads_all_mail'
  ) THEN
    ALTER TABLE public.departments ADD COLUMN reads_all_mail integer NOT NULL DEFAULT 0;

    UPDATE public.departments
       SET reads_all_mail = 1
     WHERE lower(btrim(name)) = 'management';
  END IF;
END $$;
