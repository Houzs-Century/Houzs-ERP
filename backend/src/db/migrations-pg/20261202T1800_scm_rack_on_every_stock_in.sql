-- 20261202T0900_scm_rack_on_every_stock_in.sql
-- REVERSAL:
--   ALTER TABLE scm.stock_adjustment_lines DROP COLUMN IF EXISTS rack_id;
--   ALTER TABLE scm.stock_transfer_lines   DROP COLUMN IF EXISTS rack_id;
--   ALTER TABLE scm.delivery_return_items  DROP COLUMN IF EXISTS rack_id;
--   Revert the code first (scm/lib/doc-rack-sync.ts and its callers in
--   inventory-adjustments.ts, stock-transfers.ts, delivery-returns.ts). Goods
--   already placed on racks stay where they were put: the rack ledger rows
--   (scm.warehouse_rack_items / _movements) are history, not derived from
--   these columns. GRANTS: none to re-apply (columns on existing tables).
--
-- WHAT THIS CHANGES: three nullable columns, no data written, no default, so
--   the ALTERs are metadata-only and take no table rewrite.
--
-- 白话（老板 2026-12-02：每个入库的地方都要能记 rack，不然 DO 拉不到 rack）。
-- 库存调整（增加）、仓库调拨（收货的一边）、退货单，每一行都可以选一个货架；
-- 过账时货就放到那个货架上，DO 可以把货架带出来。货架不是必填。
--
-- ON DELETE SET NULL: deleting a rack must not delete a document line.

ALTER TABLE scm.stock_adjustment_lines
  ADD COLUMN IF NOT EXISTS rack_id uuid REFERENCES scm.warehouse_racks(id) ON DELETE SET NULL;

ALTER TABLE scm.stock_transfer_lines
  ADD COLUMN IF NOT EXISTS rack_id uuid REFERENCES scm.warehouse_racks(id) ON DELETE SET NULL;

ALTER TABLE scm.delivery_return_items
  ADD COLUMN IF NOT EXISTS rack_id uuid REFERENCES scm.warehouse_racks(id) ON DELETE SET NULL;
