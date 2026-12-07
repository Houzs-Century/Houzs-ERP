-- 20261207T1900_scm_consignment_supplier_billings.sql
--
-- WHY. Supplier-owned consignment goods (PC Order -> PC Receive) are sold on a
-- Sales Order and shipped on a Delivery Order. The business then asks the
-- supplier to invoice those units (owner 2026-12-07). Which units were sold is
-- derived from the stock ledger at read time (scm/lib/consignment-sold-trace.ts);
-- the one fact the ledger cannot hold is "the supplier has invoiced this": the
-- Purchase Invoice those sold units were converted into (owner 2026-12-07,
-- "convert to PI like GRN -> PI"). That is all this table stores.
--
-- A ROW = one sold row (delivery order + item + variant + PC Receive, `row_key`)
-- billed on a Purchase Invoice. Deleting the row (the PI is cancelled) puts it
-- back to "To bill". No backfill: every existing sale starts as "To bill".
--
-- company_id is bigint because public.companies.id is bigint (mig 0083).
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.consignment_supplier_billings;
--   Dropping it loses the supplier invoice numbers typed in; every sold row then
--   reads "To bill" again. No other table reads it.

CREATE TABLE IF NOT EXISTS scm.consignment_supplier_billings (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           BIGINT NOT NULL REFERENCES public.companies(id),
  row_key              TEXT NOT NULL,
  delivery_order_id    UUID NOT NULL REFERENCES scm.delivery_orders(id) ON DELETE CASCADE,
  item_code            TEXT NOT NULL,
  variant_key          TEXT NOT NULL DEFAULT '',
  pc_receive_id        UUID NULL REFERENCES scm.purchase_consignment_receives(id),
  qty                  INTEGER NOT NULL CHECK (qty > 0),
  supplier_invoice_no  TEXT NOT NULL CHECK (length(btrim(supplier_invoice_no)) > 0),
  invoiced_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  invoiced_by          UUID NULL,
  purchase_invoice_id  UUID NULL,
  CONSTRAINT consignment_supplier_billings_row_uniq UNIQUE (company_id, row_key)
);

-- A database that ran an earlier draft of this table has no purchase_invoice_id yet.
ALTER TABLE scm.consignment_supplier_billings ADD COLUMN IF NOT EXISTS purchase_invoice_id UUID NULL;

CREATE INDEX IF NOT EXISTS idx_consignment_supplier_billings_do
  ON scm.consignment_supplier_billings (delivery_order_id);
CREATE INDEX IF NOT EXISTS idx_consignment_supplier_billings_pi
  ON scm.consignment_supplier_billings (purchase_invoice_id);
CREATE INDEX IF NOT EXISTS idx_consignment_supplier_billings_receive
  ON scm.consignment_supplier_billings (pc_receive_id);

ALTER TABLE scm.consignment_supplier_billings ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.consignment_supplier_billings TO service_role;
  END IF;
END
$grant$;
