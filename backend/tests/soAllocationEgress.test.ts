import { describe, expect, it } from 'vitest';
import { recomputeSoStockAllocation } from '../src/scm/lib/so-stock-allocation';
import { loadSupplyHolders } from '../src/scm/lib/hard-bound-batch-binding';
import { VARIANT_SPEC_FIELDS, computeVariantKey } from '../src/scm/shared/variant-key';
import { makeFakePostgrest, type Relationship, type Row } from './fakePostgrest';

const RELATIONSHIPS: Relationship[] = [
  { child: 'mfg_sales_order_items', childCol: 'doc_no', parent: 'mfg_sales_orders', parentCol: 'doc_no' },
  { child: 'delivery_order_items', childCol: 'so_item_id', parent: 'mfg_sales_order_items', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'delivery_order_id', parent: 'delivery_orders', parentCol: 'id' },
  { child: 'purchase_order_items', childCol: 'so_item_id', parent: 'mfg_sales_order_items', parentCol: 'id' },
  { child: 'purchase_order_items', childCol: 'purchase_order_id', parent: 'purchase_orders', parentCol: 'id' },
  { child: 'purchase_order_item_allocations', childCol: 'purchase_order_item_id', parent: 'purchase_order_items', parentCol: 'id' },
  { child: 'grn_items', childCol: 'grn_id', parent: 'grns', parentCol: 'id' },
];

const spec = (fabricCode: string) => ({ fabricCode, divanHeight: '8"', legHeight: '2"', gap: '16"', remarkToFactory: 'x'.repeat(300) });
const KEY_A = 'fabriccode=a-1|gap=16"|divanheight=8"|legheight=2"';

function fixture(finishedOrders: number): Record<string, Row[]> {
  const orders: Row[] = [];
  const lines: Row[] = [];
  const pos: Row[] = [];
  const poLines: Row[] = [];
  const lots: Row[] = [];
  const order = (doc: string, company: number, date: string, status = 'CONFIRMED') => orders.push({
    doc_no: doc, status, created_at: '2026-08-01T00:00:00Z', customer_delivery_date: date,
    company_id: company, processing_date: '2026-08-01', generation: 1,
  });
  const line = (doc: string, code: string, group: string, qty: number, extra: Row = {}) => lines.push({
    id: `${doc}-L`, doc_no: doc, item_code: code, item_group: group, variants: spec('A-1'), qty,
    warehouse_id: 'WH1', stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false,
    allocated_batch_no: null, c2_order_bound: null, line_delivery_date: date0, line_delivery_date_overridden: false,
    company_id: orders.find((o) => o.doc_no === doc)!.company_id, ...extra,
  });
  const date0 = '2026-09-01';
  const po = (no: string, company: number, soItemId: string | null, code: string, qty: number, received: number, fabric = 'A-1') => {
    pos.push({ id: `id-${no}`, po_number: no, status: received >= qty ? 'RECEIVED' : 'SUBMITTED', company_id: company });
    poLines.push({
      id: `poi-${no}`, purchase_order_id: `id-${no}`, so_item_id: soItemId, item_code: code, item_group: 'bedframe',
      variants: spec(fabric), qty, received_qty: received, company_id: company,
    });
  };
  const lot = (batch: string, company: number, code: string, qty: number) => lots.push({
    id: `lot-${batch}`, company_id: company, warehouse_id: 'WH1', item_code: code, variant_key: KEY_A,
    batch_no: batch, qty_remaining: qty, received_at: '2026-07-20T00:00:00Z',
  });

  order('OWN', 1, '2026-09-01'); line('OWN', 'BED', 'bedframe', 1); po('PO-OWN', 1, 'OWN-L', 'BED', 1, 1); lot('PO-OWN', 1, 'BED', 1);
  order('PART', 1, '2026-09-02'); line('PART', 'BED', 'bedframe', 3); po('PO-PART', 1, 'PART-L', 'BED', 3, 3); lot('PO-PART', 1, 'BED', 2);
  order('RESPEC', 1, '2026-09-03'); line('RESPEC', 'BED', 'bedframe', 1); po('PO-RESPEC', 1, 'RESPEC-L', 'BED', 1, 1, 'B-9'); lot('PO-RESPEC', 1, 'BED', 1);
  order('WAIT', 1, '2026-09-04'); line('WAIT', 'BED', 'bedframe', 1); po('PO-WAIT', 1, 'WAIT-L', 'BED', 1, 0);
  order('DEAD', 1, '2026-08-01', 'CANCELLED'); line('DEAD', 'BED', 'bedframe', 1); po('PO-DEAD', 1, 'DEAD-L', 'BED', 1, 1); lot('PO-DEAD', 1, 'BED', 1);
  order('C2', 2, '2026-09-01'); line('C2', 'BED2', 'bedframe', 2); po('PO-C2', 2, 'C2-L', 'BED2', 2, 1);
  order('C2B', 2, '2026-09-02'); line('C2B', 'BED3', 'bedframe', 1, { c2_order_bound: true }); po('PO-C2B', 2, 'C2B-L', 'BED3', 3, 3); lot('PO-C2B', 2, 'BED3', 3);
  order('C2POOL', 2, '2026-09-03'); line('C2POOL', 'BED3', 'bedframe', 3, { c2_order_bound: true });
  for (let i = 0; i < finishedOrders; i++) {
    const doc = `FIN-${String(i).padStart(4, '0')}`;
    order(doc, 1, '2026-08-01', 'DELIVERED'); line(doc, 'BED', 'bedframe', 1); po(`PO-${doc}`, 1, `${doc}-L`, 'BED', 1, 1);
  }

  return {
    mfg_sales_orders: orders,
    mfg_sales_order_items: lines,
    mfg_products: ['BED', 'BED2', 'BED3'].map((code) => ({ code, category: 'BEDFRAME' })),
    delivery_orders: [{ id: 'DO-LIVE', status: 'DELIVERED' }, { id: 'DO-DRAFT', status: 'CANCELLED' }],
    delivery_order_items: [
      { id: 'DOI-1', so_item_id: 'PART-L', qty: 1, delivery_order_id: 'DO-LIVE' },
      { id: 'DOI-2', so_item_id: 'PART-L', qty: 1, delivery_order_id: 'DO-DRAFT' },
    ],
    purchase_orders: pos,
    purchase_order_items: poLines,
    inventory_lots: lots,
    v_inventory_lots_open: [],
    inventory_balances: [],
    stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
  };
}

