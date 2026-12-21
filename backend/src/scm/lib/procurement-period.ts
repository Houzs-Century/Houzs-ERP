/* Procurement Overview, period edition (owner, 2026-10-17). Everything follows
   the selected period [from, to]; anything "open" or "late" is measured AS OF
   the period's last day (or today, whichever is earlier), so a past month shows
   what was open and late at its end, not what is open today.

   Money is sen = quantity × the PO line's unit price. A PO line is the unit
   ("line"); a PO is counted once however many of its lines match.

   Two lead times, kept apart because they answer different questions:
   - supplier lead time: PO date → goods received, and whether it came by the
     date first put on the PO (on time) — "how long do they really take";
   - ordering lead: how far ahead of the customer's need we place the order,
     and how early the goods actually arrive before the customer needs them.
     The days we could order later come from that real slack, not from the
     MRP setting. */
import { canonicalVariantKey } from '../shared';
import { isHardBoundLine } from './so-stock-allocation';
import { daysBetween, overdueBucket, percentile, OVERDUE_BUCKETS, type OverdueBucket, type ProcurementCategory } from './procurement-overview';

export interface PLine {
  poId: string; poNumber: string; poDate: string; supplier: string; category: ProcurementCategory;
  itemCode: string | null; itemDesc: string | null; soDocNo: string | null;
  qty: number; priceSen: number;
  originalDue: string | null;
  promised: string | null;
  needDate: string | null;
  receipts: Array<{ date: string; qty: number; rejected: number; inferred?: boolean }>;
}

export type Basis = 'original' | 'promised';
type Bucket = OverdueBucket;
const BUCKETS = OVERDUE_BUCKETS;

const receivedBy = (l: PLine, date: string) => l.receipts.filter((r) => r.date <= date).reduce((a, r) => a + r.qty, 0);
const openQtyAt = (l: PLine, date: string) => (l.poDate <= date ? Math.max(0, l.qty - receivedBy(l, date)) : 0);
const dueOf = (l: PLine, basis: Basis) => (basis === 'original' ? l.originalDue : l.promised ?? l.originalDue);
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
/* Lead-time figures use the middle value (owner 2026-10-17): a few lines
   ordered months ahead would drag an average; half the lines are at or under
   the median, half at or over. Even count = the mean of the two middle ones. */
const mid = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b); const h = Math.floor(s.length / 2);
  return Math.round((s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2) * 10) / 10;
};
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export interface GroupRow {
  key: string;
  raised: { pos: number; lines: number; sen: number; receivedSen: number; openSen: number };
  due: { lines: number; sen: number; receivedSen: number; openSen: number };
  receivedSen: number;
  open: { lines: number; sen: number; late: number; lateSen: number; buckets: Record<Bucket, { lines: number; sen: number }> };
  supplierLead: { receipts: number; midDays: number | null; avgDays: number | null; p80Days: number | null; onTimePct: number | null; latePct: number | null; onTimeAmountPct: number | null; avgDaysLate: number | null };
  ordering: { lines: number; avgOrderAheadDays: number | null; avgDueBeforeNeedDays: number | null; measured: number; midPoDueBeforeNeedDays: number | null; avgPoDueBeforeNeedDays: number | null; midArrivedBeforeNeedDays: number | null; p20ArrivedBeforeNeedDays: number | null; canOrderLaterDays: number | null };
}

/** Lines a supplier-lead figure needs before it is trusted. */
export const MIN_SAMPLES = 10;

/** `dueTo`: where "due" ends — the whole month / quarter / year for a period
 *  that runs to today (owner 2026-10-19: due this month = to the 31st), else `to`. */
