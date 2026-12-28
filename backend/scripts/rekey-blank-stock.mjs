// rekey-blank-stock.mjs — re-key AutoCount blank-variant stock that an old DO
// shipped under the full spec (company 1). Plan by default.
//
// ── THE DEFECT ───────────────────────────────────────────────────────────────
// An old SO line's own unit came over from AutoCount and sits in the BLANK
// variant bucket (variant_key '', open lots from AC-BAL-2026-08-09 /
// AC-BAL-2026-09-07-2221). Its DO shipped that unit, but the OUT was keyed to
// the FULL variant, so the full bucket went negative. A later PO receipt for a
// DIFFERENT order (same item + full variant) was then swallowed: in the lot
// ledger by fn_reconcile_uncosted_out (it costed the old OUT with the new lot)
// and in the qty ledger by netting. The order the PO was bought for reads
// PENDING while its unit stands in the warehouse; the blank bucket keeps a
// phantom surplus. Evidence: check-retrocost-bound-lots.mjs, run 47314607316.
//
// ── THE REPAIR ───────────────────────────────────────────────────────────────
// Per target bucket (warehouse, item, full variant): ONE stock adjustment
// document (scm.stock_adjustments + lines, HC-SA-YYMM-NNN, reason COUNT) that
//   - takes N out of the blank variant  -> the FIFO trigger consumes blank
//     lots oldest first, exactly as for any write-off;
//   - puts N into the full variant, one line per consumed blank lot at THAT
//     lot's unit cost, so value moves between buckets and none is created;
//   - then runs scm.fn_reconcile_uncosted_out on the full bucket, as the
//     adjustment route does after found stock (reconcileUncostedAfterIn): the
//     old DOs' still-uncosted OUT units take the new lot at blank cost, which
//     is what they physically shipped.
// History is not edited: no movement, lot or consumption is updated by hand.
// N is recomputed from live data (lib/rekey-blank-stock-plan.mjs): the full
// variant ends holding exactly the swallowed PO units whose order line is
// still open and undelivered, plus what it already holds for OTHER live
// hard-bound lines (scm.fn_hard_bound_held_qty, capped at the batch's units in
// the bucket), in both ledgers. A bucket is skipped when the two ledgers
// disagree, when blank ledger or blank open lots cannot cover N, when N is
// more than the bucket's DOs shipped for order lines whose own receipt is an
// AutoCount mirror GRN (the units the blank bucket still counts), when another
// company's lots share the warehouse + item, or when the evidence consumption
// is not found.
//
// WHY NOT THE ROUTE ITSELF. POST /inventory/adjustments needs a Worker request
// context (auth, company, supabase client) and prices found stock from the
// TARGET bucket's history, not from the lots the write-off consumed. So this
// script writes the same three tables the route writes (stock_adjustments,
// stock_adjustment_lines, inventory_movements with source_doc_type
// 'ADJUSTMENT') with the same shape, inside ONE transaction per bucket, and
// asserts the trigger consumed exactly the planned blank lots before the IN is
// written (any surprise rolls the bucket back). Two route side effects are not
// reproduced here: the entity-audit row (the document and its notes are the
// record) and the DO line cost restamp after the retro-cost — the apply prints
// the DOs to pass to restamp-do-actual-cost.mjs (DOS=...). The SO allocation
// recompute is requested through its queue row, the production path.
//
// SCOPE=census (default named): every negative full-spec bucket with blank lots, see censusTargets.
// Scope: the SAFE buckets of run 47314607316 (cases 6-11, 13, 16, 18-21), and
// (owner 2026-12-05: follow SO -> PO -> GR; an order whose own PO has a GR
// gets back the goods that PO received) the MANUAL cases of run 47482128362:
//   12     SQUARE PILLOW ch141-05: HC-PO-2610-319's 3 units (HC-SO-010070)
//          went to old DO HC-DO-2610-231, whose order's own receipt is mirror
//          HC-GR-004091. The 1 unit on hand is HC-SO-011561's (HC-PO-2610-249),
//          hence heldOther: re-key 3, not 2.
//   14/15  JAGER-(Q) 4in leg: HC-PO-2611-091's 2 units (HC-SO-2610-175) went to
//          old DOs HC-DO-2610-396 / -401. Those orders' own GRNs are real, but
//          their units were taken earlier by a FIFO cascade that starts at DOs
//          shipping mirror-received orders (HC-DO-2610-086, HC-DO-2610-290); the
//          plan prints that chain (mirrorShipped). Re-key 2.
//   11     (same bucket as 19/20) needs nothing: HC-SO-012485 shipped on
//          HC-DO-2611-342 from HC-SA-2612-004.
// Every RESOLVED case is not a target. Only the bucket list and the evidence
// DO numbers are hard-coded; no count is.
//
// Public repository: output carries doc numbers, item codes and quantities
// only, never money or customer names (lib/public-log-guard.mjs).
//
// ── HOW TO RUN ───────────────────────────────────────────────────────────────
//   MODE=plan (default): reads, prints the plan, writes nothing.
//   MODE=apply CONFIRM="REKEY BLANK STOCK TO FULL SPEC": writes, then re-reads
//   every applied bucket on a FRESH connection and checks its shape.
//   Actions: "Run a backend script on production", script rekey-blank-stock.mjs.
//
// RE-RUN: idempotent. After an apply each bucket's full variant already holds
// what it is owed, so N plans 0; and a bucket that already carries one of this
// tool's "spec re-key:" adjustments is never re-keyed a second time (it plans
// NOTHING, or SKIP for manual review if it still reads short).
// Reversal: post the opposite adjustment (IN blank / OUT full) per document.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { doOutReturnedSql } from "./lib/do-out-returned-sql.mjs";
import { pgSslMode } from "./lib/pg-ssl-mode.mjs";
import { planRekeyAll } from "./lib/rekey-blank-stock-plan.mjs";

