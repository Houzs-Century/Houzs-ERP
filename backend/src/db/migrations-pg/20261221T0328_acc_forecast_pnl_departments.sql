-- 20261221T0328_acc_forecast_pnl_departments.sql
--
-- WHY. Owner 2026-12-21 (「然后actual P&L 也要有department P&L，总之forecast
-- performance P&L有的actual这里也要有哦」): the Forecast P&L's Actual view by
-- department. A figure typed on a department's page is that department's alone
-- and counts in the company's month, so every report that reads the forecast
-- (Cash Flow, the Balance Sheet, the Dashboard) follows it.
--
--   departments   the month's figures typed for single departments:
--                 { "<account code>": { "<department>": cell } }, a cell being
--                 { "amtSen": whole sen } or { "bp": basis points >= 0 }, the
--                 shape `suppliers` has. '{}': none typed.
--
-- Every row stored before this reads '{}', so its month counts exactly as it
-- did. The rules live in scm/shared/forecast-departments.ts. Additive,
-- idempotent, schema-qualified, no backfill. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   ALTER TABLE scm.acc_forecast_pnl DROP COLUMN IF EXISTS departments;
--   Revert the code first. Dropping it loses what was typed for single
--   departments, nothing in the books (a planning grid; nothing posts from
--   it). GRANTS: none to re-apply.

SET search_path = public, scm;

ALTER TABLE scm.acc_forecast_pnl ADD COLUMN IF NOT EXISTS departments jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN scm.acc_forecast_pnl.departments IS
  'The month''s figures typed for single departments: {account code: {department: {amtSen} | {bp}}}; each stands in place of that department''s part of the line.';

NOTIFY pgrst, 'reload schema';
