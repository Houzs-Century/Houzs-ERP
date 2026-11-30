-- 20261129T1000_scm_packing_scan_companies.sql
--
-- WHY. Owner, 2026-11-29: one lorry carries Houzs and 2990 delivery orders, and
-- its packing list (a cross-company TMS view) printed with NO QR, because the
-- mint refused any DO outside the active company. One QR must cover both.
--
-- WHAT CHANGES on scm.packing_scan_sets:
--   company_ids  the companies whose DOs this sheet may move. Written at print
--                time from the DOs' own companies, and only when the printing
--                user is granted every one of them. NULL on existing rows means
--                company_id alone, which is what they were minted under.
-- company_id stays the row's owner (the company the sheet was printed from).
-- The public scan writes each DO under that DO's own company, and only when the
-- company is in this list, so a sheet never moves books its printer could not.
--
-- SAFE ON PRODUCTION: one nullable column, no rewrite, no data written.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP INDEX IF EXISTS scm.idx_packing_scan_sets_company_ids;
--   ALTER TABLE scm.packing_scan_sets DROP CONSTRAINT IF EXISTS packing_scan_sets_company_ids_owner;
--   ALTER TABLE scm.packing_scan_sets DROP COLUMN IF EXISTS company_ids;
--   Reverting makes a cross-company sheet load only its owner company's DOs.

ALTER TABLE scm.packing_scan_sets ADD COLUMN IF NOT EXISTS company_ids BIGINT[] NULL;

ALTER TABLE scm.packing_scan_sets DROP CONSTRAINT IF EXISTS packing_scan_sets_company_ids_owner;
ALTER TABLE scm.packing_scan_sets ADD CONSTRAINT packing_scan_sets_company_ids_owner
  CHECK (company_ids IS NULL OR company_id = ANY (company_ids));

CREATE INDEX IF NOT EXISTS idx_packing_scan_sets_company_ids
  ON scm.packing_scan_sets USING GIN (company_ids);
