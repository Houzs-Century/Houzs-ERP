// Read-only: for named shipped DOs, show why restampDoActualCost leaves a line's
// cost apart from the DO's own movement cost.
//
// The restamp prices a line from the DO's movements in the SAME bucket
// (warehouse, item, variant key, batch). A line whose bucket has no movement is
// left untouched, so its cost stays whatever it was. This prints both sides of
// that key so the unmatched side is visible. It prints quantities, keys and
// yes/no flags only, never money (the repo is public; the guard is imported
// anyway).
//
//   DATABASE_URL  required
//   DOS           comma-separated do_number list
//
// SELECTs only. Exit 0 for every real answer.
import "./lib/public-log-guard.mjs";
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
  console.error("DATABASE_URL not set. Aborting.");
  process.exit(1);
}
const DOS = (process.env.DOS || "").split(",").map((s) => s.trim()).filter(Boolean);
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const pg = postgres(url, { max: 1, prepare: false });

async function main() {
  if (DOS.length === 0) {
    notice("DOS is empty: name at least one do_number.");
    return;
  }
  const wh = new Map((await pg`SELECT id::text AS id, code FROM scm.warehouses`).map((r) => [r.id, r.code]));
  const whc = (id) => (id ? wh.get(id) ?? String(id).slice(0, 8) : "-");
  for (const doNo of DOS) {
    const [d] = await pg`
      SELECT id::text AS id, do_number, company_id, status::text AS status, warehouse_id::text AS wh,
             COALESCE(is_dropship, false) AS dropship
        FROM scm.delivery_orders WHERE do_number = ${doNo}`;
    if (!d) { notice(`${doNo}: not found`); continue; }
    notice(`=== ${doNo} co=${d.company_id} ${d.status} header wh=${whc(d.wh)} dropship=${d.dropship}`);
    const lines = await pg`
      SELECT di.id::text AS id, di.item_code, di.item_group, di.qty, di.variants,
             di.committed_po_batch_no AS committed, si.allocated_batch_no AS alloc,
             COALESCE(di.line_cost_sen, 0) AS lc
        FROM scm.delivery_order_items di
        LEFT JOIN scm.mfg_sales_order_items si ON si.id = di.so_item_id
       WHERE di.delivery_order_id = ${d.id}
       ORDER BY di.item_code`;
    const movs = await pg`
      SELECT movement_type, warehouse_id::text AS wh, item_code, COALESCE(variant_key, '') AS vk,
             COALESCE(batch_no, '') AS batch, qty, COALESCE(total_cost_sen, 0) AS cost, created_at
        FROM scm.inventory_movements
       WHERE source_doc_type = 'DO' AND source_doc_id = ${d.id}
       ORDER BY item_code, created_at`;
    const movCostByItem = new Map();
    for (const m of movs) {
      const s = m.movement_type === "OUT" ? 1 : m.movement_type === "IN" ? -1 : 0;
      movCostByItem.set(m.item_code, (movCostByItem.get(m.item_code) ?? 0) + s * Number(m.cost));
    }
    const lineCostByItem = new Map();
    for (const l of lines) {
      if (l.item_group === "SERVICE" || String(l.item_code).startsWith("SVC-")) continue;
      lineCostByItem.set(l.item_code, (lineCostByItem.get(l.item_code) ?? 0) + Number(l.lc));
    }
    for (const l of lines) {
      const svc = l.item_group === "SERVICE" || String(l.item_code).startsWith("SVC-");
      const v = l.variants && typeof l.variants === "object" ? JSON.stringify(l.variants).slice(0, 140) : String(l.variants ?? "");
      const agree = svc ? "service" : lineCostByItem.get(l.item_code) === (movCostByItem.get(l.item_code) ?? 0) ? "item cost AGREES" : "item cost DIFFERS";
      notice(`  LINE ${l.item_code} [${l.item_group ?? "-"}] qty=${l.qty} cost0=${Number(l.lc) === 0} alloc_batch=${l.alloc ?? "-"} committed=${l.committed ?? "-"} ${agree}`);
      notice(`       variants=${v}`);
    }
    for (const m of movs) {
      notice(`  MOVE ${m.movement_type} ${m.item_code} wh=${whc(m.wh)} vk=${m.vk || "(blank)"} batch=${m.batch || "-"} qty=${m.qty} cost0=${Number(m.cost) === 0} at=${new Date(m.created_at).toISOString().slice(0, 16)}`);
    }
    const noMove = [...lineCostByItem.keys()].filter((k) => !movCostByItem.has(k));
    const noLine = [...movCostByItem.keys()].filter((k) => !lineCostByItem.has(k));
    if (noMove.length) notice(`  items with a line but no movement: ${noMove.join(", ")}`);
    if (noLine.length) notice(`  items with a movement but no line: ${noLine.join(", ")}`);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => pg.end({ timeout: 5 }));
