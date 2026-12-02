// The SQL behind scripts/release-cancelled-so-po-allocations.mjs, in a lib so
// tests-pg/releaseCancelledSoPoAllocations.pg.test.ts executes the same text.

export const HARD_BOUND_COMPANY_ID = 1;
const SP_SUFFIX = String.raw`\(SP\)\s*$`;

export const staleSlices = (client, co) => client`
  SELECT a.id::text AS id, a.company_id::int AS company_id, a.seq::int AS seq, a.qty::int AS qty,
         a.so_item_id::text AS so_item_id, p.po_number, i.item_code,
         l.doc_no AS so_doc_no, h.status::text AS so_status, l.cancelled AS line_cancelled
    FROM scm.purchase_order_item_allocations a
    JOIN scm.purchase_order_items i ON i.id = a.purchase_order_item_id AND i.company_id = a.company_id
    JOIN scm.purchase_orders p ON p.id = i.purchase_order_id AND p.company_id = a.company_id
    JOIN scm.mfg_sales_order_items l ON l.id = a.so_item_id AND l.company_id = a.company_id
    JOIN scm.mfg_sales_orders h ON h.doc_no = l.doc_no AND h.company_id = a.company_id
   WHERE a.company_id = ${co}
     AND (l.cancelled = true OR h.status = 'CANCELLED')
   ORDER BY p.po_number, i.item_code, a.seq`;

export const boundLinksToCancelled = (client) => client`
  SELECT p.po_number, p.status::text AS po_status, i.item_code, i.item_group,
         i.qty::int AS qty, coalesce(i.received_qty, 0)::int AS received_qty,
         l.doc_no AS so_doc_no, h.status::text AS so_status, l.cancelled AS line_cancelled
    FROM scm.purchase_order_items i
    JOIN scm.purchase_orders p ON p.id = i.purchase_order_id AND p.company_id = i.company_id
    JOIN scm.mfg_sales_order_items l ON l.id = i.so_item_id AND l.company_id = i.company_id
    JOIN scm.mfg_sales_orders h ON h.doc_no = l.doc_no AND h.company_id = i.company_id
   WHERE i.company_id = ${HARD_BOUND_COMPANY_ID}
     AND p.status::text NOT IN ('CANCELLED', 'DRAFT')
     AND (l.cancelled = true OR h.status = 'CANCELLED')
     AND (lower(coalesce(i.item_group, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining')
       OR lower(coalesce(l.item_group, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining')
       OR (lower(coalesce(i.item_group, '')) = 'mattress' AND coalesce(i.item_code, '') ~* ${SP_SUFFIX})
       OR (lower(coalesce(l.item_group, '')) = 'mattress' AND coalesce(l.item_code, '') ~* ${SP_SUFFIX}))
   ORDER BY p.po_number, i.item_code`;

export const releaseSlice = (client, r) => client`
  UPDATE scm.purchase_order_item_allocations
     SET so_item_id = NULL
   WHERE id = ${r.id} AND company_id = ${r.company_id} AND so_item_id = ${r.so_item_id}
  RETURNING id::text AS id`;

export const readSlice = (client, r) => client`
  SELECT so_item_id::text AS so_item_id, qty::int AS qty, seq::int AS seq
    FROM scm.purchase_order_item_allocations
   WHERE id = ${r.id} AND company_id = ${r.company_id}`;
