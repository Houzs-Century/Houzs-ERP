-- 20261214T2100_scm_stock_transfer_needs_delivery.sql
--
-- WHY. Owner 2026-12-14 (option B): stock transfers and Delivery Planning are
-- two separate lines today, so nobody on the Logistic side is told that a
-- transfer needs a lorry. Purchasing now answers "Needs lorry: Yes / No" when
-- posting a transfer, and a Yes transfer is shown to the Logistic Admin in a
-- pop-up until a Delivery Planning job is tied to it.
--
-- 1. needs_delivery: true / false as answered at posting. NULL on every
--    transfer that exists today and on any posted by a client that did not
--    ask, so the waiting list starts empty.
-- 2. The position capability scm.transfer.arrange_delivery, seeded to the
--    Logistic Admin position (slug `logistic`), owner's pick. Other positions
--    are ticked in Team > Roles & Permissions.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DELETE FROM public.position_capabilities WHERE capability = 'scm.transfer.arrange_delivery';
--   DROP INDEX IF EXISTS scm.idx_stock_transfers_needs_delivery;
--   ALTER TABLE scm.stock_transfers DROP COLUMN IF EXISTS needs_delivery;
--   Revert the code first. GRANTS: none to re-apply (a column on an existing table).

SET LOCAL lock_timeout = '5s';

ALTER TABLE scm.stock_transfers
  ADD COLUMN IF NOT EXISTS needs_delivery BOOLEAN;

CREATE INDEX IF NOT EXISTS idx_stock_transfers_needs_delivery
  ON scm.stock_transfers (company_id)
  WHERE needs_delivery AND status = 'POSTED';

INSERT INTO public.position_capabilities (position_id, capability)
SELECT p.id, 'scm.transfer.arrange_delivery'
FROM public.positions p
WHERE p.slug = 'logistic'
ON CONFLICT (position_id, capability) DO NOTHING;

NOTIFY pgrst, 'reload schema';
