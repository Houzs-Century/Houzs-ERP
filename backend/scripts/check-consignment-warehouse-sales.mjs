// Read-only: where do 2990's consignment goods sit, and do the DOs of the same
// item codes ship from that warehouse? Plus one owner case: 2990-SO-2612-005's
// REGAL-(K) line, the PC Receive 2990-PCR-2612-004 lot, DO-2612-021, PO-2612-022
// and PCO-2612-001.
// SELECTs only. Customer names, phones, emails and addresses are stripped.
// Exits 0 for every real answer; only an unreachable database exits non-zero.
// RE-RUN: safe any time, it writes nothing.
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
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });
const PRIVATE = /name|phone|email|address|contact|ic_no|remark|note/i;
const clean = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k, v]) => !PRIVATE.test(k) && v !== null && v !== "")));

async function safe(label, fn) {
  try {
    await fn();
  } catch (e) {
    notice(`${label}: could not read (${e.message})`);
  }
}

try {
  await pg`SET TRANSACTION READ ONLY`.catch(() => {});
  const [co] = await pg`SELECT id, code FROM public.companies WHERE code = '2990'`;
  if (!co) {
    notice("company 2990 not found");
  } else {
    const cid = co.id;
    const whName = new Map();
    await safe("warehouses", async () => {
      const whs = await pg`SELECT id::text AS id, code, name FROM scm.warehouses WHERE company_id = ${cid} OR company_id IS NULL ORDER BY code`;
      for (const w of whs) whName.set(w.id, `${w.code} / ${w.name}`);
    });
    const wh = (id) => (id ? `${whName.get(id) ?? "?"} [${id.slice(0, 8)}]` : "-");

    const pcrLots = await pg`
      SELECT item_code, COALESCE(variant_key,'') AS vk, warehouse_id::text AS wh, batch_no, source_doc_no,
             qty_received::int AS rec, qty_remaining::int AS rem
        FROM scm.inventory_lots
       WHERE company_id = ${cid} AND source_doc_type = 'PC_RECEIVE'`;
    const lotWhs = [...new Set(pcrLots.map((l) => l.wh))];
    notice(`PC Receive lots ${pcrLots.length} sit in ${lotWhs.length} warehouse(s): ${lotWhs.map(wh).join("; ")}`);
    const doWhs = await pg`
      SELECT warehouse_id::text AS wh, COUNT(*)::int AS n, SUM(qty)::int AS q
        FROM scm.inventory_movements
       WHERE company_id = ${cid} AND movement_type = 'OUT' AND source_doc_type = 'DO'
         AND item_code IN (SELECT DISTINCT item_code FROM scm.inventory_lots WHERE company_id = ${cid} AND source_doc_type = 'PC_RECEIVE')
       GROUP BY 1 ORDER BY 3 DESC`;
    for (const r of doWhs) notice(`DO stock-outs of PC Receive item codes from ${wh(r.wh)}: ${r.n} rows, ${r.q} units`);

    const byItem = new Map();
    for (const l of pcrLots) {
      const a = byItem.get(l.item_code) ?? { rec: 0, rem: 0, whs: new Set(), pcrs: new Set() };
      a.rec += l.rec; a.rem += l.rem; a.whs.add(l.wh); a.pcrs.add(l.source_doc_no);
      byItem.set(l.item_code, a);
    }
    const top = [...byItem.entries()].sort((a, b) => b[1].rec - a[1].rec).slice(0, 5);
    for (const [code, a] of top) {
      notice(`TOP ${code}: received on PC Receive ${a.rec}, still on the consignment lot ${a.rem}; lots in ${[...a.whs].map(wh).join(", ")}; PCRs ${[...a.pcrs].join(", ")}`);
      const outs = await pg`
        SELECT warehouse_id::text AS wh, source_doc_no AS no, qty::int AS q, COALESCE(batch_no,'-') AS b
          FROM scm.inventory_movements
         WHERE company_id = ${cid} AND movement_type = 'OUT' AND source_doc_type = 'DO' AND item_code = ${code}
         ORDER BY created_at`;
      const perWh = new Map();
      for (const o of outs) {
        const p = perWh.get(o.wh) ?? { q: 0, dos: [] };
        p.q += o.q; p.dos.push(`${o.no}(${o.q}${o.b !== "-" ? ` b=${o.b}` : ""})`);
        perWh.set(o.wh, p);
      }
      if (perWh.size === 0) notice(`TOP ${code}: no DO has shipped this item code`);
      for (const [w, p] of perWh) notice(`TOP ${code}: DO shipped ${p.q} from ${wh(w)}: ${p.dos.join(", ")}`);
    }

    notice("=== CASE 2990-SO-2612-005 REGAL-(K) ===");
    await safe("SO lines", async () => {
      const lines = await pg`SELECT to_jsonb(i.*) AS j FROM scm.mfg_sales_order_items i WHERE i.company_id = ${cid} AND i.doc_no = '2990-SO-2612-005'`;
      for (const { j } of lines) {
        const keep = ["id", "item_code", "item_group", "qty", "warehouse_id", "stock_status", "stock_qty_ready", "allocated_batch_no", "line_status", "variants", "variant_key"];
        notice(`SO line ${clean(Object.fromEntries(keep.filter((k) => k in j).map((k) => [k, j[k]])))}`);
      }
    });
    await safe("REGAL lots", async () => {
      const lots = await pg`
        SELECT id::text AS id, warehouse_id::text AS wh, COALESCE(variant_key,'') AS vk, batch_no, source_doc_type, source_doc_no,
               qty_received::int AS rec, qty_remaining::int AS rem, received_at::text AS at
          FROM scm.inventory_lots WHERE company_id = ${cid} AND item_code = 'REGAL-(K)' ORDER BY received_at`;
      for (const l of lots) notice(`REGAL-(K) lot ${l.id.slice(0, 8)} ${wh(l.wh)} batch=${l.batch_no ?? "-"} src=${l.source_doc_type}/${l.source_doc_no ?? "-"} rec ${l.rec} rem ${l.rem} at ${l.at} vk=${l.vk}`);
      const bal = await pg`SELECT warehouse_id::text AS wh, COALESCE(variant_key,'') AS vk, qty::int AS q FROM scm.inventory_balances WHERE company_id = ${cid} AND item_code = 'REGAL-(K)'`;
      for (const b of bal) notice(`REGAL-(K) balance ${wh(b.wh)} qty ${b.q} vk=${b.vk}`);
    });
    await safe("DO-2612-021", async () => {
      const heads = await pg`SELECT to_jsonb(d.*) AS j FROM scm.delivery_orders d WHERE d.company_id = ${cid} AND d.so_doc_no = '2990-SO-2612-005'`;
      for (const { j } of heads) {
        notice(`DO of the SO ${clean({ id: j.id, do_number: j.do_number ?? j.doc_no, status: j.status, warehouse_id: j.warehouse_id, do_date: j.do_date })}`);
        const items = await pg`SELECT to_jsonb(i.*) AS j FROM scm.delivery_order_items i WHERE i.delivery_order_id = ${j.id}`;
        for (const { j: it } of items) notice(`  DO line ${clean({ item_code: it.item_code, qty: it.qty, batch_no: it.batch_no, so_item_id: it.so_item_id, warehouse_id: it.warehouse_id, variant_key: it.variant_key })}`);
        const mv = await pg`SELECT movement_type, item_code, qty::int AS q, batch_no, warehouse_id::text AS wh FROM scm.inventory_movements WHERE company_id = ${cid} AND source_doc_id = ${j.id}`;
        notice(`  movements of this DO: ${mv.length ? mv.map((m) => `${m.movement_type} ${m.item_code} ${m.q} b=${m.batch_no ?? "-"} ${wh(m.wh)}`).join("; ") : "none"}`);
      }
    });
    for (const [label, table, numCol, numVal, itemTable, fk] of [
      ["PO-2612-022", "purchase_orders", "po_number", "2990-PO-2612-022", "purchase_order_items", "purchase_order_id"],
      ["PCO-2612-001", "purchase_consignment_orders", "pc_number", "2990-PCO-2612-001", "purchase_consignment_order_items", "purchase_consignment_order_id"],
      ["PCR-2612-004", "purchase_consignment_receives", "receive_number", "2990-PCR-2612-004", "purchase_consignment_receive_items", "pc_receive_id"],
    ]) {
      await safe(label, async () => {
        const hs = await pg`SELECT to_jsonb(h.*) AS j FROM ${pg(`scm.${table}`)} h WHERE h.company_id = ${cid} AND ${pg(numCol)} = ${numVal}`;
        for (const { j } of hs) {
          notice(`${label} ${clean({ id: j.id, status: j.status, so_doc_no: j.so_doc_no, warehouse_id: j.warehouse_id, expected_date: j.expected_date ?? j.eta, created_at: j.created_at, received_at: j.received_at })}`);
          const items = await pg`SELECT to_jsonb(i.*) AS j FROM ${pg(`scm.${itemTable}`)} i WHERE ${pg(fk)} = ${j.id}`;
          for (const { j: it } of items) {
            notice(`  ${label} line ${clean({ id: it.id, item_code: it.item_code, qty: it.qty ?? it.qty_received, received_qty: it.received_qty, so_item_id: it.so_item_id, variants: it.variants, variant_key: it.variant_key })}`);
            if (table === "purchase_orders") {
              const al = await pg`SELECT so_item_id::text AS so, qty::int AS q FROM scm.purchase_order_item_allocations WHERE purchase_order_item_id = ${it.id}`.catch(() => []);
              if (al.length) notice(`    allocations: ${al.map((a) => `${a.so}:${a.q}`).join(", ")}`);
            }
          }
        }
      });
    }
  }
} catch (e) {
  console.error(`read failed: ${e.message}`);
  await pg.end();
  process.exit(1);
}
await pg.end();
