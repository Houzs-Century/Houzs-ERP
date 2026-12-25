/* Owner 2026-12-16, company 1 only: a Houzs piece no order holds and with no
   DS number is dead (nothing can bind it until it gets one, and it gets one
   only from the Dead & Extra Stock page); a free DS piece counts only against
   open orders of its own warehouse. 2990 keeps ruling B2 (one pool). */
import { describe, expect, test } from 'vitest';
import { deadStock, houzsRowFill, type HouzsDeadInput, type OpenDemand, type StockRow } from './procurement-period';
import { houzsUnitsByRow, heldKey } from './ds-held-goods';
import { dsLineWant, loadOpenDemand } from './open-demand';

const FENRIR = 'FENRIR-(Q)';
const VK = 'fabriccode=pc151-01|gap=12"|divanheight=8"|legheight=2"';
const row = (warehouse: string, qty: number): StockRow =>
  ({ warehouse, kind: 'warehouse', category: 'BEDFRAME', itemCode: FENRIR, variantKey: VK, name: 'FENRIR', qty, valueSen: qty * 100_00, lastOut: null, firstMove: '2026-12-01' });
const pgUndated = new Map<string, OpenDemand>([[`${FENRIR}|${VK}`, { scheduled: 0, unscheduled: 1 }]]);
const houzsOf = (units: Record<string, { held: number; ds: number }>, dsWant: Record<string, OpenDemand>): HouzsDeadInput => ({
  unitsOf: (r) => units[r.warehouse] ?? { held: 0, ds: 0 },
  dsWant: new Map(Object.entries(dsWant)),
});

describe('houzsRowFill', () => {
  test('held units are never dead, free units with no DS number are', () => {
    expect(houzsRowFill(3, { held: 2, ds: 0 }, undefined)).toEqual({ needed: 2, buffer: 0, dead: 1, plainDead: 1 });
  });
  test('a free DS unit is needed by a dated order of its warehouse, buffer by an undated one', () => {
    expect(houzsRowFill(2, { held: 0, ds: 2 }, { scheduled: 1, unscheduled: 1 })).toEqual({ needed: 1, buffer: 1, dead: 0, plainDead: 0 });
  });
  test('a free DS unit with no order in its warehouse is dead', () => {
    expect(houzsRowFill(1, { held: 0, ds: 1 }, undefined)).toEqual({ needed: 0, buffer: 0, dead: 1, plainDead: 0 });
  });
  test('units beyond the row qty are clamped', () => {
    expect(houzsRowFill(1, { held: 3, ds: 2 }, { scheduled: 5, unscheduled: 0 })).toEqual({ needed: 1, buffer: 0, dead: 0, plainDead: 0 });
  });
});

describe('deadStock, the KL FENRIR-(Q) piece of HC-PO-2612-230', () => {
  test('before: pooled with the PG order HC-SO-006895 it is buffer and hidden (2990 rule, kept for 2990)', () => {
    const r = deadStock([row('KL WAREHOUSE', 1)], '2026-12-16', pgUndated, () => true, false, null);
    expect(r.top).toHaveLength(0);
    expect(r.bufferTop).toHaveLength(1);
  });
  test('Houzs: no DS number, not held -> dead and listed, even though PG wants it', () => {
    const r = deadStock([row('KL WAREHOUSE', 1)], '2026-12-16', pgUndated, () => true, true, houzsOf({}, {}));
    expect(r.bufferTop).toHaveLength(0);
    expect(r.top).toHaveLength(1);
    expect(r.top[0]).toMatchObject({ warehouse: 'KL WAREHOUSE', qty: 1, plainDead: 1 });
  });
  test('Houzs: a DS piece in KL with a dated KL order is needed', () => {
    const r = deadStock([row('KL WAREHOUSE', 1)], '2026-12-16', pgUndated, () => true, true,
      houzsOf({ 'KL WAREHOUSE': { held: 0, ds: 1 } }, { [`KL WAREHOUSE|${FENRIR}|${VK}`]: { scheduled: 1, unscheduled: 0 } }));
    expect(r.top).toHaveLength(0);
    expect(r.bufferTop).toHaveLength(0);
  });
  test('Houzs: the same DS piece with only a PG order is dead (MRP suggests the transfer)', () => {
    const r = deadStock([row('KL WAREHOUSE', 1)], '2026-12-16', pgUndated, () => true, true,
      houzsOf({ 'KL WAREHOUSE': { held: 0, ds: 1 } }, { [`PG WAREHOUSE|${FENRIR}|${VK}`]: { scheduled: 1, unscheduled: 0 } }));
    expect(r.top).toHaveLength(1);
    expect(r.top[0]).toMatchObject({ qty: 1, plainDead: 0 });
  });
  test('Houzs: a held piece stays off the list', () => {
    const r = deadStock([row('KL WAREHOUSE', 1)], '2026-12-16', new Map(), () => true, true, houzsOf({ 'KL WAREHOUSE': { held: 1, ds: 0 } }, {}));
    expect(r.top).toHaveLength(0);
  });
  test('Houzs: two stock rows of one warehouse+item+variant share its held units and its demand once', () => {
    const a = { ...row('KL WAREHOUSE', 2), name: 'FENRIR A' };
    const b = { ...row('KL WAREHOUSE', 4), name: 'FENRIR B' };
    const r = deadStock([a, b], '2026-12-16', new Map(), () => true, true, houzsOf({ 'KL WAREHOUSE': { held: 2, ds: 0 } }, {}));
    expect(r.top.reduce((n, x) => n + x.qty, 0)).toBe(4);
    const d = deadStock([a, b], '2026-12-16', new Map(), () => true, true,
      houzsOf({ 'KL WAREHOUSE': { held: 0, ds: 2 } }, { [`KL WAREHOUSE|${FENRIR}|${VK}`]: { scheduled: 1, unscheduled: 0 } }));
    expect(d.top.reduce((n, x) => n + x.qty, 0)).toBe(5);
  });
  test('2990: the pooled rule is unchanged, a dated order elsewhere makes it needed', () => {
    const r = deadStock([row('KL', 1)], '2026-12-16', new Map([[`${FENRIR}|${VK}`, { scheduled: 1, unscheduled: 0 }]]), () => true, false, null);
    expect(r.top).toHaveLength(0);
    expect(r.bufferTop).toHaveLength(0);
  });
});

