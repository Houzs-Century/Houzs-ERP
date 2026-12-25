-- 20261214T1900_scm_stock_transfer_acknowledge.sql
--
-- WHY. Owner 2026-12-14: Purchasing posts a stock transfer (a showroom display
-- piece moved to the Balakong warehouse for a sales order) and the stock is in
-- the receiving warehouse on paper at once; nobody on the Logistic side says
-- the goods arrived. A posted transfer now waits for one acknowledgement.
--
-- 1. ack_required: true on every transfer created from now on. Transfers that
--    exist today keep false, so the waiting list starts empty.
-- 2. acknowledged_at / acknowledged_by / acknowledged_by_name: who confirmed
--    the goods arrived and when. Stock and cost are not touched by it.
-- 3. The position capability scm.transfer.acknowledge, seeded to the Logistic
--    Admin position (slug `logistic`), owner's pick. Other positions are
--    ticked in Team > Roles & Permissions.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DELETE FROM public.position_capabilities WHERE capability = 'scm.transfer.acknowledge';
--   DROP INDEX IF EXISTS scm.idx_stock_transfers_awaiting_ack;
--   ALTER TABLE scm.stock_transfers DROP COLUMN IF EXISTS acknowledged_by_name,
--     DROP COLUMN IF EXISTS acknowledged_by, DROP COLUMN IF EXISTS acknowledged_at,
--     DROP COLUMN IF EXISTS ack_required;
--   Revert the code first. GRANTS: none to re-apply (columns on an existing table).

SET LOCAL lock_timeout = '5s';

ALTER TABLE scm.stock_transfers
  ADD COLUMN IF NOT EXISTS ack_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS acknowledged_by BIGINT,
  ADD COLUMN IF NOT EXISTS acknowledged_by_name TEXT;

CREATE INDEX IF NOT EXISTS idx_stock_transfers_awaiting_ack
  ON scm.stock_transfers (company_id)
  WHERE ack_required AND acknowledged_at IS NULL AND status = 'POSTED';

INSERT INTO public.position_capabilities (position_id, capability)
SELECT p.id, 'scm.transfer.acknowledge'
FROM public.positions p
WHERE p.slug = 'logistic'
ON CONFLICT (position_id, capability) DO NOTHING;

NOTIFY pgrst, 'reload schema';
