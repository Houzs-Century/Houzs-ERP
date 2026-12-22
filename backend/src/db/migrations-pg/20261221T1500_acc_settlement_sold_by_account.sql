-- 20261221T1500_acc_settlement_sold_by_account.sql
--
-- WHY. Owner 2026-12-21, on two DuitNow QR lines of a merchant report that are
-- another company's money (「同时有两笔是别的公司的」), asking to press them on the
-- report instead of writing journals: 「有没有办法我在这个merchant recon 界面按就
-- 好？」. A line could only be given to a company with books here
-- (sold_by_company_id -> public.companies); most related parties have none, only
-- the account this company keeps for them.
--
-- scm.acc_settlement_rows.sold_by_account_code — that account, on a line
-- confirmed as the sale of a company with no books here. A line given to a
-- company that has them keeps sold_by_company_id, as before. Either one set
-- means the line is another company's and its SETTLEFOR-<row id> journal books it
-- (acc/settlement-sold-by.ts).
--
-- MULTI-COMPANY. A column on a company-scoped table; the account is the active
-- company's own.
--
-- HOUSE STYLE. Additive, idempotent, schema-qualified, no data change. RE-CHECK
-- THE NUMBER AT MERGE.
--
-- REVERSAL: take every such line back first (Merchant reports, Undo), so each
-- SETTLEFOR journal is reversed and no line is left marked; then:
--   ALTER TABLE scm.acc_settlement_rows DROP COLUMN IF EXISTS sold_by_account_code;

ALTER TABLE scm.acc_settlement_rows
  ADD COLUMN IF NOT EXISTS sold_by_account_code TEXT NULL;

COMMENT ON COLUMN scm.acc_settlement_rows.sold_by_account_code IS
  'Set when the line was confirmed as the sale of a company with no books here (SETTLEFOR-<row id>): the account kept for it. Null otherwise, and null when sold_by_company_id is set.';

-- Let PostgREST see the new column without a manual reload.
NOTIFY pgrst, 'reload schema';
