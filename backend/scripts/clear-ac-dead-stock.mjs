// clear-ac-dead-stock.mjs — write off AutoCount opening bedframe / sofa stock
// that no order holds (company 1). Plan by default.
//
// ── WHY ──────────────────────────────────────────────────────────────────────
// Bedframe and sofa ship hard-bound: every unit received since 2026-09-07 came
// in on a PO line for a known order. What still stands in the AutoCount opening
// lots (source_doc_type AC_CUTOVER: AC-BAL-2026-08-09, AC-BAL-LAYERS-2026-08-10,
// AC-BAL-SOFA-2026-08-10, AC-BAL-2026-09-07-2221), outside the display
// warehouses and beyond what old undelivered orders still need, is stock the
// ledger carries but the warehouse no longer has. The owner approved the list
// lot by lot on 2026-12-16 (245 units); the first plan run (49772233908) found
// 4 of them held by live orders and 9 matching an open order by fabric, so the list
// is 232 units (bedframe 131, sofa 101). The approved
// lots and units are data/ac-dead-clear-2026-12-16.json; nothing else is read
// as a target.
//
// ── WHAT IT WRITES ───────────────────────────────────────────────────────────
// Per warehouse, ONE stock adjustment (HC-SA-YYMM-NNN, reason WRITEOFF), with
// one OUT line per (item, variant_key) bucket, the same three tables the
// adjustment route writes (stock_adjustments, stock_adjustment_lines,
// inventory_movements source_doc_type ADJUSTMENT). The FIFO trigger consumes
// the bucket's lots oldest first; the planner (lib/clear-ac-dead-stock-plan.mjs)
// clears a bucket only when those oldest units are all opening lots with no DS
// number and no order pin, and each bucket is written in its own savepoint
// that rolls back unless the trigger consumed exactly the planned lots. A
// skipped bucket is printed with its reason and left untouched.
// Then the allocation recompute is queued, as after any adjustment.
//
// Public repository: output carries doc numbers, item codes and quantities
// only, never money (lib/public-log-guard.mjs).
//
// ── HOW TO RUN ───────────────────────────────────────────────────────────────
//   MODE=plan (default): reads, prints the plan, writes nothing.
//   MODE=apply CONFIRM="CLEAR AC DEAD STOCK": writes, then re-reads every
//   applied document on a FRESH connection and checks its shape.
//   Actions: "Run a backend script on production", script clear-ac-dead-stock.mjs.
//
// RE-RUN: idempotent. A warehouse that already carries a document whose notes
// start with the NOTE_PREFIX plans NOTHING.
// Reversal: post the opposite adjustment (IN, same bucket, same units) per document.
import "./lib/public-log-guard.mjs";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { planClearBucket } from "./lib/clear-ac-dead-stock-plan.mjs";

const COMPANY = 1;
const CONFIRM_PHRASE = "CLEAR AC DEAD STOCK";
const NOTE_PREFIX = "AC opening dead stock write-off 2026-12-16:";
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
const DS_TAIL = /(?:^|-)DS(\d{3,})$/i;

const DATA = JSON.parse(readFileSync(new URL("./data/ac-dead-clear-2026-12-16.json", import.meta.url), "utf8"));
const APPROVED = DATA.lots;

