// Read-only census: Procurement Overview's dead / buffer stock BEFORE vs AFTER
// fix/dead-stock-allocator-netting, per company.
//
// BEFORE: main's demand (every open line's remaining qty per item|variant).
// AFTER: lib/open-demand.ts as the page runs it. Company 1's hard-bound lines
// ask only what their own live PO does not cover (never less than what the
// allocator already gave them), and nothing beyond that on a blank variant.
// Company 2 must come out identical. Both sides go through the SAME
// fillStockAgainstDemand (ruling B2, unchanged).
//
// Units and rows only, no money. Strictly SELECTs through lib/pgrest-shim.mjs;
// no writes. Exits 0 on every real answer; only an unreachable database or a
// failed read exits non-zero.
//
// RUN: Actions -> "Run a backend script on production" ->
//   script=census-dead-stock-allocator.mjs, mode=plan
// Optional COMPANY_IDS=1,2 (default: both live companies).
import './lib/public-log-guard.mjs';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { paginateAll } from '../src/scm/lib/paginate-all.ts';
import { loadOpenDemand } from '../src/scm/lib/open-demand.ts';
import { fillStockAgainstDemand, locationKindOf, lacksVariant } from '../src/scm/lib/procurement-period.ts';
import { procurementCategory } from '../src/scm/lib/procurement-overview.ts';
import { computeVariantKey } from '../src/scm/shared/variant-key.ts';
import { doCountsAsDelivered } from '../src/scm/shared/do-shipped-states.ts';
import { SO_TERMINAL_STATES_PGREST } from '../src/scm/shared/so-terminal-states.ts';

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try { return readFileSync('.dev.vars', 'utf8').match(/DATABASE_URL="([^"]+)"/)?.[1]; } catch { return undefined; }
}
const url = resolveUrl();
if (!url) { console.error('DATABASE_URL not set (env var or .dev.vars). Aborting.'); process.exit(1); }
const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const companies = (process.env.COMPANY_IDS ?? '1,2').split(',').map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x > 0);

const sql = postgres(url, { ssl: 'require', prepare: false, max: 1 });
const shim = pgrestShim(sql, 'scm');
/* Two reads the app makes with a NESTED embed, which lib/pgrest-shim.mjs does
   not implement: served here by the equivalent SQL (inner joins for !inner, a
   json_agg for the plain to-many embed). Every other read goes to the shim. */
