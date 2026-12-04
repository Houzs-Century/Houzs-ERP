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
// Suspected origin: the old order's own unit came in at the cutover with a
// BLANK variant key (AutoCount mirror GRN, migrated_no_stock, on-hand from the
// AC-BAL snapshot), so its DO's OUT, keyed to the full variant, found no lot.
//
// Lists every such consumption in company 1 (the lot is a PO batch, the lot
// arrived after the OUT it covered, and the PO has a line raised for a
// different sales order whose line is still open), and for each one reports:
//   1. the old DO, its SO line, and that line's own PO / GRN (migrated or not)
//   2. blank-variant on-hand for the item in the warehouse (ledger + open lots)
//   3. full-variant on-hand for item + variant + warehouse
//   4. the new SO line's stock_status / stock_qty_ready / allocated_batch_no
//   5. SAFE / MANUAL / RESOLVED (see classify()).
//
// Document numbers, item codes and quantities only (public logs). One READ
// ONLY transaction; exits 0 for every answer.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
const NAMED = [
  { so: "HC-SO-006904", po: "HC-PO-2610-377", oldDo: "HC-DO-2610-005" },
  { so: "HC-SO-012951", po: "HC-PO-2610-410", oldDo: "HC-DO-2609-089" },
];
const n = (v) => Number(v ?? 0);

async function caseDetail(tx, r) {
  const oldLines = await tx`
    SELECT s.id, s.doc_no, s.line_no, s.qty::float8 AS qty, s.stock_status, di.qty::float8 AS do_qty
      FROM scm.delivery_order_items di
      LEFT JOIN scm.mfg_sales_order_items s ON s.id = di.so_item_id AND s.company_id = 1
     WHERE di.delivery_order_id = ${r.do_id} AND di.item_code = ${r.item_code}`;
  for (const ol of oldLines) {
    ol.own = ol.id ? await tx`
      SELECT po.po_number, g.grn_number, coalesce(g.migrated_no_stock, false) AS migrated,
             (SELECT string_agg(DISTINCT coalesce(nullif(mv.variant_key, ''), '(blank)'), ',')
                FROM scm.inventory_movements mv
               WHERE mv.source_doc_id = g.id AND mv.movement_type = 'IN' AND mv.company_id = 1
                 AND mv.item_code = ${r.item_code}) AS grn_in_vk
        FROM scm.purchase_order_items pi
        JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.company_id = 1
        LEFT JOIN scm.grn_items gi ON gi.purchase_order_item_id = pi.id
        LEFT JOIN scm.grns g ON g.id = gi.grn_id AND g.company_id = 1
       WHERE pi.so_item_id = ${ol.id} AND pi.item_code = ${r.item_code}
       ORDER BY po.po_number, g.grn_number` : [];
  }
  const [blank] = await tx`
    SELECT coalesce(sum(qty), 0)::float8 AS bal FROM scm.inventory_balances
     WHERE company_id = 1 AND warehouse_id = ${r.warehouse_id} AND item_code = ${r.item_code}
       AND coalesce(variant_key, '') = ''`;
  const blankLots = await tx`
    SELECT coalesce(source_doc_no, '-') AS src, coalesce(batch_no, '-') AS batch,
           qty_remaining::float8 AS rem, received_at::date::text AS rcv
      FROM scm.inventory_lots
     WHERE company_id = 1 AND warehouse_id = ${r.warehouse_id} AND item_code = ${r.item_code}
       AND coalesce(variant_key, '') = '' AND qty_remaining > 0
     ORDER BY received_at, id`;
  const [full] = await tx`
    SELECT coalesce((SELECT sum(qty) FROM scm.inventory_balances
                      WHERE company_id = 1 AND warehouse_id = ${r.warehouse_id} AND item_code = ${r.item_code}
                        AND coalesce(variant_key, '') = ${r.vk}), 0)::float8 AS bal,
           coalesce((SELECT sum(qty_remaining) FROM scm.inventory_lots
                      WHERE company_id = 1 AND warehouse_id = ${r.warehouse_id} AND item_code = ${r.item_code}
                        AND coalesce(variant_key, '') = ${r.vk} AND qty_remaining > 0), 0)::float8 AS lots`;
  const [short] = await tx`
    SELECT coalesce(sum(greatest(abs(m.qty) - coalesce((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c
                                                         WHERE c.movement_id = m.id), 0), 0)), 0)::float8 AS uncosted
      FROM scm.inventory_movements m
     WHERE m.company_id = 1 AND m.warehouse_id = ${r.warehouse_id} AND m.item_code = ${r.item_code}
       AND coalesce(m.variant_key, '') = ${r.vk} AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'`;
  const doItems = oldLines.length ? [] : await tx`
    SELECT di.item_code, count(*)::int AS lines FROM scm.delivery_order_items di
     WHERE di.delivery_order_id = ${r.do_id} GROUP BY di.item_code ORDER BY di.item_code`;
  const newLines = await tx`
    SELECT s.doc_no, s.line_no, s.qty::float8 AS qty, s.stock_status,
           s.stock_qty_ready::float8 AS ready, s.allocated_batch_no
      FROM scm.mfg_sales_order_items s
     WHERE s.company_id = 1 AND s.id::text = ANY(${r.bound_so_item_ids}::text[])
     ORDER BY s.doc_no, s.line_no`;
  return { oldLines, blankBal: n(blank.bal), blankLots, fullBal: n(full.bal), fullLots: n(full.lots), uncosted: n(short.uncosted), doItems, newLines };
}

