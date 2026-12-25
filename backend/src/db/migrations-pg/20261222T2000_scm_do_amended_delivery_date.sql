-- 20261222T2000_scm_do_amended_delivery_date.sql
-- REVERSAL:
--   Revert the code first (the Delivery Planning board, its schedule / date writes, the packing
--   list day and the 3PL portal read this column). Then:
--     ALTER TABLE scm.delivery_orders DROP COLUMN IF EXISTS amended_delivery_date;
--   The dates typed on a split row go with the column; the sales order's own dates are untouched.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-22, 「1 - SO, need open 2 row in delivery planning」, his pick 「用跟 DO 分行」,
-- then 「同意，先跑 staging」): a sales order delivered in more than one trip shows one Delivery
-- Planning row per delivery order, each with its own date, lorry and crew.
--
-- WHAT THIS CHANGES, no row written:
--   scm.delivery_orders.amended_delivery_date: the delivery date planned for this delivery order
--   alone. Empty = it follows the sales order's delivery date, as every delivery order does today.
--
-- Additive, nullable, no default, re-runnable. The runner owns the transaction.
-- RE-CHECK THE NUMBER AT MERGE.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.delivery_orders ADD COLUMN IF NOT EXISTS amended_delivery_date date;

COMMENT ON COLUMN scm.delivery_orders.amended_delivery_date IS
  'Delivery date planned for this delivery order alone (Delivery Planning, one row per DO); empty = follows the sales order.';

NOTIFY pgrst, 'reload schema';
