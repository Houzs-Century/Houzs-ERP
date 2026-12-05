// probe-taken-bound-units.mjs — READ-ONLY probe (temporary). Traces the full
// stock chain of the four MANUAL taken-bound-unit buckets (company 1).
// Doc numbers, item codes and quantities only. One READ ONLY transaction.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
const C = 1;
const BUCKETS = [
  { wh: "KL WAREHOUSE", item: "SQUARE PILLOW", vk: "fabriccode=modenza-04" },
  { wh: "KL WAREHOUSE", item: "SQUARE PILLOW", vk: "fabriccode=ch141-05" },
  { wh: "KL WAREHOUSE", item: "JAGER-(Q)", vk: 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=4"|totalheight=24"' },
];
const SO_LINES = ["HC-SO-012485", "HC-SO-010070", "HC-SO-2610-175", "HC-SO-011143", "HC-SO-010214", "HC-SO-012996", "HC-SO-2609-199", "HC-SO-011371"];

try {
  await sql.begin("READ ONLY", async (tx) => {
    for (const b of BUCKETS) {
      const [wh] = await tx`SELECT id FROM scm.warehouses WHERE code = ${b.wh} AND company_id = ${C}`;
      console.log(`\n######## ${b.item} @ ${b.wh} — ${b.vk}`);
      const mv = await tx`
        SELECT m.id, m.movement_type, m.qty::int AS qty, m.source_doc_type, m.source_doc_no, m.batch_no,
               to_char(m.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at, m.notes,
               (SELECT string_agg(coalesce(l.source_doc_no, '-') || '/' || coalesce(l.batch_no, '-') || ' x' || c.qty_consumed::int, '; ' ORDER BY c.id)
                  FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id WHERE c.movement_id = m.id) AS took,
               (SELECT string_agg(coalesce(s.doc_no, '-') || ' L' || coalesce(s.line_no::text, '-') || ' (DO qty ' || di.qty::int || ', DO status ' || coalesce(d.status::text, '-') || ', committed batch ' || coalesce(di.committed_po_batch_no, '-') || ')', '; ')
                  FROM scm.delivery_order_items di
                  JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                  LEFT JOIN scm.mfg_sales_order_items s ON s.id = di.so_item_id
                 WHERE m.source_doc_type = 'DO' AND di.delivery_order_id = m.source_doc_id AND di.item_code = m.item_code) AS do_lines
          FROM scm.inventory_movements m
         WHERE m.company_id = ${C} AND m.warehouse_id = ${wh.id} AND m.item_code = ${b.item}
           AND coalesce(m.variant_key, '') = ${b.vk}
         ORDER BY m.created_at, m.id`;
      let run = 0;
      console.log("MOVEMENTS (full variant)");
      for (const m of mv) {
        run += m.qty;
        console.log(`  ${m.at} ${m.movement_type} ${m.qty} -> ${run} | ${m.source_doc_type} ${m.source_doc_no ?? "-"} batch ${m.batch_no ?? "-"} | took: ${m.took ?? "-"}${m.do_lines ? ` | DO lines: ${m.do_lines}` : ""}${m.notes && m.source_doc_type === "ADJUSTMENT" ? ` | notes: ${String(m.notes).slice(0, 160)}` : ""}`);
      }
      const lots = await tx`
        SELECT l.id, l.source_doc_no, l.batch_no, l.qty_received::int AS rec, l.qty_remaining::int AS rem,
               to_char(l.received_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at,
               (SELECT string_agg(c.source_doc_type || ' ' || coalesce(c.source_doc_no, '-') || ' x' || c.qty_consumed::int, '; ' ORDER BY c.id)
                  FROM scm.inventory_lot_consumptions c WHERE c.lot_id = l.id) AS used_by
          FROM scm.inventory_lots l
         WHERE l.company_id = ${C} AND l.warehouse_id = ${wh.id} AND l.item_code = ${b.item}
           AND coalesce(l.variant_key, '') = ${b.vk}
         ORDER BY l.received_at, l.id`;
      console.log("LOTS (full variant)");
      for (const l of lots) console.log(`  ${l.at} ${l.source_doc_no ?? "-"} batch ${l.batch_no ?? "-"} rec ${l.rec} rem ${l.rem} [${String(l.id).slice(0, 8)}] used by: ${l.used_by ?? "-"}`);
      const batches = [...new Set(lots.map((l) => l.batch_no).filter(Boolean))];
      for (const bn of batches) {
        const pl = await tx`
          SELECT pi.line_no, pi.qty::int AS qty, coalesce(pi.received_qty, 0)::int AS rcv, pi.variant_key AS pvk,
                 s.doc_no, s.line_no AS sl, s.qty::int AS sq, s.stock_status, s.stock_qty_ready::int AS ready, s.allocated_batch_no,
                 coalesce(s.cancelled, false) AS cx, so.status AS so_status, s.item_group,
                 (SELECT string_agg(d.do_number || ' ' || coalesce(d.status::text, '-') || ' x' || di.qty::int, '; ')
                    FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                   WHERE di.so_item_id = s.id) AS dos,
                 (SELECT string_agg(a.so_item_id::text, ',') FROM scm.purchase_order_item_allocations a WHERE a.purchase_order_item_id = pi.id) AS allocs
            FROM scm.purchase_orders po
            JOIN scm.purchase_order_items pi ON pi.purchase_order_id = po.id
            LEFT JOIN scm.mfg_sales_order_items s ON s.id = pi.so_item_id
            LEFT JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = ${C}
           WHERE po.po_number = ${bn} AND po.company_id = ${C} AND pi.item_code = ${b.item}`;
        for (const p of pl) console.log(`  PO ${bn} L${p.line_no} qty ${p.qty} rcv ${p.rcv} pvk ${p.pvk ?? "-"} -> SO ${p.doc_no ?? "(stock)"} L${p.sl ?? "-"} qty ${p.sq ?? "-"} ${p.so_status ?? "-"} cx ${p.cx} grp ${p.item_group ?? "-"} status ${p.stock_status ?? "-"}/${p.ready ?? "-"}/${p.allocated_batch_no ?? "-"} DOs: ${p.dos ?? "none"}${p.allocs ? ` allocs ${p.allocs}` : ""}`);
      }
      const bal = await tx`SELECT coalesce(variant_key, '') AS vk, sum(qty)::int AS q FROM scm.inventory_balances
                            WHERE company_id = ${C} AND warehouse_id = ${wh.id} AND item_code = ${b.item}
                              AND coalesce(variant_key, '') IN ('', ${b.vk}) GROUP BY 1`;
      const mvs = await tx`SELECT coalesce(variant_key, '') AS vk, sum(qty)::int AS q FROM scm.inventory_movements
                            WHERE company_id = ${C} AND warehouse_id = ${wh.id} AND item_code = ${b.item}
                              AND coalesce(variant_key, '') IN ('', ${b.vk}) GROUP BY 1`;
      const lsum = await tx`SELECT coalesce(variant_key, '') AS vk, (variant_key IS NULL) AS isnull, sum(qty_remaining)::int AS q FROM scm.inventory_lots
                            WHERE company_id = ${C} AND warehouse_id = ${wh.id} AND item_code = ${b.item}
                              AND coalesce(variant_key, '') IN ('', ${b.vk}) AND qty_remaining > 0 GROUP BY 1, 2`;
      console.log(`BALANCES ${JSON.stringify(bal)} MOVEMENT SUMS ${JSON.stringify(mvs)} OPEN LOTS ${JSON.stringify(lsum)}`);
      // Demand: open SO lines of this item whose variant matches (by any PO of the bucket or by text).
      const dem = await tx`
        SELECT s.doc_no, s.line_no, s.qty::int AS qty, s.stock_status, s.stock_qty_ready::int AS ready, s.allocated_batch_no,
               so.status AS so_status, s.variant_key AS svk,
               (SELECT string_agg(d.do_number || ' ' || coalesce(d.status::text, '-') || ' x' || di.qty::int, '; ')
                  FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                 WHERE di.so_item_id = s.id) AS dos,
               (SELECT string_agg(po.po_number || ' rcv ' || coalesce(pi.received_qty, 0)::int, '; ')
                  FROM scm.purchase_order_items pi JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
                 WHERE pi.so_item_id = s.id AND pi.item_code = s.item_code) AS own_po
          FROM scm.mfg_sales_order_items s
          JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = ${C}
         WHERE s.company_id = ${C} AND s.item_code = ${b.item} AND coalesce(s.variant_key, '') = ${b.vk}
           AND coalesce(s.cancelled, false) = false
           AND upper(coalesce(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED')
           AND (upper(coalesce(s.stock_status::text, '')) <> 'DELIVERED')
         ORDER BY s.doc_no, s.line_no`;
      console.log("SO LINES on this item + variant (not cancelled/closed)");
      for (const d of dem) console.log(`  ${d.doc_no} L${d.line_no} qty ${d.qty} ${d.so_status} ${d.stock_status ?? "-"}/${d.ready ?? "-"}/${d.allocated_batch_no ?? "-"} own PO: ${d.own_po ?? "-"} DOs: ${d.dos ?? "none"}`);
    }
    console.log("\n######## NAMED SO LINES (item lines of interest)");
    const sl = await tx`
      SELECT s.doc_no, s.line_no, s.item_code, s.variant_key, s.qty::int AS qty, s.stock_status, s.stock_qty_ready::int AS ready,
             s.allocated_batch_no, so.status AS so_status, s.item_group,
             (SELECT string_agg(d.do_number || ' ' || coalesce(d.status::text, '-') || ' x' || di.qty::int, '; ')
                FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
               WHERE di.so_item_id = s.id) AS dos,
             (SELECT string_agg(po.po_number || ' L' || pi.line_no || ' qty ' || pi.qty::int || ' rcv ' || coalesce(pi.received_qty, 0)::int || ' pvk ' || coalesce(pi.variant_key, '-'), '; ')
                FROM scm.purchase_order_items pi JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
               WHERE pi.so_item_id = s.id) AS own_po
        FROM scm.mfg_sales_order_items s
        JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = ${C}
       WHERE s.company_id = ${C} AND s.doc_no = ANY(${SO_LINES})
         AND s.item_code IN ('SQUARE PILLOW', 'JAGER-(Q)')
       ORDER BY s.doc_no, s.line_no`;
    for (const s of sl) console.log(`  ${s.doc_no} L${s.line_no} ${s.item_code} [${s.variant_key ?? "-"}] qty ${s.qty} ${s.so_status} grp ${s.item_group} ${s.stock_status ?? "-"}/${s.ready ?? "-"}/${s.allocated_batch_no ?? "-"} own PO: ${s.own_po ?? "-"} DOs: ${s.dos ?? "none"}`);
  });
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
