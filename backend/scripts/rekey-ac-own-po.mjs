// rekey-ac-own-po.mjs — give blank AutoCount opening bedframe units back to
// the orders whose own PO was received in AutoCount (company 1). Plan by default.
//
// ── WHY ──────────────────────────────────────────────────────────────────────
// An old order's own PO was received in AutoCount (its ERP GRN is a mirror,
// migrated_no_stock), so its unit came over in an opening lot with NO variant
// and NO batch. Nothing binds such a unit: the order reads short while the
// piece sits in Dead & Extra Stock. Owner 2026-12-16: follow SO -> PO; each
// approved lot goes back to its order under that PO's full variant and batch,
// which makes it the line's own hard-bound goods (docs/modules/mrp.md). Where
// one lot serves several lines (TRION (A) (HB STR)-(K), HC-SO-011850 lines 4
// and 5) the lines are filled in line order. The approved lots, orders and POs
// are data/ac-opening-own-po-2026-12-16.json; nothing else is a target. A
// target marked soFollowsPo (HC-SO-000822: no spec on the order) also copies
// the PO line's variants onto the order line, only while that line has none.
//
// ── WHAT IT WRITES ───────────────────────────────────────────────────────────
// Per warehouse ONE stock adjustment (HC-SA-YYMM-NNN, reason COUNT), the same
// three tables the adjustment route writes: per target an OUT of the blank
// bucket (the FIFO trigger must consume only AutoCount opening lots, else the
// target's savepoint rolls back) and per order line an IN under the PO's full
// variant, batch = the PO number, at the cost the OUT consumed. History is not
// edited. Then the allocation recompute is queued.
//
// Public repository: output carries doc numbers, item codes and quantities
// only, never money (lib/public-log-guard.mjs).
//
// ── HOW TO RUN ───────────────────────────────────────────────────────────────
//   MODE=plan (default): reads, prints the plan, writes nothing.
//   MODE=apply CONFIRM="REKEY AC OPENING TO OWN PO": writes, then re-reads
//   every applied document on a FRESH connection and checks its shape.
//   Actions: "Run a backend script on production", script rekey-ac-own-po.mjs.
//
// RE-RUN: idempotent. A target whose order line already holds units under its
// own PO batch plans NOTHING, and a target named in an earlier document's
// notes (NOTE_PREFIX + target key) is never written twice.
// A found target (owner 2026-12-17, HC-SO-010797) has no OUT: its unit is put
// back as found stock under its PO batch at the PO line's cost.
// Reversal: post the opposite adjustment (OUT of the PO batch, IN to blank) per document.
import "./lib/public-log-guard.mjs";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { planOwnPoRekey } from "./lib/rekey-ac-own-po-plan.mjs";
import { computeVariantKey } from "../src/scm/shared/variant-key.ts";

const COMPANY = 1;
const CONFIRM_PHRASE = "REKEY AC OPENING TO OWN PO";
const NOTE_PREFIX = "AC opening to own PO 2026-12-16:";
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
const LIVE = ["CONFIRMED", "IN_PRODUCTION", "READY_TO_SHIP"];

const DATA = JSON.parse(readFileSync(new URL("./data/ac-opening-own-po-2026-12-16.json", import.meta.url), "utf8"));
const TARGETS = DATA.targets.map((t) => ({ ...t, found: t.found === true, relabel: t.relabel === true, key: `${t.so}|${t.po}|${t.found === true ? "found" : t.lotId}` }));

const vkOf = (group, variants) => (variants && typeof variants === "object" && !Array.isArray(variants) ? computeVariantKey(group, variants) : "");

