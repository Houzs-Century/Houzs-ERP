#!/usr/bin/env node
// ----------------------------------------------------------------------------
// CENSUS: STOCK-CANCEL DAMAGE — STRICTLY READ-ONLY.
//
// Three stock-movement defects could leave the ledger wrong before they were
// fixed (fix/stock-cancel-guards):
//   1. Editing or deleting a line on a REPAIR purchase return moved only the
//      source-warehouse leg; the repair warehouse never moved.
//   2. Cancelling a delivery return, stock transfer, REPAIR purchase return or
//      consignment receive reversed its IN even when the goods had already
//      moved on, driving the bucket negative (phantom stock).
//   3. A stock transfer stamped one batch on every unit it moved when the
//      source held exactly one batch, even units consumed from unbatched lots.
//
// This lists, per company, what each one left behind:
//   A. negative stock buckets now (warehouse, item, variant), the signed sum
//      per batch inside each, and the last movements that touched it;
//   B. REPAIR returns whose lines were edited/deleted after creation (the
//      'PR line ...' delta movements) and whose two legs no longer match;
//   C. stock-transfer IN movements whose batch differs from the batches of the
//      lots its OUT consumed.
//
// SAFETY CONTRACT (same as check-soak-gate.mjs):
//   * SELECT only. No DDL, no INSERT/UPDATE/DELETE, no transaction. Nothing
//     here can write, so there is no MODE / APPLY / CONFIRM.
//   * Quantities, codes and document numbers only. No cost and no money is
//     printed (this repository's Actions logs are public).
//   * Exit 0 for every real answer, including "nothing found". Non-zero only
//     when the database is unreachable or a query errors.
//
// Run: Actions -> "Run a backend script on production", script
// census-stock-cancel-damage.mjs, mode plan. Optional env: COMPANY_ID=<n> to
// narrow to one company; SAMPLE=<n> rows per section (default 50).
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

const SIGNED = pg`CASE m.movement_type WHEN 'IN' THEN m.qty WHEN 'OUT' THEN -m.qty WHEN 'ADJUSTMENT' THEN m.qty WHEN 'TRANSFER' THEN m.qty ELSE 0 END`;

async function negativeBuckets() {
  notice("=== A. Negative stock buckets now ===");
  const rows = await pg`
    SELECT m.company_id, w.code AS warehouse, m.warehouse_id, m.item_code, COALESCE(m.variant_key, '') AS variant_key,
           SUM(${SIGNED})::int AS qty
      FROM scm.inventory_movements m
      LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
     WHERE true ${coFilter("m")}
     GROUP BY m.company_id, w.code, m.warehouse_id, m.item_code, COALESCE(m.variant_key, '')
    HAVING SUM(${SIGNED}) < 0
     ORDER BY m.company_id, SUM(${SIGNED}) ASC`;
  const byCo = new Map();
  for (const r of rows) byCo.set(r.company_id, (byCo.get(r.company_id) ?? 0) + 1);
  notice(`negative buckets: ${rows.length}${[...byCo].map(([co, n]) => ` | company ${co}: ${n}`).join("")}`);
  for (const r of rows.slice(0, SAMPLE)) {
    const batches = await pg`
      SELECT COALESCE(m.batch_no, '(none)') AS batch_no, SUM(${SIGNED})::int AS qty
        FROM scm.inventory_movements m
       WHERE m.warehouse_id = ${r.warehouse_id} AND m.item_code = ${r.item_code} AND COALESCE(m.variant_key, '') = ${r.variant_key}
       GROUP BY COALESCE(m.batch_no, '(none)')
      HAVING SUM(${SIGNED}) <> 0`;
    const last = await pg`
      SELECT m.created_at, m.movement_type, m.qty, m.source_doc_type, m.source_doc_no
        FROM scm.inventory_movements m
       WHERE m.warehouse_id = ${r.warehouse_id} AND m.item_code = ${r.item_code} AND COALESCE(m.variant_key, '') = ${r.variant_key}
       ORDER BY m.created_at DESC
       LIMIT 5`;
    console.log(`  company ${r.company_id} | ${r.warehouse ?? r.warehouse_id} | ${r.item_code} | variant "${r.variant_key}" | qty ${r.qty}`);
    console.log(`      by batch: ${batches.map((b) => `${b.batch_no}=${b.qty}`).join(", ") || "(none)"}`);
    for (const l of last) {
      console.log(`      ${new Date(l.created_at).toISOString().slice(0, 16)} ${l.movement_type} ${l.qty} ${l.source_doc_type} ${l.source_doc_no ?? ""}`);
    }
  }
  if (rows.length > SAMPLE) notice(`(showing ${SAMPLE} of ${rows.length}; raise SAMPLE to see more)`);
}

