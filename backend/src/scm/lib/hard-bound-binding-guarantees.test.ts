/* HARD AND SOFT BINDING COEXIST (owner 2026-12-02): "Hard binding is the top
 * rule. Below it, the 2990 rule applies." The guarantees that make the two tiers
 * safe together, one test each:
 *   1. no unit counts for two lines;
 *   2. a soft-bound line keeps its units across sweeps (sticky, both companies);
 *   3. a line's own PO goods never go to soft binding;
 *   4. the stored allocator and MRP answer the same for the same data;
 *   5. a blank variant, or another warehouse, never matches.
 */
import { describe, expect, test } from 'vitest';
import { bindHardBoundBatches, freeBatchKey, type BindLine, type BatchLot } from './hard-bound-batch-binding';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { computeMrp } from '../routes/mrp';
import { NO_BUFFERS } from './lead-time';
import { computeVariantKey } from '../shared';

type Row = Record<string, any>;

const RED = 'fabriccode=red';
const bl = (id: string, over: Partial<BindLine> = {}): BindLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2026-12-01', itemCode: 'BF', variantKey: RED, warehouseId: 'W1',
  need: 1, ownBatches: [], currentBatch: null, heldQty: 0, poQty: 0, ...over,
});
const lt = (batchNo: string | null, qty: number, over: Partial<BatchLot> = {}): BatchLot => ({
  warehouseId: 'W1', itemCode: 'BF', variantKey: RED, batchNo, qty, receivedAt: '2026-10-01', ...over,
});

describe('1. no unit counts for two lines', () => {
  test('hard claims come off first; soft binding sees only the remainder', () => {
    const out = bindHardBoundBatches({
      lines: [bl('soft-early', { deliveryDate: '2026-11-01', need: 2 }), bl('owner', { deliveryDate: '2026-12-30', need: 2, ownBatches: ['PO-OWN'] })],
      lots: [lt('PO-OWN', 2), lt(null, 1)],
      freeCap: new Map(),
      poBatches: new Set(['PO-OWN']),
    });
    expect(out.get('owner')).toEqual({ qtyReady: 2, batchNo: 'PO-OWN', via: 'own' });
    expect(out.get('soft-early')?.qtyReady).toBe(1);
    const total = [...out.values()].reduce((t, b) => t + b.qtyReady, 0);
    expect(total).toBe(3);
  });
});

describe('2. sticky: a soft-bound line keeps its units', () => {
  test('an older order keyed in later does not take them', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { deliveryDate: '2026-12-20', heldQty: 1, currentBatch: 'TAKE-1' }), bl('older', { deliveryDate: '2026-11-01' })],
      lots: [lt('TAKE-1', 1)],
      freeCap: new Map(),
      poBatches: new Set(),
    });
    expect(out.get('held')?.qtyReady).toBe(1);
    expect(out.get('older')?.qtyReady).toBe(0);
  });
  test('the goods leaving releases it', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { heldQty: 1, currentBatch: 'TAKE-1' })], lots: [], freeCap: new Map(), poBatches: new Set(),
    });
    expect(out.get('held')?.qtyReady).toBe(0);
  });
  test('a hard binding claiming that exact batch wins', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { heldQty: 1, currentBatch: 'PO-X' }), bl('owner', { deliveryDate: '2026-12-31', ownBatches: ['PO-X'] })],
      lots: [lt('PO-X', 1)],
      freeCap: new Map([[freeBatchKey('PO-X', 'BF'), 1]]),
      poBatches: new Set(['PO-X']),
    });
    expect(out.get('owner')?.qtyReady).toBe(1);
    expect(out.get('held')?.qtyReady).toBe(0);
  });
  test('a variant change releases it (the held batch holds no unit of the new spec)', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { heldQty: 1, currentBatch: 'TAKE-1', variantKey: 'fabriccode=blue' }), bl('other', { deliveryDate: '2026-12-31' })],
      lots: [lt('TAKE-1', 1)],
      freeCap: new Map(),
      poBatches: new Set(),
    });
    expect(out.get('held')?.qtyReady).toBe(0);
    expect(out.get('other')?.qtyReady).toBe(1);
  });
});

