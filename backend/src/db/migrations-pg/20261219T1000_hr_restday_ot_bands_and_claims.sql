-- 20261219T1000_hr_restday_ot_bands_and_claims.sql
-- Owner 2026-12-19, effective 2026-11-23: every overtime hour needs a
-- supervisor's confirm, Sunday and public holiday included, and those days pay
-- in bands of the hour rate:
--   Sunday          first 4h x1.0, 4 to 8h x1.5, past 8h x2.0
--   public holiday  first 8h x2.0, past 8h x3.0
-- Drivers earn no Sunday / holiday overtime (Trip Pay only).
--
-- 1. A pay-rule version from 2026-11-23 for every company that already has
--    versions: its rules in force that day plus the bands and the confirm flag.
--    A version saved before the bands existed keeps the old flat x2 / x3 with
--    no confirm (normalizePayRules), so days before 2026-11-23 are not re-priced.
--    A company with no versions takes the built-in defaults, which are the new rules.
-- 2. One PENDING AUTO overtime claim for each Sunday / holiday since 2026-11-23
--    already punched in and out (not a driver, no claim yet that day), so those
--    hours, which paid without a confirm until now, wait for the supervisor.
--    New days get their claim from the punch sync in code.
--
-- REVERSAL:
--   DELETE FROM public.hr_ot_claims
--    WHERE source = 'AUTO' AND status = 'PENDING'
--      AND (note LIKE 'Auto from punch (Sunday %' OR note LIKE 'Auto from punch (public holiday %');
--   DELETE FROM public.hr_pay_rule_versions
--    WHERE effective_from = DATE '2026-11-23'
--      AND note = 'Sunday / holiday OT bands and supervisor confirm (owner 2026-12-19)';
--   (Roll the code back together: the punch sync keeps writing Sunday / holiday
--   claims while a version with restDayOtNeedsApproval is in force.)

INSERT INTO public.hr_pay_rule_versions (company_id, effective_from, rules, note)
SELECT v.company_id,
       DATE '2026-11-23',
       v.rules || jsonb_build_object(
         'sundayOtTier1Hours', 4, 'sundayOtTier1Multiplier', 1,
         'sundayOtTier2Hours', 8, 'sundayOtTier2Multiplier', 1.5,
         'sundayOtMultiplier', 2,
         'holidayOtTier1Hours', 8, 'holidayOtTier1Multiplier', 2,
         'holidayOtMultiplier', 3,
         'restDayOtNeedsApproval', true),
       'Sunday / holiday OT bands and supervisor confirm (owner 2026-12-19)'
  FROM (
    SELECT DISTINCT ON (company_id) company_id, rules
      FROM public.hr_pay_rule_versions
     WHERE effective_from <= DATE '2026-11-23'
     ORDER BY company_id, effective_from DESC
  ) v
 WHERE NOT EXISTS (
   SELECT 1 FROM public.hr_pay_rule_versions x
    WHERE x.company_id = v.company_id AND x.effective_from = DATE '2026-11-23'
 );

INSERT INTO public.hr_ot_claims (company_id, employee_id, work_date, start_min, end_min, note, status, source, created_by)
SELECT w.company_id,
       w.employee_id,
       w.work_date,
       s.start_min,
       s.start_min + round(w.hours::numeric * 60)::int,
       'Auto from punch ('
         || CASE WHEN extract(dow FROM w.work_date::date) = 0 THEN 'Sunday' ELSE 'public holiday' END
         || ' ' || trim(trailing '.' FROM trim(trailing '0' FROM round(w.hours::numeric, 2)::text)) || 'h)',
       'PENDING',
       'AUTO',
       NULL
  FROM public.hr_working_hours w
  JOIN public.hr_employees e ON e.id = w.employee_id AND e.company_id = w.company_id
  JOIN public.hr_attendance a ON a.id = w.attendance_id AND a.company_id = w.company_id
 CROSS JOIN LATERAL (
   SELECT floor(extract(epoch FROM (a.clock_in_at - (w.work_date::date::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur'))) / 60)::int AS start_min
 ) s
 WHERE w.source = 'AUTO'
   AND w.notes = 'Auto from punch'
   AND w.work_date::date >= DATE '2026-11-23'
   AND w.hours::numeric > 0
   AND a.clock_in_at IS NOT NULL
   AND a.clock_out_at IS NOT NULL
   AND (e.position IS NULL OR e.position !~* 'driver')
   AND (
     extract(dow FROM w.work_date::date) = 0
     OR EXISTS (SELECT 1 FROM public.hr_public_holidays h WHERE h.company_id = w.company_id AND h.holiday_date = w.work_date)
   )
   AND (
     NOT EXISTS (SELECT 1 FROM public.hr_pay_rule_versions pv WHERE pv.company_id = w.company_id)
     OR EXISTS (
       SELECT 1 FROM public.hr_pay_rule_versions pv
        WHERE pv.company_id = w.company_id AND pv.effective_from = DATE '2026-11-23'
          AND (pv.rules ->> 'restDayOtNeedsApproval') = 'true'
     )
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.hr_ot_claims c
      WHERE c.company_id = w.company_id AND c.employee_id = w.employee_id AND c.work_date = w.work_date
   );
