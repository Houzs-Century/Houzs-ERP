-- 20261215T2100_acc_qr_line_closed_by_bank.sql
--
-- WHY. Owner 2026-12-15: a DuitNow QR credit matched to its sale on Bank Recon
-- FIRST left the merchant report's line for the same money open for good — the
-- sale is on the bank statement, so it is never offered to that line again
-- (「已经match 的就不应该出现」). The line now closes by itself with that match
-- (「做」; acc/qr-lines-follow-bank.ts).
--
-- 1. scm.acc_settlement_rows.closed_by_bank_line_id — the bank line whose match
--    closed this report line. Undo of that bank line finds the lines it closed
--    by this and opens them again; Merchant Recon's own Undo points there.
--
-- 2. The HLB recognition rule reads the trading day whichever way round Hong
--    Leong prints it. Since 2026-12-08 some exports read
--    "T 20260305 00000000017 MERCHAN" where the others read
--    "00000000017 MERCHAN T 20260305"; the rule wanted MERCHAN before the T, so
--    those credits had no trading day and could not be tied to their report.
--    The T right before eight digits and no ninth is the day in both. Written
--    only over the pattern 20260908T2100 set: a rule edited since on the
--    recognition-rules screen is left as it is.
--
-- MULTI-COMPANY. A column on a company-scoped table; the rules table is global.
--
-- HOUSE STYLE. Additive, idempotent, schema-qualified. RE-CHECK THE NUMBER AT
-- MERGE.
--
-- REVERSAL:
--   DROP INDEX IF EXISTS scm.idx_acc_settlement_rows_closed_by_bank;
--   ALTER TABLE scm.acc_settlement_rows DROP COLUMN IF EXISTS closed_by_bank_line_id;
--   UPDATE scm.acc_bank_recognition_rules SET trading_date_pattern = 'MERCHAN\s*T\s+(\d{8})'
--    WHERE acquirer_code = 'HLB' AND pattern = 'CA Credit Advice' AND trading_date_pattern = 'T\s+(\d{8})(?!\d)';

ALTER TABLE scm.acc_settlement_rows
  ADD COLUMN IF NOT EXISTS closed_by_bank_line_id BIGINT NULL
    REFERENCES scm.acc_bank_statement_lines (id) ON DELETE SET NULL;

COMMENT ON COLUMN scm.acc_settlement_rows.closed_by_bank_line_id IS
  'The bank statement line whose match closed this DuitNow QR line (acc/qr-lines-follow-bank.ts). NULL for a line a person confirmed or set aside. Undo of that bank line opens the line again.';

CREATE INDEX IF NOT EXISTS idx_acc_settlement_rows_closed_by_bank
  ON scm.acc_settlement_rows (closed_by_bank_line_id)
  WHERE closed_by_bank_line_id IS NOT NULL;

UPDATE scm.acc_bank_recognition_rules
   SET trading_date_pattern = 'T\s+(\d{8})(?!\d)'
 WHERE acquirer_code = 'HLB' AND pattern = 'CA Credit Advice'
   AND trading_date_pattern = 'MERCHAN\s*T\s+(\d{8})';