/** Reads every bucket an approved lot sits in, and plans it. */
async function planAll(tx) {
  const ids = APPROVED.map((a) => a.lotId);
  const own = await tx`
    SELECT l.id, l.warehouse_id, w.code AS wh, l.item_code, l.variant_key, l.source_doc_type
      FROM scm.inventory_lots l JOIN scm.warehouses w ON w.id = l.warehouse_id
     WHERE l.company_id = ${COMPANY} AND l.id = ANY(${ids}::uuid[])`;
  const found = new Map(own.map((r) => [r.id, r]));
  const missing = APPROVED.filter((a) => !found.get(a.lotId) || found.get(a.lotId).source_doc_type !== "AC_CUTOVER" || found.get(a.lotId).wh !== a.warehouse || found.get(a.lotId).item_code !== a.item);
  const done = await tx`
    SELECT DISTINCT warehouse_id FROM scm.stock_adjustments
     WHERE company_id = ${COMPANY} AND notes LIKE ${NOTE_PREFIX + "%"}`;
  const doneWh = new Set(done.map((r) => r.warehouse_id));
  const buckets = new Map();
  for (const a of APPROVED) {
    const r = found.get(a.lotId);
    if (!r || missing.includes(a)) continue;
    const key = `${r.warehouse_id}|${r.item_code}|${r.variant_key}`;
    if (!buckets.has(key)) buckets.set(key, { warehouseId: r.warehouse_id, wh: r.wh, item: r.item_code, vk: r.variant_key, approved: [] });
    buckets.get(key).approved.push({ lotId: a.lotId, clear: a.clear });
  }
  const out = [];
  for (const b of buckets.values()) {
    // eslint-disable-next-line no-await-in-loop -- one read per bucket, a few hundred at most
    const lots = await tx`
      SELECT l.id, l.qty_remaining::int AS q, to_char(l.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS r,
             l.source_doc_type, l.batch_no,
             EXISTS (SELECT 1 FROM scm.mfg_sales_order_items si
                       JOIN scm.mfg_sales_orders so ON so.company_id = si.company_id AND so.doc_no = si.doc_no
                      WHERE si.company_id = ${COMPANY} AND l.batch_no IS NOT NULL AND si.allocated_batch_no = l.batch_no
                        AND si.item_code = l.item_code AND NOT si.cancelled
                        AND so.status::text IN ('CONFIRMED', 'IN_PRODUCTION', 'READY_TO_SHIP')
                        AND NOT EXISTS (SELECT 1 FROM scm.delivery_order_items di
                                          JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                                         WHERE di.so_item_id = si.id AND d.status::text NOT IN ('CANCELLED', 'DRAFT'))) AS pinned
        FROM scm.inventory_lots l
       WHERE l.company_id = ${COMPANY} AND l.warehouse_id = ${b.warehouseId} AND l.item_code = ${b.item}
         AND l.variant_key = ${b.vk} AND l.qty_remaining > 0`;
    b.lots = lots.map((l) => ({ id: l.id, qtyRemaining: l.q, receivedAt: l.r, isAc: l.source_doc_type === "AC_CUTOVER",
      isDs: DS_TAIL.test((l.batch_no ?? "").trim()), pinned: l.pinned }));
    b.plan = planClearBucket({ lots: b.lots, approved: b.approved, alreadyCleared: doneWh.has(b.warehouseId) });
    out.push(b);
  }
  out.sort((x, y) => (x.wh + x.item + x.vk < y.wh + y.item + y.vk ? -1 : 1));
  return { buckets: out, missing };
}