const TERMINAL = SO_TERMINAL_STATES_PGREST.slice(1, -1).split(',');
const overrides = {
  mfg_sales_order_items: (cid) => sql`
    SELECT i.id, i.item_code, i.item_group, i.variants, i.qty, i.line_delivery_date::text AS line_delivery_date,
           i.stock_status, i.stock_qty_ready,
           json_build_object('customer_delivery_date', s.customer_delivery_date::text) AS so,
           COALESCE((SELECT json_agg(json_build_object('qty', d.qty, 'do', CASE WHEN o.id IS NULL THEN NULL ELSE json_build_object('status', o.status) END))
                     FROM scm.delivery_order_items d LEFT JOIN scm.delivery_orders o ON o.id = d.delivery_order_id
                     WHERE d.so_item_id = i.id), '[]'::json) AS dos
    FROM scm.mfg_sales_order_items i JOIN scm.mfg_sales_orders s ON s.doc_no = i.doc_no
    WHERE i.company_id = ${cid} AND i.cancelled = false AND s.status <> ALL(${TERMINAL})
    ORDER BY i.id`,
  purchase_order_item_allocations: (cid) => sql`
    SELECT a.qty, a.so_item_id, a.purchase_order_item_id,
           json_build_object('qty', p.qty, 'received_qty', p.received_qty, 'po', json_build_object('status', o.status)) AS poi
    FROM scm.purchase_order_item_allocations a
    JOIN scm.purchase_order_items p ON p.id = a.purchase_order_item_id
    JOIN scm.purchase_orders o ON o.id = p.purchase_order_id
    WHERE a.company_id = ${cid}
    ORDER BY a.id`,
};
const cache = new Map();
const sb = {
  from(table) {
    const calls = [];
    const rec = new Proxy({}, {
      get(_t, name) {
        if (name === 'then') {
          return (onF, onR) => {
            const sel = calls.find((c) => c[0] === 'select')?.[1][0] ?? '';
            const run = async () => {
              if (overrides[table] && /\w+\([^()]*\(/.test(sel)) {
                const cid = calls.find((c) => c[0] === 'eq' && c[1][0] === 'company_id')?.[1][1];
                const key = `${table}|${cid}`;
                if (!cache.has(key)) cache.set(key, overrides[table](cid).then((r) => [...r]));
                const all = await cache.get(key);
                const rg = calls.find((c) => c[0] === 'range')?.[1];
                return { data: rg ? all.slice(rg[0], rg[1] + 1) : all, error: null };
              }
              let q = shim.from(table);
              for (const [n, a] of calls) q = q[n](...a);
              return q;
            };
            return run().then(onF, onR);
          };
        }
        return (...args) => { calls.push([name, args]); return rec; };
      },
    });
    return rec;
  },
  get __gaps() { return shim.__gaps; },
};
const must = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data ?? []; };
const num = (v) => Number(v ?? 0) || 0;
const day = (v) => (v == null ? null : String(v).slice(0, 10));

/* main's loadOpenDemand, kept here only to measure the difference. */
async function mainDemand(scope, keep) {
  const lines = must(await paginateAll((f, t) => scope(sb.from('mfg_sales_order_items')
    .select('id, item_code, item_group, variants, qty, line_delivery_date, so:mfg_sales_orders!inner(customer_delivery_date), dos:delivery_order_items(qty, do:delivery_orders(status))')
    .eq('cancelled', false).not('so.status', 'in', SO_TERMINAL_STATES_PGREST)).order('id').range(f, t)), 'open order lines');
  const demand = new Map();
  for (const r of lines) {
    const so = Array.isArray(r.so) ? r.so[0] : r.so;
    if (!keep(String(r.item_code)) || !so) continue;
    let shipped = 0;
    for (const l of r.dos ?? []) { const d = Array.isArray(l.do) ? l.do[0] : l.do; if (d && doCountsAsDelivered(d.status == null ? null : String(d.status))) shipped += num(l.qty); }
    const left = Math.max(0, num(r.qty) - shipped);
    if (left <= 0) continue;
    const k = `${r.item_code}|${computeVariantKey(r.item_group ?? null, r.variants ?? null)}`;
    const g = demand.get(k) ?? { scheduled: 0, unscheduled: 0 };
    if (day(r.line_delivery_date) ?? day(so.customer_delivery_date)) g.scheduled += left; else g.unscheduled += left;
    demand.set(k, g);
  }
  return demand;
}
const tally = (fill, pick = () => true) => {
  const t = { deadRows: 0, deadUnits: 0, bufferUnits: 0 };
  for (const [r, f] of fill) { if (!pick(r)) continue; if (f.dead > 0) { t.deadRows += 1; t.deadUnits += f.dead; } t.bufferUnits += f.buffer; }
  return t;
};

try {
  for (const cid of companies) {
    const scope = (q) => q.eq('company_id', cid);
    const whs = must(await scope(sb.from('warehouses').select('id, code, type')), 'warehouses');
    const kindOf = new Map(whs.map((w) => [String(w.id), locationKindOf(w.type)]));
    const stock = must(await paginateAll((f, t) => scope(sb.from('v_inventory_value')
      .select('warehouse_id, item_code, variant_key, qty_on_hand').gt('qty_on_hand', 0))
      .order('warehouse_id').order('item_code').order('variant_key').range(f, t)), 'stock on hand');
    const codes = [...new Set(stock.map((r) => String(r.item_code)))];
    const cats = new Map();
    for (let i = 0; i < codes.length; i += 200) {
      for (const p of must(await scope(sb.from('mfg_products').select('code, category').in('code', codes.slice(i, i + 200))), 'products')) cats.set(String(p.code), p.category);
    }
    const rows = stock.map((r) => ({
      itemCode: String(r.item_code), variantKey: String(r.variant_key ?? ''), qty: num(r.qty_on_hand),
      kind: kindOf.get(String(r.warehouse_id)) ?? 'others', category: procurementCategory(cats.get(String(r.item_code)) ?? null, null),
    }));
    const held = new Set(codes);
    const before = fillStockAgainstDemand(rows, await mainDemand(scope, (c) => held.has(c)), () => null);
    const od = await loadOpenDemand(sb, cid, scope, (c) => held.has(c));
    if (!od.ok) throw new Error(`${od.what}: ${od.error.message}`);
    const after = fillStockAgainstDemand(rows, od.demand, () => null);
    const b = tally(before); const a = tally(after);
    notice(`company ${cid}: ${rows.length} stock rows, ${rows.reduce((s, r) => s + r.qty, 0)} units on hand`);
    notice(`company ${cid} BEFORE: dead ${b.deadRows} rows / ${b.deadUnits} units; buffer ${b.bufferUnits} units`);
    notice(`company ${cid} AFTER : dead ${a.deadRows} rows / ${a.deadUnits} units; buffer ${a.bufferUnits} units`);
    for (const [label, pick] of [
      ['warehouse / others', (r) => r.kind === 'warehouse' || r.kind === 'others'],
      ['display / showroom', (r) => r.kind === 'display'],
      ['service', (r) => r.kind === 'service'],
      ['blank variant, hard-bound category', (r) => lacksVariant(r.category, r.itemCode, r.variantKey)],
    ]) {
      const bb = tally(before, pick); const aa = tally(after, pick);
      notice(`company ${cid}   ${label}: dead ${bb.deadUnits} -> ${aa.deadUnits} units (${bb.deadRows} -> ${aa.deadRows} rows)`);
    }
    let up = 0; let down = 0; let rowsDiffer = 0;
    for (const r of rows) {
      const d = (after.get(r)?.dead ?? 0) - (before.get(r)?.dead ?? 0);
      if (d > 0) up += d; else down -= d;
      if (JSON.stringify(after.get(r)) !== JSON.stringify(before.get(r))) rowsDiffer += 1;
    }
    notice(`company ${cid}   units that turn dead: ${up}; units no longer dead: ${down}; rows whose split differs: ${rowsDiffer}`);
  }
  if (sb.__gaps?.length) { console.error(`shim gap: ${sb.__gaps.join('; ')}`); process.exitCode = 1; }
} finally {
  await sql.end({ timeout: 5 });
}
