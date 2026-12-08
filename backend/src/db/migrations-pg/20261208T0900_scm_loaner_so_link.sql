-- 20261208T0900_scm_loaner_so_link.sql
--
-- WHY. Consignment Orders / Notes are LOANER documents: goods lent to a customer
-- while they wait for the item they bought on a Sales Order (owner 2026-12-07,
-- "A+C"). Each CO line and CN line may name the SO line it serves, so the SO,
-- CO and CN detail pages and the Relationship Map can show "Loaner out: <CN>".
-- NULL = not linked (every existing line). Display and traceability only: the
-- link moves no stock and decides no allocation.
--
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP INDEX IF EXISTS scm.idx_consignment_so_items_so_item;
--   DROP INDEX IF EXISTS scm.idx_consignment_do_items_so_item;
--   ALTER TABLE scm.consignment_sales_order_items DROP COLUMN IF EXISTS so_item_id;
--   ALTER TABLE scm.consignment_delivery_order_items DROP COLUMN IF EXISTS so_item_id;
--   Dropping loses only the typed links; no other table reads them.

ALTER TABLE scm.consignment_sales_order_items
  ADD COLUMN IF NOT EXISTS so_item_id UUID NULL REFERENCES scm.mfg_sales_order_items(id) ON DELETE SET NULL;
ALTER TABLE scm.consignment_delivery_order_items
  ADD COLUMN IF NOT EXISTS so_item_id UUID NULL REFERENCES scm.mfg_sales_order_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_consignment_so_items_so_item
  ON scm.consignment_sales_order_items (so_item_id) WHERE so_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_consignment_do_items_so_item
  ON scm.consignment_delivery_order_items (so_item_id) WHERE so_item_id IS NOT NULL;