/** One warehouse, one transaction, one savepoint per bucket. */
async function applyWarehouse(sql, warehouseId, planned) {
  return sql.begin(async (tx) => {
    const { buckets } = await planAll(tx);
    const live = buckets.filter((b) => b.warehouseId === warehouseId);
    const [{ tag }] = await tx`SELECT to_char(now() AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYMM') AS tag`;
    const series = `HC-SA-${tag}`;
    const [{ floor }] = await tx`
      SELECT coalesce(max((regexp_match(adjustment_no, '-(\\d+)$'))[1]::int), 0) AS floor
        FROM scm.stock_adjustments WHERE company_id = ${COMPANY} AND adjustment_no LIKE ${series + "-%"}`;
    const [{ next }] = await tx`SELECT scm.next_doc_no_n(${series}::text, ${n(floor)}::int) AS next`;
    const docNo = `${series}-${String(next).padStart(3, "0")}`;
    const notes = `${NOTE_PREFIX} AutoCount opening bedframe/sofa units no order holds, approved by the owner lot by lot (clear-ac-dead-stock.mjs)`;
    const [hdr] = await tx`
      INSERT INTO scm.stock_adjustments (company_id, adjustment_no, warehouse_id, notes, created_by)
      VALUES (${COMPANY}, ${docNo}, ${warehouseId}, ${notes}, NULL) RETURNING id`;
    const written = [];
    const skipped = [];
    let lineNo = 0;
    for (const p of planned) {
      const b = live.find((x) => x.item === p.item && x.vk === p.vk);
      if (!b || b.plan.status !== "CLEAR" || b.plan.n !== p.plan.n || JSON.stringify(b.plan.slices) !== JSON.stringify(p.plan.slices)) {
        skipped.push({ p, why: `live re-plan differs (now ${b?.plan.status ?? "gone"} ${b?.plan.n ?? 0})` });
        continue;
      }
      try {
        // eslint-disable-next-line no-await-in-loop -- buckets are written one after another inside one transaction
        await tx.savepoint(async (sp) => {
          const [meta] = await sp`
            SELECT l.product_name, lower(p.category::text) AS grp,
                   (SELECT m.variants FROM scm.inventory_movements m WHERE m.id = l.movement_id) AS variants,
                   (SELECT m.description2 FROM scm.inventory_movements m WHERE m.id = l.movement_id) AS d2
              FROM scm.inventory_lots l LEFT JOIN scm.mfg_products p ON p.company_id = ${COMPANY} AND p.code = l.item_code
             WHERE l.id = ${b.plan.slices[0].lotId} AND l.company_id = ${COMPANY}`;
          const variants = meta?.variants && typeof meta.variants === "object" && !Array.isArray(meta.variants) ? meta.variants : null;
          lineNo += 1;
          await sp`
            INSERT INTO scm.stock_adjustment_lines (stock_adjustment_id, company_id, line_no, item_code, product_name, item_group,
                                                    variants, description2, variant_key, batch_no, qty, unit_cost_sen, reason_code, notes)
            VALUES (${hdr.id}, ${COMPANY}, ${lineNo}, ${b.item}, ${meta?.product_name ?? null}, ${meta?.grp ?? null},
                    ${variants === null ? null : sp.json(variants)}, ${meta?.d2 ?? null}, ${b.vk}, NULL, ${-b.plan.n}, NULL, 'WRITEOFF', ${notes})`;
          const [mv] = await sp`
            INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, variant_key, variants, description2,
                                                 batch_no, product_name, qty, unit_cost_sen, source_doc_type, source_doc_id,
                                                 source_doc_no, reason_code, notes, performed_by, company_id)
            VALUES ('ADJUSTMENT', ${warehouseId}, ${b.item}, ${b.vk}, ${variants === null ? null : sp.json(variants)}, ${meta?.d2 ?? null},
                    NULL, ${meta?.product_name ?? null}, ${-b.plan.n}, 0, 'ADJUSTMENT', ${hdr.id}, ${docNo}, 'WRITEOFF', ${notes}, NULL, ${COMPANY})
            RETURNING id`;
          const took = await sp`SELECT lot_id, qty_consumed::int AS q FROM scm.inventory_lot_consumptions WHERE movement_id = ${mv.id}`;
          const want = b.plan.slices.map((s) => `${s.lotId}:${s.qty}`).sort().join(",");
          const got = took.map((c) => `${c.lot_id}:${c.q}`).sort().join(",");
          if (want !== got) throw new Error(`OUT consumed ${got || "nothing"}, planned ${want}`);
        });
        written.push(b);
      } catch (e) {
        lineNo -= 1;
        skipped.push({ p, why: e.message });
      }
    }
    if (!written.length) throw new Error("no bucket of this warehouse could be written; document not created");
    return { docNo, written, skipped };
  });
}