describe('houzsUnitsByRow', () => {
  test('held units come off their batch first; DS and DS-set lots are DS; a damaged DS piece is neither', () => {
    const held = new Map([[heldKey('HC-PO-1', FENRIR), { qty: 1, soDocNo: 'HC-SO-1' }], [heldKey('HC-DS002', FENRIR), { qty: 1, soDocNo: 'HC-SO-2' }]]);
    const u = houzsUnitsByRow([
      { warehouse: 'KL', itemCode: FENRIR, variantKey: VK, batchNo: 'HC-PO-1', qty: 2, damaged: false },
      { warehouse: 'KL', itemCode: FENRIR, variantKey: VK, batchNo: 'HC-DS001', qty: 1, damaged: false },
      { warehouse: 'KL', itemCode: FENRIR, variantKey: VK, batchNo: 'HC-DS002', qty: 1, damaged: false },
      { warehouse: 'KL', itemCode: FENRIR, variantKey: VK, batchNo: 'HC-DS003', qty: 1, damaged: true },
      { warehouse: 'PG', itemCode: FENRIR, variantKey: VK, batchNo: 'HC-PO-2612-230', qty: 1, damaged: false },
    ], held);
    expect(u.get(`KL|${FENRIR}|${VK}`)).toEqual({ held: 2, ds: 1 });
    expect(u.get(`PG|${FENRIR}|${VK}`)).toEqual({ held: 0, ds: 0 });
  });
});

describe('dsLineWant', () => {
  test('a bound line asks a DS piece only for what its own POs and holdings do not cover', () => {
    expect(dsLineWant(true, 2, 0, 0, 'colour=GREY')).toBe(2);
    expect(dsLineWant(true, 2, 1, 1, 'colour=GREY')).toBe(1);
    expect(dsLineWant(true, 2, 0, 2, 'colour=GREY')).toBe(0);
    expect(dsLineWant(true, 2, 0, 0, '')).toBe(0);
    expect(dsLineWant(false, 3, 0, 0, '')).toBe(3);
  });
});

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === undefined || r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
    not() { return this; }
    order() { return this; }
    range(from: number, to: number) { this.rows = this.rows.slice(from, to + 1); return this; }
    then<T>(onF: (v: { data: Row[]; error: null }) => T) { return Promise.resolve({ data: this.rows, error: null }).then(onF); }
  }
  return { from: (t: string) => new Q(tables[t] ?? []) };
}

describe('loadOpenDemand dsWant', () => {
  const tables = () => ({
    mfg_sales_order_items: [
      { id: 'pg', item_code: FENRIR, item_group: 'bedframe', variants: { fabricCode: 'PC151-01' }, qty: 1, warehouse_id: 'wh-pg', line_delivery_date: null, stock_status: 'PENDING', stock_qty_ready: 0, so: { customer_delivery_date: null }, dos: [] },
    ],
    purchase_order_items: [],
    purchase_order_item_allocations: [],
  });
  test('company 1: keyed by the line warehouse, undated stays undated', async () => {
    const r = await loadOpenDemand(fakeSb(tables()), 1, (q) => q, () => true);
    if (!r.ok) throw new Error(r.what);
    expect([...r.dsWant.keys()]).toHaveLength(1);
    expect([...r.dsWant.keys()][0]?.startsWith('wh-pg|FENRIR-(Q)|')).toBe(true);
    expect([...r.dsWant.values()]).toEqual([{ scheduled: 0, unscheduled: 1 }]);
  });
  test('company 2: none', async () => {
    const r = await loadOpenDemand(fakeSb(tables()), 2, (q) => q, () => true);
    if (!r.ok) throw new Error(r.what);
    expect(r.dsWant.size).toBe(0);
  });
});
