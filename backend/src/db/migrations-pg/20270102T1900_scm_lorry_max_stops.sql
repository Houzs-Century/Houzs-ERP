-- 20270102T1900_scm_lorry_max_stops.sql
-- REVERSAL: deploy the previous Worker first (GET /lorries selects the column), then
--     ALTER TABLE scm.lorries DROP COLUMN IF EXISTS max_stops;
--     NOTIFY pgrst, 'reload schema';
--   Lost with it: each lorry's own stops limit.
--
-- WHAT THIS CHANGES: one nullable column with no default (no table rewrite). Blank = the usual 6 stops a day.
--   Only the room shown on Coverage & Fleet reads it; the delivery proposals do not.
--
-- RE-RUN: no-op.

SET LOCAL lock_timeout = '5s';

ALTER TABLE scm.lorries
  ADD COLUMN IF NOT EXISTS max_stops integer CHECK (max_stops >= 0);

NOTIFY pgrst, 'reload schema';
