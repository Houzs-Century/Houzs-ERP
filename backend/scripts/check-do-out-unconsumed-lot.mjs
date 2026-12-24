// Read-only: DO stock-outs that took no lot, and the lot each one left open.
// HC-DO-2611-122 (JAGER-(Q)) shipped the HC-PO-2610-142 unit; its OUT was keyed
// with the line's specials, found no lot of that exact variant, and consumed
// nothing, so the GRN-2610-127 lot still reads 1 on hand and MRP offered it for
// a transfer. For every non-cancelled, non-drop-ship DO OUT with units no lot
// consumption covers (units the DO gave back do not count), this prints the DO line's shipped_from PO(s) and whether
// an open lot of that PO, same item, same warehouse, is still on hand
// (PHANTOM = the unit left but its lot did not move).
//
//   Actions -> "Run a backend script on production": check-do-out-unconsumed-lot.mjs,
//   mode plan, env COMPANY_ID=1 (optional; all companies when absent)
//
// ALARM=1 (the nightly run, .github/workflows/check-do-out-unconsumed-lot.yml)
// exits 1 on a finding: any PHANTOM row, or any uncovered OUT created in the
// last RECENT_DAYS days (default 2), so a new gap mails the same morning while
// the old, already-reviewed oversells stay quiet.
//
// SELECTs only. Without ALARM it exits 0 for every real answer.
import "./lib/public-log-guard.mjs";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { pgSslMode } from "./lib/pg-ssl-mode.mjs";
import { doOutReturnedSql } from "./lib/do-out-returned-sql.mjs";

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
  console.error("Needs DATABASE_URL.");
  process.exit(1);
}
const CO = process.env.COMPANY_ID ? Number(process.env.COMPANY_ID) : null;
const ALARM = process.env.ALARM === "1";
const RECENT_DAYS = Number(process.env.RECENT_DAYS || 2);
const recentSince = Date.now() - RECENT_DAYS * 86400000;
const pg = postgres(url, { ssl: pgSslMode(url), prepare: false, max: 1 });

try {
  const outs = await pg`
    WITH c AS (
      SELECT movement_id, SUM(qty_consumed)::int AS consumed
        FROM scm.inventory_lot_consumptions GROUP BY movement_id
    )
    SELECT m.id, m.company_id, m.warehouse_id, w.code AS wh, m.item_code, m.variant_key,
           m.qty::int AS qty, COALESCE(c.consumed, 0) AS consumed, COALESCE(r.returned_qty, 0) AS returned, m.created_at,
           d.id AS do_id, m.source_doc_no AS do_no, d.status::text AS status
      FROM scm.inventory_movements m
      JOIN scm.delivery_orders d ON d.id::text = m.source_doc_id::text
      LEFT JOIN c ON c.movement_id = m.id
      LEFT JOIN (${pg.unsafe(doOutReturnedSql())}) r ON r.movement_id = m.id
      LEFT JOIN scm.warehouses w ON w.id = m.warehouse_id
     WHERE m.source_doc_type = 'DO' AND m.movement_type = 'OUT'
       AND d.status <> 'CANCELLED' AND COALESCE(d.is_dropship, false) = false
       AND m.qty > COALESCE(c.consumed, 0) + COALESCE(r.returned_qty, 0)
       AND (${CO}::int IS NULL OR m.company_id = ${CO}::int)
     ORDER BY m.created_at, m.id`;

  const lines = outs.length === 0 ? [] : await pg`
    SELECT delivery_order_id, item_code, shipped_from
      FROM scm.delivery_order_items
     WHERE delivery_order_id IN ${pg([...new Set(outs.map((o) => o.do_id))])}`;
  const posOf = (doId, code) => {
    const out = [];
    for (const l of lines) {
      if (l.delivery_order_id !== doId || l.item_code !== code) continue;
      for (const p of l.shipped_from?.pos ?? []) if (p?.po) out.push({ po: String(p.po), qty: Number(p.qty ?? 0) });
    }
    return out;
  };

  const lots = outs.length === 0 ? [] : await pg`
    SELECT id, company_id, warehouse_id, item_code, variant_key, batch_no, qty_remaining::int AS left, source_doc_no
      FROM scm.inventory_lots
     WHERE qty_remaining > 0 AND batch_no IS NOT NULL
       AND item_code IN ${pg([...new Set(outs.map((o) => o.item_code))])}`;

  let phantomRows = 0;
  let phantomUnits = 0;
  let noLotRows = 0;
  let unstampedRows = 0;
  let recentRows = 0;
  const used = new Map();
  console.log(`== DO OUTs with units no lot covers: ${outs.length}`);
  for (const o of outs) {
    const missing = o.qty - o.consumed - o.returned;
    if (new Date(o.created_at).getTime() >= recentSince) recentRows += 1;
    const pos = posOf(o.do_id, o.item_code);
    let verdict;
    if (pos.length === 0) {
      unstampedRows += 1;
      verdict = "NO STAMP (shipped_from has no PO)";
    } else {
      const open = lots.filter((l) => l.company_id === o.company_id && l.warehouse_id === o.warehouse_id
        && l.item_code === o.item_code && pos.some((p) => p.po === l.batch_no)
        && l.left - (used.get(l.id) ?? 0) > 0);
      let need = missing;
      const took = [];
      for (const l of open) {
        if (need <= 0) break;
        const t = Math.min(need, l.left - (used.get(l.id) ?? 0));
        used.set(l.id, (used.get(l.id) ?? 0) + t);
        need -= t;
        took.push(`${l.batch_no} ${l.source_doc_no ?? ""} lot=${String(l.id).slice(0, 8)} vk=${l.variant_key ?? ""}${l.variant_key === o.variant_key ? "" : " (VARIANT DIFFERS)"}`);
      }
      if (took.length > 0) {
        phantomRows += 1;
        phantomUnits += missing - need;
        verdict = `PHANTOM ${missing - need}/${missing}: ${took.join("; ")}`;
      } else {
        noLotRows += 1;
        verdict = `stamped ${pos.map((p) => p.po).join(",")} but no open lot of it here`;
      }
    }
    console.log(`${o.do_no} | ${o.status} | co=${o.company_id} | ${o.wh ?? o.warehouse_id} | ${o.item_code} | out vk=${o.variant_key ?? ""} | qty=${o.qty} consumed=${o.consumed} returned=${o.returned} | ${verdict}`);
  }
  console.log("== SUMMARY");
  console.log(`OUT movements with uncovered units: ${outs.length}`);
  console.log(`PHANTOM (an open lot of the stamped PO is still on hand): ${phantomRows} movement(s), ${phantomUnits} unit(s)`);
  console.log(`stamped PO but no open lot left: ${noLotRows}`);
  console.log(`no shipped_from PO stamp: ${unstampedRows}`);
  console.log(`uncovered OUTs created in the last ${RECENT_DAYS} day(s): ${recentRows}`);
  if (ALARM && (phantomRows > 0 || recentRows > 0)) {
    console.log(`::error::DO stock-out gap: ${phantomRows} phantom lot(s), ${recentRows} new uncovered OUT(s). Repair: backend/scripts/repair-do-out-phantom-lot.mjs (plan first).`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await pg.end({ timeout: 5 });
}
