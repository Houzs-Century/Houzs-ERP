// Read-only census: company-1 hard-bound Sales Order lines that are READY /
// PARTIAL on their OWN received Purchase Order (purchase_order_items.so_item_id)
// while allocated_batch_no is NULL — the SO line shows the "PO" label, but the
// PO's Assigned SO read only allocated_batch_no and could show "Stock".
//
// Strictly SELECTs. No DDL, no writes, no transaction. Exits 0 for every real
// answer (including zero rows); only an unreachable database or a query error
// exits non-zero. No money is read or printed.
import { readFileSync } from "node:fs";
import postgres from "postgres";

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return readFileSync(".dev.vars", "utf8").match(/DATABASE_URL="([^"]+)"/)?.[1];
  } catch {
    return undefined;
  }
}

const url = resolveUrl();
if (!url) {
  console.error("DATABASE_URL not set (env var or .dev.vars). Aborting.");
  process.exit(1);
}
const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const rows = await pg`
    WITH line AS (
      SELECT l.id, l.doc_no, l.item_code, l.stock_status, l.allocated_batch_no
      FROM scm.mfg_sales_order_items l
      JOIN scm.mfg_sales_orders s ON s.doc_no = l.doc_no AND s.company_id = l.company_id
      WHERE l.company_id = 1
        AND coalesce(l.cancelled, false) = false
        AND l.stock_status IN ('READY', 'PARTIAL')
        AND upper(coalesce(s.status::text, '')) NOT IN ('DELIVERED', 'INVOICED', 'CLOSED', 'CANCELLED', 'SHIPPED')
        AND (lower(coalesce(l.item_group, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining')
             OR (lower(coalesce(l.item_group, '')) = 'mattress' AND l.item_code ~* '\\(SP\\)\\s*$'))
    ),
    own AS (
      SELECT line.*, p.po_number, upper(coalesce(p.status::text, '')) AS po_status,
             pi.item_code AS po_item_code,
             (coalesce(pi.qty, 0) - coalesce(pi.received_qty, 0)) > 0 AS po_line_open
      FROM line
      JOIN scm.purchase_order_items pi ON pi.so_item_id = line.id AND pi.company_id = 1 AND pi.received_qty > 0
      JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id AND p.company_id = 1
    ),
    pinned_elsewhere AS (
      SELECT DISTINCT o.id, o.po_number
      FROM own o
      JOIN scm.mfg_sales_order_items x ON x.company_id = 1 AND x.allocated_batch_no = o.po_number
        AND x.stock_status = 'READY' AND coalesce(x.cancelled, false) = false
        AND trim(x.item_code) = trim(o.po_item_code)
      JOIN scm.mfg_sales_orders xs ON xs.doc_no = x.doc_no AND xs.company_id = 1
        AND upper(coalesce(xs.status::text, '')) NOT IN ('DELIVERED', 'INVOICED', 'CLOSED', 'CANCELLED', 'SHIPPED')
    ),
    shipped AS (
      SELECT DISTINCT o.id, o.po_number
      FROM own o
      JOIN scm.inventory_lots lot ON lot.company_id = 1 AND lot.batch_no = o.po_number
      JOIN scm.inventory_lot_consumptions c ON c.lot_id = lot.id AND c.source_doc_type = 'DO'
        AND trim(c.item_code) = trim(o.po_item_code)
      JOIN scm.delivery_orders d ON d.id::text = c.source_doc_id::text AND d.company_id = 1
        AND upper(coalesce(d.status::text, '')) <> 'CANCELLED'
    )
    SELECT o.id, o.doc_no, o.po_number, o.stock_status,
           CASE WHEN o.allocated_batch_no IS NULL THEN 'null'
                WHEN o.allocated_batch_no = o.po_number THEN 'this_po'
                ELSE 'other' END AS batch_kind,
           o.po_line_open AND o.po_status NOT IN ('CANCELLED', 'CLOSED') AS po_open,
           pe.id IS NOT NULL AS pinned_elsewhere,
           sh.id IS NOT NULL AS shipped_from_batch
    FROM own o
    LEFT JOIN pinned_elsewhere pe ON pe.id = o.id AND pe.po_number = o.po_number
    LEFT JOIN shipped sh ON sh.id = o.id AND sh.po_number = o.po_number
    ORDER BY o.po_number, o.doc_no`;

  const lines = new Set(rows.map((r) => r.id));
  const byKind = { null: new Set(), this_po: new Set(), other: new Set() };
  for (const r of rows) byKind[r.batch_kind].add(r.id);
  notice(`company-1 hard-bound READY/PARTIAL lines with a received own PO: ${lines.size} lines, ${rows.length} (line, PO) pairs`);
  notice(`allocated_batch_no: NULL ${byKind.null.size} / = own PO ${byKind.this_po.size} / = another batch ${byKind.other.size} (of ${lines.size} lines)`);

  const nullPairs = rows.filter((r) => r.batch_kind === "null");
  const partialThisPo = rows.filter((r) => r.batch_kind === "this_po" && r.stock_status === "PARTIAL");
  // Fully received PO line + nothing else names this PO -> the old Assigned SO is "Stock".
  const stock = nullPairs.filter((r) => !r.po_open && !r.pinned_elsewhere && !r.shipped_from_batch);
  const otherName = nullPairs.filter((r) => !r.po_open && (r.pinned_elsewhere || r.shipped_from_batch));
  const open = nullPairs.filter((r) => r.po_open);
  notice(`NULL-batch (line, PO) pairs: ${nullPairs.length}`);
  notice(`  PO line fully received, nothing else names the PO -> PO page shows "Stock": ${stock.length} pairs on ${new Set(stock.map((r) => r.po_number)).size} POs`);
  notice(`  PO line fully received, PO names another SO (shipped / pinned) instead: ${otherName.length} pairs`);
  notice(`  PO line still open (MRP / stored link may still name the SO): ${open.length} pairs`);
  notice(`PARTIAL lines pinned to their own PO (READY-only claim read misses them): ${partialThisPo.length} pairs`);
  for (const r of stock.slice(0, 15)) notice(`  example: ${r.po_number} -> ${r.doc_no} (${r.stock_status})`);
} finally {
  await pg.end();
}
