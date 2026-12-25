-- Trip Pay: what Planning says for a row, what it changed, and HR's check mark
-- (owner 2026-12-25).
--
-- 1. hr_trip_rows.source_row / source_row_at: the row as Delivery Planning last
--    gave it, and when that last changed. NULL = not compared yet.
-- 2. hr_trip_rows.source_kept_at: HR kept its own version of a row that differs.
--    Cleared when Planning changes the stop again.
-- 3. hr_trip_rows.checked_at / checked_by: HR ticked the row as checked.
--    Cleared when Planning changes the stop.
-- 4. hr_trip_row_changes: one line per change a read found, old and new values.
--
-- REVERSAL: roll the code back first; this discards the history and the ticks:
--   DROP TABLE IF EXISTS public.hr_trip_row_changes;
--   ALTER TABLE public.hr_trip_rows DROP COLUMN IF EXISTS source_row,
--     DROP COLUMN IF EXISTS source_row_at, DROP COLUMN IF EXISTS source_kept_at,
--     DROP COLUMN IF EXISTS checked_at, DROP COLUMN IF EXISTS checked_by;

ALTER TABLE public.hr_trip_rows
  ADD COLUMN IF NOT EXISTS source_row jsonb,
  ADD COLUMN IF NOT EXISTS source_row_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_kept_at timestamptz,
  ADD COLUMN IF NOT EXISTS checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS checked_by integer;

CREATE TABLE IF NOT EXISTS public.hr_trip_row_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL,
  row_id bigint NOT NULL REFERENCES public.hr_trip_rows (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('APPLIED', 'HELD', 'GONE', 'BACK')),
  changes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(changes) = 'array'),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hr_trip_row_changes_row ON public.hr_trip_row_changes (row_id, changed_at);

-- Pay: kept off the PostgREST roles, as the other trip pay tables are.
REVOKE ALL ON public.hr_trip_row_changes FROM PUBLIC;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
  REVOKE ALL ON public.hr_trip_row_changes FROM anon;
END IF; END $$;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
  REVOKE ALL ON public.hr_trip_row_changes FROM authenticated;
END IF; END $$;
