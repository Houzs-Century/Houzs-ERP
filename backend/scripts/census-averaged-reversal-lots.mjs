#!/usr/bin/env node
// ----------------------------------------------------------------------------
// CENSUS: LOTS MINTED BY PAST CANCELS — STRICTLY READ-ONLY.
//
// Owner ruling 2026-12-01: a cancel puts every unit back exactly the way it
// came. Until migration 20261201T2100 most cancels did not: a reversed
// stock-out opened ONE new lot (at the average of what it consumed, or at a
// cost the route worked out) instead of refilling the lots it drew, so a
// two-batch return came back as one blended lot, the batch could be lost, and
// the original lots stayed empty. This lists, per company, the lots those
// reversals minted, so the owner can see the historic damage:
//
//   A. lots opened by a NAMED reversal (reverses_movement_id, 20261123T0100):
//      how many, units opened / still open, and how many of them blended two
//      or more costs or batches, or carry a batch none of the consumed lots had;
//   B. lots opened by an UNNAMED reversal, found by the notes each cancel path
//      writes (purchase return / transfer, consignment note, PC return, stock
//      take, DO cancel fallback): how many, units opened / still open.
//      What they averaged over cannot be recovered, so only the count is given.
//
// SAFETY CONTRACT (same as check-soak-gate.mjs):
//   * SELECT only. No DDL, no INSERT/UPDATE/DELETE, no transaction. Nothing
//     here can write, so there is no MODE / APPLY / CONFIRM.
//   * Quantities, codes and document numbers only. No cost and no money is
//     printed (this repository's Actions logs are public).
//   * Exit 0 for every real answer, including "nothing found". Non-zero only
//     when the database is unreachable or a query errors.
//
// No repair is offered: an averaged lot cannot be split back into the lots it
// came from exactly once anything has drawn on it, and re-pointing history is
// not safe to automate. The list is the input to a decision.
//
// Run: Actions -> "Run a backend script on production", script
// census-averaged-reversal-lots.mjs, mode plan. Optional env: COMPANY_ID=<n>
// to narrow to one company; SAMPLE=<n> rows per section (default 50).
// ----------------------------------------------------------------------------
import "./lib/public-log-guard.mjs";
import { readFileSync } from "node:fs";
import postgres from "postgres";

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return readFileSync(".dev.vars", "utf8").match(/DATABASE_URL="([^"]+)"/)?.[1];
  } catch {
    return undefined;
  }
}

const url = resolveUrl();
if (!url) {
  console.error("DATABASE_URL not set (env var or .dev.vars). Aborting.");
  process.exit(1);
}

const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const SAMPLE = Math.max(1, Number.parseInt(process.env.SAMPLE ?? "50", 10) || 50);
const COMPANY = process.env.COMPANY_ID ? Number.parseInt(process.env.COMPANY_ID, 10) : null;
if (process.env.COMPANY_ID && !Number.isInteger(COMPANY)) {
  console.error(`COMPANY_ID must be a whole number, got "${process.env.COMPANY_ID}".`);
  process.exit(1);
}

const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });
const coFilter = (alias) => (COMPANY == null ? pg`` : pg`AND ${pg(alias)}.company_id = ${COMPANY}`);

function summarise(rows, label) {
  const byCo = new Map();
  for (const r of rows) {
    const k = `${r.company_id}`;
    const cur = byCo.get(k) ?? { lots: 0, opened: 0, open: 0, blended: 0, batchLost: 0 };
    cur.lots += 1;
    cur.opened += Number(r.qty_received ?? 0);
    cur.open += Number(r.qty_remaining ?? 0);
    if (r.blended) cur.blended += 1;
    if (r.batch_lost) cur.batchLost += 1;
    byCo.set(k, cur);
  }
  notice(`${label}: ${rows.length} lot(s)`);
  for (const [co, s] of byCo) {
    notice(`  company ${co}: ${s.lots} lot(s), ${s.opened} unit(s) opened, ${s.open} still open` +
      (label.startsWith("A") ? `, ${s.blended} blended 2+ costs or batches, ${s.batchLost} with a batch the consumed lots did not have` : ""));
  }
}

