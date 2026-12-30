-- 20261230T1100_scm_so_postage_address_reply.sql
-- REVERSAL:
--   Revert the code first (the chat callback, Postage Planning, Convert to postage and Courier Shipment use these columns). Then:
--     ALTER TABLE scm.mfg_sales_orders DROP COLUMN IF EXISTS postage_customer_reply, DROP COLUMN IF EXISTS postage_address_status;
--   Which addresses customers confirmed goes with the columns; scm.wa_message_log and scm.mfg_so_audit_log keep their words.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (TMS Phase 1, Backend requirements section 5): a customer answers the Postage Confirm WhatsApp. The order then says
-- whether the address is confirmed or has to be updated by staff, and keeps the customer's own words.
--
-- Additive, nullable, no default, no row written.
-- RE-CHECK THE NUMBER AT MERGE.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_orders
  ADD COLUMN IF NOT EXISTS postage_address_status text
    CONSTRAINT mfg_so_postage_address_status_check CHECK (postage_address_status IN ('CONFIRMED', 'TO_UPDATE')),
  ADD COLUMN IF NOT EXISTS postage_customer_reply jsonb;

COMMENT ON COLUMN scm.mfg_sales_orders.postage_address_status IS
  'CONFIRMED = the customer confirmed or gave the parcel address, or staff confirmed it by hand; TO_UPDATE = the customer''s reply needs staff; empty = no reply.';
COMMENT ON COLUMN scm.mfg_sales_orders.postage_customer_reply IS
  'The customer''s last answer to Postage Confirm: at, event, words (as sent), problem (why staff must look), fields.';

NOTIFY pgrst, 'reload schema';
