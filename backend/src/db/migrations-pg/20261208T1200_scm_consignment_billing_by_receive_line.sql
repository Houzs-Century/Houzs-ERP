-- 20261208T1200_scm_consignment_billing_by_receive_line.sql
--
-- WHY. Owner 2026-12-08: a Purchase Consignment Receive converts to a Purchase
-- Invoice like GRN -> PI, from the receive itself (its sold units, never twice).
-- Such a billing is made per PC Receive LINE, not per delivery order, so
-- `delivery_order_id` can be empty and the receive line is recorded. The
-- double-billing guard reads both kinds: billed per receive line = sold-row
-- marks of that line + receive-line marks, never more than the line sold.
--
-- A receive-line mark has row_key `rcvitem|<receive item id>|<purchase invoice id>`,
-- so the existing UNIQUE (company_id, row_key) still holds.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DELETE FROM scm.consignment_supplier_billings WHERE delivery_order_id IS NULL;
--   ALTER TABLE scm.consignment_supplier_billings ALTER COLUMN delivery_order_id SET NOT NULL;
--   DROP INDEX IF EXISTS scm.idx_consignment_supplier_billings_receive_item;
--   ALTER TABLE scm.consignment_supplier_billings DROP COLUMN IF EXISTS pc_receive_item_id;
--   The delete forgets which receive lines were billed on receipt; those units read "To bill" again.

ALTER TABLE scm.consignment_supplier_billings ALTER COLUMN delivery_order_id DROP NOT NULL;
ALTER TABLE scm.consignment_supplier_billings ADD COLUMN IF NOT EXISTS pc_receive_item_id UUID NULL;

CREATE INDEX IF NOT EXISTS idx_consignment_supplier_billings_receive_item
  ON scm.consignment_supplier_billings (pc_receive_item_id);
