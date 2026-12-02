-- 20261202T2300_scm_stock_adjustment_cancel.sql
-- REVERSAL:
--   ALTER TABLE scm.stock_adjustments DROP CONSTRAINT IF EXISTS stock_adjustments_status_check;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS cancelled_by;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS cancelled_at;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS status;
--   Revert the code first (POST /inventory/adjustments/:id/cancel and the
--   status read in inventory-adjustments.ts). A document already cancelled
--   keeps its reversing movements (the ledger is history); dropping the column
--   only loses the CANCELLED label, so re-label those documents by hand from
--   the INVENTORY_ADJUSTMENT CANCEL audit rows before dropping.
--   GRANTS: none to re-apply (columns on an existing table).
--
-- WHAT THIS CHANGES: a status on the stock adjustment document (POSTED or
--   CANCELLED) and who / when cancelled it. Every existing row is POSTED. The
--   constant default makes the ADD COLUMN metadata-only (no table rewrite).
--
-- Plain words (owner 2026-12-02, 4A): a stock adjustment can be cancelled. The
-- cancel puts every unit back exactly where it came from (same lots, same
-- racks) and is refused when the goods it added were already used.

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'POSTED';

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS cancelled_by uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_adjustments_status_check') THEN
    ALTER TABLE scm.stock_adjustments
      ADD CONSTRAINT stock_adjustments_status_check CHECK (status IN ('POSTED', 'CANCELLED'));
  END IF;
END $$;
