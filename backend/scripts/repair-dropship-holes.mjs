// repair-dropship-holes.mjs — close the stock hole a drop-ship DO left when the
// order's own PO receipt never netted its OUT (company 1). Plan by default.
//
// ── THE DEFECT ───────────────────────────────────────────────────────────────
// A drop-ship DO posts its OUT before the goods are received (mig 0057); the
// PO's GRN IN is meant to net it (fn_reconcile_dropship_batch). Two ways it
// never did (check-dropship-uncovered-outs.mjs, run 47350196430):
//   MIRROR  the GRN is an AutoCount mirror (grns.migrated_no_stock): no IN was
//           ever written. The goods were received (GR + paid PI) and shipped,
//           so the DO's bucket reads -N with no lot behind it.
//   REAL    a real GRN IN landed in a DIFFERENT variant bucket of the same
//           warehouse (`legheight=default` on one side only): +N there, -N in
//           the DO's bucket, the same physical goods counted twice.
//
// ── THE REPAIR (one stock adjustment document per hole, HC-SA-YYMM-NNN) ─────
//   REAL:   OUT N from the receipt's bucket under the receipt's batch (the
//           trigger consumes exactly that PO lot), IN N to the DO's bucket
//           under the DO OUT's batch, at the consumed lot's cost.
//   MIRROR, blank stock present: OUT N from the blank (AutoCount, variant '')
//           bucket of the same warehouse, FIFO, IN N to the DO's bucket at the
//           consumed lots' cost (the AutoCount balance carried the unit).
//   MIRROR, no blank stock: IN N to the DO's bucket at the PO line's unit cost
//           (the receipt the ERP never recorded).
// Then the new lot costs the drop-ship OUT: fn_reconcile_dropship_batch for a
// batched OUT; for an unbatched OUT the same writes inline for that one OUT
// (consumption row, lot qty_remaining, OUT cost restamp).
// History is not edited. Every write is checked inside the transaction; any
// surprise rolls that hole back. SKIP (not written): the receipt's lot is gone
// (another order used it), no warehouse match, or the two ledgers disagree.
// NO_RECEIPT / NO_PO holes are never written: listed for the owner.
//
// Public repository: output carries doc numbers, item codes, warehouse codes
// and quantities only, never money or customer names.
//
// ── HOW TO RUN ───────────────────────────────────────────────────────────────
//   MODE=plan (default): reads, prints the plan, writes nothing.
//   MODE=apply CONFIRM="REPAIR DROP-SHIP HOLES" ONLY_DOS=HC-DO-...,HC-DO-...
//   ONLY_DOS is required on apply (the owner approves DOs, not a class).
//   Add ONLY_ITEMS=CODE,CODE to narrow to some lines of those DOs.
//   Then every applied hole is re-read on a FRESH connection.
//   Actions: "Run a backend script on production", script repair-dropship-holes.mjs.
//
// RE-RUN: idempotent. A repaired OUT is fully costed, so it plans COVERED and
// nothing is written again.
// Reversal: post the opposite adjustment per HC-SA document (the notes name it).
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { doOutReturnedSql } from "./lib/do-out-returned-sql.mjs";
import { pgSslMode } from "./lib/pg-ssl-mode.mjs";

const COMPANY = 1;
const CONFIRM_PHRASE = "REPAIR DROP-SHIP HOLES";
const NOTE_PREFIX = "drop-ship repair:";
const MODE = (process.env.MODE ?? "plan").toLowerCase();
const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
if (MODE === "apply" && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}" — refusing, nothing was read or written.`);
  process.exit(2);
}
const APPLY = MODE === "apply";
const list = (v) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const ONLY_DOS = list(process.env.ONLY_DOS);
const ONLY_ITEMS = list(process.env.ONLY_ITEMS);
if (APPLY && ONLY_DOS.length === 0) { console.error("REFUSED: MODE=apply needs ONLY_DOS=<DO numbers the owner approved>."); process.exit(2); }
const n = (v) => Number(v ?? 0);

async function holeIds(tx) {
  const rows = await tx`
    SELECT m.id
      FROM scm.delivery_orders d
      JOIN scm.inventory_movements m ON m.source_doc_id = d.id AND m.source_doc_type = 'DO' AND m.movement_type = 'OUT' AND m.company_id = ${COMPANY}
     WHERE d.company_id = ${COMPANY} AND coalesce(d.is_dropship,false) = true
       AND upper(coalesce(d.status::text,'')) <> 'CANCELLED'
     ORDER BY d.do_number, m.item_code, m.id`;
  return rows.map((r) => r.id);
}

