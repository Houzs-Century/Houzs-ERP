#!/usr/bin/env node
// repair-ac-outflow-phantom-lots.mjs — close the open lots that an AutoCount
// cutover outflow should have drawn and never did. Company 1. Plan by default.
//
// THE DEFECT (check-ac-outflow-lot-gap.mjs, run 47526562290). On 2026-08-29
// 12:31-12:32 UTC the AutoCount opening import (AC_CUTOVER, AC-BAL-2026-08-09)
// wrote NEGATIVE adjustments into blank-variant buckets BEFORE the positive
// adjustment that opened the bucket's AutoCount lot (13:54 the same day). The
// FIFO trigger found nothing to draw and, as for any negative adjustment,
// discarded the shortfall. The movement ledger landed on AutoCount's number; the
// lot ledger kept the units. KL WAREHOUSE, blank variant:
//   SQUARE PILLOW  4 outflows short 21 + 36 + 44 + 60 = 161; ledger 36, lots 197
//   JAGER-(Q)      1 outflow  short 1;                    ledger 18, lots 19
// The documents support the movement ledger: AutoCount opening (2026-09-07
// 22:21 +08 snapshot) 59 / 20 = ledger at the cutover 59 / 20, and opening + ins
// - outs since = today's ledger 63 / 30, all variants.
//
// THE REPAIR. For each short outflow, draw the missing units from the bucket's
// AutoCount opening lots (source AC-BAL..., oldest first), only from their free
// qty (scm.fn_hard_bound_lot_free_qty: nothing a live hard-bound line holds):
// lot qty_remaining down, one inventory_lot_consumptions row per slice tied to
// THAT outflow movement and dated at its created_at (so no report reads it as a
// December sale). No movement is inserted or changed: the movement ledger, the
// Inventory screen's stock and MRP do not move. Gates: lib/ac-phantom-lots-plan.mjs.
//
// Scope: BUCKETS="WAREHOUSE|ITEM,..." (blank variant only), default the two
// KL WAREHOUSE buckets above. The company-wide count of the same pattern is in
// check-ac-outflow-lot-gap.mjs; nothing beyond BUCKETS is touched.
//
// Public repository: doc numbers, item codes, quantities and short ids only.
//
//   MODE=plan (default): reads and prints the plan, writes nothing.
//   MODE=apply CONFIRM="CLOSE AUTOCOUNT PHANTOM LOTS": one transaction per
//   bucket (lots locked, plan recomputed inside, checked before commit), then a
//   re-read on a FRESH connection that checks shape: blank lots = blank ledger,
//   each outflow drew what it took, ledger unchanged, one consumption per slice.
//
// RE-RUN: inert. After an apply every AutoCount outflow in the bucket drew what
// it took, so the plan is NOTHING.
// ---------------------------------------------------------------------------

