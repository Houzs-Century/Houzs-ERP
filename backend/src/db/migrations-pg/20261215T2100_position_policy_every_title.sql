-- 20261215T2100_position_policy_every_title.sql
-- REVERSAL:
--   DELETE FROM public.position_policy WHERE updated_at = '2026-12-15 21:00:00+00' AND updated_by IS NULL;
--   Only the rows this file wrote carry that exact timestamp. Undoing it puts
--   those Titles back on the code fallback, which after this release is the
--   fail-closed row (restricted, calendar view), not the old name rule.
--
-- Security audit re-review N1 (2026-12-15). A Title with no position_policy row
-- fell back to the name rule, and the name rule reads a department: a Title
-- created in Sales passed the grant check as sales, then gave a holder in any
-- other department full access to 64 of 66 pages. From this release every Title
-- has a row (POST /api/positions writes one) and a session whose Title has no
-- row fails closed. This backfills a row for every Title that has none, with
-- exactly what the name rule resolves for it today, so nobody's access changes.
--
-- Mirrors services/positionPolicy.ts defaultPolicyRow (tests-pg pins the two
-- against each other). The departments considered are the Title's own and every
-- holder's; any "sales" among them gives the sales cohort, the narrower answer
-- when holders disagree.
WITH t AS (
  SELECT p.id,
         btrim(regexp_replace(lower(coalesce(p.name, '')), '\s+', ' ', 'g')) AS n,
         btrim(coalesce(p.name, '')) AS raw,
         (lower(coalesce(pd.name, '')) LIKE '%sales%'
          OR EXISTS (SELECT 1 FROM public.users u JOIN public.departments d ON d.id = u.department_id
                      WHERE u.position_id = p.id AND lower(coalesce(d.name, '')) LIKE '%sales%')) AS sales_dept
    FROM public.positions p
    LEFT JOIN public.departments pd ON pd.id = p.department_id
   WHERE NOT EXISTS (SELECT 1 FROM public.position_policy pp WHERE pp.position_id = p.id)
), c AS (
  SELECT id, n, raw,
         CASE
           WHEN n IN ('super admin', 'owner', 'managing director') THEN 'god'
           WHEN n IN ('driver', 'helper', 'outsource transporter', 'storekeeper', 'storekeeper supervisor',
                      'warehouse crew kl', 'calendar viewer') OR n LIKE 'warehouse crew%' THEN 'restricted'
           WHEN sales_dept OR raw ~* '^sales' THEN 'sales'
           ELSE 'full'
         END AS cohort
    FROM t
)
INSERT INTO public.position_policy
  (position_id, cohort, profile, can_move_money, can_write_config, is_fleet, duty, updated_at, updated_by)
SELECT id,
       cohort,
       CASE
         WHEN cohort = 'restricted' THEN
           CASE WHEN n IN ('driver', 'helper', 'outsource transporter') THEN 'driver_helper'
                WHEN n = 'storekeeper supervisor' THEN 'storekeeper_supervisor'
                WHEN n = 'calendar viewer' THEN 'calendar_viewer'
                ELSE 'storekeeper' END
         WHEN cohort = 'sales' THEN
           CASE WHEN raw ~* '\ysales director\y' THEN 'director' ELSE 'rep' END
       END,
       CASE WHEN cohort = 'god' OR (cohort = 'full' AND n IN ('finance manager', 'super admin')) THEN 1 ELSE 0 END,
       CASE WHEN cohort = 'god' OR (cohort = 'full' AND n IN ('procurement/purchasing', 'operation manager',
                                                              'operation executive', 'logistic admin', 'super admin')) THEN 1 ELSE 0 END,
       CASE WHEN cohort = 'restricted' AND n IN ('driver', 'helper', 'outsource transporter') THEN 1 ELSE 0 END,
       CASE
         WHEN cohort = 'god' THEN 'management'
         WHEN cohort = 'sales' THEN 'other'
         WHEN n = 'finance manager' THEN 'finance'
         WHEN n IN ('procurement/purchasing', 'purchasing') THEN 'purchasing'
         WHEN n IN ('logistic', 'logistics') THEN 'logistic'
         WHEN n = 'driver' THEN 'driver'
         WHEN n = 'helper' THEN 'helper'
         WHEN n = 'storekeeper' OR n LIKE 'warehouse crew%' THEN 'warehouse'
         ELSE 'other'
       END,
       '2026-12-15 21:00:00+00'::timestamptz,
       NULL
  FROM c
ON CONFLICT (position_id) DO NOTHING;
