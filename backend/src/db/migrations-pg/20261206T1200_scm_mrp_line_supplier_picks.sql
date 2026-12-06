-- 20261206T1200_scm_mrp_line_supplier_picks.sql
--
-- WHY. On the MRP page a purchaser changes the supplier of a shortage line in
-- the per-line dropdown. The pick lived only in the browser, so the next time
-- anyone opened MRP the dropdown was back on the default supplier (owner
-- report 2026-12-06). The pick is business data every purchaser must see, so it
-- is stored here.
--
-- A ROW = the supplier chosen for ONE sales order line on MRP. The page reads
-- these rows itself (GET /api/scm/mrp-supplier-picks), so a pick shows at once,
-- not after the next MRP snapshot. Resolution on the page: saved pick, then the
-- NB rule supplier, then the SKU's main supplier.
--
-- The row is kept when a PO is raised: a line on a PO is no longer a shortage
-- line, so the pick is not shown; if that PO is cancelled the line comes back
-- with the purchaser's last choice.
--
-- company_id is bigint because public.companies.id is bigint (mig 0083).
-- No backfill, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.mrp_line_supplier_picks;
--   Dropping it returns every MRP line to its default supplier; no other table
--   reads it.

CREATE TABLE IF NOT EXISTS scm.mrp_line_supplier_picks (
  so_item_id   UUID PRIMARY KEY REFERENCES scm.mfg_sales_order_items(id) ON DELETE CASCADE,
  company_id   BIGINT NOT NULL REFERENCES public.companies(id),
  supplier_id  UUID NOT NULL REFERENCES scm.suppliers(id) ON DELETE CASCADE,
  set_by       UUID NULL,
  set_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mrp_line_supplier_picks_company
  ON scm.mrp_line_supplier_picks (company_id);
CREATE INDEX IF NOT EXISTS idx_mrp_line_supplier_picks_supplier
  ON scm.mrp_line_supplier_picks (supplier_id);

-- Like every scm table (mig 0061): RLS on with no policy, so only the service
-- role the Worker uses reads or writes it.
ALTER TABLE scm.mrp_line_supplier_picks ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.mrp_line_supplier_picks TO service_role;
  END IF;
END
$grant$;

COMMENT ON TABLE scm.mrp_line_supplier_picks IS
  'The supplier a purchaser chose for one sales order line on the MRP page. '
  'See scm/routes/mrp-supplier-picks.ts.';

NOTIFY pgrst, 'reload schema';
