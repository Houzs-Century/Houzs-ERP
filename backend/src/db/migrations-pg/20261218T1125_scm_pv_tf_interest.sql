-- 20261218T1125_scm_pv_tf_interest.sql
-- REVERSAL:
--   Revert the code first: routes/payment-vouchers.ts (create), routes/payment-vouchers-list.ts
--   (HEADER), routes/payment-vouchers-tf-due.ts, lib/tf-due-reads.ts (Daily Bank's Trade finance
--   to repay) and lib/tf-due-reminder.ts read this column. Then:
--     ALTER TABLE scm.payment_vouchers DROP CONSTRAINT IF EXISTS payment_vouchers_tf_interest_check;
--     ALTER TABLE scm.payment_vouchers DROP COLUMN IF EXISTS tf_interest_sen;
--   The amounts typed go with the column; each one set or changed is on its voucher's trail
--   (tfInterestSen, from -> to).
--   GRANTS: none to restore (a column or constraint add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-18, 「如果我用trade finance 还supplier， 会有手续费和利息」, his pick
-- 「照银行单打」, then 「手续费现在好像已经有了，重要的是利息罢了」): the trade finance repaid on
-- the due date is the principal plus the interest on the bank's notice. Finance types the interest
-- beside the due date; Daily Bank and the due-day reminder show principal + interest and each part.
-- The bank's charge already has its own box on the voucher, so there is no fee column.
--
-- WHAT THIS CHANGES, no row written:
--   1. scm.payment_vouchers.tf_interest_sen: MYR sen of interest paid with the repayment, as on the
--      bank's notice. Empty = not typed.
--   2. a check: it is zero or more, and only a voucher with a trade finance due date has it.
--
-- Staging ran an earlier cut (20261218T1125_scm_pv_tf_interest_fee.sql) that also added tf_fee_sen
-- and the check payment_vouchers_tf_extra_check. The first drop clears that check there; the unused
-- tf_fee_sen column stays on staging as a preview leftover. Production never had either, so that
-- drop does nothing there.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS, DROP CONSTRAINT IF EXISTS before ADD);
-- the runner owns the transaction (no inner BEGIN/COMMIT) and reloads the API schema after the
-- run. Timestamp is the next free one over main at write time; RE-PICK IT AT MERGE if a later
-- migration lands first.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.payment_vouchers ADD COLUMN IF NOT EXISTS tf_interest_sen bigint;

ALTER TABLE scm.payment_vouchers DROP CONSTRAINT IF EXISTS payment_vouchers_tf_extra_check;
ALTER TABLE scm.payment_vouchers DROP CONSTRAINT IF EXISTS payment_vouchers_tf_interest_check;
ALTER TABLE scm.payment_vouchers ADD CONSTRAINT payment_vouchers_tf_interest_check CHECK (
  (tf_interest_sen IS NULL OR tf_interest_sen >= 0)
  AND (tf_due_date IS NOT NULL OR tf_interest_sen IS NULL)
);
