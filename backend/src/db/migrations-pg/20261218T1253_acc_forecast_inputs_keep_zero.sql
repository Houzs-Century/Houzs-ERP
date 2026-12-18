-- 20261218T1253_acc_forecast_inputs_keep_zero.sql
--
-- WHY. Owner 2026-12-18 (「两个都修」): the Cash Flow's P&L forecast pays each
-- loan, hire-purchase and tax instalments account a third of what the bank
-- paid on it over the last 3 months, in every month Capex & financing keys
-- nothing for it. Finance must be able to say "nothing this month" (a loan
-- settled, a tax instalment skipped), so a keyed 0 is now a value: it is kept
-- for an instalments account and means no payment that month. The API still
-- drops a 0 on any other account (backend/src/acc/forecast-inputs.ts), so only
-- the CHECK that refused every 0 goes.
--
-- Drops one CHECK constraint; no data, no backfill. Idempotent,
-- schema-qualified. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DELETE FROM scm.acc_forecast_inputs WHERE amount_sen = 0;
--   ALTER TABLE scm.acc_forecast_inputs ADD CONSTRAINT acc_forecast_inputs_amount_sen_check CHECK (amount_sen <> 0);
--   Revert the code first. The DELETE loses only the "nothing this month"
--   rows, nothing in the books (a planning grid; nothing posts from it).
--   GRANTS: none to re-apply (no view or table is dropped).
-- Verified against: production and staging catalogs name the CHECK
--   acc_forecast_inputs_amount_sen_check (the column's inline CHECK in
--   20261124T1900_acc_forecast_inputs.sql).

SET search_path = public, scm;

ALTER TABLE scm.acc_forecast_inputs DROP CONSTRAINT IF EXISTS acc_forecast_inputs_amount_sen_check;

COMMENT ON COLUMN scm.acc_forecast_inputs.amount_sen IS
  'Whole sen keyed for the month: + money in, - money out; 0 only on a loan, HP or tax instalments account, meaning no instalment that month.';

NOTIFY pgrst, 'reload schema';