export function procurementPeriod(lines: PLine[], from: string, to: string, dueTo: string, today: string, basis: Basis) {
  const asOf = to < today ? to : today;
  const inPeriod = (d: string | null) => !!d && d >= from && d <= to;
  const inDue = (d: string | null) => !!d && d >= from && d <= dueTo;

  const group = (keyOf: (l: PLine) => string): GroupRow[] => {
    const map = new Map<string, PLine[]>();
    for (const l of lines) { const k = keyOf(l); map.set(k, [...(map.get(k) ?? []), l]); }
    return [...map.entries()].map(([key, ls]) => row(key, ls))
      .filter((r) => r.raised.lines || r.due.lines || r.receivedSen || r.open.lines || r.supplierLead.receipts)
      .sort((a, b) => b.open.sen + b.raised.sen - (a.open.sen + a.raised.sen));
  };

  const row = (key: string, ls: PLine[]): GroupRow => {
    const raised = ls.filter((l) => inPeriod(l.poDate));
    const due = ls.filter((l) => inDue(dueOf(l, basis)));
    const sen = (l: PLine, q: number) => q * l.priceSen;
    const buckets = Object.fromEntries(BUCKETS.map((b) => [b, { lines: 0, sen: 0 }])) as GroupRow['open']['buckets'];
    let openLines = 0; let openSen = 0; let late = 0; let lateSen = 0;
    for (const l of ls) {
      const q = openQtyAt(l, asOf);
      const d = dueOf(l, basis);
      if (q <= 0 || !d) continue;
      openLines += 1; openSen += sen(l, q);
      const daysLate = daysBetween(d, asOf);
      const b = overdueBucket(daysLate);
      buckets[b].lines += 1; buckets[b].sen += sen(l, q);
      if (daysLate > 0) { late += 1; lateSen += sen(l, q); }
    }
    const rc = ls.flatMap((l) => l.receipts.filter((r) => inPeriod(r.date) && !r.inferred).map((r) => ({ l, r })));
    const leads = rc.map(({ l, r }) => daysBetween(l.poDate, r.date));
    const withDue = rc.filter(({ l }) => !!l.originalDue);
    const lateBy = withDue.map(({ l, r }) => daysBetween(l.originalDue as string, r.date));
    const onTime = lateBy.filter((x) => x <= 0).length;
    const amt = (xs: typeof withDue) => xs.reduce((a, { l, r }) => a + r.qty * l.priceSen, 0);
    const ahead = raised.filter((l) => l.originalDue).map((l) => daysBetween(l.poDate, l.originalDue as string));
    const beforeNeed = raised.filter((l) => l.originalDue && l.needDate).map((l) => daysBetween(l.originalDue as string, l.needDate as string));
    const real = (l: PLine) => l.receipts.filter((r) => inPeriod(r.date) && !r.inferred);
    const slack = ls.filter((l) => l.needDate && real(l).length > 0)
      .map((l) => daysBetween(real(l).map((r) => r.date).sort().at(-1) as string, l.needDate as string));
    const p20 = slack.length ? percentile(slack, 0.2) : null;
    const poDueBeforeNeed = ls.filter((l) => l.needDate && l.originalDue && real(l).length > 0).map((l) => daysBetween(l.originalDue as string, l.needDate as string));
    return {
      key,
      raised: {
        pos: new Set(raised.map((l) => l.poId)).size, lines: raised.length,
        sen: raised.reduce((a, l) => a + sen(l, l.qty), 0),
        receivedSen: raised.reduce((a, l) => a + sen(l, Math.min(l.qty, receivedBy(l, asOf))), 0),
        openSen: raised.reduce((a, l) => a + sen(l, openQtyAt(l, asOf)), 0),
      },
      due: {
        lines: due.length, sen: due.reduce((a, l) => a + sen(l, l.qty), 0),
        receivedSen: due.reduce((a, l) => a + sen(l, Math.min(l.qty, receivedBy(l, asOf))), 0),
        openSen: due.reduce((a, l) => a + sen(l, openQtyAt(l, asOf)), 0),
      },
      receivedSen: rc.reduce((a, { l, r }) => a + r.qty * l.priceSen, 0),
      open: { lines: openLines, sen: openSen, late, lateSen, buckets },
      supplierLead: {
        receipts: rc.length, midDays: mid(leads), avgDays: avg(leads), p80Days: leads.length ? percentile(leads, 0.8) : null,
        onTimePct: pct(onTime, withDue.length), latePct: pct(withDue.length - onTime, withDue.length),
        onTimeAmountPct: pct(amt(withDue.filter((_, i) => (lateBy[i] as number) <= 0)), amt(withDue)),
        avgDaysLate: avg(lateBy.filter((x) => x > 0)),
      },
      ordering: {
        lines: raised.length, avgOrderAheadDays: avg(ahead), avgDueBeforeNeedDays: avg(beforeNeed),
        measured: slack.length, midPoDueBeforeNeedDays: mid(poDueBeforeNeed), avgPoDueBeforeNeedDays: avg(poDueBeforeNeed), midArrivedBeforeNeedDays: mid(slack), p20ArrivedBeforeNeedDays: p20,
        canOrderLaterDays: slack.length < MIN_SAMPLES || p20 == null ? null : Math.max(0, Math.floor(p20)),
      },
    };
  };

  const total = row('TOTAL', lines);
  const openAt = lines
    .map((l) => ({ l, q: openQtyAt(l, asOf), d: dueOf(l, basis) }))
    .filter((x): x is { l: PLine; q: number; d: string } => x.q > 0 && !!x.d)
    .map(({ l, q, d }) => ({
      poId: l.poId, poNumber: l.poNumber, poDate: l.poDate, supplier: l.supplier, category: l.category,
      itemCode: l.itemCode, itemDesc: l.itemDesc, soDocNo: l.soDocNo, openQty: q, openSen: q * l.priceSen,
      originalDue: l.originalDue, promised: l.promised, needDate: l.needDate, daysLate: daysBetween(d, asOf),
    }));
  return {
    asOf, basis, total,
    byCategory: group((l) => l.category),
    bySupplier: group((l) => l.supplier),
    overdue: openAt.filter((x) => x.daysLate > 0).sort((a, b) => b.daysLate - a.daysLate).slice(0, 300),
    dueSoon: openAt.filter((x) => x.daysLate <= 0 && x.daysLate >= -3).sort((a, b) => b.daysLate - a.daysLate).slice(0, 300),
    /* Every line behind a figure on the page — raised, due or received in the
       period, or still open at its end — for the drill-down (owner 2026-10-18). */
    lines: lines.flatMap((l) => {
      const raised = inPeriod(l.poDate);
      const due = inDue(dueOf(l, basis));
      const receivedQty = l.receipts.filter((r) => inPeriod(r.date) && !r.inferred).reduce((a, r) => a + r.qty, 0);
      const openQty = openQtyAt(l, asOf);
      if (!raised && !due && receivedQty <= 0 && openQty <= 0) return [];
      const d = dueOf(l, basis);
      return [{
        poId: l.poId, poNumber: l.poNumber, poDate: l.poDate, supplier: l.supplier, category: l.category, itemCode: l.itemCode,
        itemDesc: l.itemDesc, soDocNo: l.soDocNo,
        qty: l.qty, sen: Math.round(l.qty * l.priceSen), raised, due, dueDate: d,
        receivedQty, receivedSen: Math.round(receivedQty * l.priceSen),
        lastReceived: l.receipts.filter((r) => inPeriod(r.date) && !r.inferred).map((r) => r.date).sort().at(-1) ?? null,
        openQty, openSen: Math.round(openQty * l.priceSen), daysLate: openQty > 0 && d ? daysBetween(d, asOf) : null,
      }];
    }),
  };
}

