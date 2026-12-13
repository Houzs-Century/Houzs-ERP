// check-migrated-grn-open-lines.mjs — READ-ONLY list for the owner (2026-12-03).
//
// Sales-order lines whose own purchase-order line was received through a
// MIGRATED goods receipt (scm.grns.migrated_no_stock, the AutoCount mirror)
// while the ERP still records nothing delivered against them. AutoCount may
// already have delivered these: the ERP mirrors no AutoCount delivery onto an
// SO line. Each row is checked by a person against AutoCount ("delivered" ->
// close the line; "still in the warehouse" -> it is genuinely READY).
//
// Prints document numbers, item codes and quantities only: no customer names,
// no money (this repository's Actions logs are public). One read-only
// transaction. Exits 0 for every real answer; non-zero only when the database
// cannot be read.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const CO = Number(process.env.COMPANY_ID || 1);
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const rows = await sql.begin("READ ONLY", (tx) => tx`
    WITH mig AS (
      SELECT gi.purchase_order_item_id, SUM(gi.qty_accepted)::float8 AS qty_mig,
             string_agg(DISTINCT g.grn_number, ',') AS grns
      FROM scm.grn_items gi
      JOIN scm.grns g ON g.id = gi.grn_id
      WHERE g.company_id = ${CO} AND g.migrated_no_stock = true AND g.status = 'POSTED'
      GROUP BY gi.purchase_order_item_id
    ), dlv AS (
      SELECT di.so_item_id, SUM(di.qty)::float8 AS qty_dlv
      FROM scm.delivery_order_items di
      JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
      WHERE d.company_id = ${CO} AND upper(coalesce(d.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')
      GROUP BY di.so_item_id
    )
    SELECT s.doc_no, so.status AS so_status, s.item_code, s.item_group, s.qty::float8 AS qty,
           coalesce(dlv.qty_dlv, 0) AS delivered, s.stock_status, s.line_delivery_date::text AS line_date,
           p.po_number, p.status AS po_status, mig.qty_mig, mig.grns
    FROM scm.mfg_sales_order_items s
    JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = s.company_id
    JOIN scm.purchase_order_items pi ON pi.so_item_id = s.id AND pi.company_id = s.company_id
    JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id AND p.company_id = s.company_id
    JOIN mig ON mig.purchase_order_item_id = pi.id
    LEFT JOIN dlv ON dlv.so_item_id = s.id
    WHERE s.company_id = ${CO}
      AND coalesce(s.cancelled, false) = false
      AND upper(coalesce(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED', 'COMPLETED', 'DELIVERED', 'INVOICED')
      AND upper(coalesce(p.status::text, '')) NOT IN ('CANCELLED', 'DRAFT')
      AND coalesce(dlv.qty_dlv, 0) < s.qty
    ORDER BY s.doc_no, s.item_code`);

  const docs = new Set(rows.map((r) => r.doc_no));
  const units = rows.reduce((t, r) => t + (r.qty - r.delivered), 0);
  notice(`MIGRATED-GRN OPEN LINES — company ${CO}: ${rows.length} lines on ${docs.size} sales orders, ${units} units still owed in the ERP`);
  const byGroup = {};
  for (const r of rows) byGroup[r.item_group ?? "-"] = (byGroup[r.item_group ?? "-"] ?? 0) + 1;
  console.log(`by item group: ${Object.entries(byGroup).sort().map(([k, v]) => `${k} ${v}`).join("   ")}`);
  console.log("\nSO\tSO status\titem\tgroup\tqty\tdelivered(ERP)\tstock\tline date\tPO\tPO status\tGRN");
  for (const r of rows) {
    console.log([r.doc_no, r.so_status, r.item_code, r.item_group, r.qty, r.delivered, r.stock_status, r.line_date ?? "-", r.po_number, r.po_status, r.grns].join("\t"));
  }
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
