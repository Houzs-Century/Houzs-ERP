-- 20261210T1500_scm_delivery_issue_not_delivered.sql
--
-- WHY. TMS feature 5 (owner 2026-12-09): record a stop that failed (customer
-- not home, refused, no access) with a reason and a re-attempt date, show it on
-- Last Mile and count it in the on-time report. The reason list is the
-- existing per-company Problem list (scm.delivery_problem_reasons); the record
-- is the existing report row (scm.delivery_issues), now marked not delivered.
--
-- 1. not_delivered: the report was made before the delivery order arrived, so
--    the stop did not go through. A Problem that holds the invoice is one too
--    (backfilled below), so the column covers both the flow on and off.
-- 2. reattempt_date: the day the crew or office says the next try is, optional.
-- 3. A partial index for the on-time report's read of failed stops by period.
-- New columns are defaulted or nullable; the backfill touches only Problem
-- rows (holds_invoice) and is safe to run twice.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP INDEX IF EXISTS scm.idx_delivery_issues_not_delivered;
--   ALTER TABLE scm.delivery_issues DROP COLUMN IF EXISTS reattempt_date,
--     DROP COLUMN IF EXISTS not_delivered;
--   Revert the code first. GRANTS: none to re-apply (columns on an existing table).

SET LOCAL lock_timeout = '5s';

ALTER TABLE scm.delivery_issues
  ADD COLUMN IF NOT EXISTS not_delivered BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reattempt_date DATE;

UPDATE scm.delivery_issues SET not_delivered = true WHERE holds_invoice AND NOT not_delivered;

CREATE INDEX IF NOT EXISTS idx_delivery_issues_not_delivered
  ON scm.delivery_issues (company_id, reported_at)
  WHERE not_delivered;