async function bucket(tx, whId, item, vk) {
  const [b] = await tx`SELECT coalesce(sum(qty),0)::float8 AS q FROM scm.inventory_balances
                        WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${item} AND coalesce(variant_key,'') = ${vk}`;
  const [l] = await tx`SELECT coalesce(sum(qty_remaining),0)::float8 AS q FROM scm.inventory_lots
                        WHERE company_id = ${COMPANY} AND warehouse_id = ${whId} AND item_code = ${item} AND coalesce(variant_key,'') = ${vk} AND qty_remaining > 0`;
  return { shelf: n(b.q), lots: n(l.q) };
}

/** Everything about one drop-ship OUT, and the repair it gets. */
async function readHole(tx, mvtId) {
  const [o] = await tx`
    SELECT m.id, m.item_code, coalesce(m.variant_key,'') AS vk, m.batch_no, abs(m.qty)::int AS qty, m.warehouse_id,
           m.product_name, m.variants, m.description2, w.code AS wh, d.do_number, d.id AS do_id,
           (SELECT coalesce(sum(c.qty_consumed),0)::int FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id) AS costed,
           coalesce(ret.returned_qty,0)::int AS returned
      FROM scm.inventory_movements m
      JOIN scm.delivery_orders d ON d.id = m.source_doc_id
      LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
      LEFT JOIN (${tx.unsafe(doOutReturnedSql())}) ret ON ret.movement_id = m.id
     WHERE m.id = ${mvtId} AND m.company_id = ${COMPANY}`;
  const h = { mvtId, doNo: o.do_number, wh: o.wh, whId: o.warehouse_id, item: o.item_code, vk: o.vk, batch: o.batch_no,
              qty: o.qty, costed: o.costed, returned: o.returned, uncosted: Math.max(0, o.qty - o.costed - o.returned), meta: o, reasons: [] };
  const soLines = await tx`
    SELECT di.so_item_id, s.doc_no, s.line_no, di.item_group
      FROM scm.delivery_order_items di LEFT JOIN scm.mfg_sales_order_items s ON s.id = di.so_item_id
     WHERE di.delivery_order_id = ${o.do_id} AND di.item_code = ${o.item_code} AND di.company_id = ${COMPANY}`;
  h.so = soLines.map((l) => (l.doc_no ? `${l.doc_no} L${l.line_no}` : "-")).join(",") || "-";
  h.itemGroup = soLines.find((l) => l.item_group)?.item_group ?? null;
  const soIds = soLines.map((l) => l.so_item_id).filter(Boolean);
  const grns = soIds.length ? await tx`
    SELECT po.po_number, pi.unit_cost_sen, g.id AS grn_id, g.grn_number, coalesce(g.migrated_no_stock,false) AS mirror, g.status::text AS grn_status
      FROM scm.purchase_order_items pi
      JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.company_id = ${COMPANY}
      LEFT JOIN scm.grn_items gi ON gi.purchase_order_item_id = pi.id
      LEFT JOIN scm.grns g ON g.id = gi.grn_id
     WHERE pi.so_item_id = ANY(${soIds}) AND pi.company_id = ${COMPANY}
       AND upper(coalesce(po.status::text,'')) NOT IN ('CANCELLED','DRAFT')` : [];
  h.pos = [...new Set(grns.map((g) => g.po_number))];
  h.grns = [...new Set(grns.filter((g) => g.grn_number).map((g) => `${g.grn_number}${g.mirror ? "*" : ""}`))];
  const real = grns.filter((g) => g.grn_number && !g.mirror && String(g.grn_status ?? "").toUpperCase() !== "CANCELLED");
  const mirror = grns.filter((g) => g.grn_number && g.mirror);
  if (h.uncosted <= 0) { h.status = "COVERED"; return h; }
  if (soIds.length === 0 || grns.length === 0) { h.status = "NO_PO"; return h; }
  if (real.length > 0) {
    const ins = await tx`
      SELECT coalesce(im.variant_key,'') AS vk, im.batch_no, sum(im.qty)::int AS q
        FROM scm.inventory_movements im
       WHERE im.company_id = ${COMPANY} AND im.source_doc_type = 'GRN' AND im.source_doc_id = ANY(${real.map((g) => g.grn_id)})
         AND im.item_code = ${o.item_code} AND im.warehouse_id = ${o.warehouse_id}
       GROUP BY 1, 2`;
    // A GRN can receive several POs; the receipt IN's batch is its PO line's PO, so this line's own PO picks it (owner 2026-12-05).
    // A posted GRN on the line's own PO that wrote no IN at all: the GR says the goods arrived (owner 2026-12-05), so post the missing receipt at the PO cost.
    if (ins.every((i) => !(i.q > 0))) {
      const poCost = real.find((g) => n(g.unit_cost_sen) > 0)?.unit_cost_sen ?? null;
      const [pi] = poCost != null ? [null] : await tx`
        SELECT max(pii.unit_price_sen)::int AS price FROM scm.purchase_invoice_items pii
          JOIN scm.purchase_invoices p ON p.id = pii.purchase_invoice_id AND p.company_id = ${COMPANY} AND upper(p.status::text) <> 'CANCELLED'
          JOIN scm.grn_items gi ON gi.id = pii.grn_item_id
         WHERE gi.grn_id = ANY(${real.map((g) => g.grn_id)}) AND gi.item_code = ${o.item_code} AND pii.company_id = ${COMPANY}`;
      const cost = poCost ?? (n(pi?.price) > 0 ? pi.price : null);
      if (cost == null) { h.status = "SKIP"; h.reasons.push("posted GRN wrote no IN and neither the PO line nor its purchase invoice has a price"); return h; }
      const blank = await bucket(tx, o.warehouse_id, o.item_code, "");
      h.source = { kind: "unrecorded receipt", cost: n(cost), blankShelf: blank.shelf };
      h.status = "RECEIVE"; return h;
    }
    const anyOther = ins.filter((i) => i.vk !== o.vk && i.q > 0);
    const ownPo = anyOther.filter((i) => h.pos.includes(i.batch_no));
    const other = ownPo.length > 0 ? ownPo : anyOther;
    if (other.length !== 1) { h.status = "SKIP"; h.reasons.push(`receipt IN in the same warehouse: ${ins.length ? ins.map((i) => `${JSON.stringify(i.vk)}/${i.batch_no ?? "-"}/${i.q}`).join(", ") : "none"} (want exactly one other bucket)`); return h; }
    const src = other[0];
    const fabric = (k) => (/(?:^|\|)fabriccode=([^|]*)/.exec(k)?.[1] ?? "").trim().toLowerCase();
    // SO -> PO -> GR decides: a receipt on the line's own PO is its goods even if the spec label moved (owner 2026-12-05).
    if (ownPo.length === 0 && fabric(src.vk) !== fabric(o.vk)) { h.status = "SKIP"; h.reasons.push(`the receipt is fabric ${fabric(src.vk) || "-"}, the DO shipped ${fabric(o.vk) || "-"}: different goods, owner to check`); return h; }
    const [lot] = await tx`
      SELECT coalesce(sum(qty_remaining),0)::int AS q, max(unit_cost_sen)::int AS cost FROM scm.inventory_lots
       WHERE company_id = ${COMPANY} AND warehouse_id = ${o.warehouse_id} AND item_code = ${o.item_code}
         AND coalesce(variant_key,'') = ${src.vk} AND batch_no IS NOT DISTINCT FROM ${src.batch_no} AND qty_remaining > 0`;
    const sb = await bucket(tx, o.warehouse_id, o.item_code, src.vk);
    h.source = { kind: "receipt bucket", vk: src.vk, batch: src.batch_no, shelf: sb.shelf, lotQty: n(lot.q) };
    if (n(lot.q) < h.uncosted || sb.shelf < h.uncosted) { h.status = "SKIP"; h.reasons.push(`the receipt's lot holds ${lot.q}, its bucket shelf ${sb.shelf}: the unit was used elsewhere`); return h; }
    h.status = "MOVE"; return h;
  }
  if (mirror.length > 0) {
    const blank = await bucket(tx, o.warehouse_id, o.item_code, "");
    if (blank.shelf >= h.uncosted && blank.lots >= h.uncosted) {
      h.source = { kind: "blank (AutoCount) bucket", vk: "", batch: null, shelf: blank.shelf, lotQty: blank.lots };
      h.status = "MOVE"; return h;
    }
    const cost = grns.find((g) => g.unit_cost_sen != null)?.unit_cost_sen;
    if (cost == null) { h.status = "SKIP"; h.reasons.push("no PO unit cost to price the unrecorded receipt"); return h; }
    h.source = { kind: "unrecorded receipt", cost: n(cost), blankShelf: blank.shelf };
    h.status = "RECEIVE"; return h;
  }
  h.status = "NO_RECEIPT"; return h;
}

