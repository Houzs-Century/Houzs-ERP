-- 20261130T1200_acc_money_at_company.sql
--
-- WHY. Owner 2026-11-30: a 2990 customer's money that landed with Houzs (a
-- transfer into Houzs's bank, or a swipe on Houzs's terminal) comes back to
-- 2990 later by one transfer from Houzs, and 2990's bank statement has to tally
-- by itself — 「我到时要自动tally」. Houzs's reconciliation runs behind 2990's
-- (「主要是2990 的merchant recon 和 bank recon 会比houzs的快」), so 2990 says
-- which of its payments are with Houzs, on its own screen, and the transfer
-- from Houzs is booked whole to one account: what is left on it is what one
-- company still owes the other. Then 「好，照这样做」.
--
-- Three things:
--   1. 2990's account for Houzs Century: 350-0110 LOAN TO RELATED PARTY - HOUZS
--      CENTURY SDN. BHD. (Houzs keeps 350-0070 for 2990 already), and the link
--      2990 -> Houzs on it in scm.acc_company_links. Only where both companies
--      exist.
--   2. scm.acc_money_at_company — one row per customer payment (SOPAY = an
--      order's, SIPAY = an invoice's) whose money the other company holds: the
--      account it was moved off (the bank a transfer was booked to, or a card
--      payment's clearing account), the link account it now sits on, what the
--      other company's acquirer kept of a card payment, and the journal that
--      moved it (acc/money-at-company.ts). A transfer's receipt is booked again
--      onto the link account; a card payment's clearing is emptied by a
--      SETTLEAT journal.
--   3. One payment, one settler: a payment held here cannot be taken by a
--      merchant report line (acc_settlement_matches) or a bank movement
--      (acc_bank_card_settlements), and the other way round — refused with
--      23505, as those two tables already refuse each other.
--
-- MULTI-COMPANY. company_id on every row; the routes read and write the active
-- company's rows only.
--
-- HOUSE STYLE. Additive, idempotent, schema-qualified. RE-CHECK THE NUMBER AT
-- MERGE.
--
-- REVERSAL: put every such payment back first (Payments not matched yet, Money
-- at another company, Undo), so each receipt is back on its bank and each
-- SETTLEAT journal is reversed; undo every bank movement booked to 350-0110 on
-- Bank Recon; then:
--   DROP TRIGGER IF EXISTS acc_settlement_match_not_at_company ON scm.acc_settlement_matches;
--   DROP TRIGGER IF EXISTS acc_bank_card_not_at_company ON scm.acc_bank_card_settlements;
--   DROP FUNCTION IF EXISTS scm.acc_payment_not_at_company();
--   DROP TABLE IF EXISTS scm.acc_money_at_company;
--   DROP FUNCTION IF EXISTS scm.acc_money_at_company_not_settled();
--   DELETE FROM scm.acc_company_links l USING public.companies t
--    WHERE l.company_id = t.id AND t.code = '2990' AND l.account_code = '350-0110';
--   DELETE FROM scm.accounts a USING public.companies t
--    WHERE a.company_id = t.id AND t.code = '2990' AND a.account_code = '350-0110'
--      AND NOT EXISTS (SELECT 1 FROM scm.journal_entry_lines jl WHERE jl.company_id = t.id AND jl.account_code = '350-0110');

-- ── 1. 2990's account for Houzs, and the link on it ─────────────────────────
INSERT INTO scm.accounts (company_id, account_code, account_name, account_type, parent_code, is_active, acc_money, section, needs_event)
SELECT t.id, '350-0110', 'LOAN TO RELATED PARTY - HOUZS CENTURY SDN. BHD.', 'ASSET', '350-0000', true, false, 'CURRENT ASSETS', false
  FROM public.companies t
 WHERE t.code = '2990'
   AND EXISTS (SELECT 1 FROM public.companies h WHERE h.code = 'HOUZS')
ON CONFLICT (company_id, account_code) DO NOTHING;

INSERT INTO scm.acc_company_links (company_id, other_company_id, account_code)
SELECT t.id, h.id, '350-0110'
  FROM public.companies t
  JOIN public.companies h ON h.code = 'HOUZS'
 WHERE t.code = '2990'
   AND EXISTS (SELECT 1 FROM scm.accounts a WHERE a.company_id = t.id AND a.account_code = '350-0110')
ON CONFLICT (company_id, other_company_id) DO NOTHING;

-- ── 2. The payments whose money the other company holds ────────────────────
CREATE TABLE IF NOT EXISTS scm.acc_money_at_company (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id         BIGINT NOT NULL REFERENCES public.companies(id),
  other_company_id   BIGINT NOT NULL REFERENCES public.companies(id),
  payment_source     TEXT NOT NULL,
  payment_id         TEXT NOT NULL,
  doc_no             TEXT NULL,
  kind               TEXT NOT NULL,
  gross_sen          BIGINT NOT NULL,
  charge_sen         BIGINT NOT NULL DEFAULT 0,
  from_account_code  TEXT NOT NULL,
  link_account_code  TEXT NOT NULL,
  other_line_id      BIGINT NULL,
  je_no              TEXT NULL,
  created_by         TEXT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT acc_money_at_source CHECK (payment_source IN ('SOPAY', 'SIPAY')),
  CONSTRAINT acc_money_at_kind CHECK (kind IN ('transfer', 'card')),
  CONSTRAINT acc_money_at_gross CHECK (gross_sen > 0),
  CONSTRAINT acc_money_at_charge CHECK (charge_sen >= 0 AND charge_sen < gross_sen),
  CONSTRAINT acc_money_at_not_self CHECK (company_id <> other_company_id),
  CONSTRAINT acc_money_at_payment_once UNIQUE (payment_source, payment_id)
);

CREATE INDEX IF NOT EXISTS idx_acc_money_at_company_company
  ON scm.acc_money_at_company (company_id, other_company_id);

ALTER TABLE scm.acc_money_at_company ENABLE ROW LEVEL SECURITY;

-- ── 3. One payment, one settler ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION scm.acc_money_at_company_not_settled() RETURNS trigger
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM scm.acc_settlement_matches m
              WHERE m.payment_source = NEW.payment_source AND m.payment_id = NEW.payment_id) THEN
    RAISE EXCEPTION 'payment_on_merchant_report: % % is held by a merchant report line', NEW.payment_source, NEW.payment_id
      USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM scm.acc_bank_card_settlements b
              WHERE b.payment_source = NEW.payment_source AND b.payment_id = NEW.payment_id) THEN
    RAISE EXCEPTION 'payment_taken_by_bank: % % was taken in by a bank movement', NEW.payment_source, NEW.payment_id
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS acc_money_at_company_not_settled ON scm.acc_money_at_company;
CREATE TRIGGER acc_money_at_company_not_settled
  BEFORE INSERT OR UPDATE OF payment_source, payment_id ON scm.acc_money_at_company
  FOR EACH ROW EXECUTE FUNCTION scm.acc_money_at_company_not_settled();

