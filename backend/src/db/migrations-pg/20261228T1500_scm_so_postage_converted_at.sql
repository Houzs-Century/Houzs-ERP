-- 20261228T1500_scm_so_postage_converted_at.sql
-- REVERSAL:
--   Revert the code first (Postage Planning, Courier Shipment, stock allocation and MRP read this column). Then:
--     ALTER TABLE scm.mfg_sales_orders DROP COLUMN IF EXISTS postage_converted_at;
--   Which orders were converted goes with the column; the history rows in scm.mfg_so_audit_log stay.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (TMS Phase 1, "Convert to postage"): staff send an accessories-only order to Courier Shipment without waiting
-- for the customer to confirm the address. Empty = not converted. Who converted it is in the order's history.
--
-- Additive, nullable, no default, no row written.
-- RE-CHECK THE NUMBER AT MERGE.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_orders ADD COLUMN IF NOT EXISTS postage_converted_at timestamptz;

COMMENT ON COLUMN scm.mfg_sales_orders.postage_converted_at IS
  'When staff converted this order to postage (Postage Planning); empty = not converted, or moved back.';

NOTIFY pgrst, 'reload schema';
