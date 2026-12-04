// check-retrocost-bound-lots.mjs — READ-ONLY (2026-12-04).
//
// A delivery order that shipped short is costed later, when stock next
// arrives (scm.fn_reconcile_uncosted_out, at GRN). It takes the arriving lots
// FIFO and does not look at hard binding, so a unit received on a PO raised
// for ONE Houzs order can be used up covering ANOTHER order's old short
// shipment. The order the PO was bought for then reads PENDING while the unit
// stands in the warehouse (HC-SO-006904 HILTON (A)-(Q) on HC-PO-2610-377,
// HC-SO-012951 CODY-(Q) on HC-PO-2610-410).
//
// Lists every such consumption in company 1: the lot is a PO batch, the lot
// arrived after the OUT it covered, and the PO has a line raised for a
// different sales order whose line is still open.
//
// Document numbers, item codes and quantities only (public logs). One READ
// ONLY transaction; exits 0 for every answer.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const rows = await sql.begin("READ ONLY", (tx) => tx`
    SELECT l.item_code, w.code AS wh, coalesce(l.variant_key, '') AS vk, l.batch_no,
           l.received_at::date::text AS lot_received, m.created_at::date::text AS out_date,
           c.qty_consumed::float8 AS qty, c.source_doc_no AS consumed_by_do,
           (SELECT string_agg(DISTINCT s.doc_no, ' ')
              FROM scm.purchase_orders po
              JOIN scm.purchase_order_items pi ON pi.purchase_order_id = po.id
              JOIN scm.mfg_sales_order_items s ON s.id = pi.so_item_id
              JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = s.company_id
             WHERE po.po_number = l.batch_no AND po.company_id = 1
               AND pi.item_code = l.item_code
               AND coalesce(s.cancelled, false) = false
               AND upper(coalesce(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED', 'DELIVERED', 'INVOICED')
               AND NOT EXISTS (
                 SELECT 1 FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                  WHERE d.id = m.source_doc_id AND di.so_item_id = s.id)
           ) AS bought_for_open_so
    FROM scm.inventory_lot_consumptions c
    JOIN scm.inventory_lots l ON l.id = c.lot_id
    JOIN scm.inventory_movements m ON m.id = c.movement_id
    LEFT JOIN scm.warehouses w ON w.id = l.warehouse_id
    WHERE c.company_id = 1 AND l.company_id = 1
      AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
      AND l.batch_no IS NOT NULL
      AND m.created_at < l.received_at
    ORDER BY l.received_at, l.item_code`);
  const hits = rows.filter((r) => r.bought_for_open_so);
  notice(`RETRO-COST ON BOUND LOTS — company 1: ${hits.length} consumption(s) took a unit bought for another open order (${rows.length} retro consumptions of PO lots in all)`);
  console.log("\nitem\twarehouse\tvariant\tPO batch\tlot received\tshort OUT date\tqty\tconsumed by DO\tbought for (open SO)");
  for (const r of hits) {
    console.log([r.item_code, r.wh ?? "-", r.vk || "(blank)", r.batch_no, r.lot_received, r.out_date, r.qty, r.consumed_by_do, r.bought_for_open_so].join("\t"));
  }
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