function printHole(h) {
  const src = h.source
    ? (h.source.kind === "unrecorded receipt"
      ? `IN ${h.uncosted} at the PO line cost (blank shelf ${h.source.blankShelf})`
      : `from ${h.source.kind} ${JSON.stringify(h.source.vk)} batch ${h.source.batch ?? "-"} (shelf ${h.source.shelf}, lots ${h.source.lotQty})`)
    : "-";
  console.log(`${h.status.padEnd(10)} ${h.doNo} @${h.wh} ${h.item} vk ${JSON.stringify(h.vk)} batch ${h.batch ?? "-"} out ${h.qty} costed ${h.costed} returned ${h.returned} | SO ${h.so} | PO ${h.pos.join(",") || "-"} GRN ${h.grns.join(",") || "-"} | ${src}${h.reasons.length ? ` | ${h.reasons.join("; ")}` : ""}`);
}

async function nextDocNo(tx) {
  const [{ tag }] = await tx`SELECT to_char(now() AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYMM') AS tag`;
  const series = `HC-SA-${tag}`;
  const [{ floor }] = await tx`
    SELECT coalesce(max((regexp_match(adjustment_no, '-(\\d+)$'))[1]::int), 0) AS floor
      FROM scm.stock_adjustments WHERE company_id = ${COMPANY} AND adjustment_no LIKE ${series + "-%"}`;
  const [{ next }] = await tx`SELECT scm.next_doc_no_n(${series}::text, ${n(floor)}::int) AS next`;
  return `${series}-${String(next).padStart(3, "0")}`;
}

