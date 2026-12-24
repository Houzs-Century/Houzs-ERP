// check-dropship-uncovered-outs.mjs — READ-ONLY. For every live drop-ship DO of
// company 1, does the order's own PO receipt cover the DO's stock OUT?
//
// A drop-ship DO posts its OUT before the goods are received (mig 0057): the
// bucket goes negative under the expected batch, and the PO's GRN IN nets it.
// When that GRN is an AutoCount mirror (grns.migrated_no_stock) no IN is ever
// written, so the OUT stays an uncovered hole in the DO's warehouse
// (HC-DO-2609-303: 2 pillows out of KL; its GRN HC-GR-005354 is a mirror,
// received at Balakong). This lists each such OUT and classifies it:
//   COVERED          the OUT's units were costed from lots (netted)
//   UNCOVERED_MIRROR uncosted units, every GRN of the line's PO is a mirror
//   UNCOVERED_REAL   uncosted units although a real (stock) GRN exists
//   NO_RECEIPT       uncosted units, the PO has no GRN
//   NO_PO            uncosted units, no PO bound to the SO line
// Output: doc numbers, item codes, variants, warehouse codes, quantities only.
// Run: Actions -> "Run a backend script on production", mode plan.
// RE-RUN: read-only, any number of times. Exit 0 for every answer.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { doOutReturnedSql } from "./lib/do-out-returned-sql.mjs";
import { pgSslMode } from "./lib/pg-ssl-mode.mjs";

const MODE = (process.env.MODE ?? "plan").toLowerCase();
if (MODE !== "plan") { console.error("REFUSED: this check is read-only; run it with mode plan."); process.exit(2); }
const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const sql = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1 });

const n = (v) => Number(v ?? 0);