async function planAll(tx) {
  const lotIds = [...new Set(TARGETS.filter((t) => !t.found).map((t) => t.lotId))];
  const whRows = await tx`SELECT id, code FROM scm.warehouses WHERE company_id = ${COMPANY} AND code = ANY(${[...new Set(TARGETS.map((t) => t.warehouse))]}::text[])`;
  const whId = new Map(whRows.map((w) => [w.code, w.id]));
  const lots = await tx`
    SELECT l.id, l.warehouse_id, w.code AS wh, l.item_code, coalesce(l.variant_key, '') AS vk, l.batch_no,
           l.qty_remaining::int AS q, l.source_doc_type
      FROM scm.inventory_lots l JOIN scm.warehouses w ON w.id = l.warehouse_id
     WHERE l.company_id = ${COMPANY} AND l.id = ANY(${lotIds}::uuid[])`;
  const lotById = new Map(lots.map((l) => [l.id, l]));
  const done = await tx`SELECT notes FROM scm.stock_adjustments WHERE company_id = ${COMPANY} AND notes LIKE ${NOTE_PREFIX + "%"}`;
  const doneText = done.map((d) => d.notes).join("\n");
  const wanted = new Map();
  for (const t of TARGETS) if (!t.found && !doneText.includes(t.key)) wanted.set(t.lotId, (wanted.get(t.lotId) ?? 0) + t.qty);
  const out = [];
  for (const t of TARGETS) {
    const l = t.found ? (whId.get(t.warehouse) ? { warehouse_id: whId.get(t.warehouse), wh: t.warehouse, item_code: t.item } : undefined) : lotById.get(t.lotId);
    if (doneText.includes(t.key)) { out.push({ t, lot: l, plan: { status: "NOTHING", reasons: ["written by an earlier run"], slices: [] } }); continue; }
    const okLot = l && l.wh === t.warehouse && l.item_code === t.item;
    // eslint-disable-next-line no-await-in-loop -- one read per approved target, 17 targets
    const rows = await tx`
      SELECT si.id, si.line_no, si.qty::int AS qty, si.item_group, si.variants AS so_variants, si.cancelled,
             s.status::text AS so_status, coalesce(si.warehouse_id, s.warehouse_id) AS so_wh,
             pi.item_group AS po_group, pi.variants AS po_variants, po.status::text AS po_status, pi.unit_cost_sen AS po_cost,
             (po.status::text = 'PARTIALLY_RECEIVED' AND coalesce(pi.received_qty, 0) >= pi.qty) AS po_line_full,
             EXISTS (SELECT 1 FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                      WHERE di.so_item_id = si.id AND d.status::text NOT IN ('CANCELLED', 'DRAFT')
                        AND di.qty > (SELECT coalesce(sum(ri.qty_returned), 0) FROM scm.delivery_return_items ri
                                        JOIN scm.delivery_returns r ON r.id = ri.delivery_return_id
                                       WHERE ri.do_item_id = di.id AND r.status::text NOT IN ('CANCELLED', 'DRAFT'))) AS delivered,
             (SELECT coalesce(sum(x.qty_remaining), 0)::int FROM scm.inventory_lots x
               WHERE x.company_id = ${COMPANY} AND x.item_code = si.item_code AND x.batch_no = po.po_number AND x.qty_remaining > 0) AS own_lot_qty
        FROM scm.mfg_sales_order_items si
        JOIN scm.mfg_sales_orders s ON s.company_id = si.company_id AND s.doc_no = si.doc_no
        JOIN scm.purchase_order_items pi ON pi.company_id = si.company_id
         AND (pi.so_item_id = si.id OR EXISTS (SELECT 1 FROM scm.purchase_order_item_allocations a WHERE a.purchase_order_item_id = pi.id AND a.so_item_id = si.id))
        JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.company_id = si.company_id
       WHERE si.company_id = ${COMPANY} AND si.doc_no = ${t.so} AND si.item_code = ${t.item} AND po.po_number = ${t.po}
       ORDER BY si.line_no`;
    const lines = rows.map((r) => ({
      soItemId: r.id, lineNo: r.line_no, qty: r.qty,
      live: !r.cancelled && LIVE.includes(r.so_status) && (!l || !r.so_wh || r.so_wh === l.warehouse_id),
      delivered: r.delivered, ownLotQty: r.own_lot_qty, poStatus: r.po_line_full ? "RECEIVED" : r.po_status,
      poVk: vkOf(r.po_group ?? r.item_group, r.po_variants), soVk: vkOf(r.item_group, r.so_variants), poVariants: r.po_variants,
      soBlank: vkOf(r.item_group, r.so_variants) === "", soVariants: r.so_variants ?? null, poCost: r.po_cost,
    }));
    const plan = planOwnPoRekey({
      target: t,
      found: t.found,
      lot: t.found ? null : okLot ? { sourceDocType: l.source_doc_type, variantKey: l.vk, batchNo: l.batch_no, qtyRemaining: l.q } : null,
      lines, lotWanted: wanted.get(t.lotId) ?? 0,
    });
    plan.outVk = t.relabel && okLot ? (l.vk ?? "") : "";
    for (const s of plan.slices) {
      const ln = lines.find((x) => x.soItemId === s.soItemId);
      s.variants = ln?.poVariants ?? null;
      s.soVariants = ln?.soVariants ?? null;
      s.poCost = ln?.poCost ?? null;
    }
    if (t.soFollowsPo && plan.status === "REKEY" && plan.slices.some((s) => !lines.find((x) => x.soItemId === s.soItemId)?.soBlank)) {
      plan.status = "SKIP"; plan.reasons.push("soFollowsPo but the order line already has a spec");
    }
    out.push({ t, lot: l, plan });
  }
  return out;
}

