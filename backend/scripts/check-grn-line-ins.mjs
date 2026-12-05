#!/usr/bin/env node
// READ-ONLY. For each GRN in GRNS=..., list its lines and the stock IN movements
// it produced (any item, any warehouse), so a received line with no IN shows up.
// Owner 2026-12-05: a GR means the goods were received, so a GR line without an
// IN is a stock-ledger gap to repair, not "never arrived".
// Exit 0 for every answer; non-zero only when the database cannot be read.
// RE-RUN: read-only and idempotent.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("DATABASE_URL missing"); process.exit(2); }
const GRNS = String(process.env.GRNS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (GRNS.length === 0) { console.error("GRNS=<grn numbers> required"); process.exit(2); }
const sql = postgres(DSN, { ssl: "require", max: 1, idle_timeout: 20, connect_timeout: 60 });

try {
  for (const no of GRNS) {
    const [g] = await sql`
      SELECT g.id, g.grn_number, g.status::text AS status, g.company_id, coalesce(g.migrated_no_stock, false) AS mirror,
             w.code AS wh
        FROM scm.grns g LEFT JOIN scm.warehouses w ON w.id = g.warehouse_id
       WHERE g.grn_number = ${no}`;
    if (!g) { console.log(`${no}: not found`); continue; }
    console.log(`\n${g.grn_number} status=${g.status} company=${g.company_id} wh=${g.wh} mirror=${g.mirror}`);
    const lines = await sql`
      SELECT gi.id, gi.item_code, gi.qty_received, gi.purchase_order_item_id, p.po_number
        FROM scm.grn_items gi
        LEFT JOIN scm.purchase_order_items pi ON pi.id = gi.purchase_order_item_id
        LEFT JOIN scm.purchase_orders p ON p.id = pi.purchase_order_id
       WHERE gi.grn_id = ${g.id} ORDER BY gi.item_code`;
    for (const l of lines) console.log(`  line ${l.item_code} qty ${l.qty_received} po ${l.po_number ?? "-"}`);
    const mv = await sql`
      SELECT m.item_code, w.code AS wh, coalesce(m.variant_key,'') AS vk, m.batch_no, m.qty, m.movement_type::text AS t, m.created_at::date AS d
        FROM scm.inventory_movements m LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
       WHERE m.source_doc_id = ${g.id} ORDER BY m.item_code, m.created_at`;
    if (mv.length === 0) console.log("  movements: none");
    for (const m of mv) console.log(`  movement ${m.t} ${m.item_code} @${m.wh} vk=${JSON.stringify(m.vk)} batch=${m.batch_no ?? "-"} qty ${m.qty} on ${m.d?.toISOString?.().slice(0, 10) ?? m.d}`);
    const byItem = new Map();
    for (const m of mv) if (Number(m.qty) > 0) byItem.set(m.item_code, (byItem.get(m.item_code) ?? 0) + Number(m.qty));
    for (const l of lines) {
      const got = byItem.get(l.item_code) ?? 0;
      if (got < Number(l.qty_received)) console.log(`  GAP ${l.item_code}: received ${l.qty_received}, IN ${got}`);
    }
  }
} finally {
  await sql.end({ timeout: 5 });
}