// SAFE = re-keying the stolen units from the blank bucket to the full variant
// restores exactly what was taken: blank ledger AND blank open lots cover every
// unit to re-key on this item+warehouse (stolen units, plus any deficit still
// left below 0 on the full variant, for every variant drawn on), the
// full-variant ledger is <= 0 (no
// spare full-spec unit already there), the old SO line's own unit is evidenced
// as a cutover mirror receipt, and the new SO line still reads not ready.
function classify(c, needItemWh) {
  const reasons = [];
  const notReady = c.newLines.filter((l) => !["READY"].includes(String(l.stock_status ?? "").toUpperCase()));
  if (c.newLines.length && notReady.length === 0) return { cls: "RESOLVED", reasons: ["new SO line already READY"] };
  if (c.blankBal < needItemWh) reasons.push(`blank ledger ${c.blankBal} < needed ${needItemWh} (item+wh)`);
  const blankLotQty = c.blankLots.reduce((s, l) => s + l.rem, 0);
  if (blankLotQty < needItemWh) reasons.push(`blank open lots ${blankLotQty} < needed ${needItemWh}`);
  if (c.fullBal > 0) reasons.push(`full-variant ledger already ${c.fullBal} > 0`);
  if (c.oldLines.length === 0) reasons.push("old DO has no line for this item code");
  const own = c.oldLines.flatMap((l) => l.own ?? []);
  if (c.oldLines.length === 0 || c.oldLines.every((l) => !l.id)) reasons.push("old DO line has no SO line link");
  else if (!own.some((o) => o.migrated)) {
    reasons.push(own.length === 0 ? "old SO line has no own PO"
      : own.some((o) => o.grn_number) ? "old SO line's own GRN is not a migrated mirror GRN" : "old SO line's own PO never received");
  }
  return { cls: reasons.length ? "MANUAL" : "SAFE", reasons };
}

