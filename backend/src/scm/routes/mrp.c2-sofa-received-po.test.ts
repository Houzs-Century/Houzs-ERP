import { describe, expect, test } from 'vitest';
import { computeMrp, mrpStockAssignment, stockAssignmentKey } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { parsePgrestInList } from '../lib/pgrest-in-list';

type Row = Record<string, unknown>;
type SbArg = Parameters<typeof computeMrp>[0];

function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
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
    then<T>(onF: (v: { data: Row[]; error: null }) => T, onR?: (e: unknown) => T) {
      const data = this.window ? this.rows.slice(this.window[0], this.window[1] + 1) : this.rows;
      return Promise.resolve({ data, error: null as null }).then(onF, onR);
    }
  }
  return { from: (table: string) => new Q(tables[table] ?? []) };
}

const KL = 'kl-wh';
const SO = '2990-SO-2609-030';
const PO = '2990-PO-2611-131';
const soVariants = { fabricCode: 'BROWNIE-03', seatHeight: '37', legHeight: '6"' };
const poVariants = { fabricCode: 'BROWNIE-02', seatHeight: '37', legHeight: '6"' };
const lotVkey = 'fabriccode=brownie-02|seatheight=37|legheight=6"';

const soLine = (id: string, code: string, lineNo: number): Row => ({
  id, doc_no: SO, item_code: code, description: code, item_group: 'sofa', variants: soVariants, qty: 1,
  warehouse_id: KL, line_delivery_date: null, line_no: lineNo, created_at: '2026-09-20T00:39:19Z',
  cancelled: false, allocated_batch_no: null, stock_status: 'READY', stock_qty_ready: 1,
  so: {
    debtor_name: 'TEST CUSTOMER', status: 'READY_TO_SHIP', so_date: '2026-09-20',
    customer_delivery_date: '2026-12-29', processing_date: '2026-11-20', customer_state: null,
  },
});

const poLine = (id: string, code: string, soItemId: string | null): Row => ({
  id, purchase_order_id: 'po-131', item_code: code, item_group: 'sofa', variants: poVariants, qty: 1, received_qty: 1,
  delivery_date: '2026-12-11', supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: KL, so_item_id: soItemId,
  po: {
    po_number: PO, status: 'RECEIVED', expected_at: '2026-12-11',
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: KL, supplier_id: 'armani',
  },
});

const lot = (code: string): Row => ({
  warehouse_id: KL, item_code: code, variant_key: lotVkey, batch_no: PO, qty_remaining: 1,
  received_at: '2026-12-04T04:27:10Z',
});

type World = { linked?: boolean; lots?: Row[]; c2Bound?: boolean; shippedHeadrest?: boolean; unlinkedHeadrest?: boolean; extraLots?: Row[] };
const world = ({ linked = true, lots, c2Bound = false, shippedHeadrest = false, unlinkedHeadrest = false, extraLots = [] }: World) => fakeSb(Object.fromEntries(Object.entries({
  warehouses: [{ id: KL, code: 'KL WAREHOUSE', name: 'BALAKONG WAREHOUSE', is_active: true }],
  mfg_products: [
    { id: 'p-2s', code: 'ANNSA-2S', name: 'SOFA ANNSA 2S', category: 'SOFA' },
    { id: 'p-hr', code: 'ANNSA-HEADREST', name: 'SOFA ANNSA HEADREST', category: 'SOFA' },
  ],
  mfg_sales_order_items: [
    soLine('si-2s', 'ANNSA-2S', 0),
    { ...soLine('si-hr1', 'ANNSA-HEADREST', 1), ...(shippedHeadrest ? { qty: 2 } : {}) },
    soLine('si-hr2', 'ANNSA-HEADREST', 2),
  ].map((r) => ({ ...r, c2_order_bound: c2Bound })),
  delivery_orders: shippedHeadrest ? [{ id: 'do-1', do_number: 'DO-1', status: 'DISPATCHED', so_doc_no: SO }] : [],
  delivery_order_items: shippedHeadrest ? [{ id: 'doi-1', delivery_order_id: 'do-1', so_item_id: 'si-hr1', item_code: 'ANNSA-HEADREST', qty: 1, do: { status: 'DISPATCHED' } }] : [],
  purchase_order_items: [
    poLine('poi-1', 'ANNSA-2S', linked ? 'si-2s' : null),
    poLine('poi-2', 'ANNSA-HEADREST', linked ? 'si-hr1' : null),
    poLine('poi-3', 'ANNSA-HEADREST', linked && !unlinkedHeadrest ? 'si-hr2' : null),
  ],
  inventory_balances: [
    { item_code: 'ANNSA-2S', warehouse_id: KL, variant_key: lotVkey, qty: 1 },
    { item_code: 'ANNSA-HEADREST', warehouse_id: KL, variant_key: lotVkey, qty: 2 },
  ],
  v_inventory_lots_open: [...(lots ?? [lot('ANNSA-2S'), lot('ANNSA-HEADREST'), lot('ANNSA-HEADREST')]), ...extraLots],
}).map(([t, rows]) => [t, (rows as Row[]).map((r) => ({ company_id: 2, ...r }))])));

