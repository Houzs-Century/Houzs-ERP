import { judgeKnown } from './known-allowed.mjs';

export const DEMO_COMPANY_CODE = 'DEMO';
export const LOCATION_REQUIRED_COMPANY_CODES = ['HOUZS'];

const demoRule = (limit) => ({
  key: 'demo_company',
  label: 'line(s) of the demo company, invented records for the app-store review',
  where: 'docs/modules/store-review-lock.md; backend/scripts/setup-store-review-demo.mjs',
  limit,
});

export const ORPHAN_RULES = [
  demoRule(1),
  {
    key: 'item_not_on_order',
    label: 'delivery line(s) for an item the named sales order never ordered',
    where: 'backend/src/scm/lib/do-unlinked-so-lines.ts: "item is NOT on the named SO -> genuinely ad-hoc, allowed"',
    limit: 2,
  },
  {
    key: 'order_line_already_delivered',
    label: 'delivery line(s) whose sales order line another delivery already covers in full, so a link would count it twice',
    where: 'backend/scripts/repair-do-so-item-links.mjs refuses a sales order line already claimed by a live delivery',
    limit: 1,
  },
];

export const NO_ORDER_RULES = [
  demoRule(0),
  {
    key: 'sofa_from_one_batch',
    label: 'sofa line(s) delivered without a sales order, the whole set from one production batch',
    where: 'backend/src/scm/lib/sofa-batch-guard.ts oneBatchCovers (owner 2026-11-06: the PO arrived, ship it; PR 5336)',
    limit: 4,
  },
];

export const NO_WAREHOUSE_RULES = [
  demoRule(1),
  {
    key: 'order_without_state',
    label: 'goods line(s) on an order with no delivery State, in a company that does not need one',
    where: 'backend/src/scm/lib/so-location-gate.ts LOCATION_REQUIRED_COMPANY_CODES (owner 2026-08-13)',
    limit: 18,
  },
  {
    key: 'warehouse_from_order',
    label: 'goods line(s) with no warehouse of their own that take the one on their order',
    where: 'backend/src/scm/lib/so-warehouse.ts; docs/modules/sales-order.md: a line with no warehouse uses the header\'s',
    limit: 1,
  },
];

export const ORPHAN_SQL = `
SELECT co.code AS company_code, d.do_number AS do_doc_no, d.so_doc_no, di.item_code, di.qty,
       EXISTS (SELECT 1 FROM scm.mfg_sales_order_items s
                WHERE s.doc_no = d.so_doc_no AND s.cancelled IS NOT TRUE
                  AND upper(trim(s.item_code)) = upper(trim(di.item_code))) AS item_on_order,
       EXISTS (SELECT 1 FROM scm.mfg_sales_orders h WHERE h.doc_no = d.so_doc_no) AS order_exists,
       EXISTS (SELECT 1 FROM scm.mfg_so_item_deletions x
                WHERE x.doc_no = d.so_doc_no
                  AND upper(trim(x.item_code)) = upper(trim(di.item_code))) AS order_line_deleted,
       EXISTS (SELECT 1 FROM scm.mfg_sales_order_items s
                WHERE s.doc_no = d.so_doc_no AND s.cancelled IS NOT TRUE
                  AND upper(trim(s.item_code)) = upper(trim(di.item_code))
                  AND s.qty > COALESCE((SELECT SUM(x.qty)
                                          FROM scm.delivery_order_items x
                                          JOIN scm.delivery_orders dx ON dx.id = x.delivery_order_id
                                         WHERE x.so_item_id = s.id AND dx.status::text <> 'CANCELLED'), 0)) AS order_line_open
  FROM scm.delivery_orders d
  JOIN scm.delivery_order_items di ON di.delivery_order_id = d.id
  LEFT JOIN public.companies co ON co.id = d.company_id
 WHERE d.so_doc_no IS NOT NULL
   AND d.status::text <> 'CANCELLED'
   AND di.so_item_id IS NULL
 ORDER BY d.do_number, di.item_code
`;

