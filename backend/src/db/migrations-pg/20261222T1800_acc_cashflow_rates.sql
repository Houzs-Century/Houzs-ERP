-- 20261222T1800_acc_cashflow_rates.sql
--
-- WHY. Owner 2026-12-22, his model for the Cash Flow forecast, then 「cash flow 的forecast
-- 空余做先？」: from the current month on, the customers' money comes in as the month's new
-- orders times the deposit rate and its Forecast P&L sales times the settlement rate. Both
-- rates are measured from the actual Cash Flow over the 3 complete months before today and
-- move each month; for a month he expects to differ (a big fair), Finance types the rate
-- and the typed one wins. This table keeps the typed rates. Forecast only: nothing posts.
--
-- One row per company and month; a month with no rate typed has no row. A rate is in
-- basis points (6360 = 63.6%), from 0 to 200%; null where only the other one is typed.
--
-- Additive, idempotent, schema-qualified, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.acc_cashflow_rates;
--   Revert the code first. Dropping the table loses the rates typed on the Cash Flow (the
--   forecast goes back to the measured ones) and nothing in the books (nothing posts from
--   it). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS scm.acc_cashflow_rates (
  company_id    bigint      NOT NULL,
  month         text        NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  deposit_bp    integer     CHECK (deposit_bp IS NULL OR (deposit_bp >= 0 AND deposit_bp <= 20000)),
  settlement_bp integer     CHECK (settlement_bp IS NULL OR (settlement_bp >= 0 AND settlement_bp <= 20000)),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text,
  PRIMARY KEY (company_id, month),
  CHECK (deposit_bp IS NOT NULL OR settlement_bp IS NOT NULL)
);

-- Only the Worker reads or writes it, like the other acc planning tables: row level
-- security on with no policy (the Worker's roles bypass it), the service role granted by name.
ALTER TABLE scm.acc_cashflow_rates ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.acc_cashflow_rates TO service_role;
  END IF;
END
$grant$;

COMMENT ON TABLE scm.acc_cashflow_rates IS
  'Cash Flow forecast: the deposit and settlement rates typed per company and month, basis points; a month with none typed takes the measured rates. Forecast only, nothing posts.';

NOTIFY pgrst, 'reload schema';
