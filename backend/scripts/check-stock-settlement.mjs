// check-stock-settlement.mjs — is all stock settled, judged by allocation? Both
// companies, read-only, one run.
//
// Owner 2026-12-05: "全部库存都settle了吗？根据分配". Today's repairs settled named
// buckets only (rekey of taken hard-bound units, AutoCount phantom lots, AutoCount
// negative openings). This counts, company-wide, what is still not settled:
//
//   A. LEDGER. Buckets (company, warehouse, item, variant key) where the movement
//      ledger (SUM of signed movements, = scm.inventory_balances) differs from the
//      open lots, with a cause class per bucket:
//        FULLSPEC_FROM_BLANK      full-spec bucket negative while the blank bucket
//                                 of the same item + warehouse holds lots
//                                 (rekey-blank-stock.mjs territory)
//        BLANK_SIDE_OF_FULLSPEC   the blank bucket of such a pair, lots above ledger
//        AC_SHORT_OUTFLOW         an AutoCount cutover outflow drew less than it took,
//                                 ledger >= 0 (repair-ac-outflow-phantom-lots.mjs)
//        AC_NEGATIVE_OPENING      the same with the ledger below zero
//                                 (repair-ac-negative-opening-lots.mjs)
//        NEGATIVE_LEDGER          ledger below zero, none of the above (shipped into
//                                 negative stock)
//        SHORT_OUTFLOW            a non-AutoCount outflow drew less than it took
//        LOTS_BELOW_LEDGER        ledger above the lots (an inflow opened no lot, or
//                                 a lot was drawn without a movement)
//        OTHER
//   B. ALLOCATION. Stored stock_status / stock_qty_ready of live SO lines against
//      the stock, on the allocator's own definitions (so-stock-allocation.ts):
//      live order lens, remaining = qty - delivered + returned, line warehouse
//      resolved like the allocator, variant key by computeVariantKey (canonical for
//      the variant-tracked company), claim order by stockClaimKey.
//        B1 over-claim: READY/PARTIAL units in a warehouse + item beyond what the
//           ledgers show there, all variants summed so a negative full-spec bucket
//           nets against its blank bucket (vs movement, vs lots, vs both = the
//           smaller of the two)
//        B2 READY/PARTIAL lines in a non-selling warehouse (never promised)
//        B3 pooled lines PENDING/PARTIAL while their bucket holds free units
//        B4 pooled queue inversions: a pending line ahead in the claim order of a
//           READY line in the same bucket (contacted orders keep their units, so
//           those are not counted)
//   C. HARD BINDING (company 1). Per PO batch + item: units live bound lines hold
//      (same arithmetic as scm.fn_hard_bound_held_qty, cross-checked against it)
//      against the batch's open lots anywhere, and which other documents drew the
//      batch's lots.
//
// Public repository: document numbers, item codes, warehouse codes, variant keys
// and quantities only. No money, no customer names.
//
// Run: Actions -> "Run a backend script on production", script
// check-stock-settlement.mjs, mode plan. Optional env: LIMIT=40 (rows listed per
// list; counts are always complete).
//
// RE-RUN: read-only and idempotent; numbers move as stock moves.
// SELECTs only, in one READ ONLY transaction. Exits 0 for every real answer; only
// a missing DATABASE_URL, an unreachable database or a query error exits non-zero.
import './lib/public-log-guard.mjs';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

import { computeVariantKey, canonicalVariantKey } from '../src/scm/shared/variant-key.ts';
import { isServiceLine } from '../src/scm/shared/service-sku.ts';
import { stockClaimKey, DELIVERY_DATE_JUMP_DAYS } from '../src/scm/shared/effective-delivery.ts';
import { SO_TERMINAL_STATES } from '../src/scm/shared/so-terminal-states.ts';
import { DO_NOT_DELIVERED_STATES } from '../src/scm/shared/do-shipped-states.ts';
import { isHardBoundLine } from '../src/scm/lib/so-stock-allocation.ts';
import { HARD_BOUND_COMPANY_ID, variantTrackedCompany } from '../src/scm/lib/binding-mode.ts';
import { isNonSellingWarehouseType } from '../src/scm/lib/non-selling-warehouse.ts';
import { resolveLineWarehouseId } from '../src/scm/lib/so-warehouse.ts';
import { customerContacted } from '../src/scm/lib/contacted-orders.ts';
import { isDocumentHeld } from '../src/scm/lib/document-hold.ts';
import { todayMyt } from '../src/scm/lib/my-time.ts';
import { classifyBucket, LEDGER_CLASSES } from './lib/stock-settlement-classify.mjs';

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try { return readFileSync('.dev.vars', 'utf8').match(/DATABASE_URL="([^"]+)"/)?.[1]; } catch { return undefined; }
}
const url = resolveUrl();
if (!url) { console.error('DATABASE_URL not set (env var or .dev.vars). Aborting.'); process.exit(1); }
const LIMIT = Math.min(500, Math.max(1, Number.parseInt(process.env.LIMIT || '40', 10) || 40));

