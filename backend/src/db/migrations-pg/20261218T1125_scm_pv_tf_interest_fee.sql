-- 20261218T1125_scm_pv_tf_interest_fee.sql
-- REVERSAL:
--   Revert the code first: routes/payment-vouchers.ts (create), routes/payment-vouchers-list.ts
--   (HEADER), routes/payment-vouchers-tf-due.ts, lib/tf-due-reads.ts (Daily Bank's Trade finance
--   to repay) and lib/tf-due-reminder.ts read these columns. Then:
--     ALTER TABLE scm.payment_vouchers DROP CONSTRAINT IF EXISTS payment_vouchers_tf_extra_check;
--     ALTER TABLE scm.payment_vouchers DROP COLUMN IF EXISTS tf_interest_sen, DROP COLUMN IF EXISTS tf_fee_sen;
--   The amounts typed go with the columns; each one set or changed is on its voucher's trail
--   (tfInterestSen / tfFeeSen, from -> to).
--   GRANTS: none to restore (a column or constraint add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-18, 「如果我用trade finance 还supplier， 会有手续费和利息」, then his pick
-- 「照银行单打」): the trade finance repaid on the due date is the principal plus the interest
-- and fee on the bank's notice. Finance types both amounts beside the due date; Daily Bank and
-- the due-day reminder show principal + interest + fee and each part.
--
-- WHAT THIS CHANGES, no row written:
--   1. scm.payment_vouchers.tf_interest_sen / tf_fee_sen: MYR sen paid with the repayment, as on
--      the bank's notice. Empty = not typed. A fee the bank took when lending is not typed here.
--   2. a check: both are zero or more, and only a voucher with a trade finance due date has them.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS, DROP CONSTRAINT IF EXISTS before ADD);
-- the runner owns the transaction (no inner BEGIN/COMMIT) and reloads the API schema after the
-- run. Timestamp is the next free one over main at write time; RE-PICK IT AT MERGE if a later
-- migration lands first.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.payment_vouchers ADD COLUMN IF NOT EXISTS tf_interest_sen bigint;
ALTER TABLE scm.payment_vouchers ADD COLUMN IF NOT EXISTS tf_fee_sen bigint;

ALTER TABLE scm.payment_vouchers DROP CONSTRAINT IF EXISTS payment_vouchers_tf_extra_check;
ALTER TABLE scm.payment_vouchers ADD CONSTRAINT payment_vouchers_tf_extra_check CHECK (
  (tf_interest_sen IS NULL OR tf_interest_sen >= 0)
  AND (tf_fee_sen IS NULL OR tf_fee_sen >= 0)
  AND (tf_due_date IS NOT NULL OR (tf_interest_sen IS NULL AND tf_fee_sen IS NULL))
);
