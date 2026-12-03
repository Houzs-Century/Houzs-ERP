// check-bucket-allocation.mjs — READ-ONLY view of one stock bucket (2026-12-03).
//
// For one item code (ITEM_CODE) in one company (COMPANY_ID, default 1): the
// on-hand per warehouse (inventory_balances) and every open sales-order line
// on it, oldest effective delivery first, with its stored stock status, units
// held, units delivered and line warehouse. It answers "why does the stored
// allocator leave this line PENDING while the SO page reads READY"
// (HC-SO-002297) without anyone opening a SQL console.
//
// Document numbers, item codes and quantities only: no customer names, no
// money (public logs). One READ ONLY transaction; exits 0 for every answer.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const CO = Number(process.env.COMPANY_ID || 1);
const ITEM = String(process.env.ITEM_CODE || "").trim();
if (!ITEM) { console.error("REFUSED: set ITEM_CODE."); process.exit(2); }
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const { bal, lines } = await sql.begin("READ ONLY", async (tx) => ({
    bal: await tx`
      SELECT w.code, w.type, coalesce(b.variant_key, '') AS vk, SUM(b.qty)::float8 AS qty
      FROM scm.inventory_balances b JOIN scm.warehouses w ON w.id = b.warehouse_id
      WHERE b.company_id = ${CO} AND b.item_code = ${ITEM}
      GROUP BY w.code, w.type, coalesce(b.variant_key, '') ORDER BY w.code`,
    lines: await tx`
      SELECT s.doc_no, so.status AS so_status, so.processing_date IS NOT NULL AS processed, coalesce(so.on_hold, false) AS on_hold,
             coalesce(so.amended_delivery_date, so.customer_delivery_date)::text AS eff_date,
             s.line_delivery_date::text AS line_date, coalesce(s.line_delivery_date_overridden, false) AS line_overridden,
             w.code AS wh, s.qty::float8 AS qty, s.stock_status, coalesce(s.stock_qty_ready, 0)::float8 AS held,
             coalesce((SELECT SUM(di.qty) FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                        WHERE di.so_item_id = s.id AND d.company_id = ${CO} AND upper(coalesce(d.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')), 0)::float8 AS delivered,
             s.allocated_batch_no AS batch, s.updated_at::text AS line_updated
      FROM scm.mfg_sales_order_items s
      JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = s.company_id
      LEFT JOIN scm.warehouses w ON w.id = s.warehouse_id
      WHERE s.company_id = ${CO} AND s.item_code = ${ITEM} AND coalesce(s.cancelled, false) = false
        AND upper(coalesce(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED', 'DELIVERED', 'INVOICED', 'DRAFT')
      ORDER BY coalesce(so.amended_delivery_date, so.customer_delivery_date) NULLS LAST, s.doc_no`,
  }));
  notice(`BUCKET ${ITEM} — company ${CO}: ${lines.length} open lines`);
  console.log("\nON HAND\twarehouse\ttype\tvariant\tqty");
  for (const b of bal) console.log(["", b.code, b.type, b.vk || "(blank)", b.qty].join("\t"));
  console.log("\nLINES\tSO\tSO status\tprocessed\ton hold\teff date\tline date\tline overridden\twarehouse\tqty\tdelivered\tstock\theld\tbatch\tline updated");
  for (const l of lines) {
    console.log(["", l.doc_no, l.so_status, l.processed, l.on_hold, l.eff_date ?? "-", l.line_date ?? "-", l.line_overridden, l.wh ?? "-", l.qty, l.delivered, l.stock_status, l.held, l.batch ?? "-", l.line_updated].join("\t"));
  }
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