const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const n = (v) => Number(v ?? 0);
const pad = (s, w) => String(s ?? '').padEnd(w);
const rp = (s, w) => String(s ?? '').padStart(w);
const vkShort = (vk) => (vk === '' ? '(blank)' : vk.length > 48 ? `${vk.slice(0, 45)}...` : vk);
const SIGNED = `CASE m.movement_type::text WHEN 'IN' THEN m.qty WHEN 'OUT' THEN -abs(m.qty) WHEN 'ADJUSTMENT' THEN m.qty WHEN 'TRANSFER' THEN m.qty ELSE 0 END`;
const IS_AC = `(m.source_doc_no LIKE 'AC-BAL%' OR m.source_doc_type::text = 'AC_CUTOVER')`;

const pg = postgres(url, { ssl: 'require', prepare: false, max: 1 });

async function sectionA(sql, whCode) {
  console.log(`\n${'='.repeat(78)}\nA. LEDGER HEALTH: movement ledger vs open lots, per bucket\n${'='.repeat(78)}`);
  const buckets = await sql.unsafe(`
    WITH mv AS (
      SELECT m.company_id, m.warehouse_id, m.item_code, COALESCE(m.variant_key, '') AS vk, SUM(${SIGNED}) AS bal
        FROM scm.inventory_movements m GROUP BY 1, 2, 3, 4),
    lot AS (
      SELECT company_id, warehouse_id, item_code, COALESCE(variant_key, '') AS vk, SUM(qty_remaining) AS lq
        FROM scm.inventory_lots WHERE qty_remaining <> 0 GROUP BY 1, 2, 3, 4)
    SELECT COALESCE(mv.company_id, lot.company_id)::int AS co, COALESCE(mv.warehouse_id, lot.warehouse_id)::text AS wh,
           COALESCE(mv.item_code, lot.item_code) AS item, COALESCE(mv.vk, lot.vk) AS vk,
           COALESCE(mv.bal, 0)::int AS mv, COALESCE(lot.lq, 0)::int AS lots
      FROM mv FULL JOIN lot
        ON mv.company_id = lot.company_id AND mv.warehouse_id = lot.warehouse_id
       AND mv.item_code = lot.item_code AND mv.vk = lot.vk`);
  const shorts = await sql.unsafe(`
    WITH c AS (SELECT movement_id, SUM(qty_consumed) AS took FROM scm.inventory_lot_consumptions GROUP BY 1)
    SELECT m.company_id::int AS co, m.warehouse_id::text AS wh, m.item_code AS item, COALESCE(m.variant_key, '') AS vk,
           ${IS_AC} AS ac, SUM(-(${SIGNED}) - COALESCE(c.took, 0))::int AS short
      FROM scm.inventory_movements m LEFT JOIN c ON c.movement_id = m.id
     WHERE (${SIGNED}) < 0 AND COALESCE(c.took, 0) < -(${SIGNED})
     GROUP BY 1, 2, 3, 4, 5`);
  const key = (r) => `${r.co}|${r.wh}|${r.item}|${r.vk}`;
  const acShort = new Map(); const otherShort = new Map();
  for (const s of shorts) (s.ac ? acShort : otherShort).set(key(s), n(s.short));
  const blankLots = new Map(); const negFull = new Set();
  for (const b of buckets) {
    const wi = `${b.co}|${b.wh}|${b.item}`;
    if (b.vk === '') blankLots.set(wi, b.lots);
    else if (b.mv < 0) negFull.add(wi);
  }
  const div = [];
  for (const b of buckets) {
    if (b.mv === b.lots) continue;
    const wi = `${b.co}|${b.wh}|${b.item}`;
    const cls = classifyBucket({
      vk: b.vk, mv: b.mv, lots: b.lots,
      blankLots: blankLots.get(wi) ?? 0, hasNegativeFullSibling: negFull.has(wi),
      acShort: acShort.get(key(b)) ?? 0, otherShort: otherShort.get(key(b)) ?? 0,
    });
    div.push({ ...b, cls, units: Math.abs(b.lots - b.mv) });
  }
  for (const co of [1, 2]) {
    const all = buckets.filter((b) => b.co === co);
    const d = div.filter((b) => b.co === co);
    const neg = all.filter((b) => b.mv < 0);
    notice(`A company ${co}: ${d.length} / ${all.length} bucket(s) where movement ledger != open lots, ${d.reduce((s, b) => s + b.units, 0)} unit(s) of difference; negative ledger ${neg.length} bucket(s), ${neg.reduce((s, b) => s - b.mv, 0)} unit(s) below zero; lots above max(ledger,0) ${d.filter((b) => b.lots > Math.max(b.mv, 0)).length} bucket(s), ${d.reduce((s, b) => s + Math.max(0, b.lots - Math.max(b.mv, 0)), 0)} unit(s)`);
    console.log(`   ${pad('class', 26)} ${rp('buckets', 8)} ${rp('units', 7)} ${rp('ledger<0', 9)} ${rp('lots>led', 9)}`);
    for (const c of LEDGER_CLASSES) {
      const r = d.filter((b) => b.cls === c);
      if (!r.length) continue;
      console.log(`   ${pad(c, 26)} ${rp(r.length, 8)} ${rp(r.reduce((s, b) => s + b.units, 0), 7)} ${rp(r.reduce((s, b) => s + Math.max(0, -b.mv), 0), 9)} ${rp(r.reduce((s, b) => s + Math.max(0, b.lots - Math.max(b.mv, 0)), 0), 9)}`);
    }
  }
  console.log(`\n   top buckets by units (both companies)`);
  console.log(`   ${pad('co', 3)}${pad('warehouse', 18)}${pad('item', 30)}${pad('variant', 50)}${rp('ledger', 7)}${rp('lots', 6)}  class`);
  for (const b of [...div].sort((x, y) => y.units - x.units || x.item.localeCompare(y.item)).slice(0, LIMIT)) {
    console.log(`   ${pad(b.co, 3)}${pad(whCode(b.wh), 18)}${pad(b.item, 30)}${pad(vkShort(b.vk), 50)}${rp(b.mv, 7)}${rp(b.lots, 6)}  ${b.cls}`);
  }
  if (div.length > LIMIT) console.log(`   ... ${div.length - LIMIT} more (raise LIMIT)`);
  return { buckets };
}