const sweep = async (finishedOrders: number) => {
  const db = makeFakePostgrest(fixture(finishedOrders), RELATIONSHIPS);
  const result = await recomputeSoStockAllocation(db as never);
  expect(result.reason).toBeUndefined();
  return db;
};

describe('the allocation sweep a Sales Order line edit triggers', () => {
  it('decides the same stock for every kind of line', async () => {
    const db = await sweep(400);
    const state = Object.fromEntries(db.tables.mfg_sales_order_items!
      .filter((l) => !String(l.id).startsWith('FIN-'))
      .map((l) => [l.id, [l.stock_status, l.stock_qty_ready, l.allocated_batch_no]]));
    expect(state).toEqual({
      'OWN-L': ['READY', 1, null],
      'PART-L': ['READY', 2, null],
      'RESPEC-L': ['PENDING', 0, null],
      'WAIT-L': ['PENDING', 0, null],
      'DEAD-L': ['PENDING', 0, null],
      'C2-L': ['PARTIAL', 1, null],
      'C2B-L': ['READY', 1, null],
      'C2POOL-L': ['PARTIAL', 2, 'PO-C2B'],
    });
  });

  it('reads no more purchase lines when more orders are finished', async () => {
    const few = await sweep(1);
    const many = await sweep(400);
    expect(many.readBytes.get('purchase_order_items')).toBe(few.readBytes.get('purchase_order_items'));
  });

  it('carries the specification of a live line once', async () => {
    const db = await sweep(1);
    const live = db.tables.mfg_sales_order_items!.filter((l) => !/^(FIN|DEAD)-/.test(String(l.id)));
    const specBytes = live.reduce((n, l) => n + JSON.stringify(l.variants).length, 0);
    expect(db.readBytes.get('mfg_sales_order_items')).toBeLessThan(specBytes * 2);
  });

  it('reads none of the free text stored beside the specification', async () => {
    const bytes = async (remark: string) => {
      const rows = fixture(1);
      for (const l of rows.mfg_sales_order_items!) l.variants = { ...(l.variants as object), remarkToFactory: remark };
      const db = makeFakePostgrest(rows, RELATIONSHIPS);
      await recomputeSoStockAllocation(db as never);
      return db.readBytes.get('mfg_sales_order_items');
    };
    expect(await bytes('x'.repeat(3000))).toBe(await bytes(''));
  });
});

describe('the narrowed specification read', () => {
  it('names every field the stock bucket key reads', () => {
    const read = new Set<string>();
    const spy = new Proxy({}, { get: (_, key) => { read.add(String(key)); return undefined; } });
    for (const group of ['sofa', 'bedframe', 'fabric_accessory']) computeVariantKey(group, spy);
    expect([...read].filter((k) => !(VARIANT_SPEC_FIELDS as readonly string[]).includes(k))).toEqual([]);
  });

  it('keeps free text out of the supply holder read', async () => {
    const holder = async (remark: string) => {
      const rows = fixture(0);
      for (const l of rows.mfg_sales_order_items!) l.variants = { ...(l.variants as object), remarkToFactory: remark };
      const db = makeFakePostgrest(rows, RELATIONSHIPS);
      const held = await loadSupplyHolders(db as never, 1, ['OWN-L']);
      return { key: held.get('OWN-L')?.variantKey, bytes: db.readBytes.get('mfg_sales_order_items') };
    };
    const long = await holder('x'.repeat(3000));
    expect(long.key).toBe(KEY_A);
    expect(long).toEqual(await holder(''));
  });
});
