-- 20261217T1700_scm_pv_tf_due_date.sql
-- REVERSAL:
--   Revert the code first: routes/payment-vouchers.ts (create), routes/payment-vouchers-list.ts
--   (HEADER), routes/payment-vouchers-tf-due.ts, lib/tf-due-reads.ts (Daily Bank's Trade finance
--   to repay) and lib/tf-due-reminder.ts (the tf-due-reminders job) read this column. Then:
--     DROP INDEX IF EXISTS scm.payment_vouchers_tf_due_idx;
--     ALTER TABLE scm.payment_vouchers DROP COLUMN IF EXISTS tf_due_date;
--   The dates typed go with the column; each one set or changed is on its voucher's trail
--   (tfDueDate, from -> to).
--   GRANTS: none to restore (a column or index add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-17, 「如果我用 Trade Finance 还 Supplier 的情况下，我需要做 Payment 的时候可以放
-- Due Date，然后它也会 reflect 在我的 Daily Bank 那边」; 「日期到的时候会跳提醒，要去做 PV」): a payment
-- made with trade finance carries the day the bank must be repaid. Daily Bank lists each
-- repayment still owed, and the people who make payment vouchers are reminded on the day.
--
-- WHAT THIS CHANGES, no row written:
--   1. scm.payment_vouchers.tf_due_date: the trade finance due date. Empty = not paid with
--      trade finance, which is every voucher today.
--   2. a partial index on (company_id, tf_due_date) over the vouchers that carry one.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS); the runner owns the transaction (no
-- inner BEGIN/COMMIT) and reloads the API schema after the run. Timestamp is the next free one
-- over main at write time; RE-PICK IT AT MERGE if a later migration lands first.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.payment_vouchers ADD COLUMN IF NOT EXISTS tf_due_date date;

CREATE INDEX IF NOT EXISTS payment_vouchers_tf_due_idx
  ON scm.payment_vouchers (company_id, tf_due_date)
  WHERE tf_due_date IS NOT NULL;
