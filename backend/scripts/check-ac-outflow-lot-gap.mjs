#!/usr/bin/env node
// check-ac-outflow-lot-gap.mjs — which stock ledger do the documents support,
// anchored on what AutoCount left behind? Read-only.
//
// WHY. Two company-1 buckets at KL WAREHOUSE read differently in the two
// ledgers (found by rekey-blank-stock.mjs, run 47483733292):
//   SQUARE PILLOW, blank variant: movements 42, open lots 203
//   JAGER-(Q),     blank variant: movements 20, open lots 21
// Owner, 2026-12-05: settle it from the documents, in and out, anchored on the
// quantity AutoCount left behind (the cutover opening balance), not by a count.
//
// WHAT IT PRINTS, per item at one warehouse:
//   1. AutoCount opening: the frozen go-live snapshot
//      (data/ac-seed-baseline-balance.json.gz, 2026-09-07 22:21 +08), every AC
//      code the binding maps to this ERP item, at this warehouse's location.
//   2. The ledger at the cutover (every movement up to the last
//      AC-BAL-2026-09-07-2221 row) and the lot ledger at the same instant
//      (lots opened by those movements minus what those movements consumed).
//   3. Everything after the cutover, by document type, ins and outs, with each
//      movement's document status — expected on hand = opening + ins - outs.
//   4. Per variant: movements vs open lots.
//   5. The blank bucket in detail: every outflow that drew less from the lots
//      than it took off the balance (the gap), and every open lot with what
//      opened it and what live hard-bound lines hold of its batch
//      (scm.fn_hard_bound_held_qty).
//   6. Company-wide: buckets where an AutoCount-sourced outflow (AC-BAL /
//      AC_CUTOVER) drew less than it took, with the denominator.
//
// Public repository: doc numbers, item codes and quantities only. No money, no
// customer names (lib/public-log-guard.mjs is imported first anyway).
//
// READ-ONLY: SELECT only. Exits 0 for every real answer; only a missing
// DATABASE_URL or a query error exits non-zero.
//   ITEMS="SQUARE PILLOW,JAGER-(Q)" WAREHOUSE="KL WAREHOUSE" COMPANY=1 \
//     node backend/scripts/check-ac-outflow-lot-gap.mjs
// ---------------------------------------------------------------------------

import "./lib/public-log-guard.mjs";
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { SALESLOC, loadAcBinding } from "./lib/ac-stock-compare.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("need DATABASE_URL"); process.exit(2); }
const CO = Number(process.env.COMPANY || 1);
const WH = (process.env.WAREHOUSE || "KL WAREHOUSE").trim();
const ITEMS = (process.env.ITEMS || "SQUARE PILLOW,JAGER-(Q)").split(",").map((s) => s.trim()).filter(Boolean);
const CUTOVER_DOC = "AC-BAL-2026-09-07-2221";

const here = path.dirname(fileURLToPath(import.meta.url));
const norm = (s) => (s || "").trim().toUpperCase().replace(/\s+/g, " ");
const gz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(here, "data", f))).toString("utf8").replace(/^﻿/, ""));
const n = (v) => Number(v ?? 0);
const day = (v) => (v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") : "-");
const pad = (v, k) => String(v ?? "").padEnd(k);
const rp = (v, k) => String(v ?? "").padStart(k);
const sgn = (v) => (n(v) > 0 ? `+${n(v)}` : String(n(v)));
const vkShort = (v) => (v ? v.slice(0, 48) : "(blank)");
const SIGNED = `CASE m.movement_type::text WHEN 'IN' THEN m.qty WHEN 'OUT' THEN -abs(m.qty) WHEN 'ADJUSTMENT' THEN m.qty WHEN 'TRANSFER' THEN m.qty ELSE 0 END`;

const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });

