/* 2990 DINING BINDS SO -> PO IN MRP TOO (owner decision 2026-12-08, option A).
 * Trigger: 2990-PO-2612-042 ("Transfer from Sales Order: 2990-SO-2611-158") was
 * pooled and consumed by the earlier 2990-SO-2611-109, so -158 read short and MRP
 * asked for another PO. The PO now covers only its own line; the line with no PO
 * of its own is the short one. 2990 bedframe stays pooled on an order created
 * before 2026-12-17; on a newer order it binds too (owner 2026-12-17, at the end).
 */
import { describe, expect, test } from 'vitest';
import { computeMrp } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { parsePgrestInList } from '../lib/pgrest-in-list';

type Row = Record<string, unknown>;
type SbArg = Parameters<typeof computeMrp>[0];

const PGRST_MAX_ROWS = 1000;

function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => (vals as unknown[]).includes(r[col])); return this; }
    /* The ESCAPED in-list section 2 and the supplier reader now build —
       supabase-js cannot serialise an item code carrying a `"`, which emptied
       38 codes' suppliers in production (docs/bugs/0780). Parsed by the SAME
       function the engine writes with, never a second split(','). */
    filter(col: string, op: string, val: string) {
      if (op !== 'in') throw new Error(`fake: filter(${op}) is not implemented`);
      return this.in(col, parsePgrestInList(val));
    }
    not() { return this; }
    is(col: string, val: unknown) { this.rows = this.rows.filter((r) => (r[col] ?? null) === val); return this; }
    gt(col: string, val: number) { this.rows = this.rows.filter((r) => Number(r[col] ?? 0) > val); return this; }
    limit(n: number) { this.rows = this.rows.slice(0, n); return this; }
    order() { return this; }
    range(from: number, to: number) { this.window = [from, to]; return this; }
    private result() {
      const windowed = this.window ? this.rows.slice(this.window[0], this.window[1] + 1) : this.rows;
      return { data: windowed.slice(0, PGRST_MAX_ROWS), error: null as null };
    }
    then<T>(onF: (v: { data: Row[]; error: null }) => T, onR?: (e: unknown) => T) {
      return Promise.resolve(this.result()).then(onF, onR);
    }
  }
  return { from: (table: string) => new Q(tables[table] ?? []) };
}
const BASE_TABLES: Record<string, Row[]> = {
  mfg_sales_order_items: [],
  purchase_order_items: [],
  inventory_balances: [],
  mfg_products: [],
  warehouses: [],
  state_warehouse_mappings: [],
  supplier_material_bindings: [],
  suppliers: [],
  mrp_category_lead_times: [],
  fabric_trackings: [],
  delivery_order_items: [],
  delivery_return_items: [],
  v_inventory_lots_open: [],
};

const opts = { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS };

const line = (id: string, docNo: string, group: string, code: string, qty: number, due: string): Row => ({
  id, doc_no: docNo, item_code: code, description: code, item_group: group, variants: {}, qty,
  warehouse_id: 'PG', line_delivery_date: due, line_no: 1, created_at: '2026-11-24T00:00:00Z', cancelled: false,
  so: { debtor_name: docNo, status: 'IN_PRODUCTION', so_date: '2026-11-24', customer_delivery_date: due, processing_date: '2026-11-25', customer_state: null },
});

const poLine = (group: string, code: string, qty: number, soItemId: string | null): Row => ({
  id: 'poi-042', purchase_order_id: 'po-042', item_code: code, item_group: group, variants: {}, qty, received_qty: 0,
  delivery_date: '2026-12-29', supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: 'PG', so_item_id: soItemId,
  po: {
    po_number: '2990-PO-2612-042', status: 'SUBMITTED', expected_at: '2026-12-29',
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: 'PG', supplier_id: null,
  },
});

const world = (group: string, code: string, category: string) => fakeSb(Object.fromEntries(Object.entries({
  ...BASE_TABLES,
  warehouses: [{ id: 'PG', code: 'PG', name: 'PENANG', is_active: true }],
  mfg_products: [{ id: 'p1', code, name: code, category }],
  mfg_sales_order_items: [
    line('si-109', '2990-SO-2611-109', group, code, 4, '2026-12-20'),
    line('si-158', '2990-SO-2611-158', group, code, 4, '2027-01-03'),
  ],
  purchase_order_items: [poLine(group, code, 4, 'si-158')],
}).map(([t, rows]) => [t, (rows as Row[]).map((r) => ({ company_id: 2, ...r }))])));

const lineOf = (res: Awaited<ReturnType<typeof computeMrp>>, soItemId: string) =>
  res.skus.flatMap((s) => s.lines).find((l) => l.soItemId === soItemId)!;