async function applyHole(sql, planned) {
  return sql.begin(async (tx) => {
    await tx`SELECT id FROM scm.inventory_movements WHERE id = ${planned.mvtId} FOR UPDATE`;
    const h = await readHole(tx, planned.mvtId);
    if (h.status !== planned.status || h.uncosted !== planned.uncosted || JSON.stringify(h.source) !== JSON.stringify(planned.source)) {
      throw new Error(`live re-plan differs (now ${h.status}, uncosted ${h.uncosted}); not written`);
    }
    const N = h.uncosted;
    const before = await bucket(tx, h.whId, h.item, h.vk);
    const srcBefore = h.source.kind === "unrecorded receipt" ? null : await bucket(tx, h.whId, h.item, h.source.vk);
    const docNo = await nextDocNo(tx);
    const why = h.status === "RECEIVE"
      ? `receipt ${h.grns.join(",")} of ${h.pos.join(",")} never posted stock; DO shipped it`
      : `${h.source.kind} ${JSON.stringify(h.source.vk)} held the units ${h.doNo} shipped`;
    const notes = `${NOTE_PREFIX} ${h.doNo} ${h.item} ${N} unit(s): ${why} (repair-dropship-holes.mjs)`;
    const [hdr] = await tx`
      INSERT INTO scm.stock_adjustments (company_id, adjustment_no, warehouse_id, notes, created_by)
      VALUES (${COMPANY}, ${docNo}, ${h.whId}, ${notes}, NULL) RETURNING id`;
    const meta = h.meta;
    const line = async (lineNo, qty, vk, batch, cost) => tx`
      INSERT INTO scm.stock_adjustment_lines (stock_adjustment_id, company_id, line_no, item_code, product_name, item_group,
                                              variants, description2, variant_key, batch_no, qty, unit_cost_sen, reason_code, notes)
      VALUES (${hdr.id}, ${COMPANY}, ${lineNo}, ${h.item}, ${meta.product_name ?? null}, ${h.itemGroup},
              ${vk === h.vk && meta.variants != null ? tx.json(meta.variants) : null}, ${vk === h.vk ? meta.description2 ?? null : null},
              ${vk}, ${batch}, ${qty}, ${cost}, 'COUNT', ${notes})`;
    const mv = async (qty, vk, batch, cost) => (await tx`
      INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, variant_key, variants, description2,
                                           batch_no, product_name, qty, unit_cost_sen, source_doc_type, source_doc_id,
                                           source_doc_no, reason_code, notes, performed_by, company_id)
      VALUES ('ADJUSTMENT', ${h.whId}, ${h.item}, ${vk}, ${vk === h.vk && meta.variants != null ? tx.json(meta.variants) : null},
              ${vk === h.vk ? meta.description2 ?? null : null}, ${batch}, ${meta.product_name ?? null}, ${qty}, ${cost ?? 0},
              'ADJUSTMENT', ${hdr.id}, ${docNo}, 'COUNT', ${notes}, NULL, ${COMPANY})
      RETURNING id`)[0].id;

    let cost;
    let lineNo = 0;
    if (h.status === "MOVE") {
      await line(++lineNo, -N, h.source.vk, h.source.batch, null);
      const outId = await mv(-N, h.source.vk, h.source.batch, null);
      const [took] = await tx`SELECT coalesce(sum(qty_consumed),0)::int AS q, coalesce(sum(total_cost_sen),0)::bigint AS c
                                FROM scm.inventory_lot_consumptions WHERE movement_id = ${outId}`;
      if (n(took.q) !== N) throw new Error(`source OUT consumed ${took.q} lot units, planned ${N}; rolled back`);
      cost = Math.round(n(took.c) / N);
    } else {
      cost = h.source.cost;
    }
    await line(++lineNo, N, h.vk, h.batch, cost);
    const inId = await mv(N, h.vk, h.batch, cost);
    const [lot] = await tx`SELECT id, qty_received::int AS q, unit_cost_sen FROM scm.inventory_lots WHERE movement_id = ${inId} AND company_id = ${COMPANY}`;
    if (!lot || n(lot.q) !== N) throw new Error(`target IN opened ${lot?.q ?? 0} lot units, planned ${N}; rolled back`);

    if (h.batch) {
      await tx`SELECT scm.fn_reconcile_dropship_batch(${h.whId}::uuid, ${h.item}, ${h.vk}, ${h.batch}, NULL::uuid)`;
    } else {
      // fn_reconcile_dropship_batch returns at once for a NULL batch; the same writes for this one OUT.
      const took = await tx`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining - ${N} WHERE id = ${lot.id} AND qty_remaining >= ${N} RETURNING id`;
      if (took.length !== 1) throw new Error("the new lot was already consumed by something else; rolled back");
      await tx`
        INSERT INTO scm.inventory_lot_consumptions (lot_id, warehouse_id, item_code, variant_key, qty_consumed, unit_cost_sen, total_cost_sen,
                                                    source_doc_type, source_doc_id, source_doc_no, movement_id, created_by, company_id)
        VALUES (${lot.id}, ${h.whId}, ${h.item}, ${h.vk}, ${N}, ${lot.unit_cost_sen}, ${N * n(lot.unit_cost_sen)},
                'DO', ${meta.do_id}, ${h.doNo}, ${h.mvtId}, NULL, ${COMPANY})`;
      await tx`
        UPDATE scm.inventory_movements m
           SET total_cost_sen = sub.t, unit_cost_sen = CASE WHEN abs(m.qty) > 0 THEN sub.t / abs(m.qty) ELSE 0 END
          FROM (SELECT coalesce(sum(total_cost_sen),0) AS t FROM scm.inventory_lot_consumptions WHERE movement_id = ${h.mvtId}) sub
         WHERE m.id = ${h.mvtId}`;
    }
    const [after] = await tx`SELECT coalesce(sum(qty_consumed),0)::int AS q FROM scm.inventory_lot_consumptions WHERE movement_id = ${h.mvtId}`;
    const now = await bucket(tx, h.whId, h.item, h.vk);
    const problems = [];
    if (n(after.q) !== h.qty - h.returned) problems.push(`DO OUT costed ${after.q} of ${h.qty - h.returned}`);
    if (now.shelf !== before.shelf + N) problems.push(`DO bucket shelf ${now.shelf}, want ${before.shelf + N}`);
    if (srcBefore) {
      const s = await bucket(tx, h.whId, h.item, h.source.vk);
      if (s.shelf !== srcBefore.shelf - N) problems.push(`source shelf ${s.shelf}, want ${srcBefore.shelf - N}`);
    }
    if (problems.length) throw new Error(`in-transaction check failed: ${problems.join("; ")}; rolled back`);
    return { docNo, N, before, srcBefore };
  });
}