async function sectionB(sql, wh, buckets) {
  console.log(`\n${'='.repeat(78)}\nB. ALLOCATION HEALTH: stored READY / PENDING against the stock\n${'='.repeat(78)}`);
  const term = SO_TERMINAL_STATES.map((s) => `'${s}'`).join(',');
  const notDel = DO_NOT_DELIVERED_STATES.map((s) => `'${s}'`).join(',');
  const orders = await sql.unsafe(`
    SELECT doc_no, company_id::int AS co, status::text AS status, on_hold, processing_date::text AS processing_date,
           customer_delivery_date::text AS customer_delivery_date, amended_delivery_date::text AS amended_delivery_date,
           sales_exemption_expiry::text AS sales_exemption_expiry, sales_location, customer_state,
           delivery_message_status::text AS delivery_message_status
      FROM scm.mfg_sales_orders WHERE status::text NOT IN (${term})`);
  const orderByDoc = new Map(orders.map((o) => [o.doc_no, o]));
  const lines = await sql.unsafe(`
    WITH live AS (SELECT doc_no FROM scm.mfg_sales_orders WHERE status::text NOT IN (${term})),
    li AS (SELECT s.id, s.doc_no, s.item_code, s.item_group::text AS item_group, s.variants, s.qty, s.warehouse_id::text AS warehouse_id,
                  s.stock_status::text AS stock_status, s.stock_qty_ready
             FROM scm.mfg_sales_order_items s JOIN live USING (doc_no) WHERE COALESCE(s.cancelled, false) = false),
    dl AS (SELECT di.so_item_id, SUM(di.qty) AS q FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
            WHERE di.so_item_id IN (SELECT id FROM li) AND UPPER(COALESCE(d.status::text, '')) NOT IN (${notDel}) GROUP BY 1),
    rt AS (SELECT di.so_item_id, SUM(ri.qty_returned) AS q
             FROM scm.delivery_return_items ri JOIN scm.delivery_returns r ON r.id = ri.delivery_return_id
             JOIN scm.delivery_order_items di ON di.id = ri.do_item_id JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
            WHERE di.so_item_id IN (SELECT id FROM li) AND UPPER(COALESCE(r.status::text, '')) <> 'CANCELLED'
              AND UPPER(COALESCE(d.status::text, '')) NOT IN (${notDel}) GROUP BY 1)
    SELECT li.*, COALESCE(dl.q, 0)::numeric AS delivered, COALESCE(rt.q, 0)::numeric AS returned
      FROM li LEFT JOIN dl ON dl.so_item_id = li.id LEFT JOIN rt ON rt.so_item_id = li.id`);
  const cats = await sql`SELECT code, upper(COALESCE(category::text, '')) AS cat FROM scm.mfg_products`;
  const serviceCodes = new Set(cats.filter((c) => c.cat === 'SERVICE').map((c) => c.code));
  const sofaCodes = new Set(cats.filter((c) => c.cat === 'SOFA').map((c) => c.code));
  const states = await sql`SELECT state, warehouse_id::text AS warehouse_id, company_id::int AS company_id FROM scm.state_warehouse_mappings`;
  const masters = new Map();
  const mastersOf = (co) => {
    if (!masters.has(co)) masters.set(co, { warehouses: [...wh.values()].filter((w) => w.co === co), stateMappings: states.filter((s) => s.company_id === co) });
    return masters.get(co);
  };
  const nonSelling = new Set([...wh.values()].filter((w) => isNonSellingWarehouseType(w.type)).map((w) => w.id));
  const jumpUntil = todayMyt(DELIVERY_DATE_JUMP_DAYS);

  const recs = [];
  for (const l of lines) {
    const o = orderByDoc.get(l.doc_no);
    if (!o) continue;
    if (isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code, category: serviceCodes.has(l.item_code) ? 'SERVICE' : null })) continue;
    const remaining = n(l.qty) - n(l.delivered) + n(l.returned);
    if (remaining <= 0) continue;
    const vk = computeVariantKey(l.item_group ?? null, l.variants ?? null);
    const whId = resolveLineWarehouseId(l.warehouse_id, o, mastersOf(o.co));
    const status = l.stock_status;
    const ready = status === 'READY' ? Math.min(remaining, n(l.stock_qty_ready) || remaining)
      : status === 'PARTIAL' ? Math.min(remaining, n(l.stock_qty_ready)) : 0;
    const sofa = sofaCodes.has(l.item_code) || (l.item_group ?? '').toUpperCase().includes('SOFA');
    const bound = isHardBoundLine(l.item_group, l.item_code);
    recs.push({
      id: l.id, doc: l.doc_no, co: o.co, item: l.item_code, vk, whId, status, ready, need: remaining, sofa, bound,
      c1bound: o.co === HARD_BOUND_COMPANY_ID && bound,
      gated: !o.processing_date || isDocumentHeld(o),
      sells: whId === null || !nonSelling.has(whId),
      contacted: customerContacted(o.co, o.delivery_message_status ?? null),
      rank: stockClaimKey(o, jumpUntil, false) || '9999-12-31',
      bucketVk: variantTrackedCompany(o.co) ? canonicalVariantKey(vk) : vk,
    });
  }

  // On hand per warehouse + item (all variants) and per allocator bucket.
  const wiMv = new Map(); const wiLot = new Map(); const poolMv = new Map();
  for (const b of buckets) {
    const wi = `${b.wh}|${b.item}`;
    wiMv.set(wi, (wiMv.get(wi) ?? 0) + b.mv);
    wiLot.set(wi, (wiLot.get(wi) ?? 0) + b.lots);
    const bvk = variantTrackedCompany(b.co) ? canonicalVariantKey(b.vk) : b.vk;
    const pk = `${b.wh}::${b.item}::${bvk}`;
    poolMv.set(pk, (poolMv.get(pk) ?? 0) + b.mv);
  }

  for (const co of [1, 2]) {
    const R = recs.filter((r) => r.co === co);
    const claimed = R.filter((r) => r.ready > 0);
    console.log(`\n   company ${co}: ${R.length} live goods line(s) still owing goods; READY ${R.filter((r) => r.status === 'READY').length}, PARTIAL ${R.filter((r) => r.status === 'PARTIAL').length}, PENDING ${R.filter((r) => r.status === 'PENDING').length}; ${claimed.reduce((s, r) => s + r.ready, 0)} unit(s) claimed ready`);

    // B1 over-claim per warehouse + item.
    const byWi = new Map();
    for (const r of claimed) {
      const k = `${r.whId ?? 'NOWH'}|${r.item}`;
      const g = byWi.get(k) ?? { wh: r.whId, item: r.item, ready: 0, lines: [] };
      g.ready += r.ready; g.lines.push(r); byWi.set(k, g);
    }
    const over = [];
    for (const [k, g] of byWi) {
      const mv = Math.max(0, wiMv.get(k) ?? 0); const lt = Math.max(0, wiLot.get(k) ?? 0); const both = Math.min(mv, lt);
      if (g.ready > both) over.push({ ...g, mv, lt, both, overMv: Math.max(0, g.ready - mv), overLot: Math.max(0, g.ready - lt), overBoth: g.ready - both });
    }
    const sumOf = (f) => over.reduce((s, g) => s + f(g), 0);
    const overLines = over.flatMap((g) => g.lines);
    notice(`B1 company ${co}: ${over.length} / ${byWi.size} warehouse+item bucket(s) with READY/PARTIAL units beyond the stock both ledgers show; ${sumOf((g) => g.overBoth)} unit(s) over (vs movement ledger ${sumOf((g) => g.overMv)}, vs open lots ${sumOf((g) => g.overLot)}); ${overLines.length} / ${claimed.length} claiming line(s) on ${new Set(overLines.map((r) => r.doc)).size} order(s)`);
    for (const g of over.sort((a, b) => b.overBoth - a.overBoth).slice(0, LIMIT)) {
      const docs = g.lines.sort((a, b) => a.rank.localeCompare(b.rank) || a.doc.localeCompare(b.doc)).map((r) => `${r.doc}${r.c1bound ? '*' : ''}(${r.ready})`).join(' ');
      console.log(`     ${pad(wh.get(g.wh)?.code ?? 'NOWH', 16)} ${pad(g.item, 30)} ready ${rp(g.ready, 4)} ledger ${rp(g.mv, 4)} lots ${rp(g.lt, 4)} both ${rp(g.both, 4)} OVER ${rp(g.overBoth, 4)}  ${docs}`);
    }
    if (over.length > LIMIT) console.log(`     ... ${over.length - LIMIT} more`);
    console.log('     (* = company-1 hard-bound line; readiness from its own batch)');

    // B2 READY in a non-selling warehouse.
    const ns = claimed.filter((r) => !r.sells);
    notice(`B2 company ${co}: ${ns.length} READY/PARTIAL line(s) in a non-selling warehouse, ${ns.reduce((s, r) => s + r.ready, 0)} unit(s)${ns.length ? `: ${ns.slice(0, LIMIT).map((r) => r.doc).join(' ')}` : ''}`);

    // B3 / B4 on the pooled path.
    const pooled = R.filter((r) => !r.sofa && !r.c1bound && r.sells);
    const byBucket = new Map();
    for (const r of pooled) {
      const k = `${r.whId ?? 'NOWH'}::${r.item}::${r.bucketVk}`;
      (byBucket.get(k) ?? byBucket.set(k, []).get(k)).push(r);
    }
    const allByBucket = new Map();
    for (const r of R.filter((x) => !x.sofa)) {
      const k = `${r.whId ?? 'NOWH'}::${r.item}::${r.bucketVk}`;
      allByBucket.set(k, (allByBucket.get(k) ?? 0) + r.ready);
    }
    const waiting = []; const inverted = [];
    for (const [k, rs] of byBucket) {
      const onHand = poolMv.get(k) ?? 0;
      const free = onHand - (allByBucket.get(k) ?? 0);
      const pend = rs.filter((r) => !r.gated && r.ready < r.need);
      if (free > 0 && pend.length) waiting.push({ k, free, onHand, pend, short: Math.min(free, pend.reduce((s, r) => s + r.need - r.ready, 0)) });
      for (const p of pend) {
        const jumped = rs.filter((r) => r.ready > 0 && !r.contacted && !r.bound && (r.rank > p.rank || (r.rank === p.rank && r.doc > p.doc)));
        if (jumped.length) inverted.push({ k, p, jumped });
      }
    }
    notice(`B3 company ${co}: ${waiting.length} pooled bucket(s) hold free units (ledger minus stored READY) while ${waiting.reduce((s, w) => s + w.pend.length, 0)} line(s) wait; ${waiting.reduce((s, w) => s + w.short, 0)} unit(s) could be given now`);
    for (const w of waiting.sort((a, b) => b.short - a.short).slice(0, LIMIT)) {
      const [whId, item, vk] = w.k.split('::');
      console.log(`     ${pad(wh.get(whId)?.code ?? 'NOWH', 16)} ${pad(item, 30)} ${pad(vkShort(vk), 40)} on hand ${rp(w.onHand, 4)} free ${rp(w.free, 4)}  waiting ${w.pend.map((r) => `${r.doc}(${r.need - r.ready})`).join(' ')}`);
    }
    notice(`B4 company ${co}: ${inverted.length} pending pooled line(s) ahead in the claim order of a READY line in the same bucket (not contacted, not bound), ${new Set(inverted.map((x) => x.k)).size} bucket(s)`);
    for (const x of inverted.slice(0, LIMIT)) {
      const [whId, item] = x.k.split('::');
      console.log(`     ${pad(wh.get(whId)?.code ?? 'NOWH', 16)} ${pad(item, 30)} waiting ${x.p.doc} [${x.p.rank}] behind-in-queue READY ${x.jumped.map((r) => `${r.doc} [${r.rank}]`).join(' ')}`);
    }
  }
}

