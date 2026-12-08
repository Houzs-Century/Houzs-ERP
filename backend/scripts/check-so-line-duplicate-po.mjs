/**
 * Read-only census: sales-order lines ordered on more than one live PO line,
 * for more than the line needs (owner 2026-12-08: how often has one SO been
 * ordered twice by accident). Live PO = not DRAFT, not CANCELLED. Link =
 * purchase_order_items.so_item_id. SELECTs only; exit 0 for every answer.
 *
 * Env: DATABASE_URL (required)  SHOW (default 40)
 */
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('DATABASE_URL required'); process.exit(1); }
const SHOW = Number(process.env.SHOW ?? 40);
const log = (m = '') => console.log(m);
const sql = postgres(DSN, { max: 1, prepare: false });

try {
  const rows = await sql`
    WITH po AS (
      SELECT p.so_item_id, p.qty::numeric AS qty, COALESCE(p.received_qty, 0)::numeric AS received,
             o.po_number, o.po_date, o.created_at, o.company_id, o.status::text AS po_status
        FROM scm.purchase_order_items p
        JOIN scm.purchase_orders o ON o.id = p.purchase_order_id
       WHERE p.so_item_id IS NOT NULL
         AND UPPER(COALESCE(o.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')
    )
    SELECT i.company_id, i.doc_no, i.item_code, i.qty::numeric AS need,
           COALESCE(i.cancelled, false) AS line_cancelled, s.status::text AS so_status,
           COUNT(DISTINCT po.po_number)::int AS po_count,
           SUM(po.qty) AS ordered, SUM(po.received) AS received,
           MIN(po.created_at) AS first_po_at, MAX(po.created_at) AS last_po_at,
           STRING_AGG(po.po_number || ' x' || po.qty::text || ' [' || po.po_status || ']', ', ' ORDER BY po.created_at) AS pos
      FROM po
      JOIN scm.mfg_sales_order_items i ON i.id = po.so_item_id AND i.company_id = po.company_id
      JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no AND s.company_id = i.company_id
     GROUP BY i.company_id, i.doc_no, i.item_code, i.qty, i.cancelled, s.status, i.id
    HAVING COUNT(DISTINCT po.po_number) >= 2 AND SUM(po.qty) > i.qty
     ORDER BY MAX(po.created_at) DESC`;

  const lines = await sql`
    SELECT o.company_id, COUNT(DISTINCT p.so_item_id)::int AS n
      FROM scm.purchase_order_items p
      JOIN scm.purchase_orders o ON o.id = p.purchase_order_id
     WHERE p.so_item_id IS NOT NULL AND UPPER(COALESCE(o.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')
     GROUP BY o.company_id ORDER BY o.company_id`;

  log('SO lines with a live PO, per company: ' + lines.map((l) => `company ${l.company_id}: ${l.n}`).join('; '));
  log(`SO lines ordered on 2+ live POs for MORE than they need: ${rows.length}`);
  const byCo = new Map(); const byMonth = new Map(); const docs = new Set();
  let extra = 0; let extraReceived = 0;
  for (const r of rows) {
    byCo.set(r.company_id, (byCo.get(r.company_id) ?? 0) + 1);
    const m = new Date(r.last_po_at).toISOString().slice(0, 7);
    byMonth.set(m, (byMonth.get(m) ?? 0) + 1);
    docs.add(`${r.company_id}:${r.doc_no}`);
    extra += Number(r.ordered) - Number(r.need);
    extraReceived += Math.max(0, Number(r.received) - Number(r.need));
  }
  log(`Distinct sales orders: ${docs.size}`);
  log('By company: ' + [...byCo].map(([c, n]) => `company ${c}: ${n} lines`).join('; '));
  log(`Units ordered beyond need: ${extra}; of which already received beyond need: ${extraReceived}`);
  log('By month of the later PO: ' + [...byMonth].sort().map(([m, n]) => `${m}=${n}`).join(', '));
  log('');
  for (const r of rows.slice(0, SHOW)) {
    log(`co${r.company_id} ${r.doc_no} [${r.so_status}${r.line_cancelled ? ', LINE CANCELLED' : ''}] ${r.item_code} need ${r.need}, ordered ${r.ordered}, received ${r.received} :: ${r.pos}`);
  }
} finally {
  await sql.end();
}
