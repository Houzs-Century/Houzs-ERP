-- ----------------------------------------------------------------------------
-- A purchase consignment return says whether the supplier sends a replacement.
--
-- WHY. The PC Order recount nets every PC Return off the order line, so an order
-- received in full fell back to SUBMITTED / PARTIALLY_RECEIVED and sat in the
-- outstanding list and in MRP's incoming supply once its goods went back because
-- they were sold or the display changed. HC-0221 (20261110T1300) fixed the same
-- thing for the owned purchase return; this is its consignment twin.
--
-- WHAT CHANGES.
--   1. scm.purchase_consignment_returns.supplier_replaces -- false (the default,
--      and every existing row): the returned units do not re-open the PC Order.
--      true: they do. The default differs from purchase_returns on purpose: a
--      display piece going back is the ordinary case here.
--   2. scm.purchase_consignment_receive_items.returned_closed_qty -- the part of
--      returned_qty that went back with no replacement. returned_qty itself, the
--      stock ledger and the returnable cap are unchanged.
--   3. Backfill: returned_closed_qty from the live returns, then received_qty and
--      status of ONLY the PC Orders that have such a return, by the same rule as
--      recomputePcoReceived. An order with no return is not touched. received_at,
--      when it was cleared, comes back as the last live receive's posting time.
--
-- REVERSAL: put the old numbers back first, then drop the columns:
--   UPDATE scm.purchase_consignment_order_items oi SET received_qty = GREATEST(0, oi.received_qty - x.closed)
--     FROM (SELECT ri.pc_order_item_id AS id, SUM(ri.returned_closed_qty)::int AS closed
--             FROM scm.purchase_consignment_receive_items ri JOIN scm.purchase_consignment_receives r ON r.id = ri.pc_receive_id
--            WHERE ri.returned_closed_qty > 0 AND r.status::text <> 'CANCELLED' GROUP BY 1) x WHERE x.id = oi.id;
--   ALTER TABLE scm.purchase_consignment_receive_items DROP COLUMN IF EXISTS returned_closed_qty;
--   ALTER TABLE scm.purchase_consignment_returns DROP COLUMN IF EXISTS supplier_replaces;
--   Order status and received_at: from the row list kept with the release, or by
--   the previous code's next recount of each order.
-- RE-RUN: ADD COLUMN IF NOT EXISTS; the backfill derives every value from the
--   documents, so a second run changes nothing.
-- ----------------------------------------------------------------------------

ALTER TABLE scm.purchase_consignment_returns ADD COLUMN IF NOT EXISTS supplier_replaces boolean NOT NULL DEFAULT false;
ALTER TABLE scm.purchase_consignment_receive_items ADD COLUMN IF NOT EXISTS returned_closed_qty integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN scm.purchase_consignment_returns.supplier_replaces IS
  'true = the supplier sends a replacement, so the returned units re-open the PC Order line; false = they do not (sold, display change).';
COMMENT ON COLUMN scm.purchase_consignment_receive_items.returned_closed_qty IS
  'Part of returned_qty returned with no replacement (supplier_replaces = false). The PC Order recount adds it back. Written by adjustPcReceiveReturnedQty.';

UPDATE scm.purchase_consignment_receive_items ri
   SET returned_closed_qty = LEAST(ri.returned_qty, x.closed)
  FROM (SELECT i.pc_receive_item_id AS id, SUM(i.qty_returned)::int AS closed
          FROM scm.purchase_consignment_return_items i
          JOIN scm.purchase_consignment_returns t ON t.id = i.purchase_consignment_return_id
         WHERE t.status::text <> 'CANCELLED' AND NOT t.supplier_replaces AND i.pc_receive_item_id IS NOT NULL
         GROUP BY 1) x
 WHERE x.id = ri.id
   AND ri.returned_closed_qty IS DISTINCT FROM LEAST(ri.returned_qty, x.closed);

UPDATE scm.purchase_consignment_order_items oi
   SET received_qty = n.net
  FROM (SELECT ri.pc_order_item_id AS id,
               SUM(GREATEST(0, ri.qty_accepted - GREATEST(0, ri.returned_qty - ri.returned_closed_qty)))::int AS net
          FROM scm.purchase_consignment_receive_items ri
          JOIN scm.purchase_consignment_receives r ON r.id = ri.pc_receive_id
         WHERE r.status::text <> 'CANCELLED'
         GROUP BY 1
        HAVING SUM(ri.returned_closed_qty) > 0) n
 WHERE n.id = oi.id
   AND oi.received_qty IS DISTINCT FROM n.net;

WITH touched AS (
  SELECT oi.purchase_consignment_order_id AS id, MAX(r.posted_at) AS last_posted
    FROM scm.purchase_consignment_receive_items ri
    JOIN scm.purchase_consignment_receives r ON r.id = ri.pc_receive_id AND r.status::text <> 'CANCELLED'
    JOIN scm.purchase_consignment_order_items oi ON oi.id = ri.pc_order_item_id
   GROUP BY 1
  HAVING SUM(ri.returned_closed_qty) > 0
), want AS (
  SELECT t.id, t.last_posted,
         bool_and(COALESCE(oi.received_qty, 0) >= oi.qty) AS fully,
         bool_or(COALESCE(oi.received_qty, 0) > 0) AS partly
    FROM touched t JOIN scm.purchase_consignment_order_items oi ON oi.purchase_consignment_order_id = t.id
   GROUP BY 1, 2
), plan AS (
  SELECT id, last_posted, fully,
         (CASE WHEN fully THEN 'RECEIVED' WHEN partly THEN 'PARTIALLY_RECEIVED' ELSE 'SUBMITTED' END) AS status
    FROM want
)
UPDATE scm.purchase_consignment_orders o
   SET status = p.status::scm.po_status,
       received_at = CASE WHEN p.fully THEN COALESCE(o.received_at, p.last_posted, now()) END,
       updated_at = now()
  FROM plan p
 WHERE p.id = o.id
   AND o.status::text IN ('SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED')
   AND (o.status::text IS DISTINCT FROM p.status OR (p.fully AND o.received_at IS NULL));

NOTIFY pgrst, 'reload schema';
