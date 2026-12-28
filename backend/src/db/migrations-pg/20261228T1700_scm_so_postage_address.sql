-- 20261228T1700_scm_so_postage_address.sql
-- REVERSAL:
--   Revert the code first (Convert to postage, Courier Shipment and the TMS postage drafts read this column). Then:
--     ALTER TABLE scm.mfg_sales_orders DROP COLUMN IF EXISTS postage_address;
--   The typed parcel addresses go with the column; postage DOs already made and scm.mfg_so_audit_log keep theirs.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-28): an order that already has a DO or an invoice keeps its address, and so do those DOs. An
-- address corrected in Convert to postage is then used for the parcel only. Empty = the parcel uses the order's address.
--
-- Additive, nullable, no default, no row written.
-- RE-CHECK THE NUMBER AT MERGE.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_orders ADD COLUMN IF NOT EXISTS postage_address jsonb;

COMMENT ON COLUMN scm.mfg_sales_orders.postage_address IS
  'Address of this order''s parcels when it differs from the order''s own: address1, address2, city, postcode, state, country. Set by Convert to postage, cleared by its undo.';

NOTIFY pgrst, 'reload schema';