describe('3. own PO goods never go to soft binding', () => {
  test('a PO batch with no free received qty is never pooled, even with its owner absent from the sweep', () => {
    const out = bindHardBoundBatches({ lines: [bl('other')], lots: [lt('PO-OWN', 3)], freeCap: new Map(), poBatches: new Set(['PO-OWN']) });
    expect(out.get('other')?.qtyReady).toBe(0);
  });
});

describe('5. blank variant and other warehouse never match', () => {
  test('blank on the line', () => {
    const out = bindHardBoundBatches({ lines: [bl('a', { variantKey: '' })], lots: [lt(null, 1, { variantKey: '' })], freeCap: new Map(), poBatches: new Set() });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
  test('blank on the lot', () => {
    const out = bindHardBoundBatches({ lines: [bl('a')], lots: [lt(null, 1, { variantKey: '' })], freeCap: new Map(), poBatches: new Set() });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
  test('another warehouse', () => {
    const out = bindHardBoundBatches({ lines: [bl('a')], lots: [lt(null, 1, { warehouseId: 'W2' })], freeCap: new Map(), poBatches: new Set() });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
});

function fakeSb(tables: Record<string, Row[]>) {
  const at = (r: Row, c: string): unknown => c.split('.').reduce<any>((o, k) => (Array.isArray(o) ? o[0] : o)?.[k], r);
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    const src = () => (tables[table] ??= []);
    const rows = () => src().filter((r) => filters.every((f) => f(r)));
    const settle = () => {
      if (pendingUpdate) { const hit = rows(); for (const r of hit) Object.assign(r, pendingUpdate); return { data: hit, error: null }; }
      return { data: rows(), error: null };
    };
    const inList = (c: string, vs: unknown[]) => { const set = new Set(vs.map(String)); filters.push((r) => set.has(String(at(r, c)))); };
    const builder: any = {
      select: () => builder,
      insert: () => builder,
      upsert: () => builder,
      update: (p: Row) => { pendingUpdate = p; return builder; },
      eq: (c: string, v: unknown) => { filters.push((r) => String(at(r, c)) === String(v)); return builder; },
      in: (c: string, vs: unknown[]) => { inList(c, vs); return builder; },
      filter: (c: string, op: string, v: string) => {
        if (op !== 'in') throw new Error(`fake: filter(${op})`);
        inList(c, String(v).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')));
        return builder;
      },
      is: (c: string, v: unknown) => { filters.push((r) => (at(r, c) ?? null) === v); return builder; },
      gt: (c: string, v: unknown) => {
        if (c.includes('.')) {
          const [head, tail] = c.split('.') as [string, string];
          filters.push((r) => Array.isArray(r[head]) && r[head].some((e: Row) => Number(e[tail] ?? 0) > Number(v)));
        } else filters.push((r) => Number(r[c] ?? 0) > Number(v));
        return builder;
      },
      not: (c: string, op: string, v: string | null) => {
        if (op === 'is' && v === null) { filters.push((r) => at(r, c) !== null && at(r, c) !== undefined); return builder; }
        if (op !== 'in') throw new Error(`fake: unsupported not(${op})`);
        const set = new Set(String(v).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')));
        filters.push((r) => !set.has(String(at(r, c))));
        return builder;
      },
      or: () => builder,
      order: () => builder,
      range: () => builder,
      limit: () => builder,
      maybeSingle: async () => { const s = settle(); return { data: (s.data as Row[])?.[0] ?? null, error: null }; },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
    };
    return builder;
  };
  return { from, tables } as any;
}

const CODE = 'JAGER-(Q)';
const vk = (v: Row) => computeVariantKey('bedframe', v);
const so = (docNo: string, due: string, company: number): Row => ({
  doc_no: docNo, status: 'CONFIRMED', created_at: '2026-10-01T00:00:00Z', customer_delivery_date: due, amended_delivery_date: null,
  company_id: company, processing_date: '2026-10-02', on_hold: false, debtor_name: docNo, so_date: '2026-10-01', customer_state: null, sales_location: null,
});
const soLine = (id: string, order: Row, variants: Row, status = 'PENDING'): Row => ({
  id, doc_no: order.doc_no, item_code: CODE, description: CODE, item_group: 'bedframe', variants, qty: 1, warehouse_id: 'WH',
  line_delivery_date: null, line_delivery_date_overridden: false, line_no: 1, created_at: '2026-10-01T00:00:00Z',
  stock_status: status, stock_qty_ready: status === 'PENDING' ? 0 : 1, cancelled: false, allocated_batch_no: null, company_id: order.company_id,
  so: { ...order }, po_items: [],
});

const sharedWorld = (company: number, extra: { lines: Row[]; orders: Row[]; lots?: Row[]; balances?: Row[]; poItems?: Row[]; pos?: Row[] }) => fakeSb({
  stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
  warehouses: [{ id: 'WH', code: 'KL', name: 'KL WAREHOUSE', type: 'warehouse', is_active: true, company_id: company }],
  state_warehouse_mappings: [],
  mfg_sales_orders: extra.orders,
  mfg_sales_order_items: extra.lines,
  mfg_products: [{ id: 'p1', code: CODE, name: CODE, category: 'BEDFRAME', company_id: company }],
  inventory_balances: extra.balances ?? [],
  v_inventory_lots_open: [],
  inventory_lots: extra.lots ?? [],
  purchase_orders: extra.pos ?? [],
  purchase_order_items: extra.poItems ?? [],
  purchase_order_item_allocations: [],
  supplier_material_bindings: [], suppliers: [], mrp_category_lead_times: [], mrp_supplier_category_lead_times: [], fabric_trackings: [],
  delivery_orders: [], delivery_order_items: [], delivery_returns: [], delivery_return_items: [],
  mfg_so_audit_log: [], mfg_so_status_changes: [],
});

describe('4. the allocator and MRP give the same answer for the same data', () => {
  test('a stock PO bedframe of variant V: the allocator lights the V line, MRP plans no purchase for it', async () => {
    const order = so('SO-V', '2026-12-10', 1);
    const sb = sharedWorld(1, {
      orders: [order],
      lines: [soLine('line-V', order, { fabricCode: 'RED' })],
      lots: [{ id: 'lot-stk', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-PO-STK', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
      pos: [{ id: 'po-stk', po_number: 'HC-PO-STK', company_id: 1 }],
      poItems: [{ id: 'poi-stk', purchase_order_id: 'po-stk', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: null, qty: 1, received_qty: 1, company_id: 1,
        po: { po_number: 'HC-PO-STK', status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null } }],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    const line = sb.tables['mfg_sales_order_items'][0];
    expect(line.stock_status).toBe('READY');
    expect(line.allocated_batch_no).toBe('HC-PO-STK');
    const planned = mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'line-V')!;
    expect(planned.stockQty).toBe(1);
    expect(planned.shortageQty).toBe(0);
  });
});

describe('2b. sticky in the pooled walk (2990 and every pooled line)', () => {
  test('company 2: a READY line keeps its pooled unit when an older-dated order is keyed in later', async () => {
    const held = so('SO-HELD', '2026-12-20', 2);
    const older = so('SO-OLDER', '2026-11-01', 2);
    const sb = sharedWorld(2, {
      orders: [held, older],
      lines: [soLine('line-held', held, { fabricCode: 'RED' }, 'READY'), soLine('line-older', older, { fabricCode: 'RED' })],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), qty: 1, company_id: 2 }],
    });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-held').stock_status).toBe('READY');
    expect(byId('line-older').stock_status).toBe('PENDING');
  });
});

describe('6. once converted to a PO, hard binding from start to finish (owner 2026-12-02)', () => {
  test('a soft-held line whose units a live PO now holds gives its stock back', () => {
    const out = bindHardBoundBatches({
      lines: [bl('converted', { heldQty: 1, currentBatch: 'HC-PO-STK', poQty: 1 }), bl('other', { deliveryDate: '2026-12-30' })],
      lots: [lt('HC-PO-STK', 1)],
      freeCap: new Map([[freeBatchKey('HC-PO-STK', 'BF'), 1]]),
      poBatches: new Set(['HC-PO-STK']),
    });
    expect(out.get('converted')?.qtyReady).toBe(0);
    expect(out.get('other')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-STK', via: 'free' });
  });

  test('only the part no PO holds may come from stock', () => {
    const out = bindHardBoundBatches({
      lines: [bl('half', { need: 2, heldQty: 2, poQty: 1 })],
      lots: [lt(null, 2)],
      freeCap: new Map(), poBatches: new Set(),
    });
    expect(out.get('half')?.qtyReady).toBe(1);
  });

  test('when the PO goods land, the line stands on them and needs no stock', () => {
    const out = bindHardBoundBatches({
      lines: [bl('a', { poQty: 1, ownBatches: ['HC-PO-OWN'] })],
      lots: [lt('HC-PO-OWN', 1), lt(null, 1)],
      freeCap: new Map(), poBatches: new Set(['HC-PO-OWN']),
    });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-OWN', via: 'own' });
  });

  test('allocator: the converted line drops to PENDING and the unit goes to the next order; MRP covers it by its PO', async () => {
    const conv = so('SO-CONV', '2026-12-10', 1);
    const other = so('SO-OTHER', '2026-12-20', 1);
    const convLine = { ...soLine('line-conv', conv, { fabricCode: 'RED' }, 'READY'), allocated_batch_no: 'HC-PO-STK' };
    const sb = sharedWorld(1, {
      orders: [conv, other],
      lines: [convLine, soLine('line-other', other, { fabricCode: 'RED' })],
      lots: [{ id: 'lot-stk', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-PO-STK', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
      pos: [{ id: 'po-stk', po_number: 'HC-PO-STK', company_id: 1 }, { id: 'po-new', po_number: 'HC-PO-NEW', company_id: 1 }],
      poItems: [
        { id: 'poi-stk', purchase_order_id: 'po-stk', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: null, qty: 1, received_qty: 1, company_id: 1,
          po: { po_number: 'HC-PO-STK', status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null } },
        { id: 'poi-new', purchase_order_id: 'po-new', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: 'line-conv', qty: 1, received_qty: 0, company_id: 1,
          po: { po_number: 'HC-PO-NEW', status: 'SUBMITTED', expected_at: '2026-12-05', purchase_location_id: 'WH', supplier_id: null } },
      ],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-conv').stock_status).toBe('PENDING');
    expect(byId('line-conv').allocated_batch_no).toBeNull();
    expect(byId('line-other').stock_status).toBe('READY');
    expect(byId('line-other').allocated_batch_no).toBe('HC-PO-STK');
    const planned = mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'line-conv')!;
    expect(planned.stockQty).toBe(0);
    expect(planned.poNumber).toBe('HC-PO-NEW');
    expect(planned.shortageQty).toBe(0);
  });

  test('a partly delivered line reaches free stock for its rest (qty 2, PO 1 delivered)', async () => {
    const order = so('SO-PART', '2026-12-10', 1);
    const line = { ...soLine('line-part', order, { fabricCode: 'RED' }), qty: 2, do_items: [{ id: 'doi-1', qty: 1, delivery_order_id: 'do-1' }] };
    const sb = sharedWorld(1, {
      orders: [order],
      lines: [line],
      lots: [{ id: 'lot-free', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: null, qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
      pos: [{ id: 'po-own', po_number: 'HC-PO-OWN', company_id: 1 }],
      poItems: [{ id: 'poi-own', purchase_order_id: 'po-own', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: 'line-part', qty: 1, received_qty: 1, company_id: 1,
        po: { po_number: 'HC-PO-OWN', status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null } }],
    });
    sb.tables['delivery_orders'].push({ id: 'do-1', status: 'DELIVERED', company_id: 1 });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(sb.tables['mfg_sales_order_items'][0].stock_status).toBe('READY');
  });

  test('a CANCELLED or DRAFT PO holds nothing; a CLOSED one holds what it received', async () => {
    const { linkedPoUnits } = await import('./hard-bound-batch-binding');
    expect(linkedPoUnits('CANCELLED', 2, 0)).toBe(0);
    expect(linkedPoUnits('DRAFT', 2, 0)).toBe(0);
    expect(linkedPoUnits('SUBMITTED', 2, 0)).toBe(2);
    expect(linkedPoUnits('CLOSED', 2, 1)).toBe(1);
  });
});