async function namedReversals() {
  const rows = await pg`
    WITH minted AS (
      SELECT l.id AS lot_id, l.company_id, l.qty_received, l.qty_remaining, l.batch_no, l.item_code,
             COALESCE(l.variant_key, '') AS variant_key, w.code AS warehouse,
             m.source_doc_type, m.source_doc_no, m.reverses_movement_id
        FROM scm.inventory_lots l
        JOIN scm.inventory_movements m ON m.id = l.movement_id
        LEFT JOIN scm.warehouses w ON w.id = l.warehouse_id
       WHERE m.reverses_movement_id IS NOT NULL AND m.movement_type IN ('IN', 'ADJUSTMENT') ${coFilter("l")}
    ),
    drew AS (
      SELECT c.movement_id,
             COUNT(DISTINCT c.unit_cost_sen) AS costs,
             COUNT(DISTINCT COALESCE(src.batch_no, '')) AS batches,
             ARRAY_AGG(DISTINCT COALESCE(src.batch_no, '')) AS batch_list
        FROM scm.inventory_lot_consumptions c
        JOIN scm.inventory_lots src ON src.id = c.lot_id
       WHERE c.movement_id IN (SELECT reverses_movement_id FROM minted)
       GROUP BY c.movement_id
    )
    SELECT mi.*, (COALESCE(d.costs, 0) > 1 OR COALESCE(d.batches, 0) > 1) AS blended,
           (d.movement_id IS NOT NULL AND NOT (COALESCE(mi.batch_no, '') = ANY (d.batch_list))) AS batch_lost
      FROM minted mi
      LEFT JOIN drew d ON d.movement_id = mi.reverses_movement_id
     ORDER BY mi.company_id, mi.source_doc_type, mi.source_doc_no`;
  notice("=== A. Lots opened by a named reversal (reverses_movement_id) ===");
  summarise(rows, "A. named reversals");
  for (const r of rows.filter((x) => x.blended || x.batch_lost).slice(0, SAMPLE)) {
    console.log(`  company ${r.company_id} | ${r.source_doc_type} ${r.source_doc_no ?? ""} | ${r.warehouse ?? "?"} | ${r.item_code} "${r.variant_key}" | batch ${r.batch_no ?? "(none)"} | opened ${r.qty_received}, open ${r.qty_remaining}${r.blended ? " | BLENDED" : ""}${r.batch_lost ? " | BATCH LOST" : ""}`);
  }
}

async function unnamedReversals() {
  const rows = await pg`
    SELECT l.company_id, l.qty_received, l.qty_remaining, l.batch_no, l.item_code, COALESCE(l.variant_key, '') AS variant_key,
           w.code AS warehouse, m.source_doc_type, m.source_doc_no,
           CASE
             WHEN m.notes LIKE 'Reversal of stock take %' THEN 'stock take reverse'
             WHEN m.notes LIKE 'Reversal of %' THEN 'purchase return / transfer cancel'
             WHEN m.notes LIKE 'Consignment Note %' THEN 'consignment note cancel / cut'
             WHEN m.notes LIKE 'PC Return %' THEN 'PC return cancel / cut'
             WHEN m.notes LIKE 'Delivery order % cancelled%' THEN 'DO cancel fallback'
           END AS path
      FROM scm.inventory_lots l
      JOIN scm.inventory_movements m ON m.id = l.movement_id
      LEFT JOIN scm.warehouses w ON w.id = l.warehouse_id
     WHERE m.reverses_movement_id IS NULL
       AND (m.movement_type = 'IN' OR (m.movement_type = 'ADJUSTMENT' AND m.qty > 0))
       AND (m.notes LIKE 'Reversal of %'
            OR m.notes IN ('Consignment Note cancelled — stock returned', 'Consignment Note resync: line qty reduced / deleted.',
                           'PC Return cancelled — stock back IN', 'PC Return resync: line qty reduced / deleted.')
            OR m.notes LIKE 'Delivery order % cancelled — reversing shipment%')
       ${coFilter("l")}
     ORDER BY l.company_id, path, m.source_doc_no`;
  notice("=== B. Lots opened by an unnamed reversal (by the notes each cancel path writes) ===");
  summarise(rows, "B. unnamed reversals");
  const byPath = new Map();
  for (const r of rows) byPath.set(`${r.company_id} | ${r.path}`, (byPath.get(`${r.company_id} | ${r.path}`) ?? 0) + 1);
  for (const [k, n] of byPath) notice(`  company ${k}: ${n} lot(s)`);
  for (const r of rows.filter((x) => Number(x.qty_remaining) > 0).slice(0, SAMPLE)) {
    console.log(`  company ${r.company_id} | ${r.path} | ${r.source_doc_type} ${r.source_doc_no ?? ""} | ${r.warehouse ?? "?"} | ${r.item_code} "${r.variant_key}" | batch ${r.batch_no ?? "(none)"} | opened ${r.qty_received}, open ${r.qty_remaining}`);
  }
}

try {
  await namedReversals();
  await unnamedReversals();
  notice("Read-only census complete. Nothing was written.");
} finally {
  await pg.end({ timeout: 5 });
}
