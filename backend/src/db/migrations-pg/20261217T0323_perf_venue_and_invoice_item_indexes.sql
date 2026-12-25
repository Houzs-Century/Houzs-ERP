-- 20261217T0323_perf_venue_and_invoice_item_indexes.sql
--
-- WHAT THIS CHANGES, and why it is safe to run against production:
-- Indexes only. No table, column, row, view or grant is touched.
--
-- 1. public.project_venues (company_id, lower(trim(name))).
--    The Delivery Planning board reads every project with a leg date and looks
--    its venue up by name (backend/src/scm/lib/project-venue-join.ts). With no
--    index on the normalised name, each project read all of its company's
--    venues and computed lower(trim(name)) on each one. Measured on production
--    2026-12-17: 953 lookups in one board read, 0.199 ms each, 190 ms of a
--    194 ms query; pg_stat_statements has 50,239 calls at 330 ms average.
--    The expression is written exactly as the join writes it, so the planner
--    can match it.
--
-- 2. scm.sales_invoice_items (do_item_id) and (so_item_id).
--    "Is this DO line / SO line invoiced?" filters on these two columns about
--    155,000 and 62,000 times in the same period, and the table had an index
--    on neither, so each call read the whole table (254,515 sequential scans).
--    The table is small today (5,832 rows, 1.3 to 1.8 ms a call), so this is a
--    small saving now that stops it growing with every invoice.
--
-- 3. Drops public.idx_pact_project. 0002_indexes.sql created it and
--    idx_project_activity_project_created with the same definition,
--    (project_id, created_at); production confirms both exist and are
--    identical. One of the two is kept, so no query loses its index.
--
-- The three tables are small (96, 5,832 and 7,864 rows), so each statement
-- holds its lock for milliseconds; lock_timeout makes it fail fast instead of
-- queueing behind a long transaction.
--
-- REVERSAL:
--   DROP INDEX IF EXISTS public.idx_project_venues_company_name_norm;
--   DROP INDEX IF EXISTS scm.idx_si_items_do_item;
--   DROP INDEX IF EXISTS scm.idx_si_items_so_item;
--   CREATE INDEX IF NOT EXISTS idx_pact_project ON public.project_activity (project_id, created_at);
--   No code depends on any of them. GRANTS: none to re-apply.
-- Verified against: production (anogrigyjbduyzclzjgn), read-only, 2026-12-17.
--   EXPLAIN ANALYZE of the board's project read for the cost above; hypopg
--   hypothetical indexes for the plan after: the venue lookup and both
--   sales_invoice_items filters switch to an index scan on the new index.

SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_project_venues_company_name_norm
  ON public.project_venues (company_id, lower(trim(name)));

CREATE INDEX IF NOT EXISTS idx_si_items_do_item
  ON scm.sales_invoice_items (do_item_id);

CREATE INDEX IF NOT EXISTS idx_si_items_so_item
  ON scm.sales_invoice_items (so_item_id);

DROP INDEX IF EXISTS public.idx_pact_project;