const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
let failed = false;
try {
  notice(`CLEAR AC DEAD STOCK — company ${COMPANY} — ${APPROVED.length} approved lots, ${APPROVED.reduce((t, a) => t + a.clear, 0)} units — ${APPLY ? "APPLY (writes will be COMMITTED)" : "PLAN (nothing is written)"}`);
  const { buckets, missing } = await sql.begin("READ ONLY", (tx) => planAll(tx));
  for (const m of missing) console.log(`MISSING approved lot ${m.lotId} (${m.item} @ ${m.warehouse}): not found as an opening lot of that item and warehouse`);
  console.log("\nPLAN\nwarehouse\titem\tvariant\tstatus\tunits\treason");
  for (const b of buckets) console.log([b.wh, b.item, b.vk || "(blank)", b.plan.status, b.plan.n, b.plan.reasons.join("; ") || "-"].join("\t"));
  const todo = buckets.filter((b) => b.plan.status === "CLEAR");
  const units = todo.reduce((t, b) => t + b.plan.n, 0);
  notice(`PLAN: ${todo.length} bucket(s), ${units} unit(s) to write off; ${buckets.filter((b) => b.plan.status === "SKIP").length} skipped; ${buckets.filter((b) => b.plan.status === "NOTHING").length} nothing to do; ${missing.length} approved lot(s) missing`);
  if (missing.length) failed = true;

  if (!APPLY) {
    console.log(`\nPLAN ONLY — nothing was written. To apply: MODE=apply CONFIRM="${CONFIRM_PHRASE}"`);
  } else {
    const done = [];
    for (const wh of [...new Set(todo.map((b) => b.warehouseId))]) {
      const planned = todo.filter((b) => b.warehouseId === wh);
      try {
        // eslint-disable-next-line no-await-in-loop -- one warehouse document at a time
        const r = await applyWarehouse(sql, wh, planned);
        done.push({ wh, ...r });
        console.log(`APPLIED ${r.docNo} @ ${planned[0].wh}: ${r.written.length} bucket(s), ${r.written.reduce((t, b) => t + b.plan.n, 0)} unit(s) written off`);
        for (const s of r.skipped) { failed = true; console.log(`  SKIPPED ${s.p.item} ${s.p.vk || "(blank)"}: ${s.why}`); }
      } catch (e) {
        failed = true;
        console.log(`FAILED ${planned[0].wh}: ${e.message}`);
      }
    }
    if (done.length) {
      await sql`INSERT INTO scm.stock_allocation_recompute_queue (job_key, requested_at, reason)
                VALUES ('GLOBAL', now(), ${"clear-ac-dead-stock: opening dead stock written off"})
                ON CONFLICT (job_key) DO UPDATE SET request_token = gen_random_uuid(),
                  requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
      console.log("Allocation recompute requested (queue row GLOBAL).");
    }
    await sql.end();

    // ── Verify on a FRESH connection: the SHAPE of every applied document ──
    const v = postgres(url, { ssl: "require", prepare: false, max: 1 });
    console.log("\nVERIFY (fresh connection)");
    for (const d of done) {
      const problems = [];
      const mv = await v`
        SELECT m.item_code, m.variant_key, m.qty::int AS q,
               (SELECT coalesce(sum(c.qty_consumed), 0)::int FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id) AS consumed,
               (SELECT count(*)::int FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id
                 WHERE c.movement_id = m.id AND l.source_doc_type IS DISTINCT FROM 'AC_CUTOVER') AS foreign_lots
          FROM scm.inventory_movements m
         WHERE m.company_id = ${COMPANY} AND m.source_doc_type = 'ADJUSTMENT' AND m.source_doc_no = ${d.docNo}`;
      const lines = await v`
        SELECT count(*)::int AS c, coalesce(sum(sl.qty), 0)::int AS q FROM scm.stock_adjustment_lines sl
          JOIN scm.stock_adjustments s ON s.id = sl.stock_adjustment_id
         WHERE s.company_id = ${COMPANY} AND s.adjustment_no = ${d.docNo}`;
      const want = d.written.reduce((t, b) => t + b.plan.n, 0);
      if (mv.length !== d.written.length) problems.push(`${mv.length} movements, want ${d.written.length}`);
      if (lines[0].c !== d.written.length || lines[0].q !== -want) problems.push(`lines ${lines[0].c} / qty ${lines[0].q}, want ${d.written.length} / -${want}`);
      for (const m of mv) {
        if (m.q >= 0 || m.consumed !== -m.q) problems.push(`${m.item_code} OUT ${m.q} consumed ${m.consumed}`);
        if (m.foreign_lots) problems.push(`${m.item_code} consumed a non-opening lot`);
      }
      const { buckets: again } = await v.begin("READ ONLY", (tx) => planAll(tx));
      if (again.some((b) => b.warehouseId === d.wh && b.plan.status === "CLEAR")) problems.push("re-plan still reads CLEAR for this warehouse");
      console.log(`  ${d.docNo}: ${problems.length ? "SHAPE PROBLEM — " + problems.join("; ") : `ok (${mv.length} OUT lines, ${want} units, every unit from an opening lot, re-plan NOTHING)`}`);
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
