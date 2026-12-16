-- 20261216T0900_acc_forecast_performance.sql
--
-- WHY. Owner 2026-12-15: 「Forecast Performance 要可以手动更改，by amount or percentage
-- (for department side那边也是）」, then 「做第 2 点」. Finance types over the Forecast
-- P&L's Performance view: an amount or a % of the month's sales, per department. What is
-- typed stands in place of the fairs' forecast, the grid's figure or the 3-month average,
-- and taking it off brings that back.
--
-- One row per company, month, department and line. `line` names a row of the view:
-- 'fair:<the fairs' line>', 'acc:<account>' or 'fig:<an estimate that is no account's>'.
-- pct_bp is in basis points of the month's sales, with decimals because one typed for the
-- whole company is given out to its departments. The route checks the department and the
-- line are the company's. Kept apart from acc_forecast_pnl (the Actual view's grid): the
-- Dashboard and the Cash Flow read that one, and these figures must not move them.
--
-- Additive, idempotent, schema-qualified, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.acc_forecast_performance;
--   Revert the code first. Dropping the table loses the figures typed over the Performance
--   view, which goes back to its own, and nothing in the books (nothing posts from it).
--   GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS scm.acc_forecast_performance (
  company_id bigint        NOT NULL,
  month      text          NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  department text          NOT NULL CHECK (department <> ''),
  line       text          NOT NULL CHECK (line ~ '^(fair|acc|fig):.'),
  amount_sen bigint,
  pct_bp     numeric(12,4),
  updated_at timestamptz   NOT NULL DEFAULT now(),
  updated_by text,
  PRIMARY KEY (company_id, month, department, line),
  CONSTRAINT acc_forecast_performance_one_figure CHECK ((amount_sen IS NULL) <> (pct_bp IS NULL)),
  CONSTRAINT acc_forecast_performance_income_is_amount CHECK (pct_bp IS NULL OR line NOT IN ('fair:sales', 'fair:service'))
);

-- Only the Worker reads or writes it, like the other acc planning tables: row level
-- security on with no policy (the Worker's roles bypass it), the service role granted by name.
ALTER TABLE scm.acc_forecast_performance ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.acc_forecast_performance TO service_role;
  END IF;
END
$grant$;

COMMENT ON TABLE scm.acc_forecast_performance IS
  'Forecast P&L, Performance view: what Finance typed per month, department and line - an amount in sen or a share of the month''s sales in basis points. Forecast only, nothing posts.';

NOTIFY pgrst, 'reload schema';