async function main() {
  const outs = await sql`
    SELECT d.do_number, d.status::text AS do_status, to_char(d.created_at,'YYYY-MM-DD') AS do_date,
           m.id AS mvt_id, m.item_code, coalesce(m.variant_key,'') AS vk, m.batch_no,
           abs(m.qty)::float8 AS qty, w.code AS wh, m.warehouse_id,
           (SELECT coalesce(sum(c.qty_consumed),0)::float8 FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id) AS costed,
           coalesce(ret.returned_qty,0)::float8 AS returned,
           EXISTS (SELECT 1 FROM scm.inventory_movements r WHERE r.reverses_movement_id = m.id) AS reversed
      FROM scm.delivery_orders d
      JOIN scm.inventory_movements m ON m.source_doc_id = d.id AND m.source_doc_type = 'DO' AND m.movement_type = 'OUT'
      LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
      LEFT JOIN (${sql.unsafe(doOutReturnedSql())}) ret ON ret.movement_id = m.id
     WHERE d.company_id = 1 AND coalesce(d.is_dropship,false) = true
       AND upper(coalesce(d.status::text,'')) <> 'CANCELLED'
     ORDER BY d.do_number, m.item_code`;
  console.log(`live drop-ship DO OUT movements (company 1): ${outs.length}`);

  const tally = {};
  const holes = new Map();
  for (const o of outs) {
    const lines = await sql`
      SELECT di.so_item_id, s.doc_no, s.line_no
        FROM scm.delivery_order_items di
        JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
        LEFT JOIN scm.mfg_sales_order_items s ON s.id = di.so_item_id
       WHERE d.do_number = ${o.do_number} AND di.item_code = ${o.item_code}`;
    const soIds = lines.map((l) => l.so_item_id).filter(Boolean);
    const grns = soIds.length ? await sql`
      SELECT po.po_number, po.status::text AS po_status, g.grn_number, coalesce(g.migrated_no_stock,false) AS mirror,
             g.status::text AS grn_status, wg.code AS grn_wh, to_char(g.created_at,'YYYY-MM-DD') AS grn_date, gi.qty_accepted::float8 AS rq,
             (SELECT count(*)::int FROM scm.inventory_movements im WHERE im.source_doc_type = 'GRN' AND im.source_doc_id = g.id AND im.item_code = ${o.item_code}) AS in_mvts
        FROM scm.purchase_order_items pi
        JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
        LEFT JOIN scm.grn_items gi ON gi.purchase_order_item_id = pi.id
        LEFT JOIN scm.grns g ON g.id = gi.grn_id
        LEFT JOIN scm.warehouses wg ON wg.id = g.warehouse_id
       WHERE pi.so_item_id = ANY(${soIds}) AND upper(coalesce(po.status::text,'')) NOT IN ('CANCELLED','DRAFT')` : [];
    const uncosted = Math.max(0, o.qty - o.costed - o.returned);
    const realGrns = grns.filter((g) => g.grn_number && !g.mirror && upper(g.grn_status) !== "CANCELLED");
    const mirrorGrns = grns.filter((g) => g.grn_number && g.mirror);
    let cls;
    if (o.reversed) cls = "REVERSED";
    else if (uncosted <= 0) cls = "COVERED";
    else if (soIds.length === 0 || grns.length === 0) cls = "NO_PO";
    else if (realGrns.length > 0) cls = "UNCOVERED_REAL";
    else if (mirrorGrns.length > 0) cls = "UNCOVERED_MIRROR";
    else cls = "NO_RECEIPT";
    tally[cls] = (tally[cls] ?? 0) + 1;
    const so = lines.map((l) => (l.doc_no ? `${l.doc_no} L${l.line_no}` : "-")).join(",") || "-";
    const g = grns.map((x) => `${x.po_number}${x.grn_number ? `->${x.grn_number}${x.mirror ? "*" : ""}@${x.grn_wh ?? "?"} ${x.grn_date} rq ${x.rq} in_mvts ${x.in_mvts}` : "->no GRN"}`).join(" | ") || "-";
    console.log(`${cls.padEnd(16)} ${o.do_number} ${o.do_status} ${o.do_date} @${o.wh} ${o.item_code} vk ${JSON.stringify(o.vk)} batch ${o.batch_no ?? "-"} out ${o.qty} costed ${o.costed} returned ${o.returned} | SO ${so} | ${g}`);
    if (cls.startsWith("UNCOVERED")) {
      // Where did the receipt's units land, and does the receiving warehouse hold blank (AutoCount) stock of the item?
      const grnNos = [...new Set(grns.map((x) => x.grn_number).filter(Boolean))];
      const ins = grnNos.length ? await sql`
        SELECT im.source_doc_no, w3.code AS wh, coalesce(im.variant_key,'') AS vk, im.batch_no, im.qty::float8 AS q
          FROM scm.inventory_movements im LEFT JOIN scm.warehouses w3 ON w3.id = im.warehouse_id
         WHERE im.source_doc_type = 'GRN' AND im.source_doc_no = ANY(${grnNos}) AND im.item_code = ${o.item_code}` : [];
      for (const i of ins) console.log(`    receipt IN ${i.source_doc_no} @${i.wh} vk ${JSON.stringify(i.vk)} batch ${i.batch_no ?? "-"} qty ${i.q}${i.vk === o.vk && i.wh === o.wh ? "" : "  [DIFFERENT BUCKET]"}`);
      const whs = [...new Set(grns.map((x) => x.grn_wh).filter(Boolean))];
      for (const gw of whs) {
        const [bk] = await sql`
          SELECT coalesce((SELECT sum(b.qty) FROM scm.inventory_balances b JOIN scm.warehouses w4 ON w4.id = b.warehouse_id WHERE b.company_id = 1 AND w4.code = ${gw} AND b.item_code = ${o.item_code} AND coalesce(b.variant_key,'') = ''),0)::float8 AS shelf,
                 coalesce((SELECT sum(l.qty_remaining) FROM scm.inventory_lots l JOIN scm.warehouses w5 ON w5.id = l.warehouse_id WHERE l.company_id = 1 AND w5.code = ${gw} AND l.item_code = ${o.item_code} AND coalesce(l.variant_key,'') = ''),0)::float8 AS lots`;
        console.log(`    blank stock of ${o.item_code} @${gw}: shelf ${n(bk.shelf)}, open lots ${n(bk.lots)}`);
      }
    }
    if (cls.startsWith("UNCOVERED") || cls === "NO_RECEIPT" || cls === "NO_PO") {
      const k = `${o.wh}|${o.item_code}|${o.vk}`;
      const h = holes.get(k) ?? { wh: o.wh, whId: o.warehouse_id, item: o.item_code, vk: o.vk, units: 0, dos: [] };
      h.units += uncosted; h.dos.push(`${o.do_number}(${cls},${uncosted})`); holes.set(k, h);
    }
  }
  console.log(`\nsummary: ${JSON.stringify(tally)}`);
  console.log(`\nbuckets carrying uncovered drop-ship units: ${holes.size}`);
  for (const h of holes.values()) {
    const [b] = await sql`SELECT coalesce(sum(qty),0)::float8 AS q FROM scm.inventory_balances WHERE company_id = 1 AND warehouse_id = ${h.whId} AND item_code = ${h.item} AND coalesce(variant_key,'') = ${h.vk}`;
    const [l] = await sql`SELECT coalesce(sum(qty_remaining),0)::float8 AS q FROM scm.inventory_lots WHERE company_id = 1 AND warehouse_id = ${h.whId} AND item_code = ${h.item} AND coalesce(variant_key,'') = ${h.vk}`;
    console.log(`  @${h.wh} ${h.item} vk ${JSON.stringify(h.vk)}: uncovered ${h.units}, shelf ${n(b.q)}, open lots ${n(l.q)} <- ${h.dos.join(", ")}`);
  }
}
function upper(s) { return String(s ?? "").toUpperCase(); }

main().then(() => sql.end()).catch(async (e) => { console.error("check failed:", e.message); await sql.end(); process.exit(1); });
