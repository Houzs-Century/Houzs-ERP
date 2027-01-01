import { judgeKnown } from './known-allowed.mjs';

export const PO_CUTOVER_END_MS = Date.parse('2026-08-29T00:00:00+08:00');

export const PO_DRIFT_RULES = [
  {
    key: 'autocount_cutover',
    label: 'line(s) of a purchase order brought in from AutoCount on the changeover day, received quantity copied from the book, never received in the ERP',
    where: 'backend/src/services/nightlyIntegrity.ts PO_CUTOVER_END_MS; docs/autocount-remigration-runbook.md 5.4',
    limit: 109,
    unitLimit: 573,
  },
  {
    key: 'repair_return_received_back',
    label: 'line(s) received again after a repair return to the supplier',
    where: 'docs/modules/purchase-return.md: a repair is outside returned_qty, comes back as an ordinary receipt, and the return stays POSTED',
    limit: 2,
    unitLimit: 2,
  },
];

export const PO_DRIFT_SQL = `
WITH receipts AS (
  SELECT gi.purchase_order_item_id AS poi_id,
         COALESCE(SUM(GREATEST(0, COALESCE(gi.qty_accepted, 0) - GREATEST(0, COALESCE(gi.returned_qty, 0) - COALESCE(gi.returned_closed_qty, 0))))
           FILTER (WHERE g.status::text NOT IN ('CANCELLED', 'DRAFT')), 0)::int AS live,
         COUNT(*) FILTER (WHERE g.migrated_no_stock IS NOT TRUE)::int AS erp_receipts
    FROM scm.grn_items gi
    JOIN scm.grns g ON g.id = gi.grn_id
   WHERE gi.purchase_order_item_id IS NOT NULL
   GROUP BY 1
), drift AS (
  SELECT poi.id, po.company_id, po.po_number, po.status::text AS po_status,
         po.linked_ac_docno IS NOT NULL AND poi.linked_ac_dtlkey IS NOT NULL AS from_autocount,
         po.created_at AS po_created_at,
         poi.qty::int AS ordered,
         COALESCE(poi.received_qty, 0)::int AS stored,
         COALESCE(r.live, 0) AS live,
         COALESCE(r.erp_receipts, 0) AS erp_receipts
    FROM scm.purchase_order_items poi
    JOIN scm.purchase_orders po ON po.id = poi.purchase_order_id
    LEFT JOIN receipts r ON r.poi_id = poi.id
   WHERE po.status::text <> 'CANCELLED'
     AND COALESCE(poi.received_qty, 0) <> COALESCE(r.live, 0)
), repairs AS (
  SELECT gi.purchase_order_item_id AS poi_id,
         SUM(pri.qty_returned)::int AS units,
         MIN(pr.created_at) AS first_at
    FROM scm.purchase_return_items pri
    JOIN scm.purchase_returns pr ON pr.id = pri.purchase_return_id
    JOIN scm.grn_items gi ON gi.id = pri.grn_item_id
   WHERE pr.kind::text = 'REPAIR' AND pr.status::text = 'POSTED'
   GROUP BY 1
)
SELECT d.*,
       COALESCE(rp.units, 0) AS repair_units,
       COALESCE((SELECT SUM(GREATEST(0, COALESCE(gi.qty_accepted, 0) - GREATEST(0, COALESCE(gi.returned_qty, 0) - COALESCE(gi.returned_closed_qty, 0))))
                   FROM scm.grn_items gi
                   JOIN scm.grns g ON g.id = gi.grn_id
                  WHERE gi.purchase_order_item_id = d.id
                    AND g.status::text NOT IN ('CANCELLED', 'DRAFT')
                    AND g.created_at > rp.first_at), 0)::int AS received_after_repair
  FROM drift d
  LEFT JOIN repairs rp ON rp.poi_id = d.id
 ORDER BY d.company_id, d.po_number, d.id
`;

export function classifyPoDrift(r) {
  const stored = Number(r.stored), live = Number(r.live), ordered = Number(r.ordered);
  if (stored > live) {
    const atCutover = new Date(r.po_created_at).getTime() < PO_CUTOVER_END_MS;
    return r.from_autocount && atCutover && Number(r.erp_receipts) === 0 && stored === ordered
      ? 'autocount_cutover' : null;
  }
  const extra = live - stored;
  return stored === ordered && extra <= Number(r.repair_units) && extra <= Number(r.received_after_repair)
    ? 'repair_return_received_back' : null;
}

export const judgePoDrift = (rows) => judgeKnown({ rows, rules: PO_DRIFT_RULES, classify: classifyPoDrift, unitsOf: (r) => Math.abs(Number(r.stored) - Number(r.live)) });
