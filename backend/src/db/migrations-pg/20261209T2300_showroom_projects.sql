-- 20261209T2300_showroom_projects.sql
--
-- WHAT THIS CHANGES, and why it is safe to run against production:
--
-- 1. Adds the "Showroom" project type (owner 2026-12-09: each 2990 showroom is
--    one ongoing project with no end date, shown month by month on Project
--    Overview). One INSERT into the shared project_event_types master (no
--    company_id by design, mig 0292:72), guarded by NOT EXISTS so a re-run or
--    a hand-made row of the same slug is a no-op. No default checklist
--    template: a showroom is not set up and dismantled like a fair, so a new
--    showroom project gets no checklist and no reminders. The code reads the
--    slug 'showroom' (backend/src/scm/lib/showroom-project.ts); the name is
--    what people see and may be renamed in Project Maintenance.
--
-- 2. Leaves Showroom projects out of the Sales Attending push to the Venture
--    Portal (scm.vp_build_attendance, 20261012T1400). The portal reads every
--    project it is sent as a fair booth: it scores a salesperson's Fair result
--    at one booth a weekend, pays outstation claims for the fair worked, and
--    guesses the booth from where the bills were written when the list names
--    nobody. A showroom is not a booth, and a showroom project lists nobody, so
--    sending it would let the portal's guess turn showroom sales into fair
--    results. The body is 20261012T1400's, word for word, plus one predicate.
--    No showroom project exists when this runs, so the body and its digest do
--    not change and nothing is re-sent.
--
-- REVERSAL: re-run the CREATE OR REPLACE FUNCTION scm.vp_build_attendance and
--   its COMMENT from 20261012T1400_scm_vp_sales_attending.sql (the body without
--   the event-type predicate); move any project off the type (UPDATE projects
--   SET event_type_id = (SELECT id FROM project_event_types WHERE slug =
--   'exhibition') WHERE event_type_id = (SELECT id FROM project_event_types
--   WHERE slug = 'showroom')); then DELETE FROM project_event_types WHERE slug
--   = 'showroom'. GRANTS: none to restore — CREATE OR REPLACE keeps the
--   function's owner and grants.
-- Verified against: production (anogrigyjbduyzclzjgn), read-only via the
--   Supabase MCP on 2026-12-09: project_event_types holds exhibition, solo and
--   cash_carry only; pg_get_functiondef of scm.vp_build_attendance equals the
--   20261012T1400 body; no project has a 'showroom' type. The INSERT shape
--   follows 20261014T1147_pos_cash_and_carry_sales.sql (id is an identity
--   column).
-- RE-RUN: no-op (NOT EXISTS; CREATE OR REPLACE).

SET search_path = public;

INSERT INTO project_event_types (slug, name, sort_order, default_template_id, active)
SELECT 'showroom', 'Showroom',
       COALESCE((SELECT MAX(sort_order) FROM project_event_types), 0) + 1,
       NULL, 1
WHERE NOT EXISTS (SELECT 1 FROM project_event_types WHERE slug = 'showroom');

CREATE OR REPLACE FUNCTION scm.vp_build_attendance(p_company_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH win AS (
    SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '6 months')::date AS since
  )
  SELECT jsonb_build_object(
           'companyId', p_company_id,
           'since', to_char(w.since, 'YYYY-MM-DD'),
           'booths', COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
                      'projectId', p.id,
                      'code', p.code,
                      'name', p.name,
                      'brand', p.brand,
                      'venue', p.venue,
                      'organizer', p.organizer,
                      'startDate', p.start_date,
                      'endDate', p.end_date,
                      'status', p.status,
                      'eventType', et.slug,
                      'attendees', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object(
                                 'salesRepId', r.id,
                                 'code', r.code,
                                 'name', r.name,
                                 -- The rep's login as the order feed names a salesperson.
                                 'salespersonId', st.id)
                               ORDER BY r.name, r.id)
                          FROM public.project_sales_attendees a
                          JOIN public.sales_reps r ON r.id = a.sales_rep_id
                          LEFT JOIN LATERAL (
                            SELECT s.id
                              FROM scm.staff s
                             WHERE s.user_id = r.user_id
                             ORDER BY s.active DESC, s.created_at
                             LIMIT 1) st ON true
                         WHERE a.project_id = p.id), '[]'::jsonb))
                    ORDER BY p.start_date, p.id)
               FROM public.projects p
               LEFT JOIN public.project_event_types et ON et.id = p.event_type_id
              WHERE p.company_id = p_company_id
                AND p.start_date ~ '^\d{4}-\d{2}-\d{2}'
                AND left(p.start_date, 10) >= to_char(w.since, 'YYYY-MM-DD')
                -- A showroom is not a booth (20261209T2300).
                AND coalesce(et.slug, '') <> 'showroom'), '[]'::jsonb))
    FROM win w
$fn$;

COMMENT ON FUNCTION scm.vp_build_attendance(bigint) IS
  'One company''s Sales Attending as a Venture Portal delivery body (POST /api/erp/v1/sales-attending): every project from since on except Showroom projects (not a booth), with or without listed reps, cancelled included, each rep with the scm.staff id of its login. Named keys only. Deterministic (ordered by start_date, id; reps by name, id; no timestamp), so md5 of it is a stable digest. Sent by scm/lib/venture-portal-attendance.ts.';
