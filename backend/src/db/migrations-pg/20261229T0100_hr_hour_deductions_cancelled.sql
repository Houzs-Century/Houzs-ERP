-- 20261229T0100_hr_hour_deductions_cancelled.sql
-- A short-hour dock HR cancels stays cancelled (owner 2026-12-29: 改，先开 PR). Cancelling
-- deleted the row and left no mark, so Settle month, or saving that day's punch again,
-- docked the same hours a second time. The row is now kept and marked:
--
--   cancelled_at  NULL = docked. Set = HR cancelled it: payroll leaves it out and nothing
--                 automatic changes it; only HR's Put back clears it.
--   cancelled_by  users.id of who cancelled it.
--
-- No row is written: every dock on file stays docked. Two nullable columns without a
-- default, so the table is not rewritten. The Worker already live does not read them.
--
-- REVERSAL: the previous Worker does not know the mark and would dock a cancelled row
--   again, so remove those rows first, then deploy it, then drop the columns:
--     DELETE FROM public.hr_hour_deductions WHERE cancelled_at IS NOT NULL;
--     ALTER TABLE public.hr_hour_deductions DROP COLUMN IF EXISTS cancelled_by,
--       DROP COLUMN IF EXISTS cancelled_at;
--   GRANTS: none, the columns ride the table's existing privileges.
-- RE-RUN: no-op.

ALTER TABLE public.hr_hour_deductions
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by integer;

COMMENT ON COLUMN public.hr_hour_deductions.cancelled_at IS
  'When HR cancelled this dock. NULL = docked. A cancelled dock is not paid from and is never re-docked automatically.';
