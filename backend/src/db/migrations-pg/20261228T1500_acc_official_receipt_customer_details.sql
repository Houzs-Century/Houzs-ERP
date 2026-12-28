-- 20261228T1500_acc_official_receipt_customer_details.sql
-- An official receipt's customer details can be changed on that receipt alone (owner
-- 2026-12-28: 这个 receipt 我要可以改顾客资料 → 只改这张收据 → 名字、电话、地址，再加
-- Email). Its name is already its own (customer_name); its phone and address were read
-- from the order on every read, and it had no Email. Three nullable columns hold them:
--
--   customer_phone, customer_address (one printed line per line of text)
--     NULL = the receipt has none of its own: the order's are shown, as before.
--     ''   = left out of this receipt on purpose.
--   customer_email
--     NULL = none; nothing is printed. The order's Email is never printed by itself.
--
-- No row is written: every receipt on file reads exactly as before. No default, so the
-- table is not rewritten. The Worker already live does not read the new columns. No
-- trigger, number, amount, status or journal is touched.
--
-- REVERSAL: deploy the previous Worker first, then (what was typed since lives only
--   there: export the three columns before dropping them)
--     ALTER TABLE scm.acc_official_receipts DROP COLUMN IF EXISTS customer_email,
--       DROP COLUMN IF EXISTS customer_address, DROP COLUMN IF EXISTS customer_phone;
--   GRANTS: none, the columns ride the table's existing privileges.
-- RE-RUN: no-op.

ALTER TABLE scm.acc_official_receipts
  ADD COLUMN IF NOT EXISTS customer_phone   text,
  ADD COLUMN IF NOT EXISTS customer_address text,
  ADD COLUMN IF NOT EXISTS customer_email   text;

COMMENT ON COLUMN scm.acc_official_receipts.customer_phone IS
  'This receipt''s own phone. NULL = the order''s; '''' = none on this receipt.';
COMMENT ON COLUMN scm.acc_official_receipts.customer_address IS
  'This receipt''s own address, one printed line per line. NULL = the order''s; '''' = none on this receipt.';
COMMENT ON COLUMN scm.acc_official_receipts.customer_email IS
  'This receipt''s own Email. NULL = none; the order''s is not printed.';

NOTIFY pgrst, 'reload schema';
