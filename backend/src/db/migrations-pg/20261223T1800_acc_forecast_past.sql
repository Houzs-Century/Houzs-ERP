-- 20261223T1800_acc_forecast_past.sql
--
-- WHY. Owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」 to typing the Forecast P&L's
-- months gone by. The forecast kept for a month (scm.acc_forecast_kept) is written once and
-- never changed, so what Finance types on a month gone by is kept here, beside it: a typed
-- figure stands in place of the kept one, and taking it off brings the kept one back.
--
-- One row per company and month with anything typed on it since it went by, shaped as
-- scm.acc_forecast_pnl holds a month: `lines` account code -> { bp } | { amtSen },
-- `suppliers` purchase account code -> supplier id or 'other' -> the same, `departments`
-- account code -> department -> the same. Kept apart from acc_forecast_pnl: what is there
-- was typed while the month ran, and the kept forecast already has it in it.
--
-- Additive, idempotent, schema-qualified, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.acc_forecast_past;
--   Revert the code first. Dropping the table loses the figures typed on the months gone by
--   (each goes back to the forecast kept for it) and nothing in the books (nothing posts
--   from it). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS scm.acc_forecast_past (
  company_id  bigint      NOT NULL,
  month       text        NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  lines       jsonb       NOT NULL CHECK (jsonb_typeof(lines) = 'object'),
  suppliers   jsonb       NOT NULL CHECK (jsonb_typeof(suppliers) = 'object'),
  departments jsonb       NOT NULL CHECK (jsonb_typeof(departments) = 'object'),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  PRIMARY KEY (company_id, month)
);

-- Only the Worker reads or writes it, like the other acc planning tables: row level
-- security on with no policy (the Worker's roles bypass it), the service role granted by name.
ALTER TABLE scm.acc_forecast_past ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.acc_forecast_past TO service_role;
  END IF;
END
$grant$;

COMMENT ON TABLE scm.acc_forecast_past IS
  'Forecast P&L: what Finance typed on a month gone by, over the forecast kept for it (acc_forecast_kept) - lines, suppliers and departments as acc_forecast_pnl holds them. Forecast only, nothing posts.';

NOTIFY pgrst, 'reload schema';