/** One warehouse, one transaction, one savepoint per target. */
async function applyWarehouse(sql, warehouseId, planned) {
  return sql.begin(async (tx) => {
    const live = (await planAll(tx)).filter((x) => x.lot?.warehouse_id === warehouseId);
    const [{ tag }] = await tx`SELECT to_char(now() AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYMM') AS tag`;
    const series = `HC-SA-${tag}`;
    const [{ floor }] = await tx`
      SELECT coalesce(max((regexp_match(adjustment_no, '-(\\d+)$'))[1]::int), 0) AS floor
        FROM scm.stock_adjustments WHERE company_id = ${COMPANY} AND adjustment_no LIKE ${series + "-%"}`;
    const [{ next }] = await tx`SELECT scm.next_doc_no_n(${series}::text, ${n(floor)}::int) AS next`;
    const docNo = `${series}-${String(next).padStart(3, "0")}`;
    const notes = `${NOTE_PREFIX} AutoCount opening units back to the orders whose own PO was received in AutoCount, owner-approved (rekey-ac-own-po.mjs): ${planned.map((p) => p.t.key).join("; ")}`;
    const [hdr] = await tx`
      INSERT INTO scm.stock_adjustments (company_id, adjustment_no, warehouse_id, notes, created_by)
      VALUES (${COMPANY}, ${docNo}, ${warehouseId}, ${notes}, NULL) RETURNING id`;
    const written = [];
    const skipped = [];
    let lineNo = 0;
    for (const p of planned) {
      const x = live.find((y) => y.t.key === p.t.key);
      if (!x || x.plan.status !== "REKEY" || JSON.stringify(x.plan.slices.map((s) => [s.soItemId, s.qty])) !== JSON.stringify(p.plan.slices.map((s) => [s.soItemId, s.qty]))) {
        skipped.push({ p, why: `live re-plan differs (now ${x?.plan.status ?? "gone"})` });
        continue;
      }
      const qty = x.plan.slices.reduce((a, s) => a + s.qty, 0);
      try {
        // eslint-disable-next-line no-await-in-loop -- targets are written one after another inside one transaction
        await tx.savepoint(async (sp) => {
          const [meta] = await sp`
            SELECT (SELECT l.product_name FROM scm.inventory_lots l
                     WHERE l.company_id = ${COMPANY} AND l.item_code = ${x.t.item} AND l.product_name IS NOT NULL ORDER BY l.received_at DESC LIMIT 1) AS product_name,
                   (SELECT lower(p.category::text) FROM scm.mfg_products p WHERE p.company_id = ${COMPANY} AND p.code = ${x.t.item}) AS grp`;
          const wrote = [];
          let took = [];
          if (!x.t.found) {
            lineNo += 1;
            await sp`
              INSERT INTO scm.stock_adjustment_lines (stock_adjustment_id, company_id, line_no, item_code, product_name, item_group,
                                                      variants, description2, variant_key, batch_no, qty, unit_cost_sen, reason_code, notes)
              VALUES (${hdr.id}, ${COMPANY}, ${lineNo}, ${x.t.item}, ${meta?.product_name ?? null}, ${meta?.grp ?? null},
                      NULL, NULL, ${x.plan.outVk}, NULL, ${-qty}, NULL, 'COUNT', ${`${notes} | ${x.t.key}`})`;
            const [mvOut] = await sp`
              INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, variant_key, variants, description2,
                                                   batch_no, product_name, qty, unit_cost_sen, source_doc_type, source_doc_id,
                                                   source_doc_no, reason_code, notes, performed_by, company_id)
              VALUES ('ADJUSTMENT', ${warehouseId}, ${x.t.item}, ${x.plan.outVk}, NULL, NULL, NULL, ${meta?.product_name ?? null}, ${-qty}, 0,
                      'ADJUSTMENT', ${hdr.id}, ${docNo}, 'COUNT', ${notes}, NULL, ${COMPANY})
              RETURNING id`;
            took = await sp`
              SELECT c.lot_id, c.qty_consumed::int AS q, l.source_doc_type, l.unit_cost_sen
                FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id
               WHERE c.movement_id = ${mvOut.id}`;
            const consumed = took.reduce((a, c) => a + c.q, 0);
            const wrongLot = x.t.relabel ? took.some((c) => c.lot_id !== x.t.lotId) : took.some((c) => c.source_doc_type !== "AC_CUTOVER");
            if (consumed !== qty || wrongLot) {
              throw new Error(`OUT consumed ${took.map((c) => `${c.lot_id}:${c.q}:${c.source_doc_type}`).join(",") || "nothing"}, want ${qty} from ${x.t.relabel ? "the relabel lot" : "opening lots"}`);
            }
          }
          const units = took.flatMap((c) => Array.from({ length: c.q }, () => c.unit_cost_sen));
          for (const s of x.plan.slices) {
            const costs = units.splice(0, s.qty);
            const cost = x.t.found ? (s.poCost == null ? null : n(s.poCost)) : costs.length ? Math.round(costs.reduce((a, c) => a + n(c), 0) / costs.length) : null;
            const variants = s.variants && typeof s.variants === "object" && !Array.isArray(s.variants) ? s.variants : null;
            lineNo += 1;
            // eslint-disable-next-line no-await-in-loop -- one IN per order line, two at most
            await sp`
              INSERT INTO scm.stock_adjustment_lines (stock_adjustment_id, company_id, line_no, item_code, product_name, item_group,
                                                      variants, description2, variant_key, batch_no, qty, unit_cost_sen, reason_code, notes)
              VALUES (${hdr.id}, ${COMPANY}, ${lineNo}, ${x.t.item}, ${meta?.product_name ?? null}, ${meta?.grp ?? null},
                      ${variants === null ? null : sp.json(variants)}, NULL, ${s.vk}, ${x.t.po}, ${s.qty}, ${cost}, 'COUNT', ${`${notes} | ${x.t.key}`})`;
            // eslint-disable-next-line no-await-in-loop -- see above
            await sp`
              INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, variant_key, variants, description2,
                                                   batch_no, product_name, qty, unit_cost_sen, source_doc_type, source_doc_id,
                                                   source_doc_no, reason_code, notes, performed_by, company_id)
              VALUES ('ADJUSTMENT', ${warehouseId}, ${x.t.item}, ${s.vk}, ${variants === null ? null : sp.json(variants)}, NULL,
                      ${x.t.po}, ${meta?.product_name ?? null}, ${s.qty}, ${cost}, 'ADJUSTMENT', ${hdr.id}, ${docNo}, 'COUNT', ${notes}, NULL, ${COMPANY})`;
            wrote.push(s);
            if (x.t.soFollowsPo) {
              // eslint-disable-next-line no-await-in-loop -- one order line, owner-approved
              const upd = await sp`
                UPDATE scm.mfg_sales_order_items SET variants = ${sp.json(variants)}
                 WHERE company_id = ${COMPANY} AND id = ${s.soItemId}
                   AND variants IS NOT DISTINCT FROM ${s.soVariants === null ? null : sp.json(s.soVariants)}::jsonb RETURNING id`;
              if (upd.length !== 1) throw new Error(`${x.t.so} line ${s.lineNo}: order line changed since the plan, not overwritten`);
            }
          }
        });
        written.push(x);
      } catch (e) {
        skipped.push({ p, why: e.message });
      }
    }
    if (!written.length) throw new Error("no target of this warehouse could be written; document not created");
    return { docNo, written, skipped };
  });
}