try {
  const out = await sql.begin("READ ONLY", async (tx) => {
    const rows = await tx`
      SELECT l.item_code, w.code AS wh, l.warehouse_id, coalesce(l.variant_key, '') AS vk, l.batch_no,
             l.received_at::date::text AS lot_received, m.created_at::date::text AS out_date,
             c.qty_consumed::float8 AS qty, c.source_doc_no AS consumed_by_do, m.source_doc_id AS do_id,
             m.qty::float8 AS out_qty,
             bound.so_docs AS bought_for_open_so, bound.so_item_ids AS bound_so_item_ids
      FROM scm.inventory_lot_consumptions c
      JOIN scm.inventory_lots l ON l.id = c.lot_id
      JOIN scm.inventory_movements m ON m.id = c.movement_id
      LEFT JOIN scm.warehouses w ON w.id = l.warehouse_id
      CROSS JOIN LATERAL (
        SELECT string_agg(DISTINCT s.doc_no, ' ') AS so_docs, array_agg(DISTINCT s.id::text) AS so_item_ids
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
      ) bound
      WHERE c.company_id = 1 AND l.company_id = 1
        AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
        AND l.batch_no IS NOT NULL
        AND m.created_at < l.received_at
      ORDER BY l.received_at, l.item_code`;
    const hits = rows.filter((r) => r.bought_for_open_so);
    for (const r of hits) r.d = await caseDetail(tx, r);
    return { rows, hits };
  });
  const { rows, hits } = out;

  // Units to re-key per item+variant+warehouse: what the retro-cost took, plus
  // any deficit the full-variant ledger still shows (more old short OUTs).
  const stolenBucket = new Map();
  for (const r of hits) {
    const k = `${r.item_code}|${r.warehouse_id}|${r.vk}`;
    stolenBucket.set(k, (stolenBucket.get(k) ?? 0) + r.qty);
  }
  const needItemWh = new Map();
  const seen = new Set();
  for (const r of hits) {
    const kb = `${r.item_code}|${r.warehouse_id}|${r.vk}`;
    r.rekey = stolenBucket.get(kb) + Math.max(0, -r.d.fullBal);
    if (seen.has(kb)) continue;
    seen.add(kb);
    const k = `${r.item_code}|${r.warehouse_id}`;
    needItemWh.set(k, (needItemWh.get(k) ?? 0) + r.rekey);
  }
  for (const r of hits) r.c = classify(r.d, needItemWh.get(`${r.item_code}|${r.warehouse_id}`));

  const tally = hits.reduce((t, r) => ({ ...t, [r.c.cls]: (t[r.c.cls] ?? 0) + 1 }), {});
  notice(`RETRO-COST ON BOUND LOTS — company 1: ${hits.length} consumption(s) took a unit bought for another open order (${rows.length} retro consumptions of PO lots in all). ${Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(", ")}`);

  hits.forEach((r, i) => {
    const d = r.d;
    console.log(`\n=== CASE ${i + 1}/${hits.length}: ${r.c.cls} — ${r.item_code} @ ${r.wh ?? "-"} — variant ${r.vk || "(blank)"}`);
    console.log(`  stolen: ${r.qty} unit(s) of lot ${r.batch_no} (received ${r.lot_received}) by old DO ${r.consumed_by_do} (OUT ${r.out_date}, OUT qty ${r.out_qty})`);
    for (const ol of d.oldLines) {
      const own = (ol.own ?? []).map((o) => `${o.po_number} -> ${o.grn_number ?? "no GRN"}${o.grn_number ? (o.migrated ? " [MIGRATED mirror, no stock]" : ` [ERP GRN, IN vk ${o.grn_in_vk ?? "none"}]`) : ""}`);
      console.log(`  1. old SO line: ${ol.doc_no ?? "(no SO link)"} line ${ol.line_no ?? "-"} (qty ${ol.qty ?? "-"}, DO qty ${ol.do_qty}, status ${ol.stock_status ?? "-"}); own PO/GRN: ${own.length ? own.join("; ") : "none"}`);
    }
    if (d.oldLines.length === 0) console.log(`  1. old DO has no line for this item; its lines: ${d.doItems.map((x) => `${x.item_code} x${x.lines}`).join(", ") || "none"}`);
    console.log(`  2. blank-variant on-hand: ledger ${d.blankBal}; open blank lots: ${d.blankLots.length ? d.blankLots.map((l) => `${l.rem} from ${l.src}${l.batch !== "-" ? ` (batch ${l.batch})` : ""} rcv ${l.rcv}`).join("; ") : "none"}`);
    console.log(`  3. full-variant on-hand: ledger ${d.fullBal}; open lots ${d.fullLots}; DO OUT units still uncosted ${d.uncosted}; units to re-key for this variant ${r.rekey} (stolen ${stolenBucket.get(`${r.item_code}|${r.warehouse_id}|${r.vk}`)} + deficit ${Math.max(0, -d.fullBal)})`);
    const blankLotQty = d.blankLots.reduce((s, l) => s + l.rem, 0);
    if (blankLotQty !== d.blankBal) console.log(`  NOTE: blank ledger ${d.blankBal} != blank open lots ${blankLotQty}`);
    for (const nl of d.newLines) console.log(`  4. new SO line: ${nl.doc_no} line ${nl.line_no} qty ${nl.qty} — stock_status ${nl.stock_status ?? "-"}, stock_qty_ready ${nl.ready ?? "-"}, allocated_batch_no ${nl.allocated_batch_no ?? "-"}`);
    console.log(`  5. ${r.c.cls}${r.c.reasons.length ? ": " + r.c.reasons.join("; ") : ""} (units needed from this item+wh blank bucket across all cases: ${needItemWh.get(`${r.item_code}|${r.warehouse_id}`)})`);
  });

  console.log("\nNAMED CASES");
  for (const nc of NAMED) {
    const m = hits.filter((r) => r.batch_no === nc.po && r.consumed_by_do === nc.oldDo && String(r.bought_for_open_so).split(" ").includes(nc.so));
    console.log(`  ${nc.so} / ${nc.po} / old DO ${nc.oldDo}: ${m.length ? m.map((r) => `CASE ${hits.indexOf(r) + 1} ${r.c.cls}`).join(", ") : "NOT FOUND among the hits"}`);
  }

  console.log("\nSUMMARY\n#\tclass\titem\twh\tPO lot\told DO\told SO\told own GRN\tnew SO\tqty\tblank bal\tblank lots\tfull bal\tuncosted\tre-key\tnew status/ready/batch\treason");
  hits.forEach((r, i) => {
    const d = r.d;
    const own = d.oldLines.flatMap((l) => l.own ?? []).filter((o) => o.grn_number).map((o) => `${o.grn_number}${o.migrated ? "*" : ""}`);
    console.log([i + 1, r.c.cls, r.item_code, r.wh ?? "-", r.batch_no, r.consumed_by_do,
      [...new Set(d.oldLines.map((l) => l.doc_no ?? "-"))].join(" "), own.join(" ") || "-", r.bought_for_open_so, r.qty,
      d.blankBal, d.blankLots.reduce((s, l) => s + l.rem, 0), d.fullBal, d.uncosted, r.rekey,
      d.newLines.map((l) => `${l.stock_status ?? "-"}/${l.ready ?? "-"}/${l.allocated_batch_no ?? "-"}`).join(" "),
      r.c.reasons.join("; ") || "-"].join("\t"));
  });
  console.log("(* = migrated mirror GRN)");
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
