// Read-only census: Procurement Overview's dead / buffer stock BEFORE vs AFTER
// the allocator-agreeing netting (fix/dead-stock-allocator-netting).
//
// BEFORE (the rule being replaced): stock of an item + variant in EVERY
// location, netted against ALL open demand for that item + variant, filled
// warehouse -> others -> service -> display.
// AFTER (lib/open-demand.ts + fillStockAgainstDemand, the code the page runs):
// a unit is needed only by an open line that holds it (stored READY / PARTIAL)
// or could take it under the allocator's rules - same resolved SELLING
// warehouse, same item, the company's variant rule (company-1 hard-bound
// lines: non-blank canonical; their own live PO still to arrive is not need).
//
// Units and rows only, no money. Strictly SELECTs through lib/pgrest-shim.mjs;
// no writes, no transaction. Exits 0 on every real answer; only an unreachable
// database or a failed read exits non-zero.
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
import { SO_TERMINAL_STATES, SO_TERMINAL_STATES_PGREST } from '../src/scm/shared/so-terminal-states.ts';

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try { return readFileSync('.dev.vars', 'utf8').match(/DATABASE_URL="([^"]+)"/)?.[1]; } catch { return undefined; }
}
const url = resolveUrl();
if (!url) { console.error('DATABASE_URL not set (env var or .dev.vars). Aborting.'); process.exit(1); }
const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const companies = (process.env.COMPANY_IDS ?? '1,2').split(',').map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x > 0);

const sql = postgres(url, { ssl: 'require', prepare: false, max: 1 });
const sb = pgrestShim(sql, 'scm');
const must = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data ?? []; };
const num = (v) => Number(v ?? 0) || 0;
const FILL_ORDER = { warehouse: 0, others: 1, service: 2, display: 3 };

/* The replaced rule, kept here only to measure the difference. */
async function legacyDemand(scope, keep) {
  const lines = must(await paginateAll((f, t) => scope(sb.from('mfg_sales_order_items')
    .select('id, item_code, item_group, variants, qty, line_delivery_date, so:mfg_sales_orders!inner(status, customer_delivery_date)')
    .eq('cancelled', false).not('so.status', 'in', SO_TERMINAL_STATES_PGREST)).order('id').range(f, t)), 'open order lines');
  const done = new Set(SO_TERMINAL_STATES);
  const open = lines.filter((r) => keep(String(r.item_code)) && r.so && !done.has(String(r.so.status)));
  const ids = new Set(open.map((r) => String(r.id)));
  const dois = must(await paginateAll((f, t) => scope(sb.from('delivery_order_items')
    .select('so_item_id, qty, do:delivery_orders!inner(status)').not('so_item_id', 'is', null)).order('id').range(f, t)), 'shipped lines');
  const shipped = new Map();
  for (const l of dois) if (ids.has(String(l.so_item_id)) && l.do && doCountsAsDelivered(l.do.status)) shipped.set(String(l.so_item_id), (shipped.get(String(l.so_item_id)) ?? 0) + num(l.qty));
  const demand = new Map();
  for (const r of open) {
    const left = Math.max(0, num(r.qty) - (shipped.get(String(r.id)) ?? 0));
    if (left <= 0) continue;
    const k = `${r.item_code}|${computeVariantKey(r.item_group ?? null, r.variants ?? null)}`;
    const g = demand.get(k) ?? { scheduled: 0, unscheduled: 0 };
    if (r.line_delivery_date ?? r.so.customer_delivery_date) g.scheduled += left; else g.unscheduled += left;
    demand.set(k, g);
  }
  return demand;
}
function legacyFill(rows, demand) {
  const out = new Map(); const items = new Map();
  for (const r of rows) { const k = `${r.itemCode}|${r.variantKey}`; items.set(k, [...(items.get(k) ?? []), r]); }
  for (const [k, rs] of items) {
    const dm = demand.get(k) ?? { scheduled: 0, unscheduled: 0 };
    let dated = dm.scheduled; let undated = dm.unscheduled;
    for (const r of [...rs].sort((x, y) => FILL_ORDER[x.kind] - FILL_ORDER[y.kind])) {
      const needed = Math.min(dated, r.qty); dated -= needed;
      const buffer = Math.min(undated, r.qty - needed); undated -= buffer;
      out.set(r, { needed, buffer, dead: Math.max(0, r.qty - needed - buffer) });
    }
  }
  return out;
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
      warehouseId: String(r.warehouse_id), itemCode: String(r.item_code), variantKey: String(r.variant_key ?? ''), qty: num(r.qty_on_hand),
      kind: kindOf.get(String(r.warehouse_id)) ?? 'others', category: procurementCategory(cats.get(String(r.item_code)) ?? null, null),
    }));
    const held = new Set(codes);
    const before = legacyFill(rows, await legacyDemand(scope, (c) => held.has(c)));
    const od = await loadOpenDemand(sb, cid, scope, (c) => held.has(c));
    if (!od.ok) throw new Error(`${od.what}: ${od.error.message}`);
    const after = fillStockAgainstDemand(rows, od.demand, () => null);
    const b = tally(before); const a = tally(after);
    const onHand = rows.reduce((s, r) => s + r.qty, 0);
    notice(`company ${cid}: ${rows.length} stock rows, ${onHand} units on hand; ${od.demand.length} demand claims (${od.demand.filter((d) => d.tier === 'held').length} held, ${od.demand.filter((d) => d.tier === 'open').length} open)`);
    notice(`company ${cid} BEFORE: dead ${b.deadRows} rows / ${b.deadUnits} units; buffer ${b.bufferUnits} units`);
    notice(`company ${cid} AFTER : dead ${a.deadRows} rows / ${a.deadUnits} units; buffer ${a.bufferUnits} units`);
    for (const [label, pick] of [
      ['selling warehouses', (r) => r.kind === 'warehouse' || r.kind === 'others'],
      ['display / showroom', (r) => r.kind === 'display'],
      ['service', (r) => r.kind === 'service'],
      ['No variant (blank, hard-bound category)', (r) => lacksVariant(r.category, r.itemCode, r.variantKey)],
    ]) {
      const bb = tally(before, pick); const aa = tally(after, pick);
      notice(`company ${cid}   ${label}: dead ${bb.deadUnits} -> ${aa.deadUnits} units (${bb.deadRows} -> ${aa.deadRows} rows)`);
    }
    let newlyDead = 0; let noLongerDead = 0;
    for (const r of rows) { const d = (after.get(r)?.dead ?? 0) - (before.get(r)?.dead ?? 0); if (d > 0) newlyDead += d; else noLongerDead -= d; }
    notice(`company ${cid}   units that turn dead: ${newlyDead}; units no longer dead: ${noLongerDead}`);
  }
  if (sb.__gaps?.length) { console.error(`shim gap: ${sb.__gaps.join('; ')}`); process.exitCode = 1; }
} finally {
  await sql.end({ timeout: 5 });
}
