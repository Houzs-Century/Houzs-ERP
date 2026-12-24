/* FREED BATCHES AND ON-HAND READINESS (owner rulings 2026-12-01).
 *   "The order is cancelled, so obviously no stock is allocated to it; that stock
 *    is naturally free and can be assigned." / "Houzs keeps its batch no, but it
 *    is hard binding."
 * A company-1 bound line is READY only from open lots of its own batch, or of a
 * freed batch (PO line whose sales line is dead) it binds by allocated_batch_no,
 * under its current item + variant, in its own selling warehouse.
 */
import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { computeVariantKey } from '../shared';
import { withArrowAliases } from './fake-postgrest';

type Row = Record<string, any>;

function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    let pendingInsert: Row | Row[] | null = null;
    let cols = '';
    const src = () => (tables[table] ??= []);
    const rows = () => src().filter((r) => filters.every((f) => f(r)));
    const settle = () => {
      if (pendingInsert) {
        const add = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        src().push(...add);
        return { data: add, error: null };
      }
      if (pendingUpdate) {
        const hit = rows();
        for (const r of hit) Object.assign(r, pendingUpdate);
        return { data: hit, error: null };
      }
      return { data: rows().map((r) => withArrowAliases(r, cols)), error: null };
    };
    const builder: any = {
      select: (c?: string) => { cols = c ?? ''; return builder; },
      insert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      upsert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      update: (p: Row) => { pendingUpdate = p; return builder; },
      eq: (c: string, v: unknown) => { filters.push((r) => String(r[c]) === String(v)); return builder; },
      in: (c: string, vs: unknown[]) => { const set = new Set(vs.map(String)); filters.push((r) => set.has(String(r[c]))); return builder; },
      gt: (c: string, v: unknown) => {
        if (c.includes('.')) {
          const [head, tail] = c.split('.') as [string, string];
          filters.push((r) => Array.isArray(r[head]) && r[head].some((e: Row) => Number(e[tail] ?? 0) > Number(v)));
        } else filters.push((r) => Number(r[c] ?? 0) > Number(v));
        return builder;
      },
      not: (c: string, op: string, v: string | null) => {
        if (op === 'is' && v === null) { filters.push((r) => r[c] !== null && r[c] !== undefined); return builder; }
        if (op !== 'in') throw new Error(`fake: unsupported not(${op})`);
        const set = new Set(String(v).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')));
        filters.push((r) => !set.has(String(r[c.includes('.') ? c.split('.').pop()! : c])));
        return builder;
      },
      or: () => builder,
      order: () => builder,
      range: () => builder,
      limit: () => builder,
      maybeSingle: async () => { const s = settle(); return { data: (s.data as Row[])?.[0] ?? null, error: null }; },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
    };
    return builder;
  };
  return { from, tables } as any;
}

const WH = 'WH-MAIN';
const SHOWROOM = 'WH-SHOWROOM';
const CODE = 'JAGER-(Q)';
const RED = { fabricCode: 'RED' };
const BLUE = { fabricCode: 'BLUE' };
const vk = (v: Row) => computeVariantKey('bedframe', v);

type Opts = {
  company?: number;
  bVariants?: Row;
  bWarehouse?: string | null;
  bBatch?: string | null;
  bStatus?: string;
  lots?: Row[];
  ownPoOfB?: boolean;
  extraOrders?: Row[];
  extraLines?: Row[];
  bSalesLocation?: string | null;
  pooled?: Row[];
};

const lot = (batch: string, v: Row, wh = WH, qty = 1, company = 1): Row => ({
  id: `lot-${batch}-${wh}`, company_id: company, warehouse_id: wh, item_code: CODE, variant_key: vk(v),
  batch_no: batch, qty_remaining: qty, received_at: '2026-10-01T00:00:00Z',
});

