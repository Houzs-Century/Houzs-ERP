/* Dead stock, company 1 (owner 2026-12-02: "dead stock = goods no live order
   can or does use"), inside ruling B2 (2026-12-01: every location one pool,
   warehouse first, display last), which stays as it is:
   (a) a hard-bound line its own live PO covers does not ask free stock for it;
   (c) a hard-bound line with no variant never takes blank-variant stock beyond
       what the allocator already gave it (docs/bugs/0572).
   Company 2 (2990) keeps the old netting exactly. */
import { describe, expect, test } from 'vitest';
import { boundLineDemand, loadOpenDemand } from './open-demand';
import { deadStock, type StockRow } from './procurement-period';

describe('boundLineDemand', () => {
  test('(a) a bound line its own live PO covers asks nothing of free stock', () => {
    expect(boundLineDemand(2, 0, 2, 'colour=GREY')).toBe(0);
  });
  test('(a) only the part its PO does not cover', () => {
    expect(boundLineDemand(3, 0, 1, 'colour=GREY')).toBe(2);
  });
  test('units the allocator already gave it stay needed, received own goods included', () => {
    expect(boundLineDemand(2, 2, 2, 'colour=GREY')).toBe(2);
  });
  test('(c) no variant: nothing beyond what it already holds', () => {
    expect(boundLineDemand(2, 0, 0, '')).toBe(0);
    expect(boundLineDemand(2, 1, 0, '')).toBe(1);
  });
});

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  const calls: string[] = [];
  class Q {
    rows: Row[];
    constructor(t: string, rows: Row[]) { calls.push(t); this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === undefined || r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
    not() { return this; }
    order() { return this; }
    range(from: number, to: number) { this.rows = this.rows.slice(from, to + 1); return this; }
    then<T>(onF: (v: { data: Row[]; error: null }) => T) { return Promise.resolve({ data: this.rows, error: null }).then(onF); }
  }
  return { from: (t: string) => new Q(t, tables[t] ?? []), calls };
}

const so = { customer_delivery_date: '2026-12-20' };
const tables = (): Record<string, Row[]> => ({
  mfg_sales_order_items: [
    { id: 'bf', item_code: 'JAGER-(Q)', item_group: 'bedframe', variants: null, qty: 2, line_delivery_date: null, stock_status: 'PENDING', stock_qty_ready: 0, so, dos: [] },
    { id: 'm', item_code: 'M-1', item_group: 'mattress', variants: null, qty: 3, line_delivery_date: null, stock_status: 'PENDING', stock_qty_ready: 0, so, dos: [{ qty: 1, do: { status: 'DELIVERED' } }] },
  ],
  purchase_order_items: [{ id: 'p1', so_item_id: 'bf', qty: 1, received_qty: 0, company_id: 1, po: { status: 'SUBMITTED' } }],
  purchase_order_item_allocations: [],
});
const stock = (itemCode: string, qty: number, kind: StockRow['kind'] = 'warehouse'): StockRow =>
  ({ warehouse: kind.toUpperCase(), kind, category: 'BEDFRAME', itemCode, variantKey: '', name: null, qty, valueSen: qty * 100, lastOut: null, firstMove: null });

describe('loadOpenDemand', () => {
  test('company 2 keeps the old netting: every open line asks its whole remaining qty, no PO read', async () => {
    const sb = fakeSb(tables());
    const r = await loadOpenDemand(sb, 2, (q) => q, () => true);
    expect(r.ok && Object.fromEntries(r.demand)).toEqual({ 'JAGER-(Q)|': { scheduled: 2, unscheduled: 0 }, 'M-1|': { scheduled: 2, unscheduled: 0 } });
    expect(sb.calls).toEqual(['mfg_sales_order_items']);
  });
  test('company 1: a blank-variant bound line asks nothing; pooled lines unchanged', async () => {
    const r = await loadOpenDemand(fakeSb(tables()), 1, (q) => q, () => true);
    expect(r.ok && Object.fromEntries(r.demand)).toEqual({ 'M-1|': { scheduled: 2, unscheduled: 0 } });
  });
  test('company 1: a bound line on its own arrived goods keeps them wanted before the customer is contacted', async () => {
    const t = tables();
    t.mfg_sales_order_items = [{ id: 'b', item_code: 'JAGER-(Q)', item_group: 'bedframe', variants: { gap: '10', legHeight: '4"', fabric: 'PC151-09' }, qty: 1, line_delivery_date: null, stock_status: 'READY', stock_qty_ready: 1, so: { customer_delivery_date: '2026-12-20', delivery_message_status: 'To Send Delivery Date' }, dos: [] }];
    t.purchase_order_items = [{ id: 'p2', so_item_id: 'b', qty: 1, received_qty: 1, company_id: 1, po: { status: 'RECEIVED' } }];
    const r = await loadOpenDemand(fakeSb(t), 1, (q) => q, () => true);
    if (!r.ok) throw new Error('load failed');
    expect([...r.demand.values()]).toEqual([{ scheduled: 1, unscheduled: 0 }]);
  });
  test('company 2 dining keeps its old netting: ready units on an arrived own PO are not counted as wanted', async () => {
    const t = tables();
    t.mfg_sales_order_items = [{ id: 'd', item_code: 'HL-DT-LONY', item_group: 'dining', variants: { colour: 'OAK' }, qty: 1, line_delivery_date: null, stock_status: 'READY', stock_qty_ready: 1, so: { customer_delivery_date: '2026-12-20', delivery_message_status: 'To Send Delivery Date' }, dos: [] }];
    t.purchase_order_items = [{ id: 'p3', so_item_id: 'd', qty: 1, received_qty: 1, company_id: 2, po: { status: 'RECEIVED' } }];
    const r = await loadOpenDemand(fakeSb(t), 2, (q) => q, () => true);
    if (!r.ok) throw new Error('load failed');
    expect([...r.demand.values()]).toEqual([]);
  });
  test('company 1: B2 stays - 2 mattresses wanted take warehouse 1 + display 1; the blank bedframes are dead, marked No variant', async () => {
    const r = await loadOpenDemand(fakeSb(tables()), 1, (q) => q, () => true);
    if (!r.ok) throw new Error('load failed');
    const rows = [{ ...stock('M-1', 1, 'display'), category: 'MATTRESS' }, { ...stock('M-1', 1), category: 'MATTRESS' }, stock('JAGER-(Q)', 2)];
    const d = deadStock(rows, '2026-12-02', r.demand, () => true, true, null);
    expect(d.top.map((x) => [x.itemCode, x.qty, x.noVariant])).toEqual([['JAGER-(Q)', 2, true]]);
  });
});
