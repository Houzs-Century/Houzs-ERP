-- 20261222T1600_acc_forecast_kept.sql
--
-- WHY. Owner 2026-12-22: Actual and the Forecast P&L are hard to compare month by month,
-- then 「做」 to keeping each month's forecast and to rebuilding September to November (his
-- A). The Forecast P&L works out a month only from the month it is in on, so a month gone
-- by had no forecast left to compare its Actual with.
--
-- One row per company and month: the month as the Forecast P&L's Actual view showed it on
-- the day it was kept (figures: the company's and each department's lines and totals), how
-- its sales were worked out (revenue: the parts and the drivers; null where they were typed
-- or not worked out), and whether it was rebuilt afterwards as the forecast would have
-- stood on its 1st (rebuilt). Written once by the half-hourly job (scm/lib/forecast-kept.ts),
-- never changed: it inserts with ON CONFLICT DO NOTHING, so a month kept stays as it was.
--
-- Additive, idempotent, schema-qualified, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.acc_forecast_kept;
--   Revert the code first. Dropping the table loses the kept forecasts: with the code back,
--   the job keeps the running month again and rebuilds every month gone by since 2026-09
--   from the books, so what is lost for good is only a month's forecast as typed on its 1st.
--   Nothing in the books (nothing posts from it). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS scm.acc_forecast_kept (
  company_id bigint      NOT NULL,
  month      text        NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  kept_on    date        NOT NULL,
  rebuilt    boolean     NOT NULL,
  figures    jsonb       NOT NULL CHECK (jsonb_typeof(figures) = 'object'),
  revenue    jsonb       CHECK (revenue IS NULL OR jsonb_typeof(revenue) = 'object'),
  taken_at   timestamptz NOT NULL DEFAULT now(),
  taken_by   text        NOT NULL,
  PRIMARY KEY (company_id, month)
);

-- Only the Worker reads or writes it, like the other acc planning tables: row level
-- security on with no policy (the Worker's roles bypass it), the service role granted by name.
ALTER TABLE scm.acc_forecast_kept ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT ON scm.acc_forecast_kept TO service_role;
  END IF;
END
$grant$;

COMMENT ON TABLE scm.acc_forecast_kept IS
  'Forecast P&L: each month''s forecast as kept - the running month as shown the day it was kept, a month gone by rebuilt as at its 1st. Written once, never changed; forecast only, nothing posts.';

NOTIFY pgrst, 'reload schema';