async function main() {
  console.log(`READ-ONLY. company=${CO} warehouse=${WH} items=${ITEMS.join(" | ")}`);
  const { byAc } = loadAcBinding(fs.readFileSync(path.join(here, "data", "autocount-erp-mapping-1561.csv"), "utf8"));
  const baseline = gz("ac-seed-baseline-balance.json.gz");
  const early = gz("ac-stock-balance.json.gz");
  const locs = Object.entries(SALESLOC).filter(([, code]) => norm(code) === norm(WH)).map(([loc]) => norm(loc));
  if (!locs.length) locs.push(norm(WH));

  const [wh] = await sql`SELECT id FROM scm.warehouses WHERE company_id = ${CO} AND code = ${WH}`;
  if (!wh) { console.log(`No warehouse ${WH} in company ${CO}.`); return; }
  const [cut] = await sql`SELECT min(created_at) AS lo, max(created_at) AS hi, count(*)::int AS c
                            FROM scm.inventory_movements WHERE company_id = ${CO} AND source_doc_no = ${CUTOVER_DOC}`;
  console.log(`cutover re-seed ${CUTOVER_DOC}: ${cut.c} movement(s), ${day(cut.lo)} .. ${day(cut.hi)} UTC`);

  for (const item of ITEMS) await one(item, wh.id, locs, byAc, baseline, early, cut.hi);
  await companyWide();
}