async function sectionC(sql, wh) {
  console.log(`\n${'='.repeat(78)}\nC. HARD-BINDING HEALTH (company 1): bound units vs the batch's open lots\n${'='.repeat(78)}`);
  const rows = await sql`
    WITH po_lines AS (
      SELECT po.po_number, poi.id, poi.item_code, poi.so_item_id, COALESCE(poi.received_qty, 0)::numeric AS received_qty
        FROM scm.purchase_orders po JOIN scm.purchase_order_items poi ON poi.purchase_order_id = po.id
       WHERE po.company_id = 1 AND COALESCE(poi.received_qty, 0) > 0),
    holders AS (
      SELECT pl.po_number, pl.item_code, pl.id AS po_item_id, pl.received_qty, pl.so_item_id FROM po_lines pl WHERE pl.so_item_id IS NOT NULL
      UNION
      SELECT pl.po_number, pl.item_code, pl.id, pl.received_qty, a.so_item_id
        FROM po_lines pl JOIN scm.purchase_order_item_allocations a ON a.purchase_order_item_id = pl.id
       WHERE pl.so_item_id IS NULL AND a.so_item_id IS NOT NULL AND a.company_id = 1),
    live AS (
      SELECT h.po_number, h.item_code, h.po_item_id, h.received_qty, s.doc_no,
             GREATEST(0, COALESCE(s.qty, 0)::numeric - COALESCE((
               SELECT SUM(di.qty) FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                WHERE di.so_item_id = s.id AND UPPER(COALESCE(d.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')), 0)::numeric) AS owed
        FROM holders h JOIN scm.mfg_sales_order_items s ON s.id = h.so_item_id JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no
       WHERE s.company_id = 1 AND COALESCE(s.cancelled, FALSE) = FALSE
         AND UPPER(COALESCE(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED')
         AND (LOWER(COALESCE(s.item_group::text, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining')
              OR (LOWER(COALESCE(s.item_group::text, '')) = 'mattress' AND COALESCE(s.item_code, '') ~* '\\(SP\\)\\s*$'))),
    per_line AS (
      SELECT po_number, item_code, po_item_id, MAX(received_qty) AS received_qty, SUM(owed) AS owed,
             string_agg(DISTINCT CASE WHEN owed > 0 THEN doc_no END, ' ') AS docs
        FROM live GROUP BY 1, 2, 3),
    per_batch AS (
      SELECT po_number, item_code, SUM(LEAST(owed, received_qty))::int AS held, string_agg(docs, ' ') AS docs
        FROM per_line GROUP BY 1, 2 HAVING SUM(LEAST(owed, received_qty)) > 0),
    onhand AS (
      SELECT batch_no, item_code, SUM(qty_remaining)::int AS q,
             string_agg(DISTINCT warehouse_id::text, ',') AS whs
        FROM scm.inventory_lots WHERE company_id = 1 AND qty_remaining > 0 AND NULLIF(batch_no, '') IS NOT NULL GROUP BY 1, 2)
    SELECT b.po_number, b.item_code, b.held, b.docs, COALESCE(o.q, 0) AS onhand, o.whs
      FROM per_batch b LEFT JOIN onhand o ON o.batch_no = b.po_number AND o.item_code = b.item_code
     ORDER BY b.held - COALESCE(o.q, 0) DESC, b.po_number`;
  const short = rows.filter((r) => r.held > r.onhand);
  notice(`C: ${short.length} / ${rows.length} held company-1 PO batch(es) hold more units for live bound lines than the batch has in open lots; ${short.reduce((s, r) => s + r.held - r.onhand, 0)} / ${rows.reduce((s, r) => s + r.held, 0)} held unit(s) missing`);
  // Cross-check the arithmetic against the database function on the short batches.
  let mismatch = 0;
  const takers = new Map();
  for (const r of short.slice(0, 300)) {
    const [f] = await sql`SELECT scm.fn_hard_bound_held_qty(${r.po_number}, ${r.item_code}, NULL::uuid) AS h`;
    if (n(f.h) !== r.held) mismatch += 1;
  }
  if (short.length) {
    const pairs = short.map((r) => `${r.po_number}\u0001${r.item_code}`);
    const took = await sql`
      SELECT l.batch_no, l.item_code, m.source_doc_type::text AS t, m.source_doc_no AS dn, d.so_doc_no, SUM(c.qty_consumed)::int AS q
        FROM scm.inventory_lots l
        JOIN scm.inventory_lot_consumptions c ON c.lot_id = l.id
        LEFT JOIN scm.inventory_movements m ON m.id = c.movement_id
        LEFT JOIN scm.delivery_orders d ON m.source_doc_type::text = 'DO' AND d.id = m.source_doc_id
       WHERE l.company_id = 1 AND (l.batch_no || chr(1) || l.item_code) = ANY(${pairs})
       GROUP BY 1, 2, 3, 4, 5`;
    for (const t of took) {
      const k = `${t.batch_no}|${t.item_code}`;
      (takers.get(k) ?? takers.set(k, []).get(k)).push(t);
    }
  }
  console.log(`   arithmetic vs scm.fn_hard_bound_held_qty: ${mismatch} mismatch(es) over ${Math.min(short.length, 300)} checked batch(es)`);
  let byOther = 0;
  for (const r of short) {
    const holderDocs = new Set((r.docs ?? '').split(' ').filter(Boolean));
    const t = (takers.get(`${r.po_number}|${r.item_code}`) ?? []).filter((x) => !(x.so_doc_no && holderDocs.has(x.so_doc_no)));
    r.others = t.filter((x) => x.t !== 'TRANSFER');
    if (r.others.some((x) => x.t === 'DO')) byOther += 1;
  }
  console.log(`   of the short batches, drawn by a DO of an order that is not a holder: ${byOther} / ${short.length}`);
  for (const r of short.slice(0, LIMIT)) {
    const whs = (r.whs ?? '').split(',').filter(Boolean).map((id) => wh.get(id)?.code ?? id.slice(0, 8)).join(',');
    console.log(`     ${pad(r.po_number, 18)} ${pad(r.item_code, 30)} held ${rp(r.held, 3)} on hand ${rp(r.onhand, 3)} ${whs ? `@${whs}` : ''}  holders ${r.docs ?? '-'}`);
    if (r.others.length) console.log(`        drawn by: ${r.others.map((x) => `${x.t} ${x.dn ?? '-'}${x.so_doc_no ? ` (${x.so_doc_no})` : ''} x${x.q}`).join('; ')}`);
  }
  if (short.length > LIMIT) console.log(`     ... ${short.length - LIMIT} more`);
}

try {
  await pg.begin('read only', async (sql) => {
    const whRows = await sql`SELECT id::text AS id, code, name, type::text AS type, company_id::int AS co FROM scm.warehouses`;
    const wh = new Map(whRows.map((w) => [w.id, w]));
    const whCode = (id) => wh.get(id)?.code ?? String(id).slice(0, 8);
    notice(`stock settlement census, both companies, ${new Date().toISOString().slice(0, 16)}Z`);
    const { buckets } = await sectionA(sql, whCode);
    await sectionB(sql, wh, buckets);
    await sectionC(sql, wh);
  });
} catch (e) {
  console.error('Query failed:', e?.message ?? e);
  process.exitCode = 1;
} finally {
  await pg.end({ timeout: 5 });
}
