#!/usr/bin/env node
/* A DO stock-out that took no lot, while the lot it really shipped is still open.

   HC-DO-2611-122 shipped JAGER-(Q) bought on HC-PO-2610-142. The SO line carries
   the specials "HB Fully Cover" / "Divan Top Fully Cover"; the PO's GRN lot
   (HC-GRN-2610-127, lot b77f2376) was received without them. The stock-out was
   keyed with the specials, FIFO found no lot of that exact variant and consumed
   nothing, so the lot still reads 1 on hand at KL WAREHOUSE, the no-specials
   bucket reads +1 and the specials bucket -1, and MRP offered the unit to
   another order. The DO line's shipped_from names the PO, so which lot left is
   known.

   WHAT IT DOES, per DO stock-out (non-cancelled, not drop-ship) whose units no
   lot consumption covers (units the DO gave back are not uncovered: a lowered DO
   keeps its OUT at the original qty), on a DO line whose shipped_from names a PO with an
   open lot of the same item at the same warehouse (oldest lot first):
     1. records the lot consumption (lot's unit cost, movement_id = the OUT),
     2. lowers that lot's qty_remaining by the units taken,
     3. re-keys the OUT movement to the lot's variant_key and adds the cost, so
        the movement ledger and the lot ledger agree bucket by bucket. The
        give-back rows of that OUT move with it, or the units would read short
        again under the new key; each takes the next free correction_seq there
        (uq_inv_mov_do_source_v2 numbers them per DO, item and variant).
   Only a movement whose uncovered units are ALL matched to such a lot is
   repaired; anything else is printed and left alone.

   MODE=plan (default) prints every row and writes nothing.
   MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN". Each movement is one
   transaction, guarded on the movement still being uncovered and the lot still
   holding the units. A fresh connection then re-reads every repaired movement
   and checks its shape: consumption = movement qty less units given back, movement variant_key = the
   lot's, lot qty_remaining >= 0.

   Env: COMPANY_ID (optional), DO_NOS (optional comma list).

   RE-RUN: convergent. Selection is "OUT units no consumption covers"; a repaired
   movement is fully covered and is never selected again. */
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { pgSslMode } from "./lib/pg-ssl-mode.mjs";
import { doOutReturnedSql } from "./lib/do-out-returned-sql.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("need DATABASE_URL"); process.exit(2); }
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const CONFIRM_PHRASE = "I HAVE REVIEWED THE DRY-RUN";
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
const CO = process.env.COMPANY_ID ? Number(process.env.COMPANY_ID) : null;
const DO_NOS = (process.env.DO_NOS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

async function plan(sql) {
  const outs = await sql`
    WITH c AS (SELECT movement_id, SUM(qty_consumed)::int AS consumed FROM scm.inventory_lot_consumptions GROUP BY movement_id)
    SELECT m.id::text AS id, m.company_id, m.warehouse_id::text AS warehouse_id, m.item_code, m.variant_key,
           ABS(m.qty)::int AS qty, COALESCE(c.consumed, 0) AS consumed, COALESCE(r.returned_qty, 0) AS returned, m.source_doc_id::text AS do_id, m.batch_no,
           m.source_doc_no AS do_no, COALESCE(m.total_cost_sen, 0)::bigint AS total_cost_sen
      FROM scm.inventory_movements m
      JOIN scm.delivery_orders d ON d.id::text = m.source_doc_id::text
      LEFT JOIN c ON c.movement_id = m.id
      LEFT JOIN (${sql.unsafe(doOutReturnedSql())}) r ON r.movement_id = m.id
     WHERE m.source_doc_type = 'DO' AND m.movement_type = 'OUT'
       AND d.status <> 'CANCELLED' AND d.status <> 'DRAFT' AND COALESCE(d.is_dropship, false) = false
       AND ABS(m.qty) > COALESCE(c.consumed, 0) + COALESCE(r.returned_qty, 0)
       AND (${CO}::int IS NULL OR m.company_id = ${CO}::int)
       AND (${DO_NOS.length === 0} OR m.source_doc_no = ANY(${DO_NOS}::text[]))
     ORDER BY m.created_at, m.id`;
  if (outs.length === 0) return [];
  const siblings = await sql`
    SELECT id::text AS id, movement_type, qty::int AS qty, source_doc_id::text AS do_id, warehouse_id::text AS warehouse_id, item_code, variant_key, batch_no,
           COALESCE(correction_seq, 0)::int AS seq
      FROM scm.inventory_movements
     WHERE source_doc_type = 'DO' AND movement_type IN ('OUT', 'IN') AND source_doc_id::text IN ${sql([...new Set(outs.map((o) => o.do_id))])}`;
  const lines = await sql`
    SELECT delivery_order_id::text AS do_id, item_code, shipped_from FROM scm.delivery_order_items
     WHERE delivery_order_id::text IN ${sql([...new Set(outs.map((o) => o.do_id))])} AND shipped_from IS NOT NULL`;
  const lots = await sql`
    SELECT id::text AS id, company_id, warehouse_id::text AS warehouse_id, item_code, variant_key, batch_no,
           qty_remaining::int AS left, COALESCE(unit_cost_sen, 0)::bigint AS unit_cost_sen, source_doc_no, received_at
      FROM scm.inventory_lots
     WHERE qty_remaining > 0 AND batch_no IS NOT NULL AND item_code IN ${sql([...new Set(outs.map((o) => o.item_code))])}
     ORDER BY received_at, id`;
  const used = new Map();
  const rows = [];
  for (const o of outs) {
    const pos = new Set(lines.filter((l) => l.do_id === o.do_id && l.item_code === o.item_code)
      .flatMap((l) => (l.shipped_from?.pos ?? []).map((p) => String(p?.po ?? ""))).filter(Boolean));
    const missing = o.qty - o.consumed - o.returned;
    const takes = [];
    let need = missing;
    for (const l of lots) {
      if (need <= 0) break;
      if (l.company_id !== o.company_id || l.warehouse_id !== o.warehouse_id || l.item_code !== o.item_code || !pos.has(l.batch_no)) continue;
      const left = l.left - (used.get(l.id) ?? 0);
      if (left <= 0) continue;
      const t = Math.min(left, need);
      takes.push({ lot: l, qty: t });
      need -= t;
    }
    const oneVariant = new Set(takes.map((t) => t.lot.variant_key ?? "")).size <= 1;
    const bucket = siblings.filter((s) => s.do_id === o.do_id && s.warehouse_id === o.warehouse_id && s.item_code === o.item_code
      && (s.variant_key ?? "") === (o.variant_key ?? "") && s.batch_no === o.batch_no);
    const giveBacks = bucket.filter((s) => s.movement_type === "IN");
    const rekeys = takes.some((t) => (t.lot.variant_key ?? "") !== (o.variant_key ?? ""));
    const pairOk = !rekeys || giveBacks.length === 0
      || (bucket.length === giveBacks.length + 1 && giveBacks.reduce((s, g) => s + g.qty, 0) === o.returned);
    const self = siblings.find((s) => s.id === o.id);
    const target = siblings.filter((s) => s.do_id === o.do_id && s.item_code === o.item_code && s.variant_key === takes[0]?.lot.variant_key);
    const slotOk = !rekeys || !target.some((s) => s.seq === self.seq);
    const ok = takes.length > 0 && need === 0 && oneVariant && o.consumed === 0 && pairOk && slotOk;
    if (ok) for (const t of takes) used.set(t.lot.id, (used.get(t.lot.id) ?? 0) + t.qty);
    if (ok && rekeys) {
      let seq = Math.max(self.seq, ...target.map((s) => s.seq));
      self.variant_key = takes[0].lot.variant_key;
      for (const g of giveBacks) { g.variant_key = self.variant_key; seq += 1; g.seq = seq; }
    }
    const why = pos.size === 0 ? "no PO on the DO line" : takes.length === 0 ? "no open lot of the stamped PO here"
      : need > 0 ? `only ${missing - need} of ${missing} units found` : !oneVariant ? "lots of different variants"
      : o.consumed > 0 ? "partly consumed already" : !pairOk ? "units given back cannot be moved to the lot's variant with this OUT"
      : !slotOk ? "the DO already has a stock-out in the lot's variant" : "";
    rows.push({ o, missing, takes, giveBacks: rekeys ? giveBacks.map((g) => g.id) : [], ok, why });
  }
  return rows;
}

const sql = postgres(DSN, { ssl: pgSslMode(DSN), prepare: false, max: 1 });
try {
  console.log(`mode=${APPLY ? "APPLY" : "PLAN (writes nothing)"} company=${CO ?? "all"} do=${DO_NOS.join(",") || "all"}`);
  const rows = await plan(sql);
  const fix = rows.filter((r) => r.ok);
  for (const r of rows) {
    const t = r.takes.map((x) => `${x.lot.batch_no} ${x.lot.source_doc_no ?? ""} lot=${x.lot.id.slice(0, 8)} qty=${x.qty} vk=${x.lot.variant_key ?? ""}`).join("; ");
    console.log(`${r.ok ? "REPAIR" : "LEAVE "} ${r.o.do_no} ${r.o.item_code} mov=${r.o.id.slice(0, 8)} out vk=${r.o.variant_key ?? ""} qty=${r.o.qty} consumed=${r.o.consumed} returned=${r.o.returned}${t ? ` -> ${t}` : ""}${r.why ? ` (${r.why})` : ""}`);
  }
  console.log(`to repair: ${fix.length} movement(s), ${fix.reduce((s, r) => s + r.takes.reduce((a, t) => a + t.qty, 0), 0)} unit(s); left alone: ${rows.length - fix.length}`);
  if (!APPLY) {
    console.log(`PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
  } else {
    for (const r of fix) {
      await sql.begin(async (tx) => {
        const [still] = await tx`
          SELECT ABS(m.qty)::int - COALESCE((SELECT SUM(qty_consumed) FROM scm.inventory_lot_consumptions WHERE movement_id = m.id), 0)::int AS open
            FROM scm.inventory_movements m WHERE m.id = ${r.o.id} FOR UPDATE`;
        const [back] = await tx`SELECT returned_qty FROM (${tx.unsafe(doOutReturnedSql())}) r WHERE r.do_id = ${r.o.do_id} AND r.movement_id = ${r.o.id}`;
        if (!still || still.open !== r.o.qty || still.open - (back?.returned_qty ?? 0) !== r.missing) throw new Error(`${r.o.do_no} mov ${r.o.id}: no longer uncovered, nothing written`);
        let cost = 0n;
        for (const t of r.takes) {
          const upd = await tx`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining - ${t.qty}
                                WHERE id = ${t.lot.id} AND qty_remaining >= ${t.qty} RETURNING id`;
          if (upd.length !== 1) throw new Error(`lot ${t.lot.id}: no longer holds ${t.qty}, nothing written`);
          const total = BigInt(t.lot.unit_cost_sen) * BigInt(t.qty);
          cost += total;
          await tx`INSERT INTO scm.inventory_lot_consumptions
                     (lot_id, warehouse_id, item_code, variant_key, qty_consumed, unit_cost_sen, total_cost_sen,
                      consumed_at, source_doc_type, source_doc_id, source_doc_no, movement_id, company_id)
                   VALUES (${t.lot.id}, ${r.o.warehouse_id}, ${r.o.item_code}, ${t.lot.variant_key}, ${t.qty},
                           ${t.lot.unit_cost_sen}, ${total.toString()}, now(), 'DO', ${r.o.do_id}, ${r.o.do_no}, ${r.o.id}, ${r.o.company_id})`;
        }
        const vk = r.takes[0].lot.variant_key;
        const totalCost = BigInt(r.o.total_cost_sen) + cost;
        await tx`UPDATE scm.inventory_movements
                    SET variant_key = ${vk}, total_cost_sen = ${totalCost.toString()},
                        unit_cost_sen = ${(totalCost / BigInt(r.o.qty)).toString()}
                  WHERE id = ${r.o.id}`;
        for (const id of r.giveBacks) {
          await tx`UPDATE scm.inventory_movements
                      SET variant_key = ${vk},
                          correction_seq = 1 + (SELECT COALESCE(MAX(correction_seq), 0) FROM scm.inventory_movements
                                                 WHERE source_doc_type = 'DO' AND source_doc_id::text = ${r.o.do_id}
                                                   AND item_code = ${r.o.item_code} AND COALESCE(variant_key, '') = ${vk ?? ''})
                    WHERE id::text = ${id}`;
        }
      });
      console.log(`OK ${r.o.do_no} ${r.o.item_code} mov=${r.o.id.slice(0, 8)}`);
    }
    await sql.end({ timeout: 5 });
    const check = postgres(DSN, { ssl: pgSslMode(DSN), prepare: false, max: 1 });
    try {
      let bad = 0;
      for (const r of fix) {
        const [m] = await check`SELECT ABS(qty)::int AS qty, variant_key,
            (SELECT COALESCE(SUM(qty_consumed), 0)::int FROM scm.inventory_lot_consumptions WHERE movement_id = ${r.o.id}) AS consumed
            FROM scm.inventory_movements WHERE id = ${r.o.id}`;
        const [back] = await check`SELECT returned_qty FROM (${check.unsafe(doOutReturnedSql())}) r WHERE r.do_id = ${r.o.do_id} AND r.movement_id = ${r.o.id}`;
        const returned = back?.returned_qty ?? 0;
        const lotsLeft = await check`SELECT id::text AS id, qty_remaining::int AS left FROM scm.inventory_lots WHERE id::text IN ${check(r.takes.map((t) => t.lot.id))}`;
        const shapeOk = m && m.consumed === r.missing && m.consumed + returned === m.qty && (m.variant_key ?? "") === (r.takes[0].lot.variant_key ?? "") && lotsLeft.every((l) => l.left >= 0);
        if (!shapeOk) bad += 1;
        console.log(`${shapeOk ? "VERIFIED" : "MISMATCH"} ${r.o.do_no} mov=${r.o.id.slice(0, 8)} consumed=${m?.consumed}/${m?.qty} returned=${returned} vk=${m?.variant_key ?? ""} lots=${lotsLeft.map((l) => `${l.id.slice(0, 8)}:${l.left}`).join(",")}`);
      }
      if (bad > 0) process.exitCode = 1;
    } finally {
      await check.end({ timeout: 5 });
    }
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});
}
