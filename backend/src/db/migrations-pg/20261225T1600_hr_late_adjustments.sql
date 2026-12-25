-- 20261225T1600_hr_late_adjustments.sql
-- Owner 2026-12-25: before a month's payroll is finalised HR may reduce or
-- cancel the lateness of a day, with a reason. One row per employee per day;
-- late_min is the most lateness the day counts (0 = cancelled). The punch itself
-- is never changed. Attendance allowance and the short-hour dock both read it.
--
-- Same day, same owner: exactly 10 minutes late is late. lateGraceMin is the last
-- minute that is still on time, so a company on 10 moves to 9, from 2026-12-23,
-- the first day of the January 2027 pay cycle. Earlier days keep their rules.
--
-- REVERSAL: DELETE FROM public.hr_pay_rule_versions
--    WHERE effective_from = DATE '2026-12-23' AND note = 'Late from 10 minutes (owner 2026-12-25)';
--   DROP TABLE IF EXISTS public.hr_late_adjustments;
--   (Roll the code back first: the shift resolver reads this table. Lateness
--   then comes from the punch alone, as before.)

CREATE TABLE IF NOT EXISTS public.hr_late_adjustments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL,
  employee_id bigint NOT NULL,
  work_date date NOT NULL,
  late_min integer NOT NULL CHECK (late_min >= 0),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by integer
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_late_adjustments_day ON public.hr_late_adjustments (company_id, employee_id, work_date);
ALTER TABLE public.hr_late_adjustments ENABLE ROW LEVEL SECURITY;

INSERT INTO public.hr_pay_rule_versions (company_id, effective_from, rules, note)
SELECT v.company_id, DATE '2026-12-23', v.rules || jsonb_build_object('lateGraceMin', 9), 'Late from 10 minutes (owner 2026-12-25)'
  FROM (
    SELECT DISTINCT ON (company_id) company_id, rules
      FROM public.hr_pay_rule_versions
     WHERE effective_from <= DATE '2026-12-23'
     ORDER BY company_id, effective_from DESC
  ) v
 WHERE (v.rules ->> 'lateGraceMin') = '10'
   AND NOT EXISTS (
     SELECT 1 FROM public.hr_pay_rule_versions x
      WHERE x.company_id = v.company_id AND x.effective_from = DATE '2026-12-23'
   );