/* Dead stock and buffer stock (owner, 2026-10-17). Stock is matched to open
   orders per item AND variant (a sofa in one fabric does not serve an order
   for another), across the selling warehouses. As of today.
   - Dead stock: no open sales order wants that item/variant at all (owner: no
     90-day wait), less what normally goes out in 14 days — a fast seller with
     no order on hand right now is not dead. Idle days (from its last OUT in
     that warehouse, or its first movement there if it never left) are shown.
   - Buffer stock: bought before it was needed. What is left after the orders
     WITH a delivery date (stock held for orders with no date yet could have
     been ordered when the customer fixed the date), less what normally goes
     out in 14 days — a fast seller's shelf stock is not waste. */
export interface StockRow { warehouse: string; kind: LocationKind; category: string; itemCode: string; variantKey: string; name: string | null; qty: number; valueSen: number; lastOut: string | null; firstMove: string | null }
/** Per item|variant: the quantity open orders wait for, with and without a delivery date. */
export interface OpenDemand { scheduled: number; unscheduled: number }
type Age = 'd0to90' | 'd91to180' | 'd181to365' | 'd365plus';
const AGES: Age[] = ['d0to90', 'd91to180', 'd181to365', 'd365plus'];
const ageOf = (idle: number | null): Age => (idle == null || idle <= 90 ? 'd0to90' : idle <= 180 ? 'd91to180' : idle <= 365 ? 'd181to365' : 'd365plus');