async function one(item, whId, locs, byAc, baseline, early, cutTs) {
  console.log(`\n${"=".repeat(78)}\n${item} @ ${WH}\n${"=".repeat(78)}`);
  const acCodes = [...byAc.entries()].filter(([, erp]) => norm(erp) === norm(item)).map(([ac]) => ac);
  const acSum = (rows) => {
    const hit = rows.filter((r) => acCodes.includes(norm(r.ItemCode)) && locs.includes(norm(r.Location)));
    return { qty: hit.reduce((s, r) => s + Math.round(n(r.BalQty)), 0), rows: hit };
  };
  const open = acSum(baseline);
  const old = acSum(early);
  console.log(`\n1. AUTOCOUNT OPENING (go-live snapshot 2026-09-07 22:21 +08), AC codes ${acCodes.join(", ") || "(none mapped)"}`);
  for (const r of open.rows) console.log(`     ${pad(r.ItemCode, 28)} ${pad(r.Location, 8)} ${rp(Math.round(n(r.BalQty)), 6)}`);
  console.log(`     = ${open.qty}   (the 2026-08-09 first import snapshot said ${old.qty})`);

  const movs = await sql.unsafe(`
    SELECT m.id::text AS id, m.created_at, m.movement_type::text AS t, m.qty::int AS qty, (${SIGNED})::int AS s,
           COALESCE(m.source_doc_type::text, '') AS dt, COALESCE(m.source_doc_no, '') AS dn, m.source_doc_id::text AS did,
           COALESCE(m.variant_key, '') AS vk, m.batch_no, m.reverses_movement_id::text AS rev,
           COALESCE((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id), 0)::int AS took,
           COALESCE((SELECT sum(l.qty_received) FROM scm.inventory_lots l WHERE l.movement_id = m.id), 0)::int AS opened,
           COALESCE(d.status::text, g.status::text, '') AS doc_status, COALESCE(g.migrated_no_stock, false) AS migrated
      FROM scm.inventory_movements m
      LEFT JOIN scm.delivery_orders d ON m.source_doc_type::text = 'DO' AND d.id = m.source_doc_id
      LEFT JOIN scm.grns g ON m.source_doc_type::text = 'GRN' AND g.id = m.source_doc_id
     WHERE m.company_id = $1 AND m.warehouse_id = $2 AND m.item_code = $3
     ORDER BY m.created_at, m.id`, [CO, whId, item]);
  const pre = movs.filter((m) => cutTs && new Date(m.created_at) <= new Date(cutTs));
  const post = movs.filter((m) => !(cutTs && new Date(m.created_at) <= new Date(cutTs)));
  const sum = (rows, f = () => true) => rows.filter(f).reduce((s, m) => s + m.s, 0);
  const lotAt = (rows, f = () => true) => rows.filter(f).reduce((s, m) => s + m.opened - m.took, 0);
  const isBlank = (m) => m.vk === "";

  console.log(`\n2. AT THE CUTOVER (${pre.length} movement(s) up to the re-seed)`);
  console.log(`     movement ledger, all variants ${rp(sum(pre), 6)}   ${sum(pre) === open.qty ? "= AutoCount opening" : `<> AutoCount opening ${open.qty}`}`);
  console.log(`     lot ledger,      all variants ${rp(lotAt(pre), 6)}   (lots those movements opened minus what they drew)`);
  console.log(`     movement ledger, blank        ${rp(sum(pre, isBlank), 6)}`);
  console.log(`     lot ledger,      blank        ${rp(lotAt(pre, isBlank), 6)}`);
  const byDoc = new Map();
  for (const m of pre) {
    const k = `${m.t} ${m.dn || m.dt}`;
    const e = byDoc.get(k) ?? { rows: 0, s: 0, took: 0, opened: 0 };
    e.rows++; e.s += m.s; e.took += m.took; e.opened += m.opened; byDoc.set(k, e);
  }
  console.log(`     pre-cutover by movement type + document:`);
  for (const [k, e] of [...byDoc.entries()].sort()) {
    console.log(`       ${pad(k, 44)} ${rp(e.rows, 4)} row(s) net ${rp(sgn(e.s), 6)}  lots opened ${rp(e.opened, 5)} drawn ${rp(e.took, 5)}`);
  }

  console.log(`\n3. AFTER THE CUTOVER (${post.length} movement(s)), all variants`);
  const byType = new Map();
  for (const m of post) {
    const e = byType.get(m.dt || "(none)") ?? { ins: 0, outs: 0, rows: 0 };
    e.rows++; if (m.s > 0) e.ins += m.s; else e.outs += -m.s; byType.set(m.dt || "(none)", e);
  }
  let ins = 0, outs = 0;
  for (const [k, e] of [...byType.entries()].sort()) {
    ins += e.ins; outs += e.outs;
    console.log(`     ${pad(k, 18)} ${rp(e.rows, 4)} row(s)  in ${rp(e.ins, 5)}  out ${rp(e.outs, 5)}`);
  }
  const odd = post.filter((m) => (m.dt === "DO" || m.dt === "GRN") && (!m.doc_status || m.migrated
    || (/CANCEL/i.test(m.doc_status) && !m.rev && !post.some((x) => x.rev === m.id))));
  console.log(`     movements whose DO/GRN is missing, migrated-no-stock, or cancelled with no reversal: ${odd.length}`);
  for (const m of odd) console.log(`       ${day(m.created_at)} ${m.t} ${sgn(m.s)} ${m.dn} status=${m.doc_status || "(no document)"}${m.migrated ? " migrated" : ""}`);
  const ledgerNow = sum(movs);
  const lotsAll = await sql`SELECT COALESCE(variant_key, '') AS vk, sum(qty_remaining)::int AS q FROM scm.inventory_lots
                             WHERE company_id = ${CO} AND warehouse_id = ${whId} AND item_code = ${item} AND qty_remaining > 0 GROUP BY 1`;
  const lotsNow = lotsAll.reduce((s, r) => s + r.q, 0);
  const expected = open.qty + ins - outs;
  console.log(`\n   DOCUMENT ARITHMETIC, all variants`);
  console.log(`     AutoCount opening ${rp(open.qty, 6)}`);
  console.log(`     + ins             ${rp(ins, 6)}`);
  console.log(`     - outs            ${rp(-outs, 6)}`);
  console.log(`     = expected        ${rp(expected, 6)}`);
  console.log(`     movement ledger   ${rp(ledgerNow, 6)}  ${ledgerNow === expected ? "MATCHES" : "DIFFERS"}`);
  console.log(`     open lots         ${rp(lotsNow, 6)}  ${lotsNow === expected ? "MATCHES" : `DIFFERS by ${lotsNow - expected}`}`);

  console.log(`\n4. PER VARIANT (movements vs open lots)`);
  const vks = new Set([...movs.map((m) => m.vk), ...lotsAll.map((r) => r.vk)]);
  for (const vk of [...vks].sort()) {
    const mv = sum(movs, (m) => m.vk === vk);
    const lq = lotsAll.find((r) => r.vk === vk)?.q ?? 0;
    if (vk === "" || mv !== lq) console.log(`     ${pad(vkShort(vk), 50)} movements ${rp(mv, 5)} lots ${rp(lq, 5)}${mv === lq ? "" : `  DIFF ${lq - mv}`}`);
  }
  const agreeing = [...vks].filter((vk) => vk !== "" && sum(movs, (m) => m.vk === vk) === (lotsAll.find((r) => r.vk === vk)?.q ?? 0)).length;
  console.log(`     (${agreeing} other variant(s) agree)`);

  console.log(`\n5. BLANK BUCKET — outflows that drew less from the lots than they took off the balance`);
  const gaps = movs.filter((m) => isBlank(m) && m.s < 0 && m.took < -m.s);
  for (const m of gaps) {
    console.log(`     ${day(m.created_at)} ${pad(m.t, 10)} ${pad(m.dt, 12)} ${pad(m.dn, 24)} took ${rp(-m.s, 5)} drew ${rp(m.took, 5)} SHORT ${rp(-m.s - m.took, 5)}  [${m.id.slice(0, 8)}]`);
  }
  console.log(`     total short: ${gaps.reduce((s, m) => s - m.s - m.took, 0)} over ${gaps.length} movement(s)`);
  const overOpen = movs.filter((m) => isBlank(m) && m.s > 0 && m.opened !== m.s);
  console.log(`   inflows whose lot qty differs from the movement qty: ${overOpen.length}`);
  for (const m of overOpen) console.log(`     ${day(m.created_at)} ${m.t} ${m.dt} ${m.dn} qty ${m.s} lots opened ${m.opened}`);

  const lots = await sql`
    SELECT l.id::text AS id, l.source_doc_type::text AS sdt, l.source_doc_no AS sdn, l.batch_no, l.received_at,
           l.qty_received::int AS recv, l.qty_remaining::int AS left_, l.variant_key IS NULL AS null_key,
           m.movement_type::text AS by_t, m.source_doc_no AS by_doc, m.created_at AS by_at,
           COALESCE((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c WHERE c.lot_id = l.id), 0)::int AS used,
           CASE WHEN NULLIF(l.batch_no, '') IS NULL THEN 0 ELSE scm.fn_hard_bound_held_qty(l.batch_no, l.item_code, NULL::uuid) END AS held
      FROM scm.inventory_lots l LEFT JOIN scm.inventory_movements m ON m.id = l.movement_id
     WHERE l.company_id = ${CO} AND l.warehouse_id = ${whId} AND l.item_code = ${item}
       AND COALESCE(l.variant_key, '') = '' AND l.qty_remaining > 0
     ORDER BY l.received_at, l.id`;
  console.log(`\n   open blank lots: ${lots.length}, ${lots.reduce((s, l) => s + l.left_, 0)} unit(s)`);
  console.log(`     ${pad("received", 17)} ${pad("lot source", 26)} ${pad("batch", 16)} ${rp("recv", 5)} ${rp("left", 5)} ${rp("used", 5)} ${rp("held", 5)}  opened by`);
  for (const l of lots) {
    console.log(`     ${pad(day(l.received_at), 17)} ${pad(l.sdn ?? l.sdt ?? "-", 26)} ${pad(l.batch_no ?? "-", 16)} ${rp(l.recv, 5)} ${rp(l.left_, 5)} ${rp(l.used, 5)} ${rp(n(l.held), 5)}  ${l.by_t ?? "NO MOVEMENT"} ${l.by_doc ?? ""} ${l.by_at ? day(l.by_at) : ""}${l.null_key ? " NULL-KEY" : ""} [${l.id.slice(0, 8)}]`);
  }
}