const sql = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1 });
let failed = false;
try {
  console.log(`REPAIR DROP-SHIP HOLES — company ${COMPANY} — ${APPLY ? `APPLY to ${ONLY_DOS.join(",")}${ONLY_ITEMS.length ? ` items ${ONLY_ITEMS.join(",")}` : ""}` : "PLAN (nothing is written)"}`);
  const holes = await sql.begin("READ ONLY", async (tx) => {
    const out = [];
    for (const id of await holeIds(tx)) out.push(await readHole(tx, id));
    return out;
  });
  for (const h of holes) printHole(h);
  const tally = holes.reduce((t, h) => ({ ...t, [h.status]: (t[h.status] ?? 0) + 1 }), {});
  console.log(`\nsummary: ${JSON.stringify(tally)}; units to repair ${holes.filter((h) => h.status === "MOVE" || h.status === "RECEIVE").reduce((s, h) => s + h.uncosted, 0)}`);
  const todo = holes.filter((h) => (h.status === "MOVE" || h.status === "RECEIVE")
    && (ONLY_DOS.length === 0 || ONLY_DOS.includes(h.doNo)) && (ONLY_ITEMS.length === 0 || ONLY_ITEMS.includes(h.item)));
  if (!APPLY) {
    console.log(`\nPLAN ONLY — nothing was written. To apply: MODE=apply CONFIRM="${CONFIRM_PHRASE}" ONLY_DOS=<approved DOs>`);
  } else {
    const done = [];
    for (const h of todo) {
      try {
        const r = await applyHole(sql, h);
        done.push({ h, r });
        console.log(`APPLIED ${r.docNo}: ${h.doNo} ${h.item} @${h.wh} ${JSON.stringify(h.vk)} — ${r.N} unit(s) (${h.status})`);
      } catch (e) {
        failed = true;
        console.log(`FAILED ${h.doNo} ${h.item}: ${e.message}`);
      }
    }
    if (done.length) {
      await sql`INSERT INTO scm.stock_allocation_recompute_queue (job_key, requested_at, reason)
                VALUES ('GLOBAL', now(), ${"repair-dropship-holes: adjustments posted"})
                ON CONFLICT (job_key) DO UPDATE SET request_token = gen_random_uuid(),
                  requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
      console.log("Allocation recompute requested (queue row GLOBAL).");
      console.log(`Next: restamp-do-actual-cost.mjs with DOS=${[...new Set(done.map((d) => d.h.doNo))].join(",")}`);
    }
    await sql.end();
    const v = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1 });
    console.log("\nVERIFY (fresh connection)");
    for (const { h, r } of done) {
      const now = await v.begin("READ ONLY", (tx) => readHole(tx, h.mvtId));
      const b = await v.begin("READ ONLY", (tx) => bucket(tx, h.whId, h.item, h.vk));
      const mv = await v`SELECT coalesce(variant_key,'') AS vk, sum(qty)::int AS q FROM scm.inventory_movements
                          WHERE company_id = ${COMPANY} AND source_doc_type = 'ADJUSTMENT' AND source_doc_no = ${r.docNo} GROUP BY 1`;
      const problems = [];
      if (now.status !== "COVERED") problems.push(`re-plan reads ${now.status}, want COVERED`);
      if (b.shelf !== r.before.shelf + r.N) problems.push(`DO bucket shelf ${b.shelf}, want ${r.before.shelf + r.N}`);
      if ((mv.find((m) => m.vk === h.vk)?.q ?? 0) !== r.N) problems.push(`document IN to the DO bucket ${mv.find((m) => m.vk === h.vk)?.q ?? 0}, want ${r.N}`);
      if (r.srcBefore && (mv.find((m) => m.vk === h.source.vk)?.q ?? 0) !== -r.N) problems.push(`document OUT of the source ${mv.find((m) => m.vk === h.source.vk)?.q ?? 0}, want -${r.N}`);
      console.log(`  ${r.docNo} ${h.doNo} ${h.item}: ${problems.length ? "SHAPE PROBLEM — " + problems.join("; ") : `ok (DO bucket shelf ${b.shelf}, OUT fully costed)`}`);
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