/** The locations the stock figures cover: every one, leave out display
 *  (display + showroom) and service, or one kind alone. */
export const STOCK_SCOPES = ['all', 'no_display', 'no_display_service', 'warehouse', 'display', 'service', 'others'] as const;
export type StockScope = (typeof STOCK_SCOPES)[number];
export type LocationKind = 'warehouse' | 'display' | 'service' | 'others' | 'loan';
export function stockScopeKeeps(scope: StockScope, kind: string): boolean {
  if (kind === 'loan') return false;
  if (scope === 'all') return true;
  if (scope === 'no_display') return kind !== 'display';
  if (scope === 'no_display_service') return kind !== 'display' && kind !== 'service';
  return kind === scope;
}

const FILL_ORDER: Record<LocationKind, number> = { warehouse: 0, others: 1, service: 2, display: 3, loan: 4 };

/** A warehouse's `type` as a location kind: display (display + showroom),
 *  service, warehouse, loan (the ON LOAN warehouse), or others. */
export function locationKindOf(type: string | null | undefined): LocationKind {
  const t = String(type ?? '').toLowerCase();
  if (t === 'loan') return 'loan';
  return t === 'showroom' || t === 'display' ? 'display' : t === 'service' ? 'service' : t === 'warehouse' ? 'warehouse' : 'others';
}

/** THE dead-stock rule (owner 2026-10-19, ruling B2), as one function for
 *  every reader: per item|variant, the open orders take stock from the
 *  warehouse first, then others, service, display (least idle first within a
 *  kind); dated orders make it `needed`, undated ones `buffer`, and the rest is
 *  `dead`, whatever its location. Procurement Overview and the reservations
 *  feed's is_dead_stock both read it. */
export function fillStockAgainstDemand<R extends { itemCode: string; variantKey: string; kind: LocationKind; qty: number }>(
  rows: readonly R[],
  demand: ReadonlyMap<string, OpenDemand>,
  idleOf: (r: R) => number | null,
): Map<R, { needed: number; buffer: number; dead: number }> {
  const keyOf = (r: R) => `${r.itemCode}|${r.variantKey}`;
  const items = new Map<string, R[]>();
  for (const r of rows) items.set(keyOf(r), [...(items.get(keyOf(r)) ?? []), r]);
  const out = new Map<R, { needed: number; buffer: number; dead: number }>();
  for (const [k, rs] of items) {
    const dm = demand.get(k) ?? { scheduled: 0, unscheduled: 0 };
    let dated = dm.scheduled; let undated = dm.unscheduled;
    for (const r of [...rs].sort((x, y) => FILL_ORDER[x.kind] - FILL_ORDER[y.kind] || (idleOf(x) ?? Infinity) - (idleOf(y) ?? Infinity))) {
      if (r.kind === 'loan') { out.set(r, { needed: 0, buffer: 0, dead: 0 }); continue; }
      const needed = Math.min(dated, r.qty); dated -= needed;
      const buffer = Math.min(undated, r.qty - needed); undated -= buffer;
      out.set(r, { needed, buffer, dead: Math.max(0, r.qty - needed - buffer) });
    }
  }
  return out;
}

/** Every location's stock is matched against the open orders as one pool
 *  (owner 2026-10-19): the orders take the warehouse first, then service, then
 *  display. Per item and variant, in that order, the stock goes to
 *    1. orders with a delivery date: needed;
 *    2. orders with no date yet: buffer (30 on hand, 5 dated, 25 undated -> 25);
 *    3. nothing: dead, whatever its location. Display stock beyond what the
 *       warehouse and service already cover is dead, since it would never ship.
 *  No days of outflow come off. `shown`: the locations picked; they are shown
 *  after the matching, so the locations add up to All. */
/** Blank variant on an item whose lines carry one (company 1's hard-bound
 *  categories): no order can bind it until staff key the variant. */
export function lacksVariant(category: string | null | undefined, itemCode: string, variantKey: string): boolean {
  return canonicalVariantKey(variantKey) === '' && isHardBoundLine(String(category ?? '').toLowerCase(), itemCode);
}

/** A company-1 hard-bound stock row's units: `held` stand under a live order
 *  (own PO, READY pin, DS by hand); `ds` carry a DS number and are free. */
