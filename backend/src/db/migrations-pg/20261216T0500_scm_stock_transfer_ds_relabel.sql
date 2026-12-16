-- 20261216T0500_scm_stock_transfer_ds_relabel.sql
-- REVERSAL: ALTER TABLE scm.stock_transfers DROP CONSTRAINT IF EXISTS stock_transfers_not_same_wh;
--           ALTER TABLE scm.stock_transfers ADD CONSTRAINT stock_transfers_not_same_wh
--             CHECK (from_warehouse_id <> to_warehouse_id) NOT VALID;
--           ALTER TABLE scm.stock_transfers DROP COLUMN IF EXISTS ds_relabel;
--           (NOT VALID because DS relabel rows with one warehouse may exist by then; cancel them
--           first if the old check must validate.) No grants change: a column and a CHECK carry none.
--
-- DS numbers (owner 2026-12-15), follow-up to 20261216T0400 (renamed from T0100/T0200/T0300 at merge so they sort after main's 20261216T0100_scm_upgrade_price_changes; all three are idempotent).
--
-- WHY
--   Giving a piece its DS number, or taking it off again before a return to supplier, is a
--   stock transfer inside ONE warehouse: one unit leaves its batch and comes back under the DS
--   number (fn_stock_transfer_apply, relabel_batch_no). The table-level CHECK
--   stock_transfers_not_same_wh refuses every transfer whose two warehouses are the same, so the
--   relabel failed on staging with a 500. The route already allows the same warehouse only when
--   every line gives or takes off a DS number.
--
-- WHAT
--   stock_transfers.ds_relabel (default false). The CHECK becomes: two different warehouses, or a
--   DS relabel. Every existing row has two different warehouses, so the new CHECK validates.
ALTER TABLE scm.stock_transfers ADD COLUMN IF NOT EXISTS ds_relabel boolean NOT NULL DEFAULT false;
ALTER TABLE scm.stock_transfers DROP CONSTRAINT IF EXISTS stock_transfers_not_same_wh;
ALTER TABLE scm.stock_transfers ADD CONSTRAINT stock_transfers_not_same_wh
  CHECK (from_warehouse_id <> to_warehouse_id OR ds_relabel);
