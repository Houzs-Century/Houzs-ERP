-- Hand-set Trip Pay amounts (owner 2026-12-25).
--
-- 1. hr_trip_rows.overnight_override_sen: the overnight each person on the row
--    gets for that night, instead of what the punches say. NULL = the punches.
-- 2. hr_trip_month_amounts: one person's month amounts typed on the summary.
--    A NULL amount stays as worked out. Kept until HR clears it.
--
-- REVERSAL: roll the code back first; this discards the amounts HR typed:
--   DROP TABLE IF EXISTS public.hr_trip_month_amounts;
--   ALTER TABLE public.hr_trip_rows DROP COLUMN IF EXISTS overnight_override_sen;

ALTER TABLE public.hr_trip_rows ADD COLUMN IF NOT EXISTS overnight_override_sen bigint CHECK (overnight_override_sen >= 0);

CREATE TABLE IF NOT EXISTS public.hr_trip_month_amounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL,
  employee_id bigint NOT NULL REFERENCES public.hr_employees (id) ON DELETE CASCADE,
  trip_month text NOT NULL CHECK (trip_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  commission_sen bigint CHECK (commission_sen >= 0),
  job_allowance_sen bigint CHECK (job_allowance_sen >= 0),
  outstation_sen bigint CHECK (outstation_sen >= 0),
  overnight_sen bigint CHECK (overnight_sen >= 0),
  note text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by integer,
  CONSTRAINT uq_hr_trip_month_amounts UNIQUE (company_id, employee_id, trip_month)
);

-- Pay: kept off the PostgREST roles, as the other trip pay tables are.
REVOKE ALL ON public.hr_trip_month_amounts FROM PUBLIC;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
  REVOKE ALL ON public.hr_trip_month_amounts FROM anon;
END IF; END $$;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
  REVOKE ALL ON public.hr_trip_month_amounts FROM authenticated;
END IF; END $$;
