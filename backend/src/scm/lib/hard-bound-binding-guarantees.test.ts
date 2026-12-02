/* HARD AND SOFT BINDING COEXIST (owner 2026-12-02): "Hard binding is the top
 * rule. Below it, the 2990 rule applies." The guarantees that make the two tiers
 * safe together, one test each:
 *   1. no unit counts for two lines;
 *   2. a soft-bound line keeps its units across sweeps (sticky, both companies);
 *   3. a line's own PO goods never go to soft binding;
 *   4. the stored allocator and MRP answer the same for the same data;
 *   5. a blank variant, or another warehouse, never matches.
 * Owner 2026-12-02:
 *   7. a Houzs sofa SET binds as a set (1A);
 *   8. a 2990 linked line stands on goods on hand (3A).
 */
import { describe, expect, test } from 'vitest';
import { bindHardBoundBatches, freeBatchKey, ownPoQtyLeft, shippedOffOwnPo, type BindLine, type BatchLot } from './hard-bound-batch-binding';
import { bindHouzsSofaSets, type SofaSetBindLine, type SofaSetBindSet } from './houzs-sofa-set-binding';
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

const SOFA_A = 'BOOQIT-1A(LHF)';
const SOFA_B = 'BOOQIT-2A(RHF)';
const SOFA_VK = computeVariantKey('sofa', { fabricCode: 'EZ-003' });
const sl = (id: string, over: Partial<SofaSetBindLine> = {}): SofaSetBindLine => ({
  id, itemCode: SOFA_A, variantKey: SOFA_VK, need: 1, ownBatches: [], currentBatch: null, heldQty: 0, poQty: 0, ...over,
});
const set = (key: string, lines: SofaSetBindLine[], over: Partial<SofaSetBindSet> = {}): SofaSetBindSet => ({
  key, docNo: `SO-${key}`, deliveryDate: '2026-12-10', warehouseId: 'W1', lines, ...over,
});
const sofaLot = (batchNo: string | null, itemCode: string, qty: number, over: Partial<BatchLot> = {}): BatchLot => ({
  warehouseId: 'W1', itemCode, variantKey: SOFA_VK, batchNo, qty, receivedAt: '2026-10-01', ...over,
});