export type HouzsUnits = { held: number; ds: number };
/** `unitsOf`: null for a row the Houzs rule does not cover; `dsWant`: by
 *  `warehouse|item|variant`, what open lines in that warehouse still ask of a DS piece. */
export type HouzsDeadInput = { unitsOf: (r: StockRow) => HouzsUnits | null; dsWant: ReadonlyMap<string, OpenDemand> };

/** PURE. Owner 2026-12-16, company 1 only: a held unit is never dead; a free
 *  unit with no DS number is dead, since nothing can bind it until it gets one;
 *  a free DS unit is needed / buffer only against open orders of its own
 *  warehouse (another warehouse's order is an MRP transfer suggestion). */
export function houzsRowFill(qty: number, u: HouzsUnits, want: OpenDemand | undefined): { needed: number; buffer: number; dead: number; plainDead: number } {
  const held = Math.min(Math.max(0, u.held), qty);
  const ds = Math.min(Math.max(0, u.ds), qty - held);
  const plainDead = qty - held - ds;
  const dsNeeded = Math.min(want?.scheduled ?? 0, ds);
  const buffer = Math.min(want?.unscheduled ?? 0, ds - dsNeeded);
  return { needed: held + dsNeeded, buffer, dead: plainDead + ds - dsNeeded - buffer, plainDead };
}

/** `markNoVariant`: flag dead rows lacksVariant() names (company 1 only, owner 2026-12-02).
 *  `houzs`: company 1's hard-bound rows follow houzsRowFill instead of the pool. */
