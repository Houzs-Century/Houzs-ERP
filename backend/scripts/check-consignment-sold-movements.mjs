// Read-only census: does every company's delivery order stock-out of supplier
// consignment goods leave a trace the Sold detection can follow? Per company:
// consignment lots received vs still remaining, DO OUT movements whose batch
// names a PC Order / PC Receive, lot-consumption rows for those DOs, and DO OUT
// movements of consignment item codes with no batch at all.
// SELECTs only. Prints counts and document numbers, never money or customer names.
// Exits 0 for every real answer; only an unreachable database exits non-zero.
// RE-RUN: safe any time, it writes nothing.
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
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const companies = await pg`SELECT id, code FROM public.companies ORDER BY id`;
  for (const co of companies) {
    const [lots] = await pg`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(qty_received),0)::int AS rec, COALESCE(SUM(qty_remaining),0)::int AS rem
        FROM scm.inventory_lots
       WHERE company_id = ${co.id}
         AND (source_doc_type IN ('PC_RECEIVE','PC_RETURN','PURCHASE_CONSIGNMENT_NOTE')
              OR source_doc_no ILIKE '%PCR-%' OR batch_no ILIKE '%PCO-%' OR batch_no ILIKE '%PCR-%')`;
    notice(`${co.code}: consignment lots ${lots.n}; received ${lots.rec}; remaining ${lots.rem}`);
    const consBy = await pg`
      SELECT c.source_doc_type AS t, COUNT(*)::int AS n, SUM(c.qty_consumed)::int AS q
        FROM scm.inventory_lot_consumptions c
        JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE c.company_id = ${co.id}
         AND (l.source_doc_type IN ('PC_RECEIVE','PC_RETURN','PURCHASE_CONSIGNMENT_NOTE')
              OR l.source_doc_no ILIKE '%PCR-%' OR l.batch_no ILIKE '%PCO-%' OR l.batch_no ILIKE '%PCR-%')
       GROUP BY 1 ORDER BY 1`;
    for (const r of consBy) notice(`${co.code}: consumption of consignment lots by ${r.t}: rows ${r.n}, qty ${r.q}`);
    const outBy = await pg`
      SELECT source_doc_type AS t, COUNT(*)::int AS n, SUM(qty)::int AS q
        FROM scm.inventory_movements
       WHERE company_id = ${co.id} AND movement_type = 'OUT'
         AND (batch_no ILIKE '%PCO-%' OR batch_no ILIKE '%PCR-%')
       GROUP BY 1 ORDER BY 1`;
    for (const r of outBy) notice(`${co.code}: OUT movements with a consignment batch by ${r.t}: rows ${r.n}, qty ${r.q}`);
    const [doTotal] = await pg`
      SELECT COUNT(*)::int AS n,
             COUNT(*) FILTER (WHERE batch_no IS NULL OR btrim(batch_no) = '')::int AS unbatched
        FROM scm.inventory_movements
       WHERE company_id = ${co.id} AND movement_type = 'OUT' AND source_doc_type = 'DO'`;
    notice(`${co.code}: DO OUT movements ${doTotal.n}; with no batch ${doTotal.unbatched}`);
    const [doCons] = await pg`
      SELECT COUNT(DISTINCT source_doc_id)::int AS dos, COUNT(*)::int AS n
        FROM scm.inventory_lot_consumptions WHERE company_id = ${co.id} AND source_doc_type = 'DO'`;
    notice(`${co.code}: DO lot-consumption rows ${doCons.n} over ${doCons.dos} DOs`);
    const codes = await pg`
      SELECT DISTINCT i.item_code FROM scm.purchase_consignment_receive_items i
        JOIN scm.purchase_consignment_receives r ON r.id = i.pc_receive_id
       WHERE r.company_id = ${co.id} AND r.status::text <> 'CANCELLED'`;
    if (codes.length === 0) continue;
    const list = codes.map((c) => c.item_code);
    const [first] = await pg`SELECT MIN(received_at)::text AS d FROM scm.purchase_consignment_receives WHERE company_id = ${co.id}`;
    const doOuts = await pg`
      SELECT m.source_doc_no, m.item_code, m.batch_no, m.qty::int AS qty, m.created_at::text AS at, m.warehouse_id::text AS wh
        FROM scm.inventory_movements m
       WHERE m.company_id = ${co.id} AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
         AND m.item_code = ANY(${list}) AND m.created_at >= ${first.d}::timestamptz
       ORDER BY m.created_at`;
    notice(`${co.code}: consignment item codes ${list.length}; DO OUT movements of those codes since the first PC Receive (${first.d}) ${doOuts.length}`);
    const recent = doOuts.filter((m) => m.at >= "2026-10-01");
    notice(`${co.code}: of those, since 2026-10-01: ${recent.length}`);
    for (const m of recent.slice(0, 60)) notice(`${co.code}: ${m.source_doc_no} ${m.item_code} batch=${m.batch_no ?? "-"} wh=${m.wh} qty ${m.qty} at ${m.at}`);
    const drawnLots = await pg`
      SELECT l.item_code, l.batch_no, l.source_doc_type, l.source_doc_no, l.warehouse_id::text AS wh, l.qty_received::int AS rec, l.qty_remaining::int AS rem
        FROM scm.inventory_lots l
       WHERE l.company_id = ${co.id} AND l.qty_remaining < l.qty_received
         AND (l.source_doc_type IN ('PC_RECEIVE','PC_RETURN','PURCHASE_CONSIGNMENT_NOTE')
              OR l.source_doc_no ILIKE '%PCR-%' OR l.batch_no ILIKE '%PCO-%' OR l.batch_no ILIKE '%PCR-%')
       ORDER BY l.item_code`;
    for (const l of drawnLots) {
      const outs = await pg`
        SELECT source_doc_type AS t, source_doc_no AS no, qty::int AS qty, batch_no
          FROM scm.inventory_movements
         WHERE company_id = ${co.id} AND movement_type = 'OUT' AND item_code = ${l.item_code} AND warehouse_id::text = ${l.wh}
           AND created_at >= (SELECT MIN(received_at) FROM scm.inventory_lots WHERE company_id = ${co.id} AND item_code = ${l.item_code} AND warehouse_id::text = ${l.wh} AND batch_no IS NOT DISTINCT FROM ${l.batch_no})
         ORDER BY created_at LIMIT 8`;
      notice(`${co.code}: drawn lot ${l.item_code} batch=${l.batch_no ?? "-"} src=${l.source_doc_type}/${l.source_doc_no ?? "-"} wh=${l.wh.slice(0, 8)} rec ${l.rec} rem ${l.rem}; OUTs there: ${outs.map((o) => `${o.t}:${o.no}:${o.qty}:${o.batch_no ?? "-"}`).join(", ") || "none"}`);
    }
    const pcrLots = await pg`
      SELECT l.id::text AS id, l.item_code, COALESCE(l.variant_key,'') AS vk, l.batch_no, l.source_doc_type, l.source_doc_no, l.warehouse_id::text AS wh, l.received_at::text AS at, l.qty_received::int AS rec, l.qty_remaining::int AS rem
        FROM scm.inventory_lots l
       WHERE l.company_id = ${co.id}
         AND (l.source_doc_type IN ('PC_RECEIVE','PURCHASE_CONSIGNMENT_NOTE') OR l.source_doc_no ILIKE '%PCR-%' OR l.batch_no ILIKE '%PCO-%' OR l.batch_no ILIKE '%PCR-%'
              OR l.source_doc_id IN (SELECT DISTINCT m.source_doc_id FROM scm.inventory_movements m JOIN scm.inventory_lots p ON p.company_id = m.company_id AND p.item_code = m.item_code AND p.warehouse_id = m.warehouse_id
                                      WHERE m.company_id = ${co.id} AND m.source_doc_type = 'STOCK_TRANSFER' AND m.movement_type = 'OUT' AND p.source_doc_type = 'PC_RECEIVE'))`;
    const whs = [...new Set(pcrLots.map((l) => l.wh))];
    notice(`${co.code}: consignment-related lots ${pcrLots.length} in ${whs.length} warehouses: ${whs.map((w) => w.slice(0, 8)).join(", ")}`);
    const doInWh = await pg`
      SELECT m.source_doc_no, m.item_code, COALESCE(m.variant_key,'') AS vk, m.batch_no, m.warehouse_id::text AS wh, m.qty::int AS qty, m.created_at::text AS at
        FROM scm.inventory_movements m
       WHERE m.company_id = ${co.id} AND m.movement_type = 'OUT' AND m.source_doc_type = 'DO'
         AND m.warehouse_id::text = ANY(${whs}) AND m.item_code = ANY(${list})
       ORDER BY m.created_at`;
    notice(`${co.code}: DO OUT movements of consignment codes in a warehouse that holds consignment lots: ${doInWh.length}`);
    for (const m of doInWh) {
      const cand = pcrLots.filter((l) => l.wh === m.wh && l.item_code === m.item_code && l.at <= m.at);
      notice(`${co.code}: ${m.source_doc_no} ${m.item_code} batch=${m.batch_no ?? "-"} wh=${m.wh.slice(0, 8)} qty ${m.qty} at ${m.at.slice(0, 10)}; consignment lots there before it: ${cand.map((l) => `${l.source_doc_no}/${l.batch_no ?? "-"}`).join(" ") || "none"}`);
    }
    for (const l of pcrLots.filter((x) => x.source_doc_type === "STOCK_TRANSFER")) notice(`${co.code}: transfer lot ${l.source_doc_no} ${l.item_code} batch=${l.batch_no ?? "-"} wh=${l.wh.slice(0, 8)} rec ${l.rec} rem ${l.rem}`);
    const rcvRows = await pg`
      SELECT r.receive_number, r.pc_order_no, r.status::text AS status,
             (SELECT COUNT(*) FROM scm.inventory_lots l WHERE l.company_id = ${co.id} AND l.source_doc_id = r.id)::int AS lots,
             (SELECT COALESCE(SUM(l.qty_received - l.qty_remaining),0) FROM scm.inventory_lots l WHERE l.company_id = ${co.id} AND l.source_doc_id = r.id)::int AS drawn
        FROM scm.purchase_consignment_receives r WHERE r.company_id = ${co.id} ORDER BY r.receive_number LIMIT 40`;
    for (const r of rcvRows) notice(`${co.code}: ${r.receive_number} (${r.pc_order_no ?? "-"}) ${r.status} lots ${r.lots} drawn ${r.drawn}`);
  }
} catch (e) {
  console.error(`query failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await pg.end();
}