const world = (o: Opts = {}) => {
  const company = o.company ?? 1;
  return fakeSb({
    stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
    warehouses: [
      { id: WH, code: 'KL', name: 'KL WAREHOUSE', type: 'warehouse', company_id: company },
      { id: SHOWROOM, code: 'KL SR', name: 'KL SHOWROOM', type: 'showroom', company_id: company },
    ],
    state_warehouse_mappings: [],
    mfg_sales_orders: [
      { doc_no: 'SO-A', status: 'CANCELLED', created_at: '2026-09-01T00:00:00Z', customer_delivery_date: '2026-11-01', company_id: company, processing_date: '2026-09-02' },
      { doc_no: 'SO-B', status: 'CONFIRMED', created_at: '2026-10-01T00:00:00Z', customer_delivery_date: '2026-12-10', company_id: company, processing_date: '2026-10-02', sales_location: o.bSalesLocation ?? null },
      ...(o.extraOrders ?? []),
    ],
    mfg_sales_order_items: [
      { id: 'line-A', doc_no: 'SO-A', item_code: CODE, item_group: 'bedframe', variants: RED, qty: 1, warehouse_id: WH,
        stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false, allocated_batch_no: null, company_id: company,
        so: { status: 'CANCELLED' }, po_items: [{ qty: 1, received_qty: 1 }] },
      { id: 'line-B', doc_no: 'SO-B', item_code: CODE, item_group: 'bedframe', variants: o.bVariants ?? RED, qty: 1,
        warehouse_id: o.bWarehouse === undefined ? WH : o.bWarehouse,
        stock_status: o.bStatus ?? 'PENDING', stock_qty_ready: o.bStatus === 'READY' ? 1 : 0, cancelled: false,
        allocated_batch_no: o.bBatch ?? null, company_id: company, so: { status: 'CONFIRMED' },
        po_items: o.ownPoOfB ? [{ qty: 1, received_qty: 1 }] : [] },
      ...(o.extraLines ?? []),
    ],
    mfg_products: [{ code: CODE, category: 'BEDFRAME' }],
    inventory_balances: o.pooled ?? [],
    v_inventory_lots_open: [],
    inventory_lots: o.lots ?? [lot('HC-PO-1', RED)],
    purchase_orders: [
      { id: 'po-1', po_number: 'HC-PO-1', company_id: company },
      { id: 'po-2', po_number: 'HC-PO-2', company_id: company },
    ],
    purchase_order_items: [
      { id: 'poi-1', purchase_order_id: 'po-1', item_code: CODE, so_item_id: 'line-A', received_qty: 1, company_id: company },
      ...(o.ownPoOfB ? [{ id: 'poi-2', purchase_order_id: 'po-2', item_code: CODE, so_item_id: 'line-B', received_qty: 1, company_id: company }] : []),
    ],
    purchase_order_item_allocations: [],
    delivery_orders: [], delivery_order_items: [], delivery_returns: [], delivery_return_items: [],
    mfg_so_audit_log: [], mfg_so_status_changes: [],
  });
};

const line = (sb: any, id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);