describe('2990 dining: a PO raised for an SO line covers only that line', () => {
  test('2990-SO-2611-158 is covered by its own PO; the earlier -109, with no PO, is the short one', async () => {
    const res = await computeMrp(world('dining', 'DINING CHAIR', 'DINING') as unknown as SbArg, opts);
    const own = lineOf(res, 'si-158');
    expect(own.poNumber).toBe('2990-PO-2612-042');
    expect(own.shortageQty).toBe(0);
    const other = lineOf(res, 'si-109');
    expect(other.poNumber).toBeNull();
    expect(other.shortageQty).toBe(4);
    expect(res.skus.find((s) => s.itemCode === 'DINING CHAIR')!.shortage).toBe(4);
  });

  test('Houzs reads the same link the same way (company 1 unchanged)', async () => {
    const sb = fakeSb(Object.fromEntries(Object.entries({
      ...BASE_TABLES,
      warehouses: [{ id: 'PG', code: 'PG', name: 'PENANG', is_active: true }],
      mfg_products: [{ id: 'p1', code: 'DINING CHAIR', name: 'DINING CHAIR', category: 'DINING' }],
      mfg_sales_order_items: [
        line('si-109', 'HC-SO-109', 'dining', 'DINING CHAIR', 4, '2026-12-20'),
        line('si-158', 'HC-SO-158', 'dining', 'DINING CHAIR', 4, '2027-01-03'),
      ],
      purchase_order_items: [poLine('dining', 'DINING CHAIR', 4, 'si-158')],
    }).map(([t, rows]) => [t, (rows as Row[]).map((r) => ({ company_id: 1, ...r }))])));
    const res = await computeMrp(sb as unknown as SbArg, { ...opts, companyId: 1 });
    expect(lineOf(res, 'si-158').shortageQty).toBe(0);
    expect(lineOf(res, 'si-109').shortageQty).toBe(4);
  });
});

describe('guard: 2990 bedframe stays pooled', () => {
  test('the PO linked to the later order still goes to the earlier delivery date first', async () => {
    const res = await computeMrp(world('bedframe', 'NOVA-(Q)', 'BEDFRAME') as unknown as SbArg, opts);
    expect(lineOf(res, 'si-109').poNumber).toBe('2990-PO-2612-042');
    expect(lineOf(res, 'si-109').shortageQty).toBe(0);
    expect(lineOf(res, 'si-158').shortageQty).toBe(4);
  });
});

/* OWNER 2026-12-17: 2990 bedframe / sofa bind on a sales order CREATED from
 * 2026-12-17 (c2_order_bound). An older order stays pooled even when a PO is
 * raised for it today. Free stock fills a bound line with no PO, no DS number. */
const FABRIC = { fabricCode: 'KN-01' };
const VK = 'fabriccode=kn-01';
const bedframeWorld = (o: { newOrder: boolean; po: boolean; lots?: Row[]; balances?: Row[]; oldReady?: number }) => fakeSb(Object.fromEntries(Object.entries({
  ...BASE_TABLES,
  warehouses: [{ id: 'PG', code: 'PG', name: 'PENANG', is_active: true }],
  mfg_products: [{ id: 'p1', code: 'NOVA-(Q)', name: 'NOVA-(Q)', category: 'BEDFRAME' }],
  mfg_sales_order_items: [
    { ...line('si-109', '2990-SO-2612-109', 'bedframe', 'NOVA-(Q)', 4, '2026-12-20'), variants: FABRIC, c2_order_bound: false,
      ...(o.oldReady ? { stock_status: 'READY', stock_qty_ready: o.oldReady } : {}) },
    { ...line('si-158', '2990-SO-2612-158', 'bedframe', 'NOVA-(Q)', 4, '2027-01-03'), variants: FABRIC, c2_order_bound: o.newOrder },
  ],
  purchase_order_items: o.po ? [{ ...poLine('bedframe', 'NOVA-(Q)', 4, 'si-158'), variants: FABRIC }] : [],
  inventory_lots: o.lots ?? [],
  inventory_balances: o.balances ?? [],
}).map(([t, rows]) => [t, (rows as Row[]).map((r) => ({ company_id: 2, ...r }))])));

describe('2990 bedframe on an order created from 2026-12-17: its PO covers only it', () => {
  test('the new order is covered by its own PO; the earlier pooled order is short', async () => {
    const res = await computeMrp(bedframeWorld({ newOrder: true, po: true }) as unknown as SbArg, opts);
    expect(lineOf(res, 'si-158').poNumber).toBe('2990-PO-2612-042');
    expect(lineOf(res, 'si-158').shortageQty).toBe(0);
    expect(lineOf(res, 'si-109').poNumber).toBeNull();
    expect(lineOf(res, 'si-109').shortageQty).toBe(4);
  });

  test('an OLD order with a PO raised today stays pooled: the earlier delivery date takes it', async () => {
    const res = await computeMrp(bedframeWorld({ newOrder: false, po: true }) as unknown as SbArg, opts);
    expect(lineOf(res, 'si-109').poNumber).toBe('2990-PO-2612-042');
    expect(lineOf(res, 'si-158').shortageQty).toBe(4);
  });

  test('free stock covers the new bound line with no PO, no DS number; an older order READY on stock keeps it', async () => {
    const lot = { warehouse_id: 'PG', item_code: 'NOVA-(Q)', variant_key: VK, batch_no: null, qty_remaining: 6, received_at: '2026-12-01T00:00:00Z' };
    const res = await computeMrp(bedframeWorld({
      newOrder: true, po: false, oldReady: 4,
      lots: [lot], balances: [{ warehouse_id: 'PG', item_code: 'NOVA-(Q)', variant_key: VK, qty: 6 }],
    }) as unknown as SbArg, opts);
    expect(lineOf(res, 'si-158').stockQty).toBe(2);
    expect(lineOf(res, 'si-158').shortageQty).toBe(2);
    expect(lineOf(res, 'si-109').stockQty).toBe(4);
    expect(lineOf(res, 'si-109').shortageQty).toBe(0);
  });
});
