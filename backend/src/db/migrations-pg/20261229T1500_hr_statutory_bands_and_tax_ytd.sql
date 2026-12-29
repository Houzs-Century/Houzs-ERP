-- 20261229T1500_hr_statutory_bands_and_tax_ytd.sql
-- The payslip works out EPF, SOCSO, SKBBK, EIS and PCB the way the outside payroll system
-- does (owner 2026-12-29).
--
--   hr_payslips.skbbk_employee_sen  the employee's SKBBK (Lindung 24 Jam) deduction, in sen.
--   hr_employees.tax_ytd_*          the year so far as paid outside the ERP, entered by HR:
--                                   totals from 1 January to the end of tax_ytd_through
--                                   (YYYY-MM). PCB settles against them.
--
-- No row is written. skbbk_employee_sen has a constant default, so the table is not
-- rewritten: slips already on file read 0, which is what they deducted.
--
-- REVERSAL: deploy the previous Worker first (it does not read these columns), then:
--     ALTER TABLE public.hr_payslips DROP COLUMN IF EXISTS skbbk_employee_sen;
--     ALTER TABLE public.hr_employees DROP COLUMN IF EXISTS tax_ytd_through,
--       DROP COLUMN IF EXISTS tax_ytd_wages_sen, DROP COLUMN IF EXISTS tax_ytd_epf_sen,
--       DROP COLUMN IF EXISTS tax_ytd_pcb_sen, DROP COLUMN IF EXISTS tax_ytd_relief_sen;
--   The entered year-to-date figures are lost; HR types them again from the outside payroll.
--   GRANTS: none, the columns ride the tables' existing privileges.
-- RE-RUN: no-op.

ALTER TABLE public.hr_payslips
  ADD COLUMN IF NOT EXISTS skbbk_employee_sen bigint NOT NULL DEFAULT 0;

ALTER TABLE public.hr_employees
  ADD COLUMN IF NOT EXISTS tax_ytd_through text,
  ADD COLUMN IF NOT EXISTS tax_ytd_wages_sen bigint,
  ADD COLUMN IF NOT EXISTS tax_ytd_epf_sen bigint,
  ADD COLUMN IF NOT EXISTS tax_ytd_pcb_sen bigint,
  ADD COLUMN IF NOT EXISTS tax_ytd_relief_sen bigint;

COMMENT ON COLUMN public.hr_payslips.skbbk_employee_sen IS
  'SKBBK (Lindung 24 Jam) deducted from the employee, in sen. There is no employer share.';
COMMENT ON COLUMN public.hr_employees.tax_ytd_through IS
  'Last month (YYYY-MM) the tax_ytd_* totals cover, counted from 1 January. NULL = none entered.';