CREATE OR REPLACE FUNCTION scm.acc_payment_not_at_company() RETURNS trigger
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM scm.acc_money_at_company a
              WHERE a.payment_source = NEW.payment_source AND a.payment_id = NEW.payment_id) THEN
    RAISE EXCEPTION 'payment_at_other_company: % % is marked as money another company holds', NEW.payment_source, NEW.payment_id
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS acc_settlement_match_not_at_company ON scm.acc_settlement_matches;
CREATE TRIGGER acc_settlement_match_not_at_company
  BEFORE INSERT OR UPDATE OF payment_source, payment_id ON scm.acc_settlement_matches
  FOR EACH ROW EXECUTE FUNCTION scm.acc_payment_not_at_company();

DROP TRIGGER IF EXISTS acc_bank_card_not_at_company ON scm.acc_bank_card_settlements;
CREATE TRIGGER acc_bank_card_not_at_company
  BEFORE INSERT OR UPDATE OF payment_source, payment_id ON scm.acc_bank_card_settlements
  FOR EACH ROW EXECUTE FUNCTION scm.acc_payment_not_at_company();

-- ── Grants ──────────────────────────────────────────────────────────────────
-- Read and written by the Worker through PostgREST as the service role, like the
-- rest of the acc tables.
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.acc_money_at_company TO service_role;
  END IF;
END
$grant$;

COMMENT ON TABLE scm.acc_money_at_company IS
  'Customer payments (SOPAY/SIPAY) whose money another company holds — a transfer into its bank or a swipe on its '
  'terminal: moved off their bank or card clearing onto the link account (scm.acc_company_links). See acc/money-at-company.ts.';

-- Let PostgREST see the new table without a manual reload.
NOTIFY pgrst, 'reload schema';