export const NO_ORDER_SQL = `
WITH lines AS (
  SELECT co.code AS company_code, d.id AS do_id, d.do_number AS do_doc_no, di.item_code, di.qty, di.item_group
    FROM scm.delivery_orders d
    JOIN scm.delivery_order_items di ON di.delivery_order_id = d.id
    LEFT JOIN public.companies co ON co.id = d.company_id
   WHERE d.so_doc_no IS NULL
     AND d.status::text <> 'CANCELLED'
     AND di.so_item_id IS NULL
     AND EXISTS (SELECT 1 FROM scm.inventory_movements m
                  WHERE m.source_doc_id = d.id AND m.source_doc_type::text = 'DO')
), drawn AS (
  SELECT m.source_doc_id AS do_id, m.item_code, l.batch_no
    FROM scm.inventory_movements m
    JOIN scm.inventory_lot_consumptions c ON c.movement_id = m.id
    JOIN scm.inventory_lots l ON l.id = c.lot_id
   WHERE m.source_doc_type::text = 'DO' AND m.source_doc_id IN (SELECT do_id FROM lines)
)
SELECT li.company_code, li.do_doc_no, li.item_code, li.qty, li.item_group,
       EXISTS (SELECT 1 FROM drawn w WHERE w.do_id = li.do_id AND w.item_code = li.item_code)
       AND NOT EXISTS (SELECT 1 FROM drawn w
                        WHERE w.do_id = li.do_id AND w.batch_no IS NULL
                          AND w.item_code IN (SELECT s.item_code FROM lines s WHERE s.do_id = li.do_id AND s.item_group = 'sofa'))
       AND (SELECT COUNT(DISTINCT w.batch_no) FROM drawn w
             WHERE w.do_id = li.do_id
               AND w.item_code IN (SELECT s.item_code FROM lines s WHERE s.do_id = li.do_id AND s.item_group = 'sofa')) = 1
         AS one_batch
  FROM lines li
 ORDER BY li.do_doc_no, li.item_code
`;

export const NO_WAREHOUSE_SQL = `
SELECT co.code AS company_code, h.doc_no AS so_doc_no, s.item_code, s.qty,
       NULLIF(trim(h.customer_state), '') IS NOT NULL AS has_state,
       NULLIF(trim(h.sales_location), '') IS NOT NULL AS has_location,
       EXISTS (SELECT 1 FROM scm.warehouses w
                WHERE w.company_id = h.company_id
                  AND lower(trim(h.sales_location)) IN (lower(trim(w.code)), lower(trim(w.name)))) AS order_has_warehouse
  FROM scm.mfg_sales_order_items s
  JOIN scm.mfg_sales_orders h ON h.doc_no = s.doc_no
  LEFT JOIN public.companies co ON co.id = h.company_id
 WHERE s.cancelled = false
   AND s.warehouse_id IS NULL
   AND s.item_group <> 'service'
   AND h.status::text NOT IN ('CANCELLED', 'DRAFT')
 ORDER BY h.doc_no, s.item_code
`;

const isDemo = (r) => r.company_code === DEMO_COMPANY_CODE;

export function classifyOrphan(r) {
  if (isDemo(r)) return 'demo_company';
  if (r.order_line_deleted || !r.order_exists) return null;
  if (!r.item_on_order) return 'item_not_on_order';
  return r.order_line_open ? null : 'order_line_already_delivered';
}

export function classifyNoOrder(r) {
  if (isDemo(r)) return 'demo_company';
  return r.item_group === 'sofa' && r.one_batch ? 'sofa_from_one_batch' : null;
}

export function classifyNoWarehouse(r) {
  if (isDemo(r)) return 'demo_company';
  if (r.order_has_warehouse) return 'warehouse_from_order';
  const needsState = r.company_code == null || LOCATION_REQUIRED_COMPANY_CODES.includes(r.company_code);
  return !needsState && !r.has_state && !r.has_location ? 'order_without_state' : null;
}

export const judgeOrphans = (rows) => judgeKnown({ rows, rules: ORPHAN_RULES, classify: classifyOrphan });
export const judgeNoOrder = (rows) => judgeKnown({ rows, rules: NO_ORDER_RULES, classify: classifyNoOrder });
export const judgeNoWarehouse = (rows) => judgeKnown({ rows, rules: NO_WAREHOUSE_RULES, classify: classifyNoWarehouse });