const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
let failed = false;
try {
  notice(`REKEY AC OPENING TO OWN PO — company ${COMPANY} — ${TARGETS.length} approved targets, ${TARGETS.reduce((a, t) => a + t.qty, 0)} units — ${APPLY ? "APPLY (writes will be COMMITTED)" : "PLAN (nothing is written)"}`);
  const plans = await sql.begin("READ ONLY", (tx) => planAll(tx));
  console.log("\nPLAN\nwarehouse\titem\torder\tPO\tstatus\tunits -> line:variant\treason");
  for (const x of plans) {
    console.log([x.t.warehouse, x.t.item, x.t.so, x.t.po, x.plan.status,
      (x.plan.slices.map((s) => `${s.qty} -> line ${s.lineNo}: ${s.vk}`).join(" | ") || "-") + (x.t.soFollowsPo ? " (order line takes the PO spec)" : ""), x.plan.reasons.join("; ") || "-"].join("\t"));
  }
  const todo = plans.filter((x) => x.plan.status === "REKEY");
  notice(`PLAN: ${todo.length} target(s), ${todo.reduce((a, x) => a + x.plan.slices.reduce((b, s) => b + s.qty, 0), 0)} unit(s) to re-key; ${plans.filter((x) => x.plan.status === "SKIP").length} skipped; ${plans.filter((x) => x.plan.status === "NOTHING").length} nothing to do`);

  if (!APPLY) {
    console.log(`\nPLAN ONLY — nothing was written. To apply: MODE=apply CONFIRM="${CONFIRM_PHRASE}"`);
  } else {
    const done = [];
    for (const wh of [...new Set(todo.map((x) => x.lot.warehouse_id))]) {
      const planned = todo.filter((x) => x.lot.warehouse_id === wh);
      try {
        // eslint-disable-next-line no-await-in-loop -- one warehouse document at a time
        const r = await applyWarehouse(sql, wh, planned);
        done.push({ wh, ...r });
        console.log(`APPLIED ${r.docNo} @ ${planned[0].t.warehouse}: ${r.written.length} target(s)`);
        for (const s of r.skipped) { failed = true; console.log(`  SKIPPED ${s.p.t.key}: ${s.why}`); }
      } catch (e) {
        failed = true;
        console.log(`FAILED ${planned[0].t.warehouse}: ${e.message}`);
      }
    }
    if (done.length) {
      await sql`INSERT INTO scm.stock_allocation_recompute_queue (job_key, requested_at, reason)
                VALUES ('GLOBAL', now(), ${"rekey-ac-own-po: opening units back to their own PO"})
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
        SELECT m.item_code, m.variant_key, m.batch_no, m.qty::int AS q,
               (SELECT coalesce(sum(c.qty_consumed), 0)::int FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id) AS consumed,
               (SELECT count(*)::int FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id
                 WHERE c.movement_id = m.id AND l.source_doc_type IS DISTINCT FROM 'AC_CUTOVER') AS foreign_lots,
               (SELECT coalesce(array_agg(c.lot_id::text), '{}') FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id) AS lot_ids,
               (SELECT count(*)::int FROM scm.inventory_lots l WHERE l.movement_id = m.id AND l.batch_no = m.batch_no AND l.variant_key = m.variant_key) AS lots_made
          FROM scm.inventory_movements m
         WHERE m.company_id = ${COMPANY} AND m.source_doc_type = 'ADJUSTMENT' AND m.source_doc_no = ${d.docNo}`;
      const outs = mv.filter((m) => m.q < 0); const ins = mv.filter((m) => m.q > 0);
      const wantOuts = d.written.filter((x) => !x.t.found).length;
      if (outs.length !== wantOuts) problems.push(`${outs.length} OUT movements, want ${wantOuts}`);
      const relabelLots = new Set(d.written.filter((x) => x.t.relabel).map((x) => x.t.lotId));
      for (const m of outs) {
        if (m.consumed !== -m.q) problems.push(`${m.item_code} OUT ${m.q} consumed ${m.consumed}`);
        if (m.variant_key === "" && m.foreign_lots) problems.push(`${m.item_code} consumed a non-opening lot`);
        if (m.variant_key !== "" && m.lot_ids.some((id) => !relabelLots.has(id))) problems.push(`${m.item_code} relabel OUT consumed a lot outside the approved list`);
      }
      for (const m of ins) if (!m.batch_no || !m.variant_key || m.lots_made !== 1) problems.push(`${m.item_code} IN ${m.q} batch ${m.batch_no ?? "-"} made ${m.lots_made} lot(s)`);
      const foundUnits = d.written.filter((x) => x.t.found).reduce((a, x) => a + x.plan.slices.reduce((b, sl) => b + sl.qty, 0), 0);
      if (outs.reduce((a, m) => a - m.q, 0) + foundUnits !== ins.reduce((a, m) => a + m.q, 0)) problems.push("units out and in differ");
      const again = (await v.begin("READ ONLY", (tx) => planAll(tx))).filter((x) => x.lot?.warehouse_id === d.wh && x.plan.status === "REKEY");
      if (again.length) problems.push(`re-plan still reads REKEY for ${again.map((x) => x.t.key).join(", ")}`);
      console.log(`  ${d.docNo}: ${problems.length ? "SHAPE PROBLEM — " + problems.join("; ") : `ok (${outs.length} OUT / ${ins.length} IN, every unit from its approved lot, each IN one lot under its PO batch, re-plan NOTHING)`}`);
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