const COMPANY = 1;
const CONFIRM_PHRASE = "REKEY BLANK STOCK TO FULL SPEC";
const NOTE_PREFIX = "spec re-key:";
const MODE = (process.env.MODE ?? "plan").toLowerCase();
const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
// CONFIRM is compared HERE, with the refusing exit adjacent (release-discipline).
if (MODE === "apply" && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}" — refusing, nothing was read or written.`);
  process.exit(2);
}
const APPLY = MODE === "apply";
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const n = (v) => Number(v ?? 0);

// The SAFE buckets of run 47314607316: warehouse code, item, full variant key,
// and the old DOs whose retro-cost swallowed the PO unit (the evidence).
const NAMED_TARGETS = [
  { cases: "6", wh: "PG WAREHOUSE", item: "CODY-(Q)", vk: 'fabriccode=pc151-01|gap=10"|divanheight=8"|legheight=4"|totalheight=22"', dos: ["HC-DO-2609-150"] },
  { cases: "7", wh: "PG WAREHOUSE", item: "JAGER-(Q)", vk: 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=0"|totalheight=20"', dos: ["HC-DO-2609-167"] },
  { cases: "8", wh: "KL WAREHOUSE", item: "CODY-(Q)", vk: 'fabriccode=pc151-02|gap=14"|divanheight=8"|legheight=0"|totalheight=22"', dos: ["HC-DO-2609-089"] },
  { cases: "9", wh: "KL WAREHOUSE", item: "HILTON (A)-(Q)", vk: 'fabriccode=pc151-01|gap=14"|divanheight=8"|legheight=2"|totalheight=24"', dos: ["HC-DO-2610-005"] },
  { cases: "10", wh: "PG WAREHOUSE", item: "JAGER-(K)", vk: 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=0"|totalheight=20"', dos: ["HC-DO-2609-167"] },
  { cases: "11/19/20", wh: "KL WAREHOUSE", item: "SQUARE PILLOW", vk: "fabriccode=modenza-04", dos: ["HC-DO-2610-217", "HC-DO-2610-483"] },
  { cases: "13", wh: "KL WAREHOUSE", item: "CODY-(Q)", vk: 'fabriccode=pc151-02|gap=10"|divanheight=8"|legheight=4"|totalheight=22"', dos: ["HC-DO-2609-146"] },
  { cases: "16", wh: "KL WAREHOUSE", item: "SQUARE PILLOW", vk: "fabriccode=ch141-01", dos: ["HC-DO-2609-201"] },
  { cases: "18", wh: "KL WAREHOUSE", item: "FENRIR-(Q)", vk: 'fabriccode=pc151-01|gap=14"|divanheight=8"|legheight=4"|totalheight=26"', dos: ["HC-DO-2609-071"] },
  { cases: "21", wh: "KL WAREHOUSE", item: "TRION (A) (HB STR)-(K)", vk: 'fabriccode=pc151-02|gap=12"|divanheight=8"|legheight=4"|totalheight=24"', dos: ["HC-DO-2610-154"] },
  // MANUAL cases of run 47482128362 (owner rule 2026-12-05, see header).
  { cases: "12", wh: "KL WAREHOUSE", item: "SQUARE PILLOW", vk: "fabriccode=ch141-05", dos: ["HC-DO-2610-231"] },
  { cases: "14/15", wh: "KL WAREHOUSE", item: "JAGER-(Q)", vk: 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=4"|totalheight=24"', dos: ["HC-DO-2610-396", "HC-DO-2610-401"] },
];

/* SCOPE=census (owner 2026-12-05, "全部根据目前的规则调整"): every company-1 full-spec
   bucket whose ledger is negative while the blank bucket of the same item +
   warehouse holds open lots (check-stock-settlement.mjs class FULLSPEC_FROM_BLANK).
   Such a bucket has no evidence DO, so the evidence gate is replaced by the
   mirror gate the planner already applies: N may not exceed what the bucket's
   DOs shipped for order lines whose own receipt is an AutoCount mirror GRN. */
const SCOPE = (process.env.SCOPE ?? "named").toLowerCase();
if (!["named", "census"].includes(SCOPE)) { console.error(`REFUSED: SCOPE must be named or census (got ${SCOPE}).`); process.exit(2); }
let TARGETS = NAMED_TARGETS;
async function censusTargets(sql) {
  const rows = await sql`
    WITH b AS (
      SELECT warehouse_id, item_code, coalesce(variant_key, '') AS vk, sum(qty)::float8 AS bal
        FROM scm.inventory_balances WHERE company_id = ${COMPANY} GROUP BY 1, 2, 3),
    bl AS (
      SELECT warehouse_id, item_code, sum(qty_remaining)::float8 AS q FROM scm.inventory_lots
       WHERE company_id = ${COMPANY} AND variant_key = '' AND qty_remaining > 0 GROUP BY 1, 2)
    SELECT w.code AS wh, b.item_code AS item, b.vk
      FROM b JOIN bl USING (warehouse_id, item_code) JOIN scm.warehouses w ON w.id = b.warehouse_id
     WHERE b.vk <> '' AND b.bal < 0 AND bl.q > 0
     ORDER BY w.code, b.item_code, b.vk`;
  const named = new Set(NAMED_TARGETS.map((t) => `${t.wh}|${t.item}|${t.vk}`));
  return rows.map((r, i) => ({ cases: `census-${i + 1}`, wh: r.wh, item: r.item, vk: r.vk, dos: [], census: true }))
    .filter((t) => !named.has(`${t.wh}|${t.item}|${t.vk}`));
}

/** Everything the planner needs about one bucket, company 1 only. `lock` takes
 *  row locks on the bucket's lots (apply, inside the bucket's transaction). */
async function readBucket(tx, t, lock) {
  const [wh] = await tx`SELECT id FROM scm.warehouses WHERE code = ${t.wh} AND company_id = ${COMPANY}`;
  if (!wh) return { ...t, missingWarehouse: true };
  const whId = wh.id;
  if (lock) {
    await tx`SELECT id FROM scm.inventory_lots
              WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${t.item}
                AND coalesce(variant_key, '') IN ('', ${t.vk}) AND qty_remaining > 0
              ORDER BY id FOR UPDATE`;
  }
  const [foreign] = await tx`
    SELECT count(*)::int AS c FROM scm.inventory_lots
     WHERE warehouse_id = ${whId} AND item_code = ${t.item} AND company_id <> ${COMPANY} AND qty_remaining > 0`;
  // Swallowed PO units: a DO OUT that was costed later by a PO lot whose PO
  // carries a line for a DIFFERENT, still open and undelivered SO line.
  // "Delivered" = on a DO in a stock-out state (shared/do-shipped-states.ts
  // DO_STOCK_OUT_STATES): a DRAFT DO has taken nothing off the shelf yet.
  const stolen = await tx`
    SELECT c.qty_consumed::int AS qty, m.source_doc_no AS do_no, l.batch_no, l.source_doc_no AS lot_doc,
           bound.lines
      FROM scm.inventory_lot_consumptions c
      JOIN scm.inventory_lots l ON l.id = c.lot_id AND l.company_id = ${COMPANY}
      JOIN scm.inventory_movements m ON m.id = c.movement_id AND m.company_id = ${COMPANY}
      CROSS JOIN LATERAL (
        SELECT coalesce(json_agg(json_build_object(
                 'doc_no', s.doc_no, 'line_no', s.line_no, 'qty', s.qty::float8,
                 'delivered', dl.qty, 'status', s.stock_status, 'ready', s.stock_qty_ready::float8)
                 ORDER BY s.doc_no, s.line_no), '[]'::json) AS lines
          FROM scm.purchase_orders po
          JOIN scm.purchase_order_items pi ON pi.purchase_order_id = po.id AND pi.company_id = ${COMPANY}
          JOIN scm.mfg_sales_order_items s ON s.id = pi.so_item_id AND s.company_id = ${COMPANY}
          JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = ${COMPANY}
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(di.qty), 0)::float8 AS qty
              FROM scm.delivery_order_items di
              JOIN scm.delivery_orders d ON d.id = di.delivery_order_id AND d.company_id = ${COMPANY}
             WHERE di.so_item_id = s.id
               AND upper(coalesce(d.status::text, '')) IN ('LOADED', 'DISPATCHED', 'IN_TRANSIT', 'SIGNED', 'DELIVERED', 'INVOICED')) dl
         WHERE po.po_number = l.batch_no AND po.company_id = ${COMPANY}
           AND pi.item_code = l.item_code
           AND coalesce(s.cancelled, false) = false
           AND upper(coalesce(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED', 'DELIVERED', 'INVOICED')
           AND dl.qty < s.qty
           AND NOT EXISTS (SELECT 1 FROM scm.delivery_order_items di2
                            WHERE di2.delivery_order_id = m.source_doc_id AND di2.so_item_id = s.id)
      ) bound
     WHERE c.company_id = ${COMPANY}
       AND l.warehouse_id = ${whId} AND l.item_code = ${t.item} AND coalesce(l.variant_key, '') = ${t.vk}
       AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
       AND l.batch_no IS NOT NULL AND m.created_at < l.received_at
     ORDER BY l.received_at, c.id`;
  const bal = async (vk) => n((await tx`
    SELECT coalesce(sum(qty), 0)::float8 AS q FROM scm.inventory_balances
     WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${t.item}
       AND coalesce(variant_key, '') = ${vk}`)[0].q);
  const [fullLots] = await tx`
    SELECT coalesce(sum(qty_remaining), 0)::float8 AS q FROM scm.inventory_lots
     WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${t.item}
       AND coalesce(variant_key, '') = ${t.vk} AND qty_remaining > 0`;
  // The same OUT population fn_reconcile_uncosted_out walks (its guards copied).
  const [unc] = await tx`
    SELECT coalesce(sum(greatest(abs(m.qty) - coalesce((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c
                                                          WHERE c.movement_id = m.id), 0) - coalesce(r.returned_qty, 0), 0)), 0)::float8 AS q
      FROM scm.inventory_movements m
      LEFT JOIN (${tx.unsafe(doOutReturnedSql())}) r ON r.movement_id = m.id
     WHERE m.company_id = ${COMPANY} AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
       AND m.warehouse_id = ${whId} AND m.item_code = ${t.item} AND coalesce(m.variant_key, '') = ${t.vk}
       AND EXISTS (SELECT 1 FROM scm.delivery_orders d
                    WHERE d.id = m.source_doc_id AND d.company_id = ${COMPANY}
                      AND coalesce(d.is_dropship, false) = false AND upper(coalesce(d.status::text, '')) <> 'CANCELLED')
       AND NOT (m.batch_no IS NOT NULL AND EXISTS (
             SELECT 1 FROM scm.delivery_order_items di
              WHERE di.delivery_order_id = m.source_doc_id AND di.committed_po_batch_no = m.batch_no
                AND di.item_code = m.item_code AND coalesce(di.committed_variant_key, '') = coalesce(m.variant_key, '')
                AND di.committed_batch_strict = TRUE))`;
  // Exactly the lots fn_consume_fifo will walk: variant_key = '' (not NULL).
  const blankLots = await tx`
    SELECT id, qty_remaining::int AS qty_remaining, unit_cost_sen, source_doc_no, batch_no,
           to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS received_at
      FROM scm.inventory_lots
     WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${t.item}
       AND variant_key = '' AND qty_remaining > 0
     ORDER BY received_at, id`;
  const [nullBlank] = await tx`
    SELECT coalesce(sum(qty_remaining), 0)::float8 AS q FROM scm.inventory_lots
     WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${t.item}
       AND variant_key IS NULL AND qty_remaining > 0`;
  const [prior] = await tx`
    SELECT coalesce(sum(qty), 0)::float8 AS q, string_agg(DISTINCT source_doc_no, ' ') AS docs
      FROM scm.inventory_movements
     WHERE company_id = ${COMPANY} AND movement_type = 'ADJUSTMENT' AND source_doc_type = 'ADJUSTMENT'
       AND warehouse_id = ${whId} AND item_code = ${t.item} AND coalesce(variant_key, '') = ${t.vk}
       AND qty > 0 AND notes LIKE ${NOTE_PREFIX + "%"}`;
  const open = stolen.filter((s) => s.lines.length > 0);
  // Units on hand that belong to OTHER live hard-bound lines: per open PO batch
  // in the full bucket (not a swallowed one), what its live lines still hold,
  // capped at the batch's units here. Same hold the FIFO trigger honours.
  const openBatches = [...new Set(open.map((s) => s.batch_no))];
  const held = await tx`
    SELECT x.batch_no, x.onhand, least(x.onhand, scm.fn_hard_bound_held_qty(x.batch_no, ${t.item}, NULL::uuid))::int AS held
      FROM (SELECT batch_no, sum(qty_remaining)::int AS onhand FROM scm.inventory_lots
             WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${t.item}
               AND coalesce(variant_key, '') = ${t.vk} AND qty_remaining > 0
               AND batch_no IS NOT NULL AND NOT (batch_no = ANY(${openBatches}::text[]))
             GROUP BY batch_no) x
     ORDER BY x.batch_no`;
  // DO OUT units of this full bucket whose order line's own receipt is an
  // AutoCount mirror GRN: shipped from stock the blank bucket still counts.
  const mirror = await tx`
    SELECT m.source_doc_no AS do_no, (abs(m.qty) - coalesce(r.returned_qty, 0))::int AS qty, coalesce(c.took, '-') AS took,
           (SELECT string_agg(DISTINCT s.doc_no || ' line ' || s.line_no || ' own ' || g.grn_number, '; ')
              FROM scm.delivery_order_items di
              JOIN scm.mfg_sales_order_items s ON s.id = di.so_item_id AND s.company_id = ${COMPANY}
              JOIN scm.purchase_order_items pi ON pi.so_item_id = s.id AND pi.item_code = di.item_code AND pi.company_id = ${COMPANY}
              JOIN scm.grn_items gi ON gi.purchase_order_item_id = pi.id
              JOIN scm.grns g ON g.id = gi.grn_id AND g.company_id = ${COMPANY} AND coalesce(g.migrated_no_stock, false)
             WHERE di.delivery_order_id = m.source_doc_id AND di.item_code = m.item_code) AS own
      FROM scm.inventory_movements m
      LEFT JOIN LATERAL (
        SELECT string_agg(coalesce(l.source_doc_no, '-') || ' x' || c.qty_consumed::int, ', ' ORDER BY c.id) AS took
          FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id
         WHERE c.movement_id = m.id) c ON true
      LEFT JOIN (${tx.unsafe(doOutReturnedSql())}) r ON r.movement_id = m.id
     WHERE m.company_id = ${COMPANY} AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
       AND m.warehouse_id = ${whId} AND m.item_code = ${t.item} AND coalesce(m.variant_key, '') = ${t.vk}
       AND EXISTS (SELECT 1 FROM scm.delivery_orders d
                    WHERE d.id = m.source_doc_id AND d.company_id = ${COMPANY}
                      AND coalesce(d.is_dropship, false) = false AND upper(coalesce(d.status::text, '')) <> 'CANCELLED')
     ORDER BY m.created_at, m.id`;
  const mirrorRows = mirror.filter((r) => r.own);
  // Blank-bucket outflows the lot ledger never took (explains blank ledger != blank lots).
  const [blankShort] = await tx`
    SELECT coalesce(sum(greatest(abs(m.qty) - coalesce((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c
                                                          WHERE c.movement_id = m.id), 0) - coalesce(r.returned_qty, 0), 0)), 0)::float8 AS q,
           string_agg(DISTINCT m.source_doc_no, ' ') FILTER (WHERE abs(m.qty) > coalesce((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id), 0) + coalesce(r.returned_qty, 0)) AS docs
      FROM scm.inventory_movements m
      LEFT JOIN (${tx.unsafe(doOutReturnedSql())}) r ON r.movement_id = m.id
     WHERE m.company_id = ${COMPANY} AND m.warehouse_id = ${whId} AND m.item_code = ${t.item}
       AND coalesce(m.variant_key, '') = '' AND (m.movement_type = 'OUT' OR m.qty < 0)`;
  return {
    ...t, warehouseId: whId, itemCode: t.item,
    stolen, evidenceFound: t.census === true || stolen.some((s) => t.dos.includes(s.do_no)),
    foreignLots: n(foreign.c) > 0,
    stolenOpen: open.reduce((s, r) => s + r.qty, 0),
    fullBal: await bal(t.vk), fullLots: n(fullLots.q), uncosted: n(unc.q),
    blankBal: await bal(""), nullBlankLots: n(nullBlank.q),
    blankLots: blankLots.map((l) => ({ id: l.id, qtyRemaining: l.qty_remaining, unitCostSen: n(l.unit_cost_sen), sourceDocNo: l.source_doc_no, batchNo: l.batch_no, receivedAt: l.received_at })),
    priorRekeyQty: n(prior.q), priorRekeyDocs: prior.docs,
    heldRows: held, heldOther: held.reduce((s, h) => s + n(h.held), 0),
    mirrorRows, mirrorShipped: mirrorRows.reduce((s, r) => s + n(r.qty), 0), fullDoOuts: mirror,
    blankUncostedOut: n(blankShort.q), blankUncostedDocs: blankShort.docs,
  };
}

const lotLabel = (s) => `${s.sourceDocNo ?? "(no doc)"}${s.batchNo ? ` batch ${s.batchNo}` : ""} rcv ${String(s.receivedAt).slice(0, 10)} [${String(s.lotId).slice(0, 8)}]`;

function printBucket(i, b) {
  const p = b.plan;
  console.log(`\n=== BUCKET ${i + 1}/${TARGETS.length} (case ${b.cases}): ${p ? p.status : "SKIP"} — ${b.item} @ ${b.wh} — ${b.vk}`);
  if (b.missingWarehouse) return;
  console.log(b.census ? "  census bucket: no evidence DO; the mirror gate bounds N" : `  evidence DOs: ${b.dos.join(", ")} — ${b.evidenceFound ? "found" : "NOT FOUND"}`);
  for (const s of b.stolen) {
    const lines = s.lines.length
      ? s.lines.map((l) => `${l.doc_no} line ${l.line_no} qty ${l.qty} delivered ${l.delivered} ${l.status ?? "-"}/${l.ready ?? "-"}`).join("; ")
      : "no open undelivered line (not counted)";
    console.log(`  swallowed: ${s.qty} of PO lot ${s.batch_no} (${s.lot_doc ?? "-"}) by ${s.do_no} -> owed to ${lines}`);
  }
  for (const h of b.heldRows) console.log(`  held for other lines: ${h.held} of ${h.onhand} on hand from PO batch ${h.batch_no}`);
  console.log(`  full variant: ledger ${b.fullBal}, open lots ${b.fullLots}, uncosted DO units ${b.uncosted}; owed (swallowed, open) ${b.stolenOpen} + held for other lines ${b.heldOther}`);
  for (const r of b.fullDoOuts) console.log(`  DO OUT ${r.do_no} x${r.qty} took ${r.took}${r.own ? ` — MIRROR-RECEIVED order line (${r.own})` : ""}`);
  console.log(`  units shipped from this bucket for mirror-received order lines: ${b.mirrorShipped}`);
  console.log(`  blank variant: ledger ${b.blankBal}, open lots (key '') ${b.blankLots.reduce((s, l) => s + l.qtyRemaining, 0)}${b.nullBlankLots ? `, NULL-key lots ${b.nullBlankLots} (not consumable by the trigger, ignored)` : ""}${b.blankUncostedOut ? `; blank outflow units no lot covered ${b.blankUncostedOut} (${b.blankUncostedDocs})` : ""}`);
  if (b.priorRekeyQty) console.log(`  already re-keyed by this tool: ${b.priorRekeyQty} (${b.priorRekeyDocs})`);
  console.log(`  N: qty ledger needs ${p.nQty}, lot ledger needs ${p.nLots} -> ${p.status === "REKEY" ? `re-key ${p.n}` : p.status}${p.reasons.length ? ` (${p.reasons.join("; ")})` : ""}`);
  for (const s of p.slices) console.log(`    take ${s.qty} from blank lot ${lotLabel(s)}; IN ${s.qty} to the full variant at the unit cost of that lot`);
}

async function planAll(sql) {
  const raw = [];
  for (const t of TARGETS) raw.push(await sql.begin("READ ONLY", (tx) => readBucket(tx, t, false)));
  const ready = raw.filter((b) => !b.missingWarehouse);
  const planned = planRekeyAll(ready);
  const missing = { status: "SKIP", reasons: ["warehouse not found in company 1"], nQty: 0, nLots: 0, n: 0, slices: [] };
  return raw.map((b) => (b.missingWarehouse ? { ...b, stolen: [], plan: missing } : planned[ready.indexOf(b)]));
}

/** One bucket, one transaction: re-read under lock, re-plan, refuse a drift
 *  from the printed plan, write, assert, commit. Returns what was written. */
async function applyBucket(sql, planned) {
  return sql.begin(async (tx) => {
    const live = await readBucket(tx, planned, true);
    const [p] = planRekeyAll([live]).map((x) => x.plan);
    // Earlier buckets of this run already took their share of a shared blank
    // pool and committed, so the live read already reflects it.
    if (p.status !== "REKEY" || p.n !== planned.plan.n || JSON.stringify(p.slices) !== JSON.stringify(planned.plan.slices)) {
      throw new Error(`live re-plan differs from the printed plan (now ${p.status} ${p.n}); bucket not written`);
    }
    const [{ tag }] = await tx`SELECT to_char(now() AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYMM') AS tag`;
    const series = `HC-SA-${tag}`;
    const [{ floor }] = await tx`
      SELECT coalesce(max((regexp_match(adjustment_no, '-(\\d+)$'))[1]::int), 0) AS floor
        FROM scm.stock_adjustments WHERE company_id = ${COMPANY} AND adjustment_no LIKE ${series + "-%"}`;
    const [{ next }] = await tx`SELECT scm.next_doc_no_n(${series}::text, ${n(floor)}::int) AS next`;
    const docNo = `${series}-${String(next).padStart(3, "0")}`;
    const lotsNamed = [...new Set(live.stolen.filter((s) => s.lines.length).map((s) => s.batch_no))];
    const shippers = [...new Set(live.mirrorRows.map((r) => r.do_no))];
    const notes = `${NOTE_PREFIX} AutoCount blank stock shipped under full spec by ${(shippers.length ? shippers : planned.dos).join(", ")}; ${p.n} unit(s) back to the full variant for ${lotsNamed.join(", ")} (rekey-blank-stock.mjs, runs 47314607316 / 47482128362 cases ${planned.cases})`;
    const [meta] = await tx`
      SELECT product_name, variants, description2 FROM scm.inventory_movements
       WHERE company_id = ${COMPANY} AND warehouse_id = ${live.warehouseId} AND item_code = ${live.item}
         AND coalesce(variant_key, '') = ${live.vk} AND jsonb_typeof(variants) = 'object'
       ORDER BY created_at DESC LIMIT 1`;
    const [grp] = await tx`
      SELECT pi.item_group FROM scm.purchase_order_items pi
        JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.company_id = ${COMPANY}
       WHERE pi.company_id = ${COMPANY} AND pi.item_code = ${live.item} AND po.po_number = ANY(${lotsNamed})
       LIMIT 1`;
    const [blankName] = await tx`SELECT product_name FROM scm.inventory_lots WHERE id = ${p.slices[0].lotId} AND company_id = ${COMPANY}`;
    const [hdr] = await tx`
      INSERT INTO scm.stock_adjustments (company_id, adjustment_no, warehouse_id, notes, created_by)
      VALUES (${COMPANY}, ${docNo}, ${live.warehouseId}, ${notes}, NULL) RETURNING id`;
    const lines = [
      { qty: -p.n, vk: "", name: blankName?.product_name ?? meta?.product_name ?? null, variants: null, d2: null, cost: null },
      ...p.slices.map((s) => ({ qty: s.qty, vk: live.vk, name: meta?.product_name ?? blankName?.product_name ?? null, variants: meta?.variants ?? null, d2: meta?.description2 ?? null, cost: s.unitCostSen })),
    ];
    let lineNo = 0;
    for (const l of lines) {
      lineNo += 1;
      await tx`
        INSERT INTO scm.stock_adjustment_lines (stock_adjustment_id, company_id, line_no, item_code, product_name, item_group,
                                                variants, description2, variant_key, batch_no, qty, unit_cost_sen, reason_code, notes)
        VALUES (${hdr.id}, ${COMPANY}, ${lineNo}, ${live.item}, ${l.name}, ${grp?.item_group ?? null},
                ${l.variants === null ? null : tx.json(l.variants)}, ${l.d2}, ${l.vk}, NULL, ${l.qty}, ${l.cost}, 'COUNT', ${notes})`;
    }
    const mv = (l) => tx`
      INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, variant_key, variants, description2,
                                           batch_no, product_name, qty, unit_cost_sen, source_doc_type, source_doc_id,
                                           source_doc_no, reason_code, notes, performed_by, company_id)
      VALUES ('ADJUSTMENT', ${live.warehouseId}, ${live.item}, ${l.vk}, ${l.variants === null ? null : tx.json(l.variants)}, ${l.d2},
              NULL, ${l.name}, ${l.qty}, ${l.cost ?? 0}, 'ADJUSTMENT', ${hdr.id}, ${docNo}, 'COUNT', ${notes}, NULL, ${COMPANY})
      RETURNING id`;
    // OUT first, and prove the trigger consumed exactly the planned blank lots.
    const [out] = await mv(lines[0]);
    const took = await tx`SELECT lot_id, qty_consumed::int AS q FROM scm.inventory_lot_consumptions WHERE movement_id = ${out.id} ORDER BY lot_id`;
    const want = p.slices.map((s) => `${s.lotId}:${s.qty}`).sort().join(",");
    const got = took.map((c) => `${c.lot_id}:${c.q}`).sort().join(",");
    if (want !== got) throw new Error(`blank OUT consumed ${got || "nothing"}, planned ${want}; bucket rolled back`);
    const inIds = [];
    for (const l of lines.slice(1)) inIds.push((await mv(l))[0].id);
    const opened = await tx`SELECT coalesce(sum(qty_received), 0)::int AS q FROM scm.inventory_lots WHERE movement_id = ANY(${inIds}) AND company_id = ${COMPANY}`;
    if (n(opened[0].q) !== p.n) throw new Error(`full-variant IN opened ${opened[0].q} lot units, planned ${p.n}; bucket rolled back`);
    const [rc] = await tx`SELECT scm.fn_reconcile_uncosted_out(${live.warehouseId}::uuid, ${live.item}, ${live.vk}, now(), NULL::uuid) AS q`;
    const recosted = await tx`
      SELECT DISTINCT c.source_doc_no FROM scm.inventory_lot_consumptions c
        JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE l.movement_id = ANY(${inIds}) AND l.company_id = ${COMPANY} AND c.source_doc_type = 'DO'`;
    const after = await readBucket(tx, planned, false);
    const owed = live.stolenOpen + live.heldOther;
    if (after.fullBal !== owed || after.fullLots - after.uncosted !== owed || after.blankBal !== live.blankBal - p.n) {
      throw new Error(`in-transaction shape check failed (full ledger ${after.fullBal}, full lots ${after.fullLots}, uncosted ${after.uncosted}, blank ledger ${after.blankBal}; owed ${owed}); bucket rolled back`);
    }
    return { docNo, n: p.n, reconciled: n(rc.q), recostedDos: recosted.map((r) => r.source_doc_no), before: live };
  });
}

const sql = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1 });
let failed = false;
try {
  notice(`REKEY BLANK STOCK — company ${COMPANY} — scope ${SCOPE} — ${APPLY ? "APPLY (writes will be COMMITTED)" : "PLAN (nothing is written)"}`);
  if (SCOPE === "census") TARGETS = await sql.begin("READ ONLY", (tx) => censusTargets(tx));
  const buckets = await planAll(sql);
  buckets.forEach((b, i) => printBucket(i, b));
  const todo = buckets.filter((b) => b.plan.status === "REKEY");
  console.log("\nPLAN\n#\tcase\tstatus\titem\twh\tN\tblank lots to consume\towed SO lines\treason");
  buckets.forEach((b, i) => console.log([i + 1, b.cases, b.plan.status, b.item, b.wh, b.plan.n,
    b.plan.slices.map((s) => `${s.qty} x ${lotLabel(s)}`).join("; ") || "-",
    (b.stolen ?? []).flatMap((s) => s.lines.map((l) => `${l.doc_no}/${l.line_no}(${l.status ?? "-"})`)).join(" ") || "-",
    b.plan.reasons.join("; ") || "-"].join("\t")));
  notice(`PLAN: ${todo.length} bucket(s) to re-key, ${todo.reduce((s, b) => s + b.plan.n, 0)} unit(s); ${buckets.filter((b) => b.plan.status === "NOTHING").length} nothing to do; ${buckets.filter((b) => b.plan.status === "SKIP").length} skipped`);

  if (!APPLY) {
    console.log(`\nPLAN ONLY — nothing was written. To apply: MODE=apply CONFIRM="${CONFIRM_PHRASE}"`);
  } else {
    const done = [];
    for (const b of todo) {
      try {
        const r = await applyBucket(sql, b);
        done.push({ b, r });
        console.log(`APPLIED ${r.docNo}: ${b.item} @ ${b.wh} ${b.vk} — ${r.n} unit(s) re-keyed; retro-cost took ${r.reconciled} unit(s) for ${r.recostedDos.join(", ") || "no DO"}`);
      } catch (e) {
        failed = true;
        console.log(`FAILED ${b.item} @ ${b.wh} ${b.vk}: ${e.message}`);
      }
    }
    if (done.length) {
      // The allocation queue is one GLOBAL row (no company column): the worker's
      // five-minute cron runs the canonical recompute, as after any adjustment.
      await sql`INSERT INTO scm.stock_allocation_recompute_queue (job_key, requested_at, reason)
                VALUES ('GLOBAL', now(), ${"rekey-blank-stock: spec re-key adjustments posted"})
                ON CONFLICT (job_key) DO UPDATE SET request_token = gen_random_uuid(),
                  requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
      console.log("Allocation recompute requested (queue row GLOBAL).");
      const dos = [...new Set(done.flatMap((d) => d.r.recostedDos))];
      if (dos.length) console.log(`Next: restamp-do-actual-cost.mjs with DOS=${dos.join(",")} so the DO line costs follow the retro-cost.`);
    }
    await sql.end();

    // ── Verify on a FRESH connection: the SHAPE of every applied bucket ──
    const v = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1 });
    console.log("\nVERIFY (fresh connection)");
    // Buckets of one item and warehouse share one blank pool, applied in order: each read its
    // "before" after the earlier ones, so it expects its own move plus every later one in the pool.
    const laterOut = (i) => done.slice(i).filter((d) => d.b.item === done[i].b.item && d.b.wh === done[i].b.wh).reduce((t, d) => t + d.r.n, 0);
    for (const [i, { b, r }] of done.entries()) {
      const now = await v.begin("READ ONLY", (tx) => readBucket(tx, b, false));
      const [replan] = planRekeyAll([now]).map((x) => x.plan);
      const docMv = await v`
        SELECT coalesce(variant_key, '') AS vk, sum(qty)::int AS q, count(*)::int AS c FROM scm.inventory_movements
         WHERE company_id = ${COMPANY} AND source_doc_type = 'ADJUSTMENT' AND source_doc_no = ${r.docNo} GROUP BY 1`;
      const outQ = docMv.find((m) => m.vk === "")?.q ?? 0;
      const inQ = docMv.find((m) => m.vk === b.vk)?.q ?? 0;
      const problems = [];
      if (outQ !== -r.n || inQ !== r.n || docMv.length !== 2) problems.push(`document movements blank ${outQ} / full ${inQ} (want -${r.n} / +${r.n})`);
      const owed = r.before.stolenOpen + r.before.heldOther;
      if (now.fullBal !== owed) problems.push(`full ledger ${now.fullBal}, want ${owed}`);
      if (now.fullLots - now.uncosted !== owed) problems.push(`full open lots ${now.fullLots} - uncosted ${now.uncosted}, want ${owed}`);
      const blankWant = r.before.blankBal - laterOut(i);
      if (now.blankBal !== blankWant) problems.push(`blank ledger ${now.blankBal}, want ${blankWant}`);
      if (replan.status !== "NOTHING") problems.push(`re-plan reads ${replan.status} ${replan.n}, want NOTHING`);
      console.log(`  ${r.docNo} ${b.item} @ ${b.wh}: ${problems.length ? "SHAPE PROBLEM — " + problems.join("; ") : `ok (full ledger ${now.fullBal}, full open lots ${now.fullLots}, blank ledger ${now.blankBal}, re-plan NOTHING)`}`);
      if (problems.length) failed = true;
    }
    await v.end();
  }
} catch (e) {
  console.error(`FAILED: ${e.message}`);
  failed = true;
} finally {
  await sql.end().catch(() => {});
}
if (failed) process.exitCode = 1;
