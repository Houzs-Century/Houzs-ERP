import { describe, expect, test } from 'vitest';
import { boundStockTaken, cnBoundStockCheck, loadBatchHolders, type BucketLot } from './cn-hard-bound-guard';

type Row = Record<string, unknown>;

function fakeSb(tables: Record<string, Row[]>, fail: string | null = null) {
  class Q {
    rows: Row[];
    table: string;
    constructor(t: string, rows: Row[]) { this.table = t; this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    order() { return this; }
    range() { return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
    gt(col: string, val: number) { this.rows = this.rows.filter((r) => Number(r[col]) > val); return this; }
    then<T>(onF: (v: { data: Row[] | null; error: { message: string } | null }) => T) {
      const v = this.table === fail ? { data: null, error: { message: 'boom' } } : { data: this.rows, error: null };
      return Promise.resolve(v).then(onF);
    }
  }
  return { from: (t: string) => new Q(t, tables[t] ?? []) };
}

const WH = 'wh-balakong';
const lot = (over: Partial<BucketLot>): BucketLot => ({
  lotId: 'lot', warehouseId: WH, itemCode: 'BF-QUEEN', variantKey: '', batchNo: null,
  qtyRemaining: 1, receivedAt: '2026-11-01T00:00:00Z', unitCostSen: 50000, ...over,
});

function world(opts: { companyId: number; itemGroup: string; itemCode?: string; soStatus?: string; deliveredQty?: number }): Record<string, Row[]> {
  const itemCode = opts.itemCode ?? 'BF-QUEEN';
  return {
    v_inventory_lots_open: [
      { id: 'lot-bound', warehouse_id: WH, item_code: itemCode, variant_key: '', batch_no: 'HC-PO-1', qty_remaining: 1, received_at: '2026-11-01T00:00:00Z', unit_cost_sen: 50000 },
    ],
    purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-1', company_id: opts.companyId }],
    purchase_order_items: [{ id: 'poi-1', purchase_order_id: 'po-1', so_item_id: 'soi-b', item_code: itemCode, received_qty: 1 }],
    purchase_order_item_allocations: [],
    mfg_sales_order_items: [{ id: 'soi-b', doc_no: 'HC-SO-B', qty: 1, cancelled: false, item_group: opts.itemGroup, item_code: itemCode, company_id: opts.companyId }],
    mfg_sales_orders: [{ doc_no: 'HC-SO-B', status: opts.soStatus ?? 'CONFIRMED', company_id: opts.companyId }],
    delivery_order_items: opts.deliveredQty ? [{ so_item_id: 'soi-b', qty: opts.deliveredQty, delivery_order_id: 'do-1' }] : [],
    delivery_orders: [{ id: 'do-1', status: 'DELIVERED' }],
  };
}

const out = (over: Partial<{ batchNo: string | null; qty: number; itemCode: string }> = {}) => ({
  warehouseId: WH, itemCode: 'BF-QUEEN', variantKey: '', batchNo: null, qty: 1, ...over,
});

describe('boundStockTaken', () => {
  const holder = { batchNo: 'HC-PO-1', itemCode: 'BF-QUEEN', poItemId: 'poi-1', receivedQty: 1, soDocNo: 'HC-SO-B', owedQty: 1 };

  test('plain FIFO reaching an older bound lot is a take, named by its sales order', () => {
    const lots = [lot({ lotId: 'bound', batchNo: 'HC-PO-1', receivedAt: '2026-10-01T00:00:00Z' }), lot({ lotId: 'free' })];
    expect(boundStockTaken([out()], lots, [holder], [])).toEqual([{ itemCode: 'BF-QUEEN', batchNo: 'HC-PO-1', qty: 1, ownerSoDocNos: ['HC-SO-B'] }]);
  });

  test('FIFO that stops at a free lot takes nothing bound', () => {
    const lots = [lot({ lotId: 'free', receivedAt: '2026-10-01T00:00:00Z' }), lot({ lotId: 'bound', batchNo: 'HC-PO-1' })];
    expect(boundStockTaken([out()], lots, [holder], [])).toEqual([]);
  });

  test('the loaner own sales order may take its own bound goods', () => {
    expect(boundStockTaken([out({ batchNo: 'HC-PO-1' })], [lot({ batchNo: 'HC-PO-1' })], [holder], ['HC-SO-B'])).toEqual([]);
  });

  test('units of the batch beyond what its owners still need are free', () => {
    const lots = [lot({ lotId: 'b1', batchNo: 'HC-PO-1', qtyRemaining: 3 })];
    expect(boundStockTaken([out({ qty: 2, batchNo: 'HC-PO-1' })], lots, [holder], [])).toEqual([]);
    expect(boundStockTaken([out({ qty: 3, batchNo: 'HC-PO-1' })], lots, [holder], [])[0]?.qty).toBe(1);
  });
});

describe('loadBatchHolders', () => {
  test('company 2 binds DINING only: a 2990 sofa line holds nothing', async () => {
    const dining = await loadBatchHolders(fakeSb(world({ companyId: 2, itemGroup: 'dining' })), 2, ['HC-PO-1'], ['BF-QUEEN']);
    expect(dining.ok && dining.rows.map((r) => r.soDocNo)).toEqual(['HC-SO-B']);
    const sofa = await loadBatchHolders(fakeSb(world({ companyId: 2, itemGroup: 'sofa' })), 2, ['HC-PO-1'], ['BF-QUEEN']);
    expect(sofa.ok && sofa.rows).toEqual([]);
  });

  test('a delivered or cancelled order no longer holds', async () => {
    const delivered = await loadBatchHolders(fakeSb(world({ companyId: 1, itemGroup: 'bedframe', deliveredQty: 1 })), 1, ['HC-PO-1'], ['BF-QUEEN']);
    expect(delivered.ok && delivered.rows[0]?.owedQty).toBe(0);
    const cancelled = await loadBatchHolders(fakeSb(world({ companyId: 1, itemGroup: 'bedframe', soStatus: 'CANCELLED' })), 1, ['HC-PO-1'], ['BF-QUEEN']);
    expect(cancelled.ok && cancelled.rows).toEqual([]);
  });

  test('a stock PO line holds through its allocation slice', async () => {
    const w = world({ companyId: 1, itemGroup: 'fabric_accessory' });
    w.purchase_order_items = [{ id: 'poi-1', purchase_order_id: 'po-1', so_item_id: null, item_code: 'BF-QUEEN', received_qty: 1 }];
    w.purchase_order_item_allocations = [{ purchase_order_item_id: 'poi-1', so_item_id: 'soi-b', company_id: 1 }];
    const got = await loadBatchHolders(fakeSb(w), 1, ['HC-PO-1'], ['BF-QUEEN']);
    expect(got.ok && got.rows.map((r) => r.soDocNo)).toEqual(['HC-SO-B']);
  });
});

describe('cnBoundStockCheck', () => {
  test('a Consignment Note against a lot bound to another customer is refused, naming the SO', async () => {
    const got = await cnBoundStockCheck(fakeSb(world({ companyId: 1, itemGroup: 'bedframe' })), { companyId: 1, outs: [out({ batchNo: 'HC-PO-1' })], ownSoDocNos: [] });
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.error).toBe('cn_takes_bound_stock');
    expect(got.message).toContain('HC-SO-B');
    expect(got.message).toContain('HC-PO-1');
  });

  test('an unbound lot (accessory line, pooled) goes through', async () => {
    const got = await cnBoundStockCheck(fakeSb(world({ companyId: 1, itemGroup: 'accessory' })), { companyId: 1, outs: [out({ batchNo: 'HC-PO-1' })], ownSoDocNos: [] });
    expect(got).toEqual({ ok: true });
  });

  test('a lot with no batch is free stock', async () => {
    const w = world({ companyId: 1, itemGroup: 'bedframe' });
    w.v_inventory_lots_open = [{ ...w.v_inventory_lots_open![0]!, batch_no: null }];
    expect(await cnBoundStockCheck(fakeSb(w), { companyId: 1, outs: [out()], ownSoDocNos: [] })).toEqual({ ok: true });
  });

  test('a failed read refuses rather than guessing', async () => {
    const got = await cnBoundStockCheck(fakeSb(world({ companyId: 1, itemGroup: 'bedframe' }), 'purchase_orders'), { companyId: 1, outs: [out()], ownSoDocNos: [] });
    expect(got.ok === false && got.error).toBe('cn_bound_check_failed');
  });
});
