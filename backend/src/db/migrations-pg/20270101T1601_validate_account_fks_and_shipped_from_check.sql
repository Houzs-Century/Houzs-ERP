-- 20270101T1601_validate_account_fks_and_shipped_from_check.sql
-- REVERSAL: nothing to undo for the data: a validated constraint refuses exactly the writes the NOT VALID one refused.
--   To put one back to NOT VALID, drop it and re-add it as its own migration wrote it:
--   0188_percompany_natural_key_masters.sql (the three keys), 20261110T2300_scm_do_item_shipped_from.sql (the check).
--
-- WHAT THIS CHANGES: marks four constraints as holding for every stored row, which 0188 left as a follow-up.
--   No row, column or index changes. Read on production on 2027-01-01: 0 rows break any of the four
--   (69,331 journal lines, 1,120 payment vouchers, 1,449 voucher lines, 10,272 delivery order lines).
-- A row that breaks one stops the file before anything is validated, and the message gives the four counts.
-- VALIDATE reads each table once and does not block writes to it.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  n_jel bigint;
  n_pv  bigint;
  n_pvl bigint;
  n_doi bigint;
BEGIN
  SELECT count(*) INTO n_jel FROM scm.journal_entry_lines l
   WHERE l.company_id IS NOT NULL AND l.account_code IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM scm.accounts a WHERE a.company_id = l.company_id AND a.account_code = l.account_code);
  SELECT count(*) INTO n_pv FROM scm.payment_vouchers v
   WHERE v.company_id IS NOT NULL AND v.credit_account_code IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM scm.accounts a WHERE a.company_id = v.company_id AND a.account_code = v.credit_account_code);
  SELECT count(*) INTO n_pvl FROM scm.payment_voucher_lines l
   WHERE l.company_id IS NOT NULL AND l.debit_account_code IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM scm.accounts a WHERE a.company_id = l.company_id AND a.account_code = l.debit_account_code);
  SELECT count(*) INTO n_doi FROM scm.delivery_order_items i
   WHERE i.shipped_from IS NOT NULL AND jsonb_typeof(i.shipped_from) <> 'object';
  IF n_jel + n_pv + n_pvl + n_doi > 0 THEN
    RAISE EXCEPTION 'Nothing was validated. Rows breaking a rule: journal lines %, payment vouchers %, voucher lines %, delivery order lines %.',
      n_jel, n_pv, n_pvl, n_doi;
  END IF;
END $$;

ALTER TABLE scm.journal_entry_lines   VALIDATE CONSTRAINT journal_entry_lines_company_account_fk;
ALTER TABLE scm.payment_vouchers      VALIDATE CONSTRAINT payment_vouchers_company_credit_account_fk;
ALTER TABLE scm.payment_voucher_lines VALIDATE CONSTRAINT payment_voucher_lines_company_debit_account_fk;
ALTER TABLE scm.delivery_order_items  VALIDATE CONSTRAINT delivery_order_items_shipped_from_object;
