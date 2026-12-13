#!/usr/bin/env node
// repair-ac-negative-opening-lots.mjs — settle a blank-variant bucket from the
// documents (AutoCount go-live opening + every in - every out since) and close
// the open lots the documents prove are not there. Company 1. Plan by default.
//
// WHY. repair-ac-outflow-phantom-lots.mjs (PR #6320) skipped five buckets on
// purpose: their ledger is negative, or the surplus sits in a lot that is not an
// AutoCount opening lot. Owner, 2026-12-05: settle each from the documents first,
// then decide which ledger is wrong. This script prints that settlement — every
// movement since the cutover with its document, the cancelled documents and their
// add-backs, the last posted stock take of the bucket — and plans the repair.
//
// THE DEFECT. AutoCount went live NEGATIVE in these buckets (it had shipped more
// than it received), or wrote a negative adjustment before the lot that should
// cover it. The FIFO trigger found nothing to draw and discarded the shortfall:
// the movement ledger kept AutoCount's number, the lot ledger did not. A later
// receipt, count or re-seed then put the lots above the movement ledger by that
// shortfall (run 47532629082):
//   KL  JM-CL JAC WP MP (K)   opening -3, ledger -1, lots 2; HC-STK-2611-006 counted 3, 4 shipped since
//   KL  JM-CL JAC WP MP (S)   opening -1, ledger  0, lots 1
//   KL  AK-SK FX AIRLOFT PIL  opening -10, ledger 0, lots 10; HC-STK-2611-006 counted 0
//   KL  CH-DT RTG             opening 0 (-2 then re-seed +2), ledger 0, lots 2
//   PG  TRION (A)-(Q)         opening -1 (2 + -3 over two AC codes), ledger -1, lots 2
// In every one the documents support the movement ledger.
//
// THE REPAIR. Close the surplus (open lots minus max(ledger, 0)) from the oldest
// open lot first, only from free qty (scm.fn_hard_bound_lot_free_qty: nothing a
// live hard-bound line holds), one inventory_lot_consumptions row per slice tied
// to the short AutoCount outflow and dated at the later of that outflow and the
// lot's receipt (never a December sale). No movement is written or changed, so
// the movement ledger and MRP do not move; lots never go below zero.
// Gates: lib/ac-negative-opening-lots-plan.mjs.
//
// Scope: BUCKETS="WAREHOUSE|ITEM,..." (blank variant only), default the five above.
// Public repository: doc numbers, item codes, quantities and short ids only.
//
//   MODE=plan (default): reads and prints the settlement and the plan, writes nothing.
//   MODE=apply CONFIRM="CLOSE NEGATIVE OPENING LOTS": one transaction per bucket
//   (lots locked, plan recomputed inside, checked before commit), then a re-read on
//   a FRESH connection that checks shape: blank lots = max(blank ledger, 0), ledger
//   unchanged, one consumption per slice, hard-bound batches intact, plan NOTHING.
//
// RE-RUN: inert. After an apply the blank lots equal max(ledger, 0), so the plan
// is NOTHING for every bucket.
// ---------------------------------------------------------------------------

