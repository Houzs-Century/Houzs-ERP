-- 20261218T1200_acc_forecast_pnl_auto.sql
--
-- WHY. Owner 2026-12-18 (「我希望他是自动算的」, every rule confirmed, then 「做」):
-- the Forecast P&L works its months out by itself, sales from the orders
-- (deposits of the month's new orders, balances by delivery month, a share of
-- what the orders with no delivery date owe) and every other line from the last
-- 3 finished months; what Finance types wins. Two things per month are new:
--
--   drivers    the month's typed drivers, each one replacing the figure worked
--              out for it: { newOrdersSen?: whole sen >= 0, depositBp?: 0..10000,
--              undatedBp?: 0..10000 }. '{}': none typed.
--   auto_fill  whether the month takes the worked-out figures under what is
--              typed. The page writes it for every month it saves (a new month:
--              true). Every row stored before this migration reads false, so a
--              month Finance typed by hand (2990's Dec 2026 - Apr 2027) keeps
--              exactly what was typed until Finance switches it on.
--
-- The rules live in scm/shared/forecast-auto.ts. Additive, idempotent,
-- schema-qualified, no backfill. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   ALTER TABLE scm.acc_forecast_pnl DROP COLUMN IF EXISTS drivers;
--   ALTER TABLE scm.acc_forecast_pnl DROP COLUMN IF EXISTS auto_fill;
--   Revert the code first. Dropping them loses the typed drivers and the
--   per-month switch, nothing in the books (a planning grid; nothing posts
--   from it). GRANTS: none to re-apply.

SET search_path = public, scm;

ALTER TABLE scm.acc_forecast_pnl ADD COLUMN IF NOT EXISTS drivers jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE scm.acc_forecast_pnl ADD COLUMN IF NOT EXISTS auto_fill boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN scm.acc_forecast_pnl.drivers IS
  'The month''s typed drivers of the worked-out sales: {newOrdersSen?, depositBp?, undatedBp?}; each replaces the figure worked out for it.';
COMMENT ON COLUMN scm.acc_forecast_pnl.auto_fill IS
  'Whether the month takes the worked-out forecast under what is typed; rows from before it read false (typed by hand).';

NOTIFY pgrst, 'reload schema';