describe('rule A: a cancelled order\'s received batch is free and a live hard-bound line binds it', () => {
  test('SO-B, same item + variant and no PO of its own, waits while the freed unit has no DS number (owner 2026-12-16)', async () => {
    const sb = world();
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });

  test('once the freed unit gets a DS number, SO-B binds it automatically (owner 2026-12-16)', async () => {
    const sb = world({ lots: [lot('HC-DS001', RED)] });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
    expect(line(sb, 'line-B').stock_qty_ready).toBe(1);
    expect(line(sb, 'line-B').allocated_batch_no).toBe('HC-DS001');
  });

  test('a DS piece in another warehouse is not bound', async () => {
    const sb = world({ lots: [lot('HC-DS001', RED, SHOWROOM)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('a different variant does not bind it', async () => {
    const sb = world({ bVariants: BLUE });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });

  test('one DS piece serves one line: the queue-first (earlier delivery date) wins', async () => {
    const sb = world({
      lots: [lot('HC-DS001', RED)],
      extraOrders: [{ doc_no: 'SO-C', status: 'CONFIRMED', created_at: '2026-10-05T00:00:00Z', customer_delivery_date: '2026-11-20', company_id: 1, processing_date: '2026-10-06' }],
      extraLines: [{ id: 'line-C', doc_no: 'SO-C', item_code: CODE, item_group: 'bedframe', variants: RED, qty: 1, warehouse_id: WH,
        stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false, allocated_batch_no: null, company_id: 1, so: { status: 'CONFIRMED' }, po_items: [] }],
    });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-C').stock_status).toBe('READY');
    expect(line(sb, 'line-C').allocated_batch_no).toBe('HC-DS001');
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('a freed batch standing in a showroom is not bound', async () => {
    const sb = world({ lots: [lot('HC-PO-1', RED, SHOWROOM)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('a stale freed claim is cleared once the unit is gone', async () => {
    const sb = world({ lots: [], bStatus: 'READY', bBatch: 'HC-PO-1' });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });
});

describe('rule 1: READY from its own PO needs the unit ON HAND', () => {
  test('own unit on hand in its selling warehouse: READY', async () => {
    const sb = world({ ownPoOfB: true, lots: [lot('HC-PO-2', RED)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });

  test('own unit transferred to a showroom: no longer READY', async () => {
    const sb = world({ ownPoOfB: true, bStatus: 'READY', lots: [lot('HC-PO-2', RED, SHOWROOM)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
    expect(line(sb, 'line-B').stock_qty_ready).toBe(0);
  });

  test('own unit repair-returned / adjusted out (no open lot left): no longer READY', async () => {
    const sb = world({ ownPoOfB: true, bStatus: 'READY', lots: [] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });
});

describe('rule 7: a spec change after receipt', () => {
  test('own batch received under the old spec does not light the amended line', async () => {
    const sb = world({ ownPoOfB: true, bStatus: 'READY', bVariants: BLUE, lots: [lot('HC-PO-2', RED)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('but it may bind a DS piece of the new spec', async () => {
    const sb = world({ ownPoOfB: true, bVariants: BLUE, lots: [lot('HC-PO-2', RED), lot('HC-DS001', BLUE)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
    expect(line(sb, 'line-B').allocated_batch_no).toBe('HC-DS001');
  });
});

describe('rule 5: a line with no warehouse takes its order\'s warehouse, like MRP', () => {
  test('company 1: an amendment line with warehouse_id NULL lights from its own unit in the order warehouse', async () => {
    const sb = world({ ownPoOfB: true, bWarehouse: null, bSalesLocation: 'KL', lots: [lot('HC-PO-2', RED)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
  });

  test('company 2: a free-gift line with warehouse_id NULL draws pooled stock of the order warehouse', async () => {
    const sb = world({ company: 2, bWarehouse: null, bSalesLocation: 'KL', lots: [],
      pooled: [{ warehouse_id: WH, item_code: CODE, variant_key: vk(RED), qty: 1, company_id: 2 }] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
  });
});

describe('2990 is unchanged: pooled, and its dedicated PO still lights from received qty', () => {
  test('company 2 never binds a freed batch', async () => {
    const sb = world({ company: 2 });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });

  test('company 2 dedicated PO received with no lot read: still READY', async () => {
    const sb = world({ company: 2, ownPoOfB: true, lots: [] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
  });
});

/* SOFT BINDING (owner 2026-12-02): "Hard binding is the top rule. Below it, the
   2990 rule applies." A stock PO's goods and stock-ins with no PO are pooled
   for company-1 hard-bound lines, matched on a NON-BLANK equal variant only
   (docs/bugs/0572). */
const stockPo = (sb: any, batch: string, opts: { slicedTo?: string } = {}) => {
  sb.tables['purchase_orders'].push({ id: `po-${batch}`, po_number: batch, company_id: sb.tables['mfg_sales_orders'][1].company_id });
  sb.tables['purchase_order_items'].push({ id: `poi-${batch}`, purchase_order_id: `po-${batch}`, item_code: CODE, so_item_id: null, received_qty: 1, company_id: sb.tables['mfg_sales_orders'][1].company_id });
  if (opts.slicedTo) sb.tables['purchase_order_item_allocations'].push({ id: `sl-${batch}`, purchase_order_item_id: `poi-${batch}`, so_item_id: opts.slicedTo, qty: 1, company_id: 1 });
};

describe('soft binding: a stock PO received for stock serves a live line of the same variant', () => {
  test('stock PO bedframe with variant V received, no DS number yet: the live V line is NOT READY (owner 2026-12-16)', async () => {
    const sb = world({ lots: [lot('HC-PO-STK', RED)] });
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('the same stock PO unit given a DS number: READY, allocated_batch_no = the DS number', async () => {
    const sb = world({ lots: [lot('HC-DS002', RED)] });
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
    expect(line(sb, 'line-B').allocated_batch_no).toBe('HC-DS002');
  });

  test('blank variant on the lot: NOT READY', async () => {
    const sb = world({ lots: [lot('HC-PO-STK', {})] });
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('blank variant on both the lot and the line: NOT READY (bug 0572, stock-PO form)', async () => {
    const sb = world({ bVariants: {}, lots: [lot('HC-PO-STK', {})] });
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });

  test('a different variant: NOT READY', async () => {
    const sb = world({ bVariants: BLUE, lots: [lot('HC-PO-STK', RED)] });
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('a stock PO line sliced to a live sales line is not stock', async () => {
    const sb = world({ lots: [lot('HC-PO-STK', RED)] });
    stockPo(sb, 'HC-PO-STK', { slicedTo: 'line-B-other' });
    sb.tables['mfg_sales_order_items'].push({ id: 'line-B-other', doc_no: 'SO-B', item_code: CODE, item_group: 'bedframe', variants: BLUE, qty: 1, warehouse_id: WH,
      stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false, allocated_batch_no: null, company_id: 1, so: { status: 'CONFIRMED' }, po_items: [] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });

  test('a line with its own PO keeps its own batch; DS stock is used only for the remainder', async () => {
    const sb = world({ ownPoOfB: true, lots: [lot('HC-PO-2', RED), lot('HC-DS002', RED)] });
    line(sb, 'line-B').qty = 2;
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('READY');
    expect(line(sb, 'line-B').stock_qty_ready).toBe(2);
    expect(line(sb, 'line-B').allocated_batch_no).toBeNull();
  });

  test('company 2 is unchanged: a stock PO lot alone does not light its line', async () => {
    const sb = world({ company: 2, lots: [lot('HC-PO-STK', RED, WH, 1, 2)] });
    stockPo(sb, 'HC-PO-STK');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });
});

describe('soft binding: a stock-in with no PO (adjustment, stock take) is pooled', () => {
  const noPoLot = (v: Row): Row => ({ ...lot('x', v), id: 'lot-adj', batch_no: null });
  test('an adjustment lot with variant V and no DS number does not light a live line (owner 2026-12-16)', async () => {
    const sb = world({ lots: [noPoLot(RED)] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });
  test('the same lot with a blank variant does not', async () => {
    const sb = world({ bVariants: {}, lots: [noPoLot({})] });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-B').stock_status).toBe('PENDING');
  });
});