async function repairReturnEdits() {
  notice("=== B. REPAIR purchase returns with line edits/deletes after creation ===");
  const rows = await pg`
    WITH edited AS (
      SELECT DISTINCT m.source_doc_id AS pr_id
        FROM scm.inventory_movements m
       WHERE m.source_doc_type = 'PURCHASE_RETURN' AND m.notes LIKE 'PR line %'
    )
    SELECT pr.company_id, pr.return_number, pr.status, rw.code AS repair_warehouse,
           COALESCE(SUM(CASE WHEN m.warehouse_id <> pr.repair_warehouse_id THEN -(${SIGNED}) ELSE 0 END), 0)::int AS out_of_source,
           COALESCE(SUM(CASE WHEN m.warehouse_id = pr.repair_warehouse_id THEN ${SIGNED} ELSE 0 END), 0)::int AS into_repair
      FROM scm.purchase_returns pr
      JOIN edited e ON e.pr_id = pr.id
      LEFT JOIN scm.warehouses rw ON rw.id = pr.repair_warehouse_id
      LEFT JOIN scm.inventory_movements m ON m.source_doc_type = 'PURCHASE_RETURN' AND m.source_doc_id = pr.id
     WHERE pr.kind = 'REPAIR' ${coFilter("pr")}
     GROUP BY pr.company_id, pr.return_number, pr.status, rw.code
     ORDER BY pr.company_id, pr.return_number`;
  const off = rows.filter((r) => r.out_of_source !== r.into_repair);
  notice(`REPAIR returns with line edits: ${rows.length}; legs out of step: ${off.length}`);
  for (const r of rows.slice(0, SAMPLE)) {
    console.log(`  company ${r.company_id} | ${r.return_number} | ${r.status} | out of source ${r.out_of_source} | into ${r.repair_warehouse ?? "repair"} ${r.into_repair}${r.out_of_source !== r.into_repair ? "  <-- OUT OF STEP" : ""}`);
  }
}

async function transferBatchDrift() {
  notice("=== C. Stock-transfer lots whose batch differs from the lots they consumed ===");
  const rows = await pg`
    WITH ins AS (
      SELECT m.id, m.company_id, m.source_doc_id, m.source_doc_no, m.item_code, COALESCE(m.variant_key, '') AS variant_key,
             m.batch_no, m.qty
        FROM scm.inventory_movements m
        JOIN scm.stock_transfers st ON st.id = m.source_doc_id
       WHERE m.source_doc_type = 'STOCK_TRANSFER' AND m.movement_type = 'IN' AND m.reverses_movement_id IS NULL ${coFilter("m")}
    ),
    consumed AS (
      SELECT o.source_doc_id, o.item_code, COALESCE(o.variant_key, '') AS variant_key,
             ARRAY_AGG(DISTINCT COALESCE(l.batch_no, '(none)') ORDER BY COALESCE(l.batch_no, '(none)')) AS batches,
             SUM(c.qty_consumed)::int AS qty_consumed
        FROM scm.inventory_movements o
        JOIN scm.inventory_lot_consumptions c ON c.movement_id = o.id
        JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE o.source_doc_type = 'STOCK_TRANSFER' AND o.movement_type = 'OUT'
       GROUP BY o.source_doc_id, o.item_code, COALESCE(o.variant_key, '')
    )
    SELECT i.company_id, i.source_doc_no, i.item_code, i.variant_key, COALESCE(i.batch_no, '(none)') AS in_batch,
           i.qty, c.batches, c.qty_consumed
      FROM ins i
      JOIN consumed c ON c.source_doc_id = i.source_doc_id AND c.item_code = i.item_code AND c.variant_key = i.variant_key
     WHERE NOT (c.batches = ARRAY[COALESCE(i.batch_no, '(none)')])
     ORDER BY i.company_id, i.source_doc_no`;
  notice(`transfer IN lines with a batch the consumed lots did not carry: ${rows.length}`);
  for (const r of rows.slice(0, SAMPLE)) {
    console.log(`  company ${r.company_id} | ${r.source_doc_no} | ${r.item_code} | variant "${r.variant_key}" | IN batch ${r.in_batch} x${r.qty} | consumed batches ${r.batches.join(", ")} x${r.qty_consumed}`);
  }
}

try {
  notice(`=== STOCK-CANCEL DAMAGE CENSUS — READ-ONLY${COMPANY == null ? "" : ` — company ${COMPANY}`} ===`);
  await negativeBuckets();
  await repairReturnEdits();
  await transferBatchDrift();
  notice("=== done (nothing was written) ===");
} finally {
  await pg.end({ timeout: 5 });
}