export function deadStock(allRows: StockRow[], today: string, demand: Map<string, OpenDemand>, shown: (r: StockRow) => boolean, markNoVariant: boolean, houzs: HouzsDeadInput | null) {
  const rows = allRows.filter(shown);
  const idleOf = (r: StockRow) => { const d = r.lastOut ?? r.firstMove; return d ? daysBetween(d, today) : null; };
  const keyOf = (r: StockRow) => `${r.itemCode}|${r.variantKey}`;
  const dead = new Map<StockRow, number>(); const buffer = new Map<StockRow, number>();
  const plainDead = new Map<StockRow, number>();
  const houzsUnits = new Map<StockRow, HouzsUnits>();
  for (const r of allRows) { const u = houzs && r.kind !== 'loan' ? houzs.unitsOf(r) : null; if (u) houzsUnits.set(r, u); }
  for (const [r, f] of fillStockAgainstDemand(allRows.filter((x) => !houzsUnits.has(x)), demand, idleOf)) { buffer.set(r, f.buffer); dead.set(r, f.dead); }
  const left = new Map<string, { u: HouzsUnits; want: OpenDemand }>();
  for (const [r, u] of houzsUnits) {
    const k = `${r.warehouse}|${r.itemCode}|${r.variantKey}`;
    const want0 = houzs?.dsWant.get(k);
    const l = left.get(k) ?? { u: { held: u.held, ds: u.ds }, want: { scheduled: want0?.scheduled ?? 0, unscheduled: want0?.unscheduled ?? 0 } };
    left.set(k, l);
    const f = houzsRowFill(r.qty, l.u, l.want);
    const held = Math.min(Math.max(0, l.u.held), r.qty);
    const ds = Math.min(Math.max(0, l.u.ds), r.qty - held);
    l.u.held -= held; l.u.ds -= ds;
    l.want.scheduled -= f.needed - held; l.want.unscheduled -= f.buffer;
    buffer.set(r, f.buffer); dead.set(r, f.dead); plainDead.set(r, f.plainDead);
  }
  const items = new Map<string, StockRow[]>();
  for (const r of allRows) items.set(keyOf(r), [...(items.get(keyOf(r)) ?? []), r]);
  const itemInfo = new Map<string, { onHand: number; scheduled: number; unscheduled: number; byKind: Record<LocationKind, number> }>();
  for (const [k, rs] of items) {
    const dm = demand.get(k) ?? { scheduled: 0, unscheduled: 0 };
    /* What each kind of location holds, so each listed row can say why (owner 2026-10-19). */
    const byKind: Record<LocationKind, number> = { warehouse: 0, others: 0, service: 0, display: 0, loan: 0 };
    for (const r of rs) byKind[r.kind] += r.qty;
    itemInfo.set(k, { onHand: rs.reduce((a, r) => a + r.qty, 0), scheduled: dm.scheduled, unscheduled: dm.unscheduled, byKind });
  }
  const senOf = (r: StockRow, q: number) => (r.qty > 0 ? Math.round((r.valueSen * q) / r.qty) : 0);
  const deadSen = (r: StockRow) => senOf(r, dead.get(r) ?? 0);
  const bufSen = (r: StockRow) => senOf(r, buffer.get(r) ?? 0);
  const by = (keyBy: (r: StockRow) => string, keep: ((r: StockRow) => boolean) | null) => {
    const map = new Map<string, { key: string; skus: number; valueSen: number; deadSkus: number; deadSen: number; bufferSkus: number; bufferSen: number; ages: Record<Age, number> }>();
    for (const r of rows) {
      if (keep !== null && !keep(r)) continue;
      const k = keyBy(r);
      const g = map.get(k) ?? { key: k, skus: 0, valueSen: 0, deadSkus: 0, deadSen: 0, bufferSkus: 0, bufferSen: 0, ages: Object.fromEntries(AGES.map((x) => [x, 0])) as Record<Age, number> };
      const ds = deadSen(r); const bs = bufSen(r);
      g.skus += 1; g.valueSen += r.valueSen;
      if (ds > 0) { g.deadSkus += 1; g.deadSen += ds; g.ages[ageOf(idleOf(r))] += ds; }
      if (bs > 0) { g.bufferSkus += 1; g.bufferSen += bs; }
      map.set(k, g);
    }
    return [...map.values()].sort((a, b) => b.deadSen + b.bufferSen - (a.deadSen + a.bufferSen));
  };
  const deadRows = rows.filter((r) => (dead.get(r) ?? 0) > 0);
  /* One row per item and location, like the dead list (owner 2026-10-19). */
  const bufferRows = rows.filter((r) => (buffer.get(r) ?? 0) > 0).map((r) => {
    const info = itemInfo.get(keyOf(r))!;
    return { itemCode: r.itemCode, variantKey: r.variantKey, name: r.name, category: r.category, warehouse: r.warehouse, kind: r.kind,
      bufferQty: buffer.get(r) ?? 0, valueSen: bufSen(r), poolOnHand: info.onHand, scheduled: info.scheduled, unscheduled: info.unscheduled, byKind: info.byKind };
  }).sort((a, b) => b.valueSen - a.valueSen);
  return {
    asOf: today,
    totalSen: rows.reduce((a, r) => a + r.valueSen, 0), skus: rows.length,
    deadSen: deadRows.reduce((a, r) => a + deadSen(r), 0), deadSkus: deadRows.length,
    bufferSen: rows.reduce((a, r) => a + bufSen(r), 0), bufferSkus: new Set(bufferRows.map((r) => `${r.itemCode}|${r.variantKey}`)).size,
    byCategory: by((r) => r.category, null), byWarehouse: by((r) => r.warehouse, null),
    byCategoryInWarehouse: Object.fromEntries([...new Set(rows.map((r) => r.warehouse))].map((w) => [w, by((r) => r.category, (r) => r.warehouse === w)])),
    byWarehouseInCategory: Object.fromEntries([...new Set(rows.map((r) => r.category))].map((c) => [c, by((r) => r.warehouse, (r) => r.category === c)])),
    top: deadRows.map((r) => {
      const info = itemInfo.get(keyOf(r))!;
      return { ...r, qty: dead.get(r) ?? 0, plainDead: plainDead.get(r) ?? null, onHand: r.qty, valueSen: deadSen(r), idleDays: idleOf(r), noVariant: markNoVariant && lacksVariant(r.category, r.itemCode, r.variantKey),
        poolOnHand: info.onHand, scheduled: info.scheduled, unscheduled: info.unscheduled, byKind: info.byKind };
    }).sort((a, b) => b.valueSen - a.valueSen),
    // Every row (owner 2026-10-31: list them all, sort, export); the page's route sends the first 50.
    bufferTop: bufferRows,
  };
}

/* Stock turnover and sellers over the period (owner, 2026-10-17, decision B:
   sellers by quantity ordered on sales orders, turnover by what actually left
   the warehouse; "turnover is just the stock balance — do it live"). Turnover
   = cost sent out in the period, scaled to a year, over the stock value now;
   days of stock = stock value over the daily cost sent out. */