import "./lib/public-log-guard.mjs";
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { SALESLOC, loadAcBinding } from "./lib/ac-stock-compare.mjs";
import { planAcNegativeOpeningBucket } from "./lib/ac-negative-opening-lots-plan.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("need DATABASE_URL"); process.exit(2); }
const CO = Number(process.env.COMPANY || 1);
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const CONFIRM_PHRASE = "CLOSE NEGATIVE OPENING LOTS";
const CUTOVER_DOC = "AC-BAL-2026-09-07-2221";
const DEFAULT_BUCKETS = "KL WAREHOUSE|JM-CL JAC WP MP (K),KL WAREHOUSE|JM-CL JAC WP MP (S),KL WAREHOUSE|AK-SK FX AIRLOFT PIL,PG WAREHOUSE|TRION (A)-(Q),KL WAREHOUSE|CH-DT RTG";
const BUCKETS = (process.env.BUCKETS || DEFAULT_BUCKETS)
  .split(",").map((s) => s.split("|").map((x) => x.trim())).filter((p) => p.length === 2 && p[0] && p[1])
  .map(([wh, item]) => ({ wh, item }));

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const say = (m) => console.log(m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) { bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`); process.exit(2); }
if (CO !== 1) { bad("company 1 only (owner rule: stock repairs are Houzs only)"); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const norm = (s) => (s || "").trim().toUpperCase().replace(/\s+/g, " ");
const gz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(here, "data", f))).toString("utf8").replace(/^﻿/, ""));
const n = (v) => Number(v ?? 0);
const id8 = (s) => String(s).slice(0, 8);
const sgn = (v) => (n(v) > 0 ? `+${n(v)}` : String(n(v)));
const SIGNED = `CASE m.movement_type::text WHEN 'IN' THEN m.qty WHEN 'OUT' THEN -abs(m.qty) WHEN 'ADJUSTMENT' THEN m.qty WHEN 'TRANSFER' THEN m.qty ELSE 0 END`;
const AC_MOV = `(m.source_doc_type::text = 'AC_CUTOVER' OR m.source_doc_no LIKE 'AC-BAL%')`;
// Computed in SQL: a JS Date drops the microseconds and would leave the last re-seed row out.
const CUT = `(SELECT max(x.created_at) FROM scm.inventory_movements x WHERE x.company_id = $1 AND x.source_doc_no = '${CUTOVER_DOC}')`;

const { byAc } = loadAcBinding(fs.readFileSync(path.join(here, "data", "autocount-erp-mapping-1561.csv"), "utf8"));
const baseline = gz("ac-seed-baseline-balance.json.gz");
function acOpening(item, wh) {
  const codes = new Set([...byAc.entries()].filter(([, erp]) => norm(erp) === norm(item)).map(([ac]) => ac));
  const locs = new Set(Object.entries(SALESLOC).filter(([, code]) => norm(code) === norm(wh)).map(([loc]) => norm(loc)));
  if (!codes.size || !locs.size) return { qty: null, rows: [] };
  const rows = baseline.filter((r) => codes.has(norm(r.ItemCode)) && locs.has(norm(r.Location)));
  return { qty: rows.reduce((s, r) => s + Math.round(n(r.BalQty)), 0), rows: rows.map((r) => `${r.ItemCode} ${Math.round(n(r.BalQty))}`) };
}

/** The settlement and everything the planner needs for one bucket, read on `db` (a connection or a transaction). */
async function readBucket(db, t, lock) {
  const [wh] = await db`SELECT id FROM scm.warehouses WHERE company_id = ${CO} AND code = ${t.wh}`;
  if (!wh) return { ...t, missing: `no warehouse ${t.wh}` };
  const whId = wh.id;
  if (lock) {
    await db`SELECT id FROM scm.inventory_lots WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${t.item}
              AND COALESCE(variant_key, '') = '' AND qty_remaining > 0 ORDER BY id FOR UPDATE`;
  }
  const movs = await db.unsafe(`
    SELECT m.id::text AS id, m.created_at::text AS at, m.movement_type::text AS t, (${SIGNED})::int AS s,
           COALESCE(m.source_doc_type::text, '') AS dt, COALESCE(m.source_doc_no, '') AS dn, COALESCE(m.variant_key, '') AS vk,
           m.created_at <= ${CUT} AS pre, ${AC_MOV} AS ac,
           COALESCE((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id), 0)::int AS took,
           CASE m.source_doc_type::text
             WHEN 'DO' THEN (SELECT d.status::text FROM scm.delivery_orders d WHERE d.id = m.source_doc_id AND d.company_id = $1)
             WHEN 'GRN' THEN (SELECT CASE WHEN g.migrated_no_stock THEN 'MIGRATED_NO_STOCK' ELSE g.status::text END
                                FROM scm.grns g WHERE g.id = m.source_doc_id AND g.company_id = $1)
             WHEN 'STOCK_TRANSFER' THEN (SELECT s.status::text FROM scm.stock_transfers s WHERE s.id = m.source_doc_id AND s.company_id = $1)
             ELSE NULL END AS doc_status
      FROM scm.inventory_movements m
     WHERE m.company_id = $1 AND m.warehouse_id = $2 AND m.item_code = $3
     ORDER BY m.created_at, m.id`, [CO, whId, t.item]);
  const post = movs.filter((m) => !m.pre);
  const sum = (rows) => rows.reduce((s, m) => s + m.s, 0);
  const docProblems = [];
  for (const m of post) {
    if (["DO", "GRN", "STOCK_TRANSFER"].includes(m.dt) && !m.doc_status) docProblems.push(`${m.dn || m.id.slice(0, 8)} has no ${m.dt} document`);
    if (m.doc_status === "MIGRATED_NO_STOCK") docProblems.push(`${m.dn} is a migrated-no-stock GRN that moved stock`);
  }
  const cancelled = [...new Set(post.filter((m) => /CANCEL/i.test(m.doc_status || "")).map((m) => m.dn))];
  const cancelNets = cancelled.map((dn) => ({ dn, net: sum(post.filter((m) => m.dn === dn)) }));
  for (const c of cancelNets) if (c.net !== 0) docProblems.push(`${c.dn} is cancelled but nets ${sgn(c.net)} in this bucket`);

  const [take] = await db`
    SELECT t.take_no, t.posted_at::text AS posted_at, l.system_qty::int AS system_qty, l.counted_qty::int AS counted_qty
      FROM scm.stock_take_lines l JOIN scm.stock_takes t ON t.id = l.stock_take_id
     WHERE t.company_id = ${CO} AND t.warehouse_id = ${whId} AND l.item_code = ${t.item} AND COALESCE(l.variant_key, '') = ''
       AND t.status = 'POSTED' AND l.counted_qty IS NOT NULL
     ORDER BY t.posted_at DESC LIMIT 1`;
  let count = null;
  if (take) {
    const [aft] = await db.unsafe(`
      SELECT COALESCE(sum(${SIGNED}), 0)::int AS s FROM scm.inventory_movements m
       WHERE m.company_id = $1 AND m.warehouse_id = $2 AND m.item_code = $3 AND COALESCE(m.variant_key, '') = ''
         AND m.created_at > $4::timestamptz AND COALESCE(m.source_doc_no, '') <> $5`, [CO, whId, t.item, take.posted_at, take.take_no]);
    count = { takeNo: take.take_no, postedAt: take.posted_at, system: take.system_qty, counted: take.counted_qty, after: aft.s };
  }

  const lotsByVk = await db`SELECT COALESCE(variant_key, '') AS vk, sum(qty_remaining)::int AS q FROM scm.inventory_lots
                             WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${t.item} AND qty_remaining > 0 GROUP BY 1`;
  const vks = new Set([...movs.map((m) => m.vk), ...lotsByVk.map((r) => r.vk)]);
  const otherVariantsDisagree = [...vks].filter((vk) => vk !== ""
    && sum(movs.filter((m) => m.vk === vk)) !== (lotsByVk.find((r) => r.vk === vk)?.q ?? 0)).length;

  const blank = movs.filter((m) => m.vk === "");
  const shorts = blank.filter((m) => m.ac && m.s < 0 && m.took < -m.s)
    .map((m) => ({ movementId: m.id, docNo: m.dn, createdAt: m.at, short: -m.s - m.took, tookOff: -m.s, drew: m.took }));
  const lots = await db`
    SELECT l.id::text AS "lotId", l.received_at::text AS "receivedAt", l.qty_remaining::int AS qty,
           scm.fn_hard_bound_lot_free_qty(l.id, NULL::uuid)::int AS free, l.source_doc_no AS src, l.batch_no
      FROM scm.inventory_lots l
     WHERE l.company_id = ${CO} AND l.warehouse_id = ${whId} AND l.item_code = ${t.item}
       AND COALESCE(l.variant_key, '') = '' AND l.qty_remaining > 0
     ORDER BY l.received_at, l.id`;
  const batches = await db`
    SELECT batch_no, sum(qty_remaining)::int AS onhand, scm.fn_hard_bound_held_qty(batch_no, ${t.item}, NULL::uuid)::int AS held
      FROM scm.inventory_lots WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${t.item}
       AND COALESCE(variant_key, '') = '' AND qty_remaining > 0 AND NULLIF(batch_no, '') IS NOT NULL GROUP BY batch_no ORDER BY batch_no`;
  const open = acOpening(t.item, t.wh);
  return {
    ...t, whId, acOpening: open.qty, acRows: open.rows, post, cancelNets,
    ledgerAtCutAll: sum(movs.filter((m) => m.pre)), ledgerNowAll: sum(movs),
    docProblems, count, otherVariantsDisagree,
    blankLedger: sum(blank), blankLots: lots.reduce((s, l) => s + l.qty, 0),
    shorts, lots, batches,
  };
}

function printBucket(i, b, p) {
  note(`\n=== BUCKET ${i + 1}/${BUCKETS.length}: ${p.status} — ${b.item} @ ${b.wh} (blank variant)`);
  if (b.missing) { bad(`  ${b.missing}`); return; }
  say(`  AutoCount opening (2026-09-07 22:21 +08): ${b.acOpening ?? "-"}  [${b.acRows.join(", ") || "no AC row"}]`);
  say(`  ledger at the cutover, all variants: ${b.ledgerAtCutAll}`);
  say(`  documents since the cutover (${b.post.length} movement(s), all variants):`);
  for (const m of b.post) {
    say(`    ${m.at.slice(0, 16)} ${m.t.padEnd(10)} ${m.dt.padEnd(14)} ${m.dn.padEnd(24)} ${sgn(m.s).padStart(5)}${m.vk ? ` vk=${m.vk.slice(0, 30)}` : ""}${m.doc_status ? ` [${m.doc_status}]` : ""}`);
  }
  const ins = b.post.filter((m) => m.s > 0).reduce((s, m) => s + m.s, 0);
  const outs = -b.post.filter((m) => m.s < 0).reduce((s, m) => s + m.s, 0);
  for (const c of b.cancelNets) say(`  cancelled ${c.dn}: its stock-out and add-back net ${sgn(c.net)}${c.net === 0 ? " (reversed)" : " NOT REVERSED"}`);
  note(`  SETTLEMENT: opening ${b.acOpening ?? "-"} + in ${ins} - out ${outs} = ${(b.acOpening ?? 0) + ins - outs}; movement ledger ${b.ledgerNowAll}; blank: ledger ${b.blankLedger}, open lots ${b.blankLots}`);
  if (b.count) say(`  last posted stock take ${b.count.takeNo} (${b.count.postedAt.slice(0, 16)}): system ${b.count.system}, counted ${b.count.counted}; movements since ${sgn(b.count.after)} -> ${b.count.counted + b.count.after}`);
  else say(`  no posted stock take counted this bucket`);
  for (const d of b.docProblems) bad(`  document problem: ${d}`);
  if (b.otherVariantsDisagree) bad(`  ${b.otherVariantsDisagree} other variant(s) disagree`);
  for (const s of b.shorts) say(`  short AutoCount outflow ${s.docNo} ${s.createdAt.slice(0, 16)} took ${s.tookOff} drew ${s.drew} SHORT ${s.short} [${id8(s.movementId)}]`);
  for (const l of b.lots) say(`  open lot ${l.src ?? "-"} batch ${l.batch_no ?? "-"} [${id8(l.lotId)}] left ${l.qty}, free ${l.free}`);
  for (const x of b.batches) say(`  batch ${x.batch_no}: on hand ${x.onhand}, held by live hard-bound lines ${x.held}`);
  if (p.status === "SKIP") bad(`  SKIP: ${p.why}`);
  if (p.status === "NOTHING") note(`  NOTHING: ${p.why}`);
  for (const s of p.slices) note(`  CLOSE ${s.qty} from lot [${id8(s.lotId)}] against ${s.docNo} [${id8(s.movementId)}]`);
  if (p.status === "CLOSE") note(`  after: blank lots ${b.blankLots - p.n} = max(ledger ${b.blankLedger}, 0); ledger unchanged`);
}

async function main() {
  note(`mode=${APPLY ? "APPLY" : "PLAN (writes nothing)"} company=${CO} buckets=${BUCKETS.map((b) => `${b.item}@${b.wh}`).join(" | ")}`);
  const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  const planned = [];
  try {
    for (const [i, t] of BUCKETS.entries()) {
      const b = await readBucket(sql, t, false);
      const p = b.missing ? { status: "SKIP", why: b.missing, n: 0, slices: [] } : planAcNegativeOpeningBucket(b);
      printBucket(i, b, p);
      planned.push({ t, b, p });
    }
    const todo = planned.filter((x) => x.p.status === "CLOSE");
    note(`\nPLAN: ${todo.length} / ${planned.length} bucket(s) to close, ${todo.reduce((s, x) => s + x.p.n, 0)} lot unit(s); ${planned.filter((x) => x.p.status === "NOTHING").length} nothing to do; ${planned.filter((x) => x.p.status === "SKIP").length} skipped`);
    if (!APPLY) { note(`PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`); return; }

    for (const x of todo) {
      try {
        await sql.begin(async (tx) => {
          const b = await readBucket(tx, x.t, true);
          const p = planAcNegativeOpeningBucket(b);
          if (p.status !== "CLOSE" || p.n !== x.p.n) throw new Error(`${x.t.item}: plan changed under the lock (${p.status} ${p.n}, was ${x.p.n})`);
          for (const s of p.slices) {
            const lot = await tx`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining - ${s.qty}
                                  WHERE id = ${s.lotId}::uuid AND company_id = ${CO} AND qty_remaining >= ${s.qty} RETURNING id`;
            const con = await tx`
              INSERT INTO scm.inventory_lot_consumptions (lot_id, warehouse_id, item_code, variant_key, qty_consumed, unit_cost_sen, total_cost_sen,
                                                          source_doc_type, source_doc_id, source_doc_no, movement_id, created_by, company_id, consumed_at)
              SELECT l.id, m.warehouse_id, m.item_code, '', ${s.qty}, l.unit_cost_sen, ${s.qty} * l.unit_cost_sen,
                     m.source_doc_type, m.source_doc_id, m.source_doc_no, m.id, NULL, m.company_id, GREATEST(m.created_at, l.received_at)
                FROM scm.inventory_lots l, scm.inventory_movements m
               WHERE l.id = ${s.lotId}::uuid AND m.id = ${s.movementId}::uuid AND l.company_id = ${CO} AND m.company_id = ${CO}
                 AND l.warehouse_id = m.warehouse_id AND l.item_code = m.item_code
              RETURNING id`;
            if (lot.length !== 1 || con.length !== 1) throw new Error(`${x.t.item} lot ${id8(s.lotId)}: lot ${lot.length} / consumption ${con.length} rows, expected 1 / 1`);
          }
          const after = await readBucket(tx, x.t, false);
          if (after.blankLots !== Math.max(after.blankLedger, 0) || after.blankLedger !== b.blankLedger) {
            throw new Error(`${x.t.item}: in-transaction check failed (lots ${after.blankLots}, ledger ${after.blankLedger})`);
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
      const ok = a.blankLots === Math.max(a.blankLedger, 0) && a.blankLedger === x.b.blankLedger && a.ledgerNowAll === x.b.ledgerNowAll
        && cons.c >= x.p.slices.length && heldOk && planAcNegativeOpeningBucket(a).status === "NOTHING";
      (ok ? note : bad)(`  ${x.t.item} @ ${x.t.wh}: blank ledger ${a.blankLedger} (was ${x.b.blankLedger}), blank lots ${a.blankLots} (was ${x.b.blankLots}), consumption rows ${cons.c}/${x.p.slices.length}, hard-bound batches ${heldOk ? "intact" : "TOUCHED"} -> ${ok ? "ok" : "SHAPE PROBLEM"}`);
      if (!ok) process.exitCode = 1;
    }
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch((e) => { bad(e?.message ?? String(e)); process.exitCode = 1; });