import "./lib/public-log-guard.mjs";
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { SALESLOC, loadAcBinding } from "./lib/ac-stock-compare.mjs";
import { planAcPhantomBucket } from "./lib/ac-phantom-lots-plan.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("need DATABASE_URL"); process.exit(2); }
const CO = Number(process.env.COMPANY || 1);
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const CONFIRM_PHRASE = "CLOSE AUTOCOUNT PHANTOM LOTS";
const CUTOVER_DOC = "AC-BAL-2026-09-07-2221";
const BUCKETS = (process.env.BUCKETS || "KL WAREHOUSE|SQUARE PILLOW,KL WAREHOUSE|JAGER-(Q)")
  .split(",").map((s) => s.split("|").map((x) => x.trim())).filter((p) => p.length === 2 && p[0] && p[1])
  .map(([wh, item]) => ({ wh, item }));

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) { bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`); process.exit(2); }
if (CO !== 1) { bad("company 1 only (owner rule: stock repairs are Houzs only)"); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const norm = (s) => (s || "").trim().toUpperCase().replace(/\s+/g, " ");
const gz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(here, "data", f))).toString("utf8").replace(/^﻿/, ""));
const n = (v) => Number(v ?? 0);
const id8 = (s) => String(s).slice(0, 8);
const SIGNED = `CASE m.movement_type::text WHEN 'IN' THEN m.qty WHEN 'OUT' THEN -abs(m.qty) WHEN 'ADJUSTMENT' THEN m.qty WHEN 'TRANSFER' THEN m.qty ELSE 0 END`;
const AC_MOV = `(m.source_doc_type::text = 'AC_CUTOVER' OR m.source_doc_no LIKE 'AC-BAL%')`;

const { byAc } = loadAcBinding(fs.readFileSync(path.join(here, "data", "autocount-erp-mapping-1561.csv"), "utf8"));
const baseline = gz("ac-seed-baseline-balance.json.gz");
function acOpening(item, wh) {
  const codes = new Set([...byAc.entries()].filter(([, erp]) => norm(erp) === norm(item)).map(([ac]) => ac));
  const locs = new Set(Object.entries(SALESLOC).filter(([, code]) => norm(code) === norm(wh)).map(([loc]) => norm(loc)));
  if (!codes.size || !locs.size) return null;
  return baseline.filter((r) => codes.has(norm(r.ItemCode)) && locs.has(norm(r.Location))).reduce((s, r) => s + Math.round(n(r.BalQty)), 0);
}

/** Everything the planner needs for one bucket, read on `db` (a connection or a transaction). */
async function readBucket(db, t, lock) {
  const [wh] = await db`SELECT id FROM scm.warehouses WHERE company_id = ${CO} AND code = ${t.wh}`;
  if (!wh) return { ...t, missing: `no warehouse ${t.wh}` };
  const whId = wh.id;
  if (lock) {
    await db`SELECT id FROM scm.inventory_lots WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${t.item}
              AND COALESCE(variant_key, '') = '' AND qty_remaining > 0 ORDER BY id FOR UPDATE`;
  }
  const [cut] = await db`SELECT max(created_at) AS ts FROM scm.inventory_movements WHERE company_id = ${CO} AND source_doc_no = ${CUTOVER_DOC}`;
  const [led] = await db.unsafe(`
    SELECT COALESCE(sum(${SIGNED}) FILTER (WHERE m.created_at <= $4), 0)::int AS at_cut_all,
           COALESCE(sum(${SIGNED}) FILTER (WHERE m.created_at <= $4 AND COALESCE(m.variant_key, '') = ''), 0)::int AS at_cut_blank,
           COALESCE(sum(${SIGNED}) FILTER (WHERE COALESCE(m.variant_key, '') = ''), 0)::int AS blank_now,
           COALESCE(sum((SELECT COALESCE(sum(l.qty_received), 0) FROM scm.inventory_lots l WHERE l.movement_id = m.id)
                      - (SELECT COALESCE(sum(c.qty_consumed), 0) FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id))
                    FILTER (WHERE m.created_at <= $4 AND COALESCE(m.variant_key, '') = ''), 0)::int AS lots_at_cut_blank
      FROM scm.inventory_movements m
     WHERE m.company_id = $1 AND m.warehouse_id = $2 AND m.item_code = $3`, [CO, whId, t.item, cut.ts]);
  const [lots] = await db`SELECT COALESCE(sum(qty_remaining), 0)::int AS q FROM scm.inventory_lots
                           WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${t.item}
                             AND COALESCE(variant_key, '') = '' AND qty_remaining > 0`;
  const shorts = await db.unsafe(`
    SELECT x.id::text AS "movementId", x.dn AS "docNo", x.created_at::text AS "createdAt", (-x.s - x.took)::int AS short, (-x.s)::int AS took_off, x.took::int AS drew
      FROM (SELECT m.id, m.created_at, COALESCE(m.source_doc_no, '') AS dn, (${SIGNED}) AS s,
                   COALESCE((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id), 0) AS took
              FROM scm.inventory_movements m
             WHERE m.company_id = $1 AND m.warehouse_id = $2 AND m.item_code = $3 AND COALESCE(m.variant_key, '') = ''
               AND ${AC_MOV}) x
     WHERE x.s < 0 AND x.took < -x.s
     ORDER BY x.created_at, x.id`, [CO, whId, t.item]);
  const acLots = await db.unsafe(`
    SELECT l.id::text AS "lotId", l.received_at::text AS "receivedAt", l.qty_remaining::int AS qty,
           scm.fn_hard_bound_lot_free_qty(l.id, NULL::uuid)::int AS free, l.source_doc_no AS src
      FROM scm.inventory_lots l JOIN scm.inventory_movements m ON m.id = l.movement_id
     WHERE l.company_id = $1 AND l.warehouse_id = $2 AND l.item_code = $3 AND COALESCE(l.variant_key, '') = ''
       AND l.qty_remaining > 0 AND ${AC_MOV} AND m.created_at <= $4
     ORDER BY l.received_at, l.id`, [CO, whId, t.item, cut.ts]);
  const batches = await db`
    SELECT batch_no, sum(qty_remaining)::int AS onhand, scm.fn_hard_bound_held_qty(batch_no, ${t.item}, NULL::uuid)::int AS held
      FROM scm.inventory_lots WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${t.item}
       AND COALESCE(variant_key, '') = '' AND qty_remaining > 0 AND NULLIF(batch_no, '') IS NOT NULL GROUP BY batch_no ORDER BY batch_no`;
  return {
    ...t, whId, acOpening: acOpening(t.item, t.wh),
    ledgerAtCutAll: led.at_cut_all, ledgerAtCutBlank: led.at_cut_blank, lotsAtCutBlank: led.lots_at_cut_blank,
    blankLedger: led.blank_now, blankLots: lots.q,
    shorts: shorts.map((s) => ({ ...s, short: n(s.short) })), acLots, batches,
  };
}

function printBucket(i, b, p) {
  note(`\n=== BUCKET ${i + 1}/${BUCKETS.length}: ${p.status} — ${b.item} @ ${b.wh} (blank variant)`);
  if (b.missing) { bad(`  ${b.missing}`); return; }
  note(`  AutoCount opening ${b.acOpening ?? "-"}; ledger at cutover (all variants) ${b.ledgerAtCutAll}; blank at cutover: ledger ${b.ledgerAtCutBlank}, lots ${b.lotsAtCutBlank}`);
  note(`  blank now: ledger ${b.blankLedger}, open lots ${b.blankLots}`);
  for (const s of b.shorts) note(`  short outflow ${s.docNo} ${s.createdAt.slice(0, 16)} took ${s.took_off} drew ${s.drew} SHORT ${s.short} [${id8(s.movementId)}]`);
  for (const l of b.acLots) note(`  AutoCount lot ${l.src} [${id8(l.lotId)}] left ${l.qty}, free ${l.free}`);
  for (const x of b.batches) note(`  PO batch ${x.batch_no}: on hand ${x.onhand}, held by live hard-bound lines ${x.held} (not touched)`);
  if (p.status === "SKIP") bad(`  SKIP: ${p.why}`);
  if (p.status === "NOTHING") note(`  NOTHING: ${p.why}`);
  for (const s of p.slices) note(`  CLOSE ${s.qty} from lot [${id8(s.lotId)}] against ${s.docNo} [${id8(s.movementId)}]`);
  if (p.status === "CLOSE") note(`  after: blank lots ${b.blankLots - p.n} = blank ledger ${b.blankLedger}; ledger unchanged`);
}

async function main() {
  note(`mode=${APPLY ? "APPLY" : "PLAN (writes nothing)"} company=${CO} buckets=${BUCKETS.map((b) => `${b.item}@${b.wh}`).join(" | ")}`);
  const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  const planned = [];
  try {
    for (const [i, t] of BUCKETS.entries()) {
      const b = await readBucket(sql, t, false);
      const p = b.missing ? { status: "SKIP", why: b.missing, n: 0, slices: [] } : planAcPhantomBucket(b);
      printBucket(i, b, p);
      planned.push({ t, b, p });
    }
    const todo = planned.filter((x) => x.p.status === "CLOSE");
    note(`\nPLAN: ${todo.length} bucket(s) to close, ${todo.reduce((s, x) => s + x.p.n, 0)} phantom unit(s); ${planned.filter((x) => x.p.status === "NOTHING").length} nothing to do; ${planned.filter((x) => x.p.status === "SKIP").length} skipped`);
    if (!APPLY) { note(`PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`); return; }

    for (const x of todo) {
      try {
      await sql.begin(async (tx) => {
        const b = await readBucket(tx, x.t, true);
        const p = planAcPhantomBucket(b);
        if (p.status !== "CLOSE" || p.n !== x.p.n) throw new Error(`${x.t.item}: plan changed under the lock (${p.status} ${p.n}, was ${x.p.n})`);
        for (const s of p.slices) {
          const lot = await tx`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining - ${s.qty}
                                WHERE id = ${s.lotId}::uuid AND company_id = ${CO} AND qty_remaining >= ${s.qty} RETURNING id`;
          const con = await tx`
            INSERT INTO scm.inventory_lot_consumptions (lot_id, warehouse_id, item_code, variant_key, qty_consumed, unit_cost_sen, total_cost_sen,
                                                        source_doc_type, source_doc_id, source_doc_no, movement_id, created_by, company_id, consumed_at)
            SELECT l.id, m.warehouse_id, m.item_code, '', ${s.qty}, l.unit_cost_sen, ${s.qty} * l.unit_cost_sen,
                   m.source_doc_type::text, m.source_doc_id, m.source_doc_no, m.id, NULL, m.company_id, m.created_at
              FROM scm.inventory_lots l, scm.inventory_movements m
             WHERE l.id = ${s.lotId}::uuid AND m.id = ${s.movementId}::uuid AND l.company_id = ${CO} AND m.company_id = ${CO}
            RETURNING id`;
          if (lot.length !== 1 || con.length !== 1) throw new Error(`${x.t.item} lot ${id8(s.lotId)}: lot ${lot.length} / consumption ${con.length} rows, expected 1 / 1`);
        }
        const after = await readBucket(tx, x.t, false);
        if (after.blankLots !== after.blankLedger || after.shorts.length || after.blankLedger !== b.blankLedger) {
          throw new Error(`${x.t.item}: in-transaction check failed (lots ${after.blankLots}, ledger ${after.blankLedger}, short outflows ${after.shorts.length})`);
        }
        note(`APPLIED ${x.t.item} @ ${x.t.wh}: closed ${p.n} unit(s) over ${p.slices.length} slice(s)`);
      });
      } catch (e) {
        bad(`ROLLED BACK ${x.t.item} @ ${x.t.wh}: ${e?.message ?? e}`);
        process.exitCode = 1;
      }
    }
  } finally {
    await sql.end({ timeout: 5 });
  }

  const check = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    for (const x of planned.filter((y) => y.p.status === "CLOSE")) {
      const a = await readBucket(check, x.t, false);
      const [cons] = await check`SELECT count(*)::int AS c FROM scm.inventory_lot_consumptions
                                  WHERE company_id = ${CO} AND movement_id = ANY(${x.p.slices.map((s) => s.movementId)}::uuid[])
                                    AND lot_id = ANY(${x.p.slices.map((s) => s.lotId)}::uuid[])`;
      const heldOk = a.batches.every((bt) => bt.onhand >= Math.min(bt.held, x.b.batches.find((o) => o.batch_no === bt.batch_no)?.onhand ?? bt.onhand));
      const ok = a.blankLots === a.blankLedger && a.blankLedger === x.b.blankLedger && a.shorts.length === 0
        && a.ledgerAtCutAll === x.b.ledgerAtCutAll && cons.c >= x.p.slices.length && heldOk && planAcPhantomBucket(a).status === "NOTHING";
      (ok ? note : bad)(`  ${x.t.item} @ ${x.t.wh}: blank ledger ${a.blankLedger} (was ${x.b.blankLedger}), blank lots ${a.blankLots} (was ${x.b.blankLots}), short outflows ${a.shorts.length}, consumption rows ${cons.c}/${x.p.slices.length}, hard-bound batches ${heldOk ? "intact" : "TOUCHED"} -> ${ok ? "ok" : "SHAPE PROBLEM"}`);
      if (!ok) process.exitCode = 1;
    }
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch((e) => { bad(e?.message ?? String(e)); process.exitCode = 1; });