const opts = { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS };

describe('2990 sofa set: the PO raised for it is received (2990-SO-2609-030 / 2990-PO-2611-131)', () => {
  test('MRP reads the set as stock, the way the allocator holds it READY, after the SO was amended BROWNIE-02 -> BROWNIE-03', async () => {
    const res = await computeMrp(world({}) as unknown as SbArg, opts);
    const sets = res.sofaSets.filter((s) => s.soDocNo === SO);
    expect(sets).toHaveLength(3);
    for (const s of sets) {
      expect(s.shortageQty).toBe(0);
      expect(s.stockQty).toBe(1);
      expect(s.poNumber).toBeNull();
      expect(s.batchNo).toBe(PO);
    }
    expect(res.totals.sofaSetShortageCount).toBe(0);
    const held = mrpStockAssignment(res).get(stockAssignmentKey(KL, 'ANNSA-HEADREST', lotVkey));
    expect(held?.assigned).toBe(2);
    expect(held?.claims.map((c) => c.soDocNo)).toEqual([SO]);
    expect(mrpStockAssignment(res).get(stockAssignmentKey(KL, 'ANNSA-2S', lotVkey))?.assigned).toBe(1);
  });

  test('guard: received goods not raised for this order do not cover a different variant', async () => {
    const res = await computeMrp(world({ linked: false }) as unknown as SbArg, opts);
    const sets = res.sofaSets.filter((s) => s.soDocNo === SO);
    expect(sets.map((s) => s.shortageQty)).toEqual([1, 1, 1]);
  });

  const shortByLine = async (w: World): Promise<Record<string, number>> => {
    const res = await computeMrp(world(w) as unknown as SbArg, opts);
    return Object.fromEntries(res.sofaSets.map((s) => [s.soItemId, s.shortageQty]));
  };

  test('goods received then gone from stock are still short', async () => {
    expect(await shortByLine({ lots: [] })).toEqual({ 'si-2s': 1, 'si-hr1': 1, 'si-hr2': 1 });
  });

  test('only the units still in the PO lots count', async () => {
    const short = await shortByLine({ lots: [lot('ANNSA-2S'), lot('ANNSA-HEADREST')] });
    expect(short['si-2s']).toBe(0);
    expect(short['si-hr1']! + short['si-hr2']!).toBe(1);
  });

  test('units the line already shipped are not counted a second time', async () => {
    expect((await shortByLine({ shippedHeadrest: true }))['si-hr1']).toBe(1);
  });

  test('a module with no received PO is short, never filled from another batch', async () => {
    const other = { ...lot('ANNSA-HEADREST'), batch_no: '2990-PO-2612-900', variant_key: 'fabriccode=brownie-03|seatheight=37|legheight=6"' };
    expect(await shortByLine({ unlinkedHeadrest: true, extraLots: [other] })).toEqual({ 'si-2s': 0, 'si-hr1': 0, 'si-hr2': 1 });
  });

  test('an order created from 2026-12-17 binds like Houzs: the old colour does not cover it, as in the allocator', async () => {
    expect(await shortByLine({ c2Bound: true })).toEqual({ 'si-2s': 1, 'si-hr1': 1, 'si-hr2': 1 });
  });
});
