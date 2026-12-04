// check-canonical-split-buckets.mjs — READ-ONLY. Company 1 (Houzs): where does
// one physical spec sit in TWO stock buckets?
//
// The FIFO trigger matches variant_key as an exact string. Until company 1's
// stock writers joined a canonically equal bucket (lib/stock-bucket-key.ts,
// binding-mode.ts canonicalBucketCompany), a PO's GRN IN keyed
// `fabriccode=x|seatheight=30|special=y` and the SO line's DO OUT keyed
// `fabriccode=x|seatheight=30|legheight=default|special=y` were +1 and -1 in two
// buckets: the OUT never drew its own PO lot. This counts what is left of that:
//   SPLIT GROUPS     (warehouse, item) with 2+ variant_key strings that are
//                    canonically equal (canonicalVariantKey), and how many of
//                    them hold a negative string beside a positive one.
//   DO OUT LINES     live (not reversed, DO not cancelled) DO OUT movements whose
//                    own PO (batch_no) was received by a GRN IN into a DIFFERENT
//                    string of the same spec in the same warehouse. Drop-ship and
//                    non-drop-ship are counted apart (drop-ship lines are repaired
//                    by repair-dropship-holes.mjs).
// Output: doc numbers, item codes, variants, warehouse codes, quantities only.
// Run: Actions -> "Run a backend script on production", mode plan.
// RE-RUN: read-only, any number of times. Exit 0 for every answer.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { canonicalVariantKey } from "../src/scm/shared/variant-key.ts";

const MODE = (process.env.MODE ?? "plan").toLowerCase();
if (MODE !== "plan") { console.error("REFUSED: this check is read-only; run it with mode plan."); process.exit(2); }
const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
const CO = 1;
const LIST = Number(process.env.LIST ?? 60);

async function main() {
  const bal = await sql`
    SELECT b.warehouse_id::text AS wh_id, w.code AS wh, b.item_code, coalesce(b.variant_key,'') AS vk, b.qty::float8 AS qty
      FROM scm.inventory_balances b LEFT JOIN scm.warehouses w ON w.id = b.warehouse_id
     WHERE b.company_id = ${CO}`;
  const groups = new Map();
  for (const r of bal) {
    const k = `${r.wh_id}|${r.item_code}|${canonicalVariantKey(r.vk)}`;
    const g = groups.get(k) ?? { wh: r.wh, item: r.item_code, rows: [] };
    g.rows.push(r); groups.set(k, g);
  }
  const split = [...groups.entries()].filter(([, g]) => new Set(g.rows.map((r) => r.vk)).size > 1);
  const plusMinus = split.filter(([, g]) => g.rows.some((r) => r.qty < 0) && g.rows.some((r) => r.qty > 0));
  console.log(`company ${CO} balance rows: ${bal.length}; buckets: ${groups.size}`);
  console.log(`SPLIT GROUPS (one spec, 2+ strings): ${split.length} / ${groups.size}; with a negative string beside a positive one: ${plusMinus.length}`);

  const splitKeys = new Set(split.map(([k]) => k));
  const items = [...new Set(split.map(([, g]) => g.item))];
  if (items.length === 0) { console.log("DO OUT LINES whose own PO landed in another string: 0"); return; }

  const outs = await sql`
    SELECT d.do_number, coalesce(d.is_dropship,false) AS dropship, m.id::text AS mvt_id, m.warehouse_id::text AS wh_id, w.code AS wh,
           m.item_code, coalesce(m.variant_key,'') AS vk, m.batch_no, abs(m.qty)::float8 AS qty
      FROM scm.inventory_movements m
      JOIN scm.delivery_orders d ON d.id = m.source_doc_id AND d.company_id = ${CO}
      LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
     WHERE m.company_id = ${CO} AND m.source_doc_type = 'DO' AND m.movement_type = 'OUT'
       AND m.item_code = ANY(${items})
       AND upper(coalesce(d.status::text,'')) <> 'CANCELLED'
       AND NOT EXISTS (SELECT 1 FROM scm.inventory_movements r WHERE r.reverses_movement_id = m.id)`;
  const ins = await sql`
    SELECT m.warehouse_id::text AS wh_id, m.item_code, coalesce(m.variant_key,'') AS vk, m.batch_no, m.source_doc_no
      FROM scm.inventory_movements m
     WHERE m.company_id = ${CO} AND m.source_doc_type = 'GRN' AND m.movement_type = 'IN'
       AND m.item_code = ANY(${items}) AND m.batch_no IS NOT NULL`;
  const inByBatch = new Map();
  for (const i of ins) {
    const k = `${i.wh_id}|${i.item_code}|${canonicalVariantKey(i.vk)}|${i.batch_no}`;
    (inByBatch.get(k) ?? inByBatch.set(k, []).get(k)).push(i);
  }

  let inSplit = 0;
  const hits = { dropship: [], stock: [] };
  for (const o of outs) {
    const ck = `${o.wh_id}|${o.item_code}|${canonicalVariantKey(o.vk)}`;
    if (!splitKeys.has(ck)) continue;
    inSplit += 1;
    if (!o.batch_no) continue;
    const other = (inByBatch.get(`${ck}|${o.batch_no}`) ?? []).filter((i) => i.vk !== o.vk);
    const same = (inByBatch.get(`${ck}|${o.batch_no}`) ?? []).filter((i) => i.vk === o.vk);
    if (other.length > 0 && same.length === 0) (o.dropship ? hits.dropship : hits.stock).push({ ...o, grn: other.map((i) => `${i.source_doc_no} vk ${JSON.stringify(i.vk)}`).join(" | ") });
  }
  console.log(`live DO OUT movements in a split group: ${inSplit}`);
  console.log(`DO OUT LINES whose own PO (batch) was received into another string of the same spec: ${hits.dropship.length + hits.stock.length}`);
  console.log(`  drop-ship DOs:     ${hits.dropship.length} (${new Set(hits.dropship.map((h) => h.do_number)).size} DOs)`);
  console.log(`  non-drop-ship DOs: ${hits.stock.length} (${new Set(hits.stock.map((h) => h.do_number)).size} DOs)`);
  for (const [label, list] of [["non-drop-ship", hits.stock], ["drop-ship", hits.dropship]]) {
    if (list.length === 0) continue;
    console.log(`\n${label} (first ${Math.min(LIST, list.length)}):`);
    for (const h of list.slice(0, LIST)) console.log(`  ${h.do_number} @${h.wh} ${h.item_code} out ${h.qty} vk ${JSON.stringify(h.vk)} batch ${h.batch_no} <- IN ${h.grn}`);
  }
}

main().then(() => sql.end()).catch(async (e) => { console.error("check failed:", e.message); await sql.end(); process.exit(1); });