async function companyWide() {
  console.log(`\n${"=".repeat(78)}\n6. COMPANY ${CO}: AUTOCOUNT-SOURCED OUTFLOWS THAT DREW LESS FROM THE LOTS THAN THEY TOOK\n${"=".repeat(78)}`);
  const rows = await sql.unsafe(`
    WITH ac AS (
      SELECT m.id, m.warehouse_id, m.item_code, COALESCE(m.variant_key, '') AS vk, m.source_doc_no, (${SIGNED}) AS s,
             COALESCE((SELECT sum(c.qty_consumed) FROM scm.inventory_lot_consumptions c WHERE c.movement_id = m.id), 0) AS took
        FROM scm.inventory_movements m
       WHERE m.company_id = $1 AND (m.source_doc_no LIKE 'AC-BAL%' OR m.source_doc_type::text = 'AC_CUTOVER')),
    b AS (
      SELECT warehouse_id, item_code, vk,
             sum(CASE WHEN s < 0 AND took < -s THEN -s - took ELSE 0 END) AS short,
             string_agg(DISTINCT CASE WHEN s < 0 AND took < -s THEN source_doc_no END, ' ') AS docs
        FROM ac GROUP BY 1, 2, 3),
    led AS (SELECT warehouse_id, item_code, COALESCE(variant_key, '') AS vk, sum(${SIGNED}) AS bal
              FROM scm.inventory_movements m WHERE m.company_id = $1 GROUP BY 1, 2, 3),
    lot AS (SELECT warehouse_id, item_code, COALESCE(variant_key, '') AS vk, sum(qty_remaining) AS lq
              FROM scm.inventory_lots WHERE company_id = $1 AND qty_remaining > 0 GROUP BY 1, 2, 3)
    SELECT w.code AS wh, b.item_code, b.vk, b.short::int AS short, b.docs,
           COALESCE(led.bal, 0)::int AS bal, COALESCE(lot.lq, 0)::int AS lq
      FROM b
      LEFT JOIN led USING (warehouse_id, item_code, vk)
      LEFT JOIN lot USING (warehouse_id, item_code, vk)
      LEFT JOIN scm.warehouses w ON w.id = b.warehouse_id
     ORDER BY b.short DESC, w.code, b.item_code`, [CO]);
  const hit = rows.filter((r) => r.short > 0);
  const stillAbove = hit.filter((r) => r.lq > Math.max(r.bal, 0));
  console.log(`  buckets with any AutoCount-sourced movement: ${rows.length}`);
  console.log(`  of those, with an AC outflow that drew less than it took: ${hit.length} / ${rows.length}, ${hit.reduce((s, r) => s + r.short, 0)} unit(s) short`);
  console.log(`  of those, whose open lots still stand above the movement ledger today: ${stillAbove.length} / ${hit.length}, ${stillAbove.reduce((s, r) => s + (r.lq - Math.max(r.bal, 0)), 0)} unit(s) above`);
  for (const r of hit.slice(0, 60)) {
    console.log(`    ${pad(r.wh, 16)} ${pad(r.item_code, 28)} ${pad(vkShort(r.vk), 30)} short ${rp(r.short, 5)}  ledger ${rp(r.bal, 5)} lots ${rp(r.lq, 5)}${r.lq > Math.max(r.bal, 0) ? `  ABOVE ${r.lq - Math.max(r.bal, 0)}` : ""}  ${r.docs}`);
  }
  if (hit.length > 60) console.log(`    ... ${hit.length - 60} more`);
}

main()
  .catch((e) => { console.error("Query failed:", e?.message ?? e); process.exitCode = 1; })
  .finally(() => sql.end({ timeout: 5 }));