export interface OutMove { warehouse: string; category: string; costSen: number; zeroCost: boolean }
export interface SoldLine { itemCode: string; name: string | null; category: string; qty: number; salesSen: number }

/** `turnDays`: the days the OUT moves cover (a fixed trailing window, not the
 *  page's period); `sellerDays`: the days the sold lines cover (the period). */
export function turnoverAndSellers(stock: StockRow[], outs: OutMove[], sold: SoldLine[], turnDays: number, sellerDays: number) {
  const days = turnDays;
  const by = (keyOfStock: (r: StockRow) => string, keyOfOut: (o: OutMove) => string, keep: ((x: { warehouse: string; category: string }) => boolean) | null) => {
    const map = new Map<string, { key: string; stockSen: number; outSen: number }>();
    for (const r of stock) { if (keep !== null && !keep(r)) continue; const k = keyOfStock(r); const g = map.get(k) ?? { key: k, stockSen: 0, outSen: 0 }; g.stockSen += r.valueSen; map.set(k, g); }
    for (const o of outs) { if (keep !== null && !keep(o)) continue; const k = keyOfOut(o); const g = map.get(k) ?? { key: k, stockSen: 0, outSen: 0 }; g.outSen += o.costSen; map.set(k, g); }
    return [...map.values()].map((g) => ({
      ...g,
      turnsPerYear: g.stockSen > 0 ? Math.round(((g.outSen * (365 / days)) / g.stockSen) * 10) / 10 : null,
      daysOfStock: g.outSen > 0 ? Math.round(g.stockSen / (g.outSen / days)) : null,
    })).sort((a, b) => b.stockSen - a.stockSen);
  };
  const stockByItem = new Map<string, { qty: number; valueSen: number; name: string | null; category: string }>();
  for (const r of stock) {
    const g = stockByItem.get(r.itemCode) ?? { qty: 0, valueSen: 0, name: r.name, category: r.category };
    g.qty += r.qty; g.valueSen += r.valueSen; stockByItem.set(r.itemCode, g);
  }
  const soldByItem = new Map<string, SoldLine>();
  for (const s of sold) {
    const g = soldByItem.get(s.itemCode) ?? { ...s, qty: 0, salesSen: 0 };
    g.qty += s.qty; g.salesSen += s.salesSen; soldByItem.set(s.itemCode, g);
  }
  const totalOut = outs.reduce((a, o) => a + o.costSen, 0);
  const totalStock = stock.reduce((a, r) => a + r.valueSen, 0);
  return {
    days, sellerDays,
    total: { stockSen: totalStock, outSen: totalOut, turnsPerYear: totalStock > 0 ? Math.round(((totalOut * (365 / days)) / totalStock) * 10) / 10 : null, daysOfStock: totalOut > 0 ? Math.round(totalStock / (totalOut / days)) : null },
    zeroCostOuts: outs.filter((o) => o.zeroCost).length,
    byCategory: by((r) => r.category, (o) => o.category, null),
    byWarehouse: by((r) => r.warehouse, (o) => o.warehouse, null),
    byCategoryInWarehouse: Object.fromEntries([...new Set([...stock.map((r) => r.warehouse), ...outs.map((o) => o.warehouse)])].map((w) => [w, by((r) => r.category, (o) => o.category, (x) => x.warehouse === w)])),
    byWarehouseInCategory: Object.fromEntries([...new Set([...stock.map((r) => r.category), ...outs.map((o) => o.category)])].map((c) => [c, by((r) => r.warehouse, (o) => o.warehouse, (x) => x.category === c)])),
    topSellers: [...soldByItem.values()].sort((a, b) => b.qty - a.qty).slice(0, 15).map((s) => {
      const st = stockByItem.get(s.itemCode);
      return { ...s, stockQty: st?.qty ?? 0, coverDays: s.qty > 0 ? Math.round((st?.qty ?? 0) / (s.qty / sellerDays)) : null };
    }),
    lowSellers: [...stockByItem.entries()].filter(([, g]) => g.qty > 0)
      .map(([code, g]) => ({ itemCode: code, name: g.name, category: g.category, stockQty: g.qty, stockSen: g.valueSen, soldQty: soldByItem.get(code)?.qty ?? 0 }))
      .sort((a, b) => a.soldQty - b.soldQty || b.stockSen - a.stockSen).slice(0, 15),
  };
}