describe('7. a Houzs sofa set binds as a set (owner 2026-12-02, 1A)', () => {
  test('a set refuses a batch that is another live order own PO batch', () => {
    const out = bindHouzsSofaSets({
      sets: [set('new', [sl('a')])],
      lots: [sofaLot('HC-PO-OTHER', SOFA_A, 3)],
      freeCap: new Map(),
      poBatches: new Set(['HC-PO-OTHER']),
    });
    expect(out.get('a')).toEqual({ qtyReady: 0, batchNo: null, via: null });
  });

  test('a blank-variant set never matches, even blank stock', () => {
    const out = bindHouzsSofaSets({
      sets: [set('blank', [sl('a', { variantKey: '' })])],
      lots: [sofaLot('FREE-1', SOFA_A, 1, { variantKey: '' })],
      freeCap: new Map(), poBatches: new Set(),
    });
    expect(out.get('a')?.qtyReady).toBe(0);
  });

  test('a free batch covers a whole set, every module from that one batch', () => {
    const out = bindHouzsSofaSets({
      sets: [set('s', [sl('a'), sl('b', { itemCode: SOFA_B })])],
      lots: [sofaLot('HC-PO-STK', SOFA_A, 1), sofaLot('HC-PO-STK', SOFA_B, 1)],
      freeCap: new Map([[freeBatchKey('HC-PO-STK', SOFA_A), 1], [freeBatchKey('HC-PO-STK', SOFA_B), 1]]),
      poBatches: new Set(['HC-PO-STK']),
    });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-STK', via: 'free' });
    expect(out.get('b')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-STK', via: 'free' });
  });

  test('a set is never split across two free batches', () => {
    const out = bindHouzsSofaSets({
      sets: [set('s', [sl('a'), sl('b', { itemCode: SOFA_B })])],
      lots: [sofaLot('FREE-1', SOFA_A, 1), sofaLot('FREE-2', SOFA_B, 1)],
      freeCap: new Map(), poBatches: new Set(),
    });
    expect(out.get('a')?.qtyReady).toBe(0);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('a set with its own live PO on any line waits for the PO instead of mixing free stock', () => {
    const out = bindHouzsSofaSets({
      sets: [set('s', [sl('a', { poQty: 1 }), sl('b', { itemCode: SOFA_B })])],
      lots: [sofaLot('FREE-1', SOFA_A, 1), sofaLot('FREE-1', SOFA_B, 1)],
      freeCap: new Map(), poBatches: new Set(),
    });
    expect(out.get('a')?.qtyReady).toBe(0);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('sticky: a set READY on a free batch keeps it when an older set arrives', () => {
    const out = bindHouzsSofaSets({
      sets: [
        set('held', [sl('h', { heldQty: 1, currentBatch: 'FREE-1' })], { deliveryDate: '2026-12-20' }),
        set('older', [sl('o')], { deliveryDate: '2026-11-01' }),
      ],
      lots: [sofaLot('FREE-1', SOFA_A, 1)],
      freeCap: new Map(), poBatches: new Set(),
    });
    expect(out.get('h')?.qtyReady).toBe(1);
    expect(out.get('o')?.qtyReady).toBe(0);
  });

  const sofaWorld = (extra: { lines: Row[]; orders: Row[]; lots: Row[]; pos?: Row[]; poItems?: Row[] }) => {
    const sb = sharedWorld(1, { orders: extra.orders, lines: extra.lines, lots: extra.lots, pos: extra.pos, poItems: extra.poItems });
    sb.tables['mfg_products'] = [SOFA_A, SOFA_B].map((code, i) => ({ id: `p${i}`, code, name: code, category: 'SOFA', company_id: 1 }));
    return sb;
  };
  const sofaLine = (id: string, order: Row, code: string): Row => ({ ...soLine(id, order, { fabricCode: 'EZ-003' }), item_code: code, description: code, item_group: 'sofa' });
  const lotRow = (id: string, code: string, batch: string, qty: number, received = '2026-10-01T00:00:00Z'): Row => ({
    id, company_id: 1, warehouse_id: 'WH', item_code: code, variant_key: SOFA_VK, batch_no: batch, qty_remaining: qty, received_at: received,
  });
  const poItem = (id: string, poId: string, poNo: string, code: string, soItemId: string | null, qty: number, received: number): Row => ({
    id, purchase_order_id: poId, item_code: code, item_group: 'sofa', variants: { fabricCode: 'EZ-003' }, so_item_id: soItemId, qty, received_qty: received, company_id: 1,
    po: { po_number: poNo, status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null },
  });
  const sofaById = (sb: any, id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);

  test('allocator == MRP: another order own batch is refused, a free stock-PO batch covers the set', async () => {
    const owner = so('SO-OWNER', '2026-12-30', 1);
    const fresh = so('SO-FRESH', '2026-12-05', 1);
    const sb = sofaWorld({
      orders: [owner, fresh],
      lines: [sofaLine('own-a', owner, SOFA_A), sofaLine('new-a', fresh, SOFA_A), sofaLine('new-b', fresh, SOFA_B)],
      lots: [
        lotRow('l-own-a', SOFA_A, 'HC-PO-OWN', 2, '2026-09-01T00:00:00Z'), lotRow('l-own-b', SOFA_B, 'HC-PO-OWN', 1, '2026-09-01T00:00:00Z'),
        lotRow('l-stk-a', SOFA_A, 'HC-PO-STK', 1), lotRow('l-stk-b', SOFA_B, 'HC-PO-STK', 1),
      ],
      pos: [{ id: 'po-own', po_number: 'HC-PO-OWN', company_id: 1 }, { id: 'po-stk', po_number: 'HC-PO-STK', company_id: 1 }],
      poItems: [
        poItem('poi-own', 'po-own', 'HC-PO-OWN', SOFA_A, 'own-a', 2, 2),
        poItem('poi-own-b', 'po-own', 'HC-PO-OWN', SOFA_B, 'own-a', 1, 1),
        poItem('poi-stk-a', 'po-stk', 'HC-PO-STK', SOFA_A, null, 1, 1),
        poItem('poi-stk-b', 'po-stk', 'HC-PO-STK', SOFA_B, null, 1, 1),
      ],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(sofaById(sb, 'own-a').stock_status).toBe('READY');
    expect(sofaById(sb, 'own-a').allocated_batch_no).toBe('HC-PO-OWN');
    for (const id of ['new-a', 'new-b']) {
      expect(sofaById(sb, id).stock_status).toBe('READY');
      expect(sofaById(sb, id).allocated_batch_no).toBe('HC-PO-STK');
      const planned = mrp.sofaSets.find((x) => x.soItemId === id)!;
      expect(planned.stockQty).toBe(1);
      expect(planned.shortageQty).toBe(0);
      expect(planned.batchNo).toBe('HC-PO-STK');
    }
  });

  test('allocator == MRP: with only the other order batch on hand the set stays PENDING and MRP plans the purchase', async () => {
    const owner = so('SO-OWNER', '2026-12-30', 1);
    const fresh = so('SO-FRESH', '2026-12-05', 1);
    const sb = sofaWorld({
      orders: [owner, fresh],
      lines: [sofaLine('own-a', owner, SOFA_A), sofaLine('new-a', fresh, SOFA_A)],
      lots: [lotRow('l-own-a', SOFA_A, 'HC-PO-OWN', 2)],
      pos: [{ id: 'po-own', po_number: 'HC-PO-OWN', company_id: 1 }],
      poItems: [poItem('poi-own', 'po-own', 'HC-PO-OWN', SOFA_A, 'own-a', 2, 2)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(sofaById(sb, 'new-a').stock_status).toBe('PENDING');
    expect(sofaById(sb, 'new-a').allocated_batch_no).toBeNull();
    const planned = mrp.sofaSets.find((x) => x.soItemId === 'new-a')!;
    expect(planned.stockQty).toBe(0);
    expect(planned.shortageQty).toBe(1);
  });

  test('allocator == MRP: a blank-variant sofa line is not covered by blank stock', async () => {
    const fresh = so('SO-FRESH', '2026-12-05', 1);
    const sb = sofaWorld({
      orders: [fresh],
      lines: [{ ...sofaLine('new-a', fresh, SOFA_A), variants: null }],
      lots: [{ ...lotRow('l-blank', SOFA_A, 'FREE-1', 1), variant_key: '' }],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(sb.tables['mfg_sales_order_items'][0].stock_status).toBe('PENDING');
    expect(mrp.sofaSets.find((x) => x.soItemId === 'new-a')!.shortageQty).toBe(1);
  });
});

describe('8. a 2990 linked line stands on goods on hand (owner 2026-12-02, 3A)', () => {
  const RED_VK = vk({ fabricCode: 'RED' });
  const poStatus = (qty: number, received: number): string => (received >= qty ? 'RECEIVED' : 'PARTIALLY_RECEIVED');
  const linked = (id: string, order: Row, poNo: string, received: number, qty = 1): Row => ({
    ...soLine(id, order, { fabricCode: 'RED' }), qty,
    po_items: [{ qty, received_qty: received, po: { po_number: poNo, status: poStatus(qty, received) } }],
  });
  const c2PoItem = (soItemId: string, poNo: string, qty: number, received: number): Row => ({
    id: `poi-${poNo}`, purchase_order_id: `po-${poNo}`, item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: soItemId,
    qty, received_qty: received, company_id: 2, warehouse_id: 'WH',
    po: { po_number: poNo, status: poStatus(qty, received), expected_at: '2026-12-08', purchase_location_id: 'WH', supplier_id: null },
  });
  const c2World = (extra: { orders: Row[]; lines: Row[]; balances: Row[]; lots: Row[]; poItems: Row[] }) => {
    const sb = sharedWorld(2, {
      orders: extra.orders, lines: extra.lines, balances: extra.balances, poItems: extra.poItems,
      pos: extra.poItems.map((p) => ({ id: p.purchase_order_id, po_number: p.po.po_number, company_id: 2 })),
    });
    sb.tables['warehouses'].push({ id: 'SHOW', code: 'KL-SR', name: 'KL SHOWROOM', type: 'showroom', is_active: true, company_id: 2 });
    sb.tables['v_inventory_lots_open'] = extra.lots;
    return sb;
  };
  const byIdIn = (sb: any, id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
  const plannedIn = (mrp: Awaited<ReturnType<typeof computeMrp>>, id: string) => mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === id)!;

  test('its received unit moved to a showroom: PENDING, and MRP reports the shortage', async () => {
    const order = so('2990-SO-1', '2026-12-10', 2);
    const sb = c2World({
      orders: [order],
      lines: [{ ...linked('line-1', order, '2990-PO-1', 1), stock_status: 'READY', stock_qty_ready: 1 }],
      balances: [{ warehouse_id: 'SHOW', item_code: CODE, variant_key: RED_VK, qty: 1, company_id: 2 }],
      lots: [{ warehouse_id: 'SHOW', item_code: CODE, variant_key: RED_VK, batch_no: '2990-PO-1', qty_remaining: 1, received_at: '2026-11-01T00:00:00Z' }],
      poItems: [c2PoItem('line-1', '2990-PO-1', 1, 1)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'line-1').stock_status).toBe('PENDING');
    expect(plannedIn(mrp, 'line-1').stockQty).toBe(0);
    expect(plannedIn(mrp, 'line-1').shortageQty).toBe(1);
  });

  test('a partial own receipt is topped up from the pool: READY, and MRP covers it from stock', async () => {
    const order = so('2990-SO-2', '2026-12-10', 2);
    const sb = c2World({
      orders: [order],
      lines: [linked('line-2', order, '2990-PO-2', 1, 2)],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: RED_VK, qty: 2, company_id: 2 }],
      lots: [{ warehouse_id: 'WH', item_code: CODE, variant_key: RED_VK, batch_no: '2990-PO-2', qty_remaining: 1, received_at: '2026-11-01T00:00:00Z' }],
      poItems: [c2PoItem('line-2', '2990-PO-2', 2, 1)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'line-2').stock_status).toBe('READY');
    expect(byIdIn(sb, 'line-2').stock_qty_ready).toBe(2);
    expect(plannedIn(mrp, 'line-2').stockQty).toBe(2);
    expect(plannedIn(mrp, 'line-2').shortageQty).toBe(0);
  });

  test('its own batch on hand goes to it before an older order without a PO, in both engines', async () => {
    const older = so('2990-SO-OLD', '2026-11-01', 2);
    const mine = so('2990-SO-MINE', '2026-12-20', 2);
    const sb = c2World({
      orders: [older, mine],
      lines: [soLine('line-old', older, { fabricCode: 'RED' }), linked('line-mine', mine, '2990-PO-3', 1)],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: RED_VK, qty: 1, company_id: 2 }],
      lots: [{ warehouse_id: 'WH', item_code: CODE, variant_key: RED_VK, batch_no: '2990-PO-3', qty_remaining: 1, received_at: '2026-11-01T00:00:00Z' }],
      poItems: [c2PoItem('line-mine', '2990-PO-3', 1, 1)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'line-mine').stock_status).toBe('READY');
    expect(byIdIn(sb, 'line-old').stock_status).toBe('PENDING');
    expect(plannedIn(mrp, 'line-mine').stockQty).toBe(1);
    expect(plannedIn(mrp, 'line-old').shortageQty).toBe(1);
  });
});

describe('9. a live owner of a batch is never robbed, even skipped this sweep (PO of 2: one for an unreleased owner, one freed by a cancel and already shipped)', () => {
  const world = () => {
    const ownerOrder = { ...so('SO-L', '2026-12-30', 1), processing_date: null };
    const deadOrder = so('SO-C', '2026-12-01', 1);
    const fresh = so('SO-Y', '2026-12-05', 1);
    const lineL = soLine('line-L', ownerOrder, { fabricCode: 'RED' });
    const lineC = { ...soLine('line-C', deadOrder, { fabricCode: 'RED' }), cancelled: true };
    const poItem = (id: string, soItemId: string): Row => ({
      id, purchase_order_id: 'po-p', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: soItemId, qty: 1, received_qty: 1, company_id: 1,
      po: { po_number: 'HC-PO-P', status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null },
    });
    return sharedWorld(1, {
      orders: [ownerOrder, deadOrder, fresh],
      lines: [lineL, lineC, soLine('line-Y', fresh, { fabricCode: 'RED' })],
      lots: [{ id: 'lot-p', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-PO-P', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
      pos: [{ id: 'po-p', po_number: 'HC-PO-P', company_id: 1 }],
      poItems: [poItem('poi-l', 'line-L'), poItem('poi-c', 'line-C')],
    });
  };

  test('allocator == MRP: the skipped owner keeps its unit; the other order does not take it', async () => {
    const sb = world();
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-Y').stock_status).toBe('PENDING');
    expect(byId('line-Y').allocated_batch_no).toBeNull();
    const planned = mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'line-Y')!;
    expect(planned.stockQty).toBe(0);
  });

  test('once the owner has delivered its unit, the freed one on hand is free again', async () => {
    const sb = world();
    const lineL = sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === 'line-L');
    lineL.dos = [{ qty: 1, do: { status: 'DELIVERED' } }];
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-Y').stock_status).toBe('READY');
    expect(byId('line-Y').allocated_batch_no).toBe('HC-PO-P');
    expect(mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'line-Y')!.stockQty).toBe(1);
  });
});

describe('10. the own batch is found under an equivalently written variant key', () => {
  test('a lot keyed "FabricCode = Red" serves its own line keyed "fabriccode=RED", ahead of an older order', () => {
    const out = bindHardBoundBatches({
      lines: [bl('mine', { deliveryDate: '2026-12-30', ownBatches: ['HC-PO-OWN'], variantKey: 'fabriccode=RED' }), bl('older', { deliveryDate: '2026-11-01' })],
      lots: [lt('HC-PO-OWN', 1, { variantKey: 'FabricCode = Red' })],
      freeCap: new Map(), poBatches: new Set(['HC-PO-OWN']),
    });
    expect(out.get('mine')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-OWN', via: 'own' });
    expect(out.get('older')?.qtyReady).toBe(0);
  });

  test('a sofa set takes its own batch under an equivalently written key', () => {
    const out = bindHouzsSofaSets({
      sets: [set('own', [sl('own-a', { ownBatches: ['HC-PO-SOFA'], poQty: 1, variantKey: 'fabriccode=EZ-003' })])],
      lots: [sofaLot('HC-PO-SOFA', SOFA_A, 1, { variantKey: 'FabricCode=ez 003' })],
      freeCap: new Map(), poBatches: new Set(['HC-PO-SOFA']),
    });
    expect(out.get('own-a')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-SOFA', via: 'own' });
  });
});

describe('11. a part delivered from free stock does not use up the own PO (owner 2026-12-02)', () => {
  const OWN = new Set(['HC-PO-OWN']);
  test('qty 3, 2 shipped from free stock, own PO of 1 not arrived: the line waits for its PO', () => {
    const shipped = [{ qty: 2, shippedFrom: { pos: [{ po: 'HC-PO-STK', qty: 2 }], adj_qty: 0 } }];
    const poQty = ownPoQtyLeft(1, 2, shippedOffOwnPo(shipped, OWN));
    expect(poQty).toBe(1);
    const out = bindHardBoundBatches({
      lines: [bl('rest', { need: 1, poQty, ownBatches: ['HC-PO-OWN'] })],
      lots: [lt('HC-PO-STK', 5)],
      freeCap: new Map([[freeBatchKey('HC-PO-STK', 'BF'), 5]]), poBatches: new Set(['HC-PO-STK', 'HC-PO-OWN']),
    });
    expect(out.get('rest')?.qtyReady ?? 0).toBe(0);
  });

  test('units shipped from the own PO do use it up', () => {
    const shipped = [{ qty: 2, shippedFrom: { pos: [{ po: 'HC-PO-OWN', qty: 2 }] } }];
    expect(ownPoQtyLeft(3, 2, shippedOffOwnPo(shipped, OWN))).toBe(1);
  });

  test('an adjustment unit counts as elsewhere; a mixed stamp splits', () => {
    const shipped = [{ qty: 3, shippedFrom: { pos: [{ po: 'HC-PO-OWN', qty: 1 }], adj_qty: 2 } }];
    expect(shippedOffOwnPo(shipped, OWN)).toBe(2);
    expect(ownPoQtyLeft(2, 3, 2)).toBe(1);
  });

  test('an unstamped DO line proves nothing and counts against the own PO, as before', () => {
    expect(shippedOffOwnPo([{ qty: 2, shippedFrom: null }], OWN)).toBe(0);
    expect(ownPoQtyLeft(1, 2, 0)).toBe(0);
  });

  test('a stamp naming no source proves nothing', () => {
    expect(shippedOffOwnPo([{ qty: 2, shippedFrom: { pos: [], adj_qty: 0, racks: [] } }], OWN)).toBe(0);
  });
});
