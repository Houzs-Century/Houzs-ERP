-- 20261222T0900_scm_stock_adjustment_cancel.sql
--
-- WHY. HC-0294 (owner 2026-12-21): a stock adjustment can be cancelled, which
-- puts its stock back exactly where it came from, and a cancelled one can be
-- reopened, which posts its lines again. The document needs a status and who,
-- when and why it was cancelled.
--
--   status         POSTED (shown "Confirmed") or CANCELLED. Every existing row
--                  is POSTED. The constant default keeps ADD COLUMN metadata-only.
--   cancelled_at   when it was cancelled; NULL while posted.
--   cancelled_by   who cancelled it (staff or auth user id); NULL while posted.
--   cancel_reason  the reason typed on Cancel; NULL while posted.
--
-- Staging already holds status / cancelled_at / cancelled_by from #6240's
-- 20261203T1000 (never merged); IF NOT EXISTS makes this a no-op there for those
-- three. Additive, idempotent, schema-qualified, no backfill. RE-CHECK THE
-- NUMBER AT MERGE.
--
-- REVERSAL:
--   ALTER TABLE scm.stock_adjustments DROP CONSTRAINT IF EXISTS stock_adjustments_status_check;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS cancel_reason;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS cancelled_by;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS cancelled_at;
--   ALTER TABLE scm.stock_adjustments DROP COLUMN IF EXISTS status;
--   Revert the code first (the cancel / reopen routes and the status reads in
--   inventory-adjustments.ts and adjustment-po-receipts.ts). A cancelled
--   document keeps its reversing movements (the ledger is history); dropping the
--   column loses only the CANCELLED label, so read the INVENTORY_ADJUSTMENT
--   CANCEL audit rows first if those documents must be re-labelled.
--   GRANTS: none to re-apply (columns on an existing table).

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'POSTED';

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS cancelled_by uuid;

ALTER TABLE scm.stock_adjustments
  ADD COLUMN IF NOT EXISTS cancel_reason text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_adjustments_status_check') THEN
    ALTER TABLE scm.stock_adjustments
      ADD CONSTRAINT stock_adjustments_status_check CHECK (status IN ('POSTED', 'CANCELLED'));
  END IF;
END $$;
