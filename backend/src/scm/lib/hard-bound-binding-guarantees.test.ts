/* HARD AND SOFT BINDING COEXIST (owner 2026-12-02): "Hard binding is the top
 * rule. Below it, the 2990 rule applies." The guarantees that make the two tiers
 * safe together, one test each:
 *   1. no unit counts for two lines;
 *   2. free (soft / pooled) goods go by delivery date: a READY line does not
 *      keep its unit from an older order (owner 2026-12-03), unless Delivery
 *      Planning already messaged its customer (Houzs, owner 2026-12-04);
 *   3. a line's own PO goods never go to soft binding;
 *   4. the stored allocator and MRP answer the same for the same data;
 *   5. a blank variant, or another warehouse, never matches.
 * Owner 2026-12-02:
 *   7. a Houzs sofa SET binds as a set (1A);
 *   8. 2990 keeps its pooled / receipt rule; the Houzs rules do not reach it;
 *  11. a part delivered from free stock does not use up the own PO;
 *  12. own PO goods received but gone do not keep the line waiting (1A);
 *  13. a qty cut or a variant change frees own-PO goods (2A).
 */
import { describe, expect, test, vi } from 'vitest';
import {
  bindHardBoundBatches, classifyPoBatches, freeBatchKey, freeCapLeft, linkedPoSupply, linkedPoUnitsToArrive, ownPoVariantMismatch,
  type BatchOwner, type BindLine, type BatchLot, type LinkedPoRow, type ReceivedPoLine,
} from './hard-bound-batch-binding';
import { contactedClaimKey, contactedHoldsStock, queueDateOf } from './contacted-orders';
import { bindHouzsSofaSets, type SofaSetBindLine, type SofaSetBindSet } from './houzs-sofa-set-binding';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { computeMrp } from '../routes/mrp';
import { NO_BUFFERS } from './lead-time';
import { computeVariantKey } from '../shared';

type Row = Record<string, any>;

const RED = 'fabriccode=red';
const bl = (id: string, over: Partial<BindLine> = {}): BindLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2026-12-01', itemCode: 'BF', variantKey: RED, warehouseId: 'W1',
  need: 1, ownBatches: [], currentBatch: null, heldQty: 0, poQty: 0, migratedQty: 0, migratedBatch: null, ownPoOnly: false, freeNeedsDs: false, ...over,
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

describe('2. by date: free goods go to the oldest order', () => {
  test('an older order keyed in later takes the unit from a READY later order', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { deliveryDate: '2026-12-20', currentBatch: 'TAKE-1' }), bl('older', { deliveryDate: '2026-11-01' })],
      lots: [lt('TAKE-1', 1)],
      freeCap: new Map(),
      poBatches: new Set(),
    });
    expect(out.get('older')?.qtyReady).toBe(1);
    expect(out.get('held')?.qtyReady).toBe(0);
  });
  test('a hard binding claiming that exact batch wins over any date', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { deliveryDate: '2026-11-01', currentBatch: 'PO-X' }), bl('owner', { deliveryDate: '2026-12-31', ownBatches: ['PO-X'] })],
      lots: [lt('PO-X', 1)],
      freeCap: new Map([[freeBatchKey('PO-X', 'BF'), 1]]),
      poBatches: new Set(['PO-X']),
    });
    expect(out.get('owner')?.qtyReady).toBe(1);
    expect(out.get('held')?.qtyReady).toBe(0);
  });
  test('a variant change releases it (the carried batch holds no unit of the new spec)', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { currentBatch: 'TAKE-1', variantKey: 'fabriccode=blue' }), bl('other', { deliveryDate: '2026-12-31' })],
      lots: [lt('TAKE-1', 1)],
      freeCap: new Map(),
      poBatches: new Set(),
    });
    expect(out.get('held')?.qtyReady).toBe(0);
    expect(out.get('other')?.qtyReady).toBe(1);
  });
});

describe('2a. a contacted Houzs order keeps its goods (owner 2026-12-04)', () => {
  test('binder: a held line keeps the unit an older order would take', () => {
    const out = bindHardBoundBatches({
      lines: [bl('held', { deliveryDate: '2026-12-20', heldQty: 1, currentBatch: 'TAKE-1' }), bl('older', { deliveryDate: '2026-11-01' })],
      lots: [lt('TAKE-1', 1)],
      freeCap: new Map(),
      poBatches: new Set(),
    });
    expect(out.get('held')?.qtyReady).toBe(1);
    expect(out.get('older')?.qtyReady).toBe(0);
  });
  test('contactedHoldsStock: a messaged order holds only inside the 5-day window, both companies (owner 2026-12-17)', () => {
    const J = '2026-12-22';
    expect(contactedHoldsStock(1, 'Done Send', '2026-12-21', J, true)).toBe(true);
    expect(contactedHoldsStock(1, 'To Send Driver Info', '2026-12-22', J, true)).toBe(true);
    expect(contactedHoldsStock(1, 'Done Scheduling', '2027-01-02', J, true)).toBe(false);
    expect(contactedHoldsStock(1, 'Done Scheduling', null, J, true)).toBe(false);
    expect(contactedHoldsStock(1, 'To Send Delivery Date', '2026-12-20', J, true)).toBe(false);
    expect(contactedHoldsStock(1, 'Not Sent (D)', '2026-12-20', J, true)).toBe(false);
    expect(contactedHoldsStock(1, 'To Send Postage', '2026-12-20', J, true)).toBe(false);
    expect(contactedHoldsStock(1, 'To Send Postage', '2026-12-20', J, false)).toBe(true);
    expect(contactedHoldsStock(1, 'To Send Delivery Date', '2026-12-20', J, false)).toBe(false);
    expect(contactedHoldsStock(1, 'Done Postage', '2026-12-20', J, true)).toBe(true);
    expect(contactedHoldsStock(1, null, '2026-12-20', J, true)).toBe(false);
    expect(contactedHoldsStock(1, '  ', '2026-12-20', J, true)).toBe(false);
    expect(contactedHoldsStock(2, 'Done Send', '2026-12-20', J, true)).toBe(true);
    expect(contactedHoldsStock(2, 'Done Scheduling', '2027-01-02', J, true)).toBe(false);
    expect(contactedHoldsStock(2, 'To Send Delivery Date', '2026-12-20', J, true)).toBe(false);
    expect(contactedHoldsStock(null, 'Done Send', '2026-12-20', J, true)).toBe(false);
  });

  test('contactedClaimKey: a messaged order outside the window ranks at its date minus 5 days, first on that day', () => {
    const J = '2026-12-22';
    const held = { amended_delivery_date: '2027-01-02', sales_exemption_expiry: '2026-12-03', processing_date: '2026-11-03', delivery_message_status: 'Done Scheduling' };
    expect(contactedClaimKey(1, held, J, false, true)).toBe('2|2026-12-28|0|0000-00-00');
    expect(contactedClaimKey(1, { ...held, amended_delivery_date: '2026-12-26' }, J, false, true)).toBe('1|2026-12-21|0|0000-00-00');
    expect(contactedClaimKey(1, { ...held, amended_delivery_date: '2026-12-21' }, J, false, true)).toBe('1|2026-12-21|0|2026-11-03');
    expect(contactedClaimKey(1, { ...held, delivery_message_status: 'To Send Delivery Date' }, J, false, true)).toBe('2|2027-01-02|0|2026-11-03');
    expect(contactedClaimKey(1, { ...held, delivery_message_status: 'To Send Postage' }, J, false, true)).toBe('2|2027-01-02|0|2026-11-03');
    expect(contactedClaimKey(1, { ...held, delivery_message_status: 'To Send Postage' }, J, false, false)).toBe('2|2026-12-28|0|0000-00-00');
    expect(contactedClaimKey(2, held, J, false, true)).toBe('2|2026-12-28|0|0000-00-00');
    expect(contactedClaimKey(1, { ...held, delivery_message_status: null, postage_converted_at: '2026-12-16T02:00:00Z' }, J, false, true)).toBe('2|2026-12-28|0|0000-00-00');
    expect(contactedClaimKey(null, held, J, false, true)).toBe('2|2027-01-02|0|2026-11-03');
    expect(contactedClaimKey(1, held, J, true, true)).toBe('0|2027-01-02|0|2026-11-03');
  });

  test('queueDateOf: Delivery Date, else Sales Exemption, else customer delivery date', () => {
    expect(queueDateOf({ amended_delivery_date: '2027-01-02', sales_exemption_expiry: '2026-12-03', customer_delivery_date: '2026-12-01' })).toBe('2027-01-02');
    expect(queueDateOf({ amended_delivery_date: null, sales_exemption_expiry: '2026-12-03', customer_delivery_date: '2026-12-01' })).toBe('2026-12-03');
    expect(queueDateOf({ amended_delivery_date: null, sales_exemption_expiry: null, customer_delivery_date: '2026-12-01' })).toBe('2026-12-01');
    expect(queueDateOf(null)).toBe(null);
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
      ilike: (c: string, pat: string) => {
        const re = new RegExp(`^${pat.split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
        filters.push((r) => re.test(String(at(r, c) ?? '')));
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
  test('a stock PO bedframe of variant V given a DS number: the allocator lights the V line, MRP plans no purchase for it', async () => {
    const order = so('SO-V', '2026-12-10', 1);
    const sb = sharedWorld(1, {
      orders: [order],
      lines: [soLine('line-V', order, { fabricCode: 'RED' })],
      lots: [{ id: 'lot-stk', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-DS001', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
      pos: [{ id: 'po-stk', po_number: 'HC-PO-STK', company_id: 1 }],
      poItems: [{ id: 'poi-stk', purchase_order_id: 'po-stk', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: null, qty: 1, received_qty: 1, company_id: 1,
        po: { po_number: 'HC-PO-STK', status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null } }],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    const line = sb.tables['mfg_sales_order_items'][0];
    expect(line.stock_status).toBe('READY');
    expect(line.allocated_batch_no).toBe('HC-DS001');
    const planned = mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'line-V')!;
    expect(planned.stockQty).toBe(1);
    expect(planned.shortageQty).toBe(0);
  });

  test('a hand-set line date does not rank: the order dates decide, in both engines', async () => {
    const early = so('SO-EARLY', '2026-11-01', 1);
    const moved = so('SO-MOVED', '2026-12-20', 1);
    const movedLine = { ...soLine('line-moved', moved, { fabricCode: 'RED' }), line_delivery_date: '2026-10-15', line_delivery_date_overridden: true };
    const sb = sharedWorld(1, {
      orders: [early, moved],
      lines: [soLine('line-early', early, { fabricCode: 'RED' }), movedLine],
      lots: [{ id: 'lot-stk', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-DS001', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
      pos: [{ id: 'po-stk', po_number: 'HC-PO-STK', company_id: 1 }],
      poItems: [{ id: 'poi-stk', purchase_order_id: 'po-stk', item_code: CODE, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: null, qty: 1, received_qty: 1, company_id: 1,
        po: { po_number: 'HC-PO-STK', status: 'RECEIVED', expected_at: null, purchase_location_id: 'WH', supplier_id: null } }],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-moved').stock_status).toBe('PENDING');
    expect(byId('line-early').stock_status).toBe('READY');
    const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
    expect(planned('line-moved').stockQty).toBe(0);
    expect(planned('line-early').stockQty).toBe(1);
  });
});

describe('2b. by date in the pooled walk (2990 as before #6194)', () => {
  test('company 2: an older-dated order keyed in later takes the pooled unit from a READY line', async () => {
    const held = so('SO-HELD', '2026-12-20', 2);
    const older = so('SO-OLDER', '2026-11-01', 2);
    const sb = sharedWorld(2, {
      orders: [held, older],
      lines: [soLine('line-held', held, { fabricCode: 'RED' }, 'READY'), soLine('line-older', older, { fabricCode: 'RED' })],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), qty: 1, company_id: 2 }],
    });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-older').stock_status).toBe('READY');
    expect(byId('line-held').stock_status).toBe('PENDING');
  });
});

const SOFT = 'SOFT MATT (Q)';
const softWorld = (orders: Row[], lines: Row[], qty: number, co = 1) => {
  const sb = sharedWorld(co, {
    orders,
    lines: lines.map((l) => ({ ...l, item_code: SOFT, description: SOFT, item_group: 'mattress', variants: null })),
    balances: [{ warehouse_id: 'WH', item_code: SOFT, variant_key: '', qty, company_id: co }],
  });
  sb.tables['mfg_products'].push({ id: 'p2', code: SOFT, name: SOFT, category: 'MATTRESS', company_id: co });
  return sb;
};

describe('2c. MRP and the allocator rank pooled lines on the same date (HC-SO-002297)', () => {
  test('company 1 soft mattress: the older order gets the unit in both engines, the READY later line is the shortage', async () => {
    const held = so('SO-HELD', '2026-12-20', 1);
    const older = so('SO-OLDER', '2026-11-01', 1);
    const sb = softWorld([held, older], [soLine('line-held', held, {}, 'READY'), soLine('line-older', older, {})], 1);
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-older').stock_status).toBe('READY');
    expect(byId('line-held').stock_status).toBe('PENDING');
    const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
    expect(planned('line-older').stockQty).toBe(1);
    expect(planned('line-held').stockQty).toBe(0);
    expect(planned('line-held').shortageQty).toBe(1);
  });

  test.each([['a messaged order', { delivery_message_status: 'Done Send' }], ['an order converted to postage', { postage_converted_at: '2026-12-16T02:00:00Z' }]])('company 1: %s inside the 5-day window keeps its unit in both engines', async (_name, contacted) => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-17T04:00:00Z'));
    try {
      const held = { ...so('SO-HELD', '2026-12-20', 1), amended_delivery_date: '2026-12-20', ...contacted };
      const older = so('SO-OLDER', '2026-11-01', 1);
      const sb = softWorld([held, older], [soLine('line-held', held, {}, 'READY'), soLine('line-older', older, {})], 1);
      const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
      await recomputeSoStockAllocation(sb);
      const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
      expect(byId('line-held').stock_status).toBe('READY');
      expect(byId('line-older').stock_status).toBe('PENDING');
      const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
      expect(planned('line-held').stockQty).toBe(1);
      expect(planned('line-older').stockQty).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test('company 1: a messaged order dated past the 5-day window queues by its date, so an earlier order takes the unit (owner 2026-12-17, HC-SO-013307)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-17T04:00:00Z'));
    try {
      const held = { ...so('SO-HELD', '2026-12-03', 1), amended_delivery_date: '2027-01-02', sales_exemption_expiry: '2026-12-03', delivery_message_status: 'Done Scheduling' };
      const earlier = { ...so('SO-EARLIER', '2026-12-21', 1), sales_exemption_expiry: '2026-12-21' };
      const sb = softWorld([held, earlier], [soLine('line-held', held, {}, 'READY'), soLine('line-earlier', earlier, {})], 1);
      const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
      await recomputeSoStockAllocation(sb);
      const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
      expect(byId('line-earlier').stock_status).toBe('READY');
      expect(byId('line-held').stock_status).toBe('PENDING');
      const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
      expect(planned('line-earlier').stockQty).toBe(1);
      expect(planned('line-held').stockQty).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test('company 1: a messaged order dated 2027-01-02 keeps its unit against an order due 2026-12-29, inside its 5 days (owner 2026-12-17)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-17T04:00:00Z'));
    try {
      const held = { ...so('SO-HELD', '2026-12-03', 1), amended_delivery_date: '2027-01-02', sales_exemption_expiry: '2026-12-03', delivery_message_status: 'Done Scheduling' };
      const earlier = { ...so('SO-EARLIER', '2026-12-29', 1), sales_exemption_expiry: '2026-12-29' };
      const sb = softWorld([held, earlier], [soLine('line-held', held, {}, 'READY'), soLine('line-earlier', earlier, {})], 1);
      const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
      await recomputeSoStockAllocation(sb);
      const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
      expect(byId('line-held').stock_status).toBe('READY');
      expect(byId('line-earlier').stock_status).toBe('PENDING');
      const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
      expect(planned('line-held').stockQty).toBe(1);
      expect(planned('line-earlier').stockQty).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test.each([
    ['inside the 5-day window it keeps its unit from an older order', '2026-12-20', 'Done Send', '2026-11-01', 'held'],
    ['dated 2027-01-02 it gives the unit to an order due 2026-12-21', '2027-01-02', 'Done Scheduling', '2026-12-21', 'other'],
    ['dated 2027-01-02 it keeps the unit against an order due 2026-12-29', '2027-01-02', 'Done Scheduling', '2026-12-29', 'held'],
    ['not messaged yet it queues by its date alone', '2027-01-02', 'To Send Delivery Date', '2026-12-29', 'other'],
  ] as const)('company 2 (2990), a messaged order: %s, in both engines (owner 2026-12-17)', async (_name, heldDate, status, otherDate, winner) => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-17T04:00:00Z'));
    try {
      const held = { ...so('SO-HELD', '2026-12-03', 2), amended_delivery_date: heldDate, sales_exemption_expiry: '2026-12-03', delivery_message_status: status };
      const other = { ...so('SO-OTHER', otherDate, 2), sales_exemption_expiry: otherDate };
      const sb = softWorld([held, other], [soLine('line-held', held, {}, 'READY'), soLine('line-other', other, {})], 1, 2);
      const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS });
      await recomputeSoStockAllocation(sb);
      const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
      const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
      const [win, lose] = winner === 'held' ? ['line-held', 'line-other'] : ['line-other', 'line-held'];
      expect(byId(win).stock_status).toBe('READY');
      expect(byId(lose).stock_status).toBe('PENDING');
      expect(planned(win).stockQty).toBe(1);
      expect(planned(lose).stockQty).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test('company 1: "To Send Delivery Date" is not contacted yet, so the older order takes the unit', async () => {
    const held = { ...so('SO-HELD', '2026-12-20', 1), delivery_message_status: 'To Send Delivery Date' };
    const older = so('SO-OLDER', '2026-11-01', 1);
    const sb = softWorld([held, older], [soLine('line-held', held, {}, 'READY'), soLine('line-older', older, {})], 1);
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-older').stock_status).toBe('READY');
    expect(byId('line-held').stock_status).toBe('PENDING');
  });

  test("company 1: a hand-set line date does not rank; the order dates decide in both engines", async () => {
    const early = so('SO-EARLY', '2026-11-01', 1);
    const moved = so('SO-MOVED', '2026-12-20', 1);
    const movedLine = { ...soLine('line-moved', moved, {}), line_delivery_date: '2026-10-15', line_delivery_date_overridden: true };
    const sb = softWorld([early, moved], [soLine('line-early', early, {}), movedLine], 1);
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-moved').stock_status).toBe('PENDING');
    expect(byId('line-early').stock_status).toBe('READY');
    const planned = (id: string) => mrp.skus.flatMap((x) => x.lines).find((l) => l.soItemId === id)!;
    expect(planned('line-moved').stockQty).toBe(0);
    expect(planned('line-early').stockQty).toBe(1);
  });

  test('company 1: a returned unit is owed again in the stored allocator, as MRP plans it (owner 2026-12-03, 2A)', async () => {
    const order = so('SO-RET', '2026-11-01', 1);
    const line = { ...soLine('line-ret', order, {}), do_items: [{ id: 'dl-1', qty: 1, delivery_order_id: 'do-1' }] };
    const sb = softWorld([order], [line], 1);
    sb.tables['delivery_orders'].push({ id: 'do-1', status: 'DELIVERED', company_id: 1 });
    sb.tables['delivery_order_items'].push({ id: 'dl-1', so_item_id: 'line-ret', qty: 1, delivery_order_id: 'do-1', company_id: 1 });
    sb.tables['delivery_returns'].push({ id: 'dr-1', status: 'POSTED', company_id: 1 });
    sb.tables['delivery_return_items'].push({ id: 'dri-1', do_item_id: 'dl-1', qty_returned: 1, delivery_return_id: 'dr-1', company_id: 1 });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-ret').stock_status).toBe('READY');
  });

  test('company 2: a returned unit is owed again in the stored allocator too (owner 2026-12-04)', async () => {
    const order = so('SO-RET2', '2026-11-01', 2);
    const line = { ...soLine('line-ret2', order, { fabricCode: 'RED' }), do_items: [{ id: 'dl-2', qty: 1, delivery_order_id: 'do-2' }] };
    const sb = sharedWorld(2, {
      orders: [order], lines: [line],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), qty: 1, company_id: 2 }],
    });
    sb.tables['delivery_orders'].push({ id: 'do-2', status: 'DELIVERED', company_id: 2 });
    sb.tables['delivery_order_items'].push({ id: 'dl-2', so_item_id: 'line-ret2', qty: 1, delivery_order_id: 'do-2', company_id: 2 });
    sb.tables['delivery_returns'].push({ id: 'dr-2', status: 'POSTED', company_id: 2 });
    sb.tables['delivery_return_items'].push({ id: 'dri-2', do_item_id: 'dl-2', qty_returned: 1, delivery_return_id: 'dr-2', company_id: 2 });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-ret2').stock_status).toBe('READY');
  });

  test('company 2 keeps ranking on the order date in the stored allocator', async () => {
    const early = so('SO-EARLY', '2026-11-01', 2);
    const moved = so('SO-MOVED', '2026-12-20', 2);
    const movedLine = { ...soLine('line-moved', moved, { fabricCode: 'RED' }), line_delivery_date: '2026-10-15', line_delivery_date_overridden: true };
    const sb = sharedWorld(2, {
      orders: [early, moved],
      lines: [soLine('line-early', early, { fabricCode: 'RED' }), movedLine],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), qty: 1, company_id: 2 }],
    });
    await recomputeSoStockAllocation(sb);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);
    expect(byId('line-early').stock_status).toBe('READY');
    expect(byId('line-moved').stock_status).toBe('PENDING');
  });
});

describe('6. once converted to a PO, hard binding from start to finish (owner 2026-12-02)', () => {
  test('a soft-held line whose units a live PO now holds gives its stock back', () => {
    const out = bindHardBoundBatches({
      lines: [bl('converted', { currentBatch: 'HC-PO-STK', poQty: 1 }), bl('other', { deliveryDate: '2026-12-30' })],
      lots: [lt('HC-PO-STK', 1)],
      freeCap: new Map([[freeBatchKey('HC-PO-STK', 'BF'), 1]]),
      poBatches: new Set(['HC-PO-STK']),
    });
    expect(out.get('converted')?.qtyReady).toBe(0);
    expect(out.get('other')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-STK', via: 'free' });
  });

  test('only the part no PO holds may come from stock', () => {
    const out = bindHardBoundBatches({
      lines: [bl('half', { need: 2, poQty: 1 })],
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
    const convLine = { ...soLine('line-conv', conv, { fabricCode: 'RED' }, 'READY'), allocated_batch_no: 'HC-DS001' };
    const sb = sharedWorld(1, {
      orders: [conv, other],
      lines: [convLine, soLine('line-other', other, { fabricCode: 'RED' })],
      lots: [{ id: 'lot-stk', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-DS001', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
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
    expect(byId('line-other').allocated_batch_no).toBe('HC-DS001');
    const planned = mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'line-conv')!;
    expect(planned.stockQty).toBe(0);
    expect(planned.poNumber).toBe('HC-PO-NEW');
    expect(planned.shortageQty).toBe(0);
  });

  test('a partly delivered line reaches free DS stock for its rest (qty 2, PO 1 delivered)', async () => {
    const order = so('SO-PART', '2026-12-10', 1);
    const line = { ...soLine('line-part', order, { fabricCode: 'RED' }), qty: 2, do_items: [{ id: 'doi-1', qty: 1, delivery_order_id: 'do-1' }] };
    const sb = sharedWorld(1, {
      orders: [order],
      lines: [line],
      lots: [{ id: 'lot-free', company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk({ fabricCode: 'RED' }), batch_no: 'HC-DS001', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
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
      poBatches: new Set(['HC-PO-OTHER']), freeNeedsDs: true,
    });
    expect(out.get('a')).toEqual({ qtyReady: 0, batchNo: null, via: null });
  });

  test('a blank-variant set never matches, even blank stock', () => {
    const out = bindHouzsSofaSets({
      sets: [set('blank', [sl('a', { variantKey: '' })])],
      lots: [sofaLot('FREE-1', SOFA_A, 1, { variantKey: '' })],
      freeCap: new Map(), poBatches: new Set(), freeNeedsDs: true,
    });
    expect(out.get('a')?.qtyReady).toBe(0);
  });

  test('a free DS set batch covers a whole set, every module from that one batch', () => {
    const out = bindHouzsSofaSets({
      sets: [set('s', [sl('a'), sl('b', { itemCode: SOFA_B })])],
      lots: [sofaLot('DS-SET:STK', SOFA_A, 1), sofaLot('DS-SET:STK', SOFA_B, 1)],
      freeCap: new Map([[freeBatchKey('DS-SET:STK', SOFA_A), 1], [freeBatchKey('DS-SET:STK', SOFA_B), 1]]),
      poBatches: new Set(['DS-SET:STK']), freeNeedsDs: true,
    });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'DS-SET:STK', via: 'free' });
    expect(out.get('b')).toEqual({ qtyReady: 1, batchNo: 'DS-SET:STK', via: 'free' });
  });

  test('R8: a stock adjustment or stock take number proves no dye lot, so it never covers a set', () => {
    for (const docBatch of ['HC-SA-2612-003', 'HC-STK-2612-001']) {
      const out = bindHouzsSofaSets({
        sets: [set('s', [sl('a'), sl('b', { itemCode: SOFA_B })])],
        lots: [sofaLot(docBatch, SOFA_A, 1), sofaLot(docBatch, SOFA_B, 1)],
        freeCap: new Map(), poBatches: new Set(), freeNeedsDs: true,
      });
      expect(out.get('a')).toEqual({ qtyReady: 0, batchNo: null, via: null });
      expect(out.get('b')).toEqual({ qtyReady: 0, batchNo: null, via: null });
    }
  });

  test('a set is never split across two free batches', () => {
    const out = bindHouzsSofaSets({
      sets: [set('s', [sl('a'), sl('b', { itemCode: SOFA_B })])],
      lots: [sofaLot('FREE-1', SOFA_A, 1), sofaLot('FREE-2', SOFA_B, 1)],
      freeCap: new Map(), poBatches: new Set(), freeNeedsDs: true,
    });
    expect(out.get('a')?.qtyReady).toBe(0);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('a set with its own live PO on any line waits for the PO instead of mixing free stock', () => {
    const out = bindHouzsSofaSets({
      sets: [set('s', [sl('a', { poQty: 1 }), sl('b', { itemCode: SOFA_B })])],
      lots: [sofaLot('FREE-1', SOFA_A, 1), sofaLot('FREE-1', SOFA_B, 1)],
      freeCap: new Map(), poBatches: new Set(), freeNeedsDs: true,
    });
    expect(out.get('a')?.qtyReady).toBe(0);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('by date: an older set takes the free batch a later set was READY on (owner 2026-12-03)', () => {
    const out = bindHouzsSofaSets({
      sets: [
        set('held', [sl('h', { currentBatch: 'DS-SET:FREE-1' })], { deliveryDate: '2026-12-20' }),
        set('older', [sl('o')], { deliveryDate: '2026-11-01' }),
      ],
      lots: [sofaLot('DS-SET:FREE-1', SOFA_A, 1)],
      freeCap: new Map(), poBatches: new Set(), freeNeedsDs: true,
    });
    expect(out.get('o')?.qtyReady).toBe(1);
    expect(out.get('h')?.qtyReady).toBe(0);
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

  test('allocator == MRP: another order own batch is refused, the stock-PO pieces given DS numbers cover the set', async () => {
    const owner = so('SO-OWNER', '2026-12-30', 1);
    const fresh = so('SO-FRESH', '2026-12-05', 1);
    const sb = sofaWorld({
      orders: [owner, fresh],
      lines: [sofaLine('own-a', owner, SOFA_A), sofaLine('new-a', fresh, SOFA_A), sofaLine('new-b', fresh, SOFA_B)],
      lots: [
        lotRow('l-own-a', SOFA_A, 'HC-PO-OWN', 2, '2026-09-01T00:00:00Z'), lotRow('l-own-b', SOFA_B, 'HC-PO-OWN', 1, '2026-09-01T00:00:00Z'),
        lotRow('l-stk-a', SOFA_A, 'HC-DS011', 1), lotRow('l-stk-b', SOFA_B, 'HC-DS012', 1),
      ],
      pos: [{ id: 'po-own', po_number: 'HC-PO-OWN', company_id: 1 }, { id: 'po-stk', po_number: 'HC-PO-STK', company_id: 1 }],
      poItems: [
        poItem('poi-own', 'po-own', 'HC-PO-OWN', SOFA_A, 'own-a', 2, 2),
        poItem('poi-own-b', 'po-own', 'HC-PO-OWN', SOFA_B, 'own-a', 1, 1),
        poItem('poi-stk-a', 'po-stk', 'HC-PO-STK', SOFA_A, null, 1, 1),
        poItem('poi-stk-b', 'po-stk', 'HC-PO-STK', SOFA_B, null, 1, 1),
      ],
    });
    sb.tables['dead_stock_tags'] = ['HC-DS011', 'HC-DS012'].map((ds_no) => ({ ds_no, set_key: 'HC-PO-STK', so_item_id: null, condition: 'GOOD', status: 'ACTIVE', company_id: 1 }));
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(sofaById(sb, 'own-a').stock_status).toBe('READY');
    expect(sofaById(sb, 'own-a').allocated_batch_no).toBe('HC-PO-OWN');
    for (const [id, ds] of [['new-a', 'HC-DS011'], ['new-b', 'HC-DS012']] as const) {
      expect(sofaById(sb, id).stock_status).toBe('READY');
      expect(sofaById(sb, id).allocated_batch_no).toBe(ds);
      const planned = mrp.sofaSets.find((x) => x.soItemId === id)!;
      expect(planned.stockQty).toBe(1);
      expect(planned.shortageQty).toBe(0);
      expect(planned.batchNo).toBe(ds);
    }
  });

  test('allocator == MRP: with only the other order batch on hand the set stays PENDING and MRP plans the purchase', async () => {
    const owner = so('SO-OWNER', '2026-12-30', 1);
    const fresh = so('SO-FRESH', '2026-12-05', 1);
    const sb = sofaWorld({
      orders: [owner, fresh],
      lines: [{ ...sofaLine('own-a', owner, SOFA_A), qty: 2 }, sofaLine('new-a', fresh, SOFA_A)],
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

describe('8. 2990 keeps its pooled / receipt rule (owner 2026-12-02: only Houzs changes)', () => {
  const RED_VK = vk({ fabricCode: 'RED' });
  const poStatus = (qty: number, received: number): string => (received >= qty ? 'RECEIVED' : 'PARTIALLY_RECEIVED');
  const linked = (id: string, order: Row, received: number, qty = 1): Row => ({
    ...soLine(id, order, { fabricCode: 'RED' }), qty,
    po_items: [{ qty, received_qty: received }],
  });
  const c2PoItem = (soItemId: string, poNo: string, qty: number, received: number, code = CODE): Row => ({
    id: `poi-${poNo}-${soItemId}`, purchase_order_id: `po-${poNo}`, item_code: code, item_group: 'bedframe', variants: { fabricCode: 'RED' }, so_item_id: soItemId,
    qty, received_qty: received, company_id: 2, warehouse_id: 'WH',
    po: { po_number: poNo, status: poStatus(qty, received), expected_at: '2026-12-08', purchase_location_id: 'WH', supplier_id: null },
  });
  const c2World = (extra: { orders: Row[]; lines: Row[]; balances: Row[]; lots: Row[]; poItems: Row[] }) => {
    const sb = sharedWorld(2, {
      orders: extra.orders, lines: extra.lines, balances: extra.balances, poItems: extra.poItems,
      pos: [...new Map(extra.poItems.map((p) => [p.purchase_order_id, { id: p.purchase_order_id, po_number: p.po.po_number, company_id: 2 }])).values()],
    });
    sb.tables['warehouses'].push({ id: 'SHOW', code: 'KL-SR', name: 'KL SHOWROOM', type: 'showroom', is_active: true, company_id: 2 });
    sb.tables['v_inventory_lots_open'] = extra.lots;
    return sb;
  };
  const byIdIn = (sb: any, id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);

  test('a linked line is lit by its PO received qty, even with the unit moved to a showroom', async () => {
    const order = so('2990-SO-1', '2026-12-10', 2);
    const sb = c2World({
      orders: [order],
      lines: [linked('line-1', order, 1)],
      balances: [{ warehouse_id: 'SHOW', item_code: CODE, variant_key: RED_VK, qty: 1, company_id: 2 }],
      lots: [{ warehouse_id: 'SHOW', item_code: CODE, variant_key: RED_VK, batch_no: '2990-PO-1', qty_remaining: 1, received_at: '2026-11-01T00:00:00Z' }],
      poItems: [c2PoItem('line-1', '2990-PO-1', 1, 1)],
    });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'line-1').stock_status).toBe('READY');
  });

  test('a partial receipt reads PARTIAL with the received count; the pool does not top it up', async () => {
    const order = so('2990-SO-2', '2026-12-10', 2);
    const sb = c2World({
      orders: [order],
      lines: [linked('line-2', order, 1, 2)],
      balances: [{ warehouse_id: 'WH', item_code: CODE, variant_key: RED_VK, qty: 2, company_id: 2 }],
      lots: [],
      poItems: [c2PoItem('line-2', '2990-PO-2', 2, 1)],
    });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'line-2').stock_status).toBe('PARTIAL');
    expect(byIdIn(sb, 'line-2').stock_qty_ready).toBe(1);
  });

  const SOFA_C2 = 'XAMMAR-2A(RHF)';
  const sofaC2World = (extra: { orders: Row[]; lines: Row[]; lots: Row[]; poItems: Row[] }) => {
    const sb = c2World({ orders: extra.orders, lines: extra.lines, balances: [], lots: extra.lots, poItems: extra.poItems });
    sb.tables['mfg_products'] = [{ id: 'p-sofa', code: SOFA_C2, name: SOFA_C2, category: 'SOFA', company_id: 2 }];
    return sb;
  };
  const sofaC2Line = (id: string, order: Row, variants: Row | null, poItems: Row[] = []): Row => ({
    ...soLine(id, order, {}), item_code: SOFA_C2, description: SOFA_C2, item_group: 'sofa', variants, po_items: poItems,
  });

  test('a 2990 sofa set with no covering batch is lit line by line from its PO received qty', async () => {
    const order = so('2990-SO-3', '2026-12-10', 2);
    const sb = sofaC2World({
      orders: [order],
      lines: [sofaC2Line('sofa-1', order, { fabricCode: 'EZ-010' }, [{ qty: 1, received_qty: 1 }])],
      lots: [],
      poItems: [c2PoItem('sofa-1', '2990-PO-3', 1, 1, SOFA_C2)],
    });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'sofa-1').stock_status).toBe('READY');
    expect(byIdIn(sb, 'sofa-1').allocated_batch_no).toBeNull();
  });

  test('2990 is unaffected by the Houzs sofa rules: blank variant and another order\'s PO batch still cover a set', async () => {
    const mine = so('2990-SO-4', '2026-12-10', 2);
    const other = so('2990-SO-5', '2026-12-30', 2);
    const sb = sofaC2World({
      orders: [mine, other],
      lines: [sofaC2Line('sofa-mine', mine, null), sofaC2Line('sofa-other', other, null, [{ qty: 1, received_qty: 1 }])],
      lots: [{ warehouse_id: 'WH', item_code: SOFA_C2, variant_key: '', batch_no: '2990-PO-OTHER', qty_remaining: 1, received_at: '2026-11-01T00:00:00Z' }],
      poItems: [c2PoItem('sofa-other', '2990-PO-OTHER', 1, 1, SOFA_C2)],
    });
    await recomputeSoStockAllocation(sb);
    expect(byIdIn(sb, 'sofa-mine').stock_status).toBe('READY');
    expect(byIdIn(sb, 'sofa-mine').allocated_batch_no).toBe('2990-PO-OTHER');
    expect(byIdIn(sb, 'sofa-other').stock_status).toBe('READY');
  });
});

describe('11. a part delivered from free stock does not use up the own PO (owner 2026-12-02)', () => {
  test('qty 3, 2 shipped from free stock, own PO of 1 not arrived: the line waits for its PO', () => {
    const poQty = linkedPoUnitsToArrive('SUBMITTED', 1, 0);
    expect(poQty).toBe(1);
    const out = bindHardBoundBatches({
      lines: [bl('rest', { need: 1, poQty, ownBatches: ['HC-PO-OWN'] })],
      lots: [lt('HC-PO-STK', 5)],
      freeCap: new Map([[freeBatchKey('HC-PO-STK', 'BF'), 5]]), poBatches: new Set(['HC-PO-STK', 'HC-PO-OWN']),
    });
    expect(out.get('rest')?.qtyReady ?? 0).toBe(0);
  });

  test('what keeps a line off free stock is what its own PO has still to deliver', () => {
    expect(linkedPoUnitsToArrive('PARTIALLY_RECEIVED', 3, 2)).toBe(1);
    expect(linkedPoUnitsToArrive('SUBMITTED', 2, 3)).toBe(0);
    expect(linkedPoUnitsToArrive('RECEIVED', 3, 2)).toBe(0);
    expect(linkedPoUnitsToArrive('CLOSED', 3, 1)).toBe(0);
    expect(linkedPoUnitsToArrive('CANCELLED', 2, 0)).toBe(0);
    expect(linkedPoUnitsToArrive('DRAFT', 2, 0)).toBe(0);
  });
});

const bedWorld = (extra: { orders: Row[]; lines: Row[]; lots: Row[]; poItems: Row[]; balances?: Row[] }) => sharedWorld(1, {
  ...extra,
  pos: [...new Map(extra.poItems.map((p) => [p.purchase_order_id, { id: p.purchase_order_id, po_number: p.po.po_number, company_id: 1 }])).values()],
});
const bedLot = (id: string, batch: string | null, variants: Row, qty = 1): Row => ({
  id, company_id: 1, warehouse_id: 'WH', item_code: CODE, variant_key: vk(variants), batch_no: batch, qty_remaining: qty, received_at: '2026-10-01T00:00:00Z',
});
const bedPoItem = (poNo: string, soItemId: string | null, variants: Row, qty: number, received: number, status = 'RECEIVED'): Row => ({
  id: `poi-${poNo}-${soItemId ?? 'stock'}`, purchase_order_id: `po-${poNo}`, item_code: CODE, item_group: 'bedframe', variants, so_item_id: soItemId,
  qty, received_qty: received, company_id: 1, warehouse_id: 'WH',
  po: { po_number: poNo, status, expected_at: '2026-12-08', purchase_location_id: 'WH', supplier_id: null },
});
const lineIn = (sb: { tables: Record<string, Row[]> }, id: string) => sb.tables['mfg_sales_order_items']!.find((l: Row) => l.id === id)!;
const plannedIn = (mrp: Awaited<ReturnType<typeof computeMrp>>, id: string) => mrp.skus.flatMap((s) => s.lines).find((l) => l.soItemId === id)!;
const BLUE_V = { fabricCode: 'BLUE' };
const RED_V = { fabricCode: 'RED' };

describe('12. own PO goods received but gone do not keep the line waiting (owner 2026-12-02, 1A)', () => {
  test('received own goods gone, nothing still to arrive: the line takes same-variant free stock', () => {
    const out = bindHardBoundBatches({
      lines: [bl('gone', { ownBatches: ['HC-PO-OWN'], poQty: 0 })],
      lots: [lt(null, 1)],
      freeCap: new Map(), poBatches: new Set(['HC-PO-OWN']),
    });
    expect(out.get('gone')).toEqual({ qtyReady: 1, batchNo: null, via: 'free' });
  });

  test('own goods partly on hand: the own unit first, free stock for the unit that is gone', () => {
    const out = bindHardBoundBatches({
      lines: [bl('half', { need: 2, ownBatches: ['HC-PO-OWN'], poQty: 0 })],
      lots: [lt('HC-PO-OWN', 1), lt(null, 1)],
      freeCap: new Map(), poBatches: new Set(['HC-PO-OWN']),
    });
    expect(out.get('half')).toEqual({ qtyReady: 2, batchNo: 'HC-PO-OWN', via: 'own' });
  });

  test('units still to arrive keep blocking free stock', () => {
    const out = bindHardBoundBatches({
      lines: [bl('waits', { need: 2, ownBatches: ['HC-PO-OWN'], poQty: 1 })],
      lots: [lt('HC-PO-OWN', 1), lt(null, 1)],
      freeCap: new Map(), poBatches: new Set(['HC-PO-OWN']),
    });
    expect(out.get('waits')?.qtyReady).toBe(1);
  });

  test('allocator == MRP: own unit received then lost, a DS-numbered unit of the same variant on hand, a stock-PO unit of the same variant on hand: READY on it, MRP plans no purchase', async () => {
    const order = so('SO-GONE', '2026-12-10', 1);
    const sb = bedWorld({
      orders: [order],
      lines: [soLine('line-gone', order, RED_V)],
      lots: [bedLot('lot-stk', 'HC-DS001', RED_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-gone', RED_V, 1, 1), bedPoItem('HC-PO-STK', null, RED_V, 1, 1)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(lineIn(sb, 'line-gone').stock_status).toBe('READY');
    expect(lineIn(sb, 'line-gone').allocated_batch_no).toBe('HC-DS001');
    expect(plannedIn(mrp, 'line-gone').stockQty).toBe(1);
    expect(plannedIn(mrp, 'line-gone').shortageQty).toBe(0);
  });

  const sofaSet = (key: string, lines: SofaSetBindLine[]): SofaSetBindSet => ({ key, docNo: `SO-${key}`, deliveryDate: '2026-12-10', warehouseId: 'W1', lines });
  const sofa = (id: string, itemCode: string, over: Partial<SofaSetBindLine> = {}): SofaSetBindLine => ({
    id, itemCode, variantKey: SOFA_VK, need: 1, ownBatches: ['HC-PO-OWN'], currentBatch: 'HC-PO-OWN', heldQty: 1, poQty: 0, ...over,
  });
  const sLot = (batchNo: string, itemCode: string, qty = 1): BatchLot => ({ warehouseId: 'W1', itemCode, variantKey: SOFA_VK, batchNo, qty, receivedAt: '2026-10-01' });
  const stkCap = new Map([[freeBatchKey('HC-PO-STK', SOFA_A), 1], [freeBatchKey('HC-PO-STK', SOFA_B), 1]]);

  test('sofa set: own goods gone, nothing to arrive: a free batch covering the whole set binds it', () => {
    const out = bindHouzsSofaSets({
      sets: [sofaSet('s', [sofa('a', SOFA_A), sofa('b', SOFA_B)])],
      lots: [sLot('DS-SET:STK', SOFA_A), sLot('DS-SET:STK', SOFA_B)],
      freeCap: stkCap, poBatches: new Set(['HC-PO-OWN', 'HC-PO-STK']), freeNeedsDs: true,
    });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'DS-SET:STK', via: 'free' });
    expect(out.get('b')).toEqual({ qtyReady: 1, batchNo: 'DS-SET:STK', via: 'free' });
  });

  test('sofa set: a module still to arrive keeps the set waiting', () => {
    const out = bindHouzsSofaSets({
      sets: [sofaSet('s', [sofa('a', SOFA_A), sofa('b', SOFA_B, { poQty: 1 })])],
      lots: [sLot('HC-PO-STK', SOFA_A), sLot('HC-PO-STK', SOFA_B)],
      freeCap: stkCap, poBatches: new Set(['HC-PO-OWN', 'HC-PO-STK']), freeNeedsDs: true,
    });
    expect(out.get('a')?.qtyReady).toBe(0);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('sofa set: one module own on hand, one gone, no free batch covers: it keeps its own module', () => {
    const out = bindHouzsSofaSets({
      sets: [sofaSet('s', [sofa('a', SOFA_A), sofa('b', SOFA_B)])],
      lots: [sLot('HC-PO-OWN', SOFA_A)],
      freeCap: new Map(), poBatches: new Set(['HC-PO-OWN']), freeNeedsDs: true,
    });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-OWN', via: 'own' });
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('sofa set: one module own on hand, one gone, a free batch covers: the whole set moves to it', () => {
    const out = bindHouzsSofaSets({
      sets: [sofaSet('s', [sofa('a', SOFA_A), sofa('b', SOFA_B)])],
      lots: [sLot('HC-PO-OWN', SOFA_A), sLot('DS-SET:STK', SOFA_A), sLot('DS-SET:STK', SOFA_B)],
      freeCap: stkCap, poBatches: new Set(['HC-PO-OWN', 'HC-PO-STK']), freeNeedsDs: true,
    });
    expect(out.get('a')?.batchNo).toBe('DS-SET:STK');
    expect(out.get('b')?.batchNo).toBe('DS-SET:STK');
  });
});

describe('13. a qty cut or a variant change frees own-PO goods (owner 2026-12-02, 2A)', () => {
  const RED_K = vk(RED_V);
  const BLUE_K = vk(BLUE_V);
  const recv = (soItemId: string | null, receivedQty: number, poVariantKey = RED_K, poItemId = 'poi-1'): ReceivedPoLine =>
    ({ poItemId, poNumber: 'HC-PO-OWN', itemCode: 'BF', soItemId, receivedQty, poVariantKey });
  const owner = (stillOwed: number, variantKey = RED_K, dead = false): BatchOwner => ({ dead, ordered: stillOwed, stillOwed, variantKey });
  const ownLot = (qty: number, variantKey = RED_K): BatchLot => lt('HC-PO-OWN', qty, { variantKey });
  const K = freeBatchKey('HC-PO-OWN', 'BF');

  test('qty cut 2 -> 1 with 2 received and on hand: one unit is free; the line keeps its batch', () => {
    const c = classifyPoBatches({ received: [recv('L', 2)], sliceOwners: new Map(), owners: new Map([['L', owner(1)]]), lots: [ownLot(2)] });
    expect(freeCapLeft(c.freeCap, 'HC-PO-OWN', 'BF', RED_K)).toBe(1);
    expect(c.ownBatchesBySoItem.get('L')).toEqual(['HC-PO-OWN']);
  });

  test('one of 2 delivered from the own PO: the unit left on hand is still the line\'s', () => {
    const c = classifyPoBatches({ received: [recv('L', 2)], sliceOwners: new Map(), owners: new Map([['L', owner(1)]]), lots: [ownLot(1)] });
    expect(c.freeCap.get(K)).toBe(0);
  });

  test('variant changed RED -> BLUE: the RED receipt is free and the batch is no longer the line\'s own', () => {
    const c = classifyPoBatches({ received: [recv('L', 1)], sliceOwners: new Map(), owners: new Map([['L', owner(1, BLUE_K)]]), lots: [ownLot(1)] });
    expect(c.freeCap.get(K)).toBe(1);
    expect(c.ownBatchesBySoItem.has('L')).toBe(false);
  });

  test('a blank PO variant proves nothing: the link stands', () => {
    expect(ownPoVariantMismatch('', BLUE_K)).toBe(false);
    expect(ownPoVariantMismatch(RED_K, '')).toBe(false);
    expect(ownPoVariantMismatch('FabricCode = Red', RED_K)).toBe(false);
    const c = classifyPoBatches({ received: [recv('L', 1, '')], sliceOwners: new Map(), owners: new Map([['L', owner(1, BLUE_K)]]), lots: [ownLot(1)] });
    expect(c.ownBatchesBySoItem.get('L')).toEqual(['HC-PO-OWN']);
    expect(c.freeCap.get(K) ?? 0).toBe(0);
  });

  test('a released RED unit is free, a live BLUE owner of the same batch is not robbed (owner absent from the sweep)', () => {
    const c = classifyPoBatches({
      received: [recv('changed', 1, RED_K, 'poi-1'), recv('blue-owner', 1, BLUE_K, 'poi-2')],
      sliceOwners: new Map(),
      owners: new Map([['changed', owner(1, BLUE_K)], ['blue-owner', owner(1, BLUE_K)]]),
      lots: [ownLot(1, RED_K), ownLot(1, BLUE_K)],
    });
    const out = bindHardBoundBatches({
      lines: [bl('wants-blue', { variantKey: BLUE_K }), bl('wants-red', { variantKey: RED_K, deliveryDate: '2026-12-30' })],
      lots: [ownLot(1, RED_K), ownLot(1, BLUE_K)],
      freeCap: c.freeCap, poBatches: new Set(['HC-PO-OWN']),
    });
    expect(out.get('wants-blue')?.qtyReady).toBe(0);
    expect(out.get('wants-red')).toEqual({ qtyReady: 1, batchNo: 'HC-PO-OWN', via: 'free' });
  });

  test('a stock PO line sliced to a live line is that line\'s own batch; what the slice does not need is free', () => {
    const c = classifyPoBatches({
      received: [recv(null, 3)], sliceOwners: new Map([['poi-1', ['S']]]), owners: new Map([['S', owner(1)]]), lots: [ownLot(3)],
    });
    expect(c.ownBatchesBySoItem.get('S')).toEqual(['HC-PO-OWN']);
    expect(c.freeCap.get(K)).toBe(2);
  });

  test('a PO line of a variant the line no longer wants is out of its PO count and its units to arrive', () => {
    const row = (poVariantKey: string): LinkedPoRow => ({ soItemId: 'L', poNumber: 'HC-PO-OWN', status: 'SUBMITTED', qty: 2, receivedQty: 0, poVariantKey, sliceQty: null });
    const changed = linkedPoSupply([row(RED_K)], new Map([['L', BLUE_K]]));
    expect(changed.toArrive.get('L') ?? 0).toBe(0);
    expect(changed.qty.get('L') ?? 0).toBe(0);
    const same = linkedPoSupply([row(BLUE_K)], new Map([['L', BLUE_K]]));
    expect(same.toArrive.get('L')).toBe(2);
    expect(linkedPoSupply([row(RED_K)], null).qty.get('L')).toBe(2);
  });

  test('allocator == MRP: qty cut to 1 with 2 received: the line stands on one, the second waits for a DS number before another order takes it (owner 2026-12-16): the line stands on one, the other order takes the second', async () => {
    const cut = so('SO-CUT', '2026-12-10', 1);
    const other = so('SO-OTHER', '2026-12-20', 1);
    const sb = bedWorld({
      orders: [cut, other],
      lines: [soLine('line-cut', cut, RED_V), soLine('line-other', other, RED_V)],
      lots: [bedLot('lot-own', 'HC-PO-OWN', RED_V, 2)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-cut', RED_V, 2, 2)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(lineIn(sb, 'line-cut').stock_status).toBe('READY');
    expect(lineIn(sb, 'line-other').stock_status).toBe('PENDING');
    expect(plannedIn(mrp, 'line-cut').shortageQty).toBe(0);
    expect(plannedIn(mrp, 'line-other').stockQty).toBe(0);
    expect(plannedIn(mrp, 'line-other').shortageQty).toBe(1);
  });

  test('allocator == MRP: variant changed RED -> BLUE after receipt: the RED unit is free but waits for a DS number; the BLUE line is short: the RED unit goes to a RED order; the BLUE line is short', async () => {
    const changed = so('SO-CHG', '2026-12-10', 1);
    const other = so('SO-RED', '2026-12-20', 1);
    const sb = bedWorld({
      orders: [changed, other],
      lines: [soLine('line-chg', changed, BLUE_V), soLine('line-red', other, RED_V)],
      lots: [bedLot('lot-own', 'HC-PO-OWN', RED_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-chg', RED_V, 1, 1)],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(lineIn(sb, 'line-chg').stock_status).toBe('PENDING');
    expect(lineIn(sb, 'line-red').stock_status).toBe('PENDING');
    expect(plannedIn(mrp, 'line-chg').shortageQty).toBe(1);
    expect(plannedIn(mrp, 'line-red').stockQty).toBe(0);
  });

  test('allocator == MRP: variant changed while its PO is open: MRP no longer counts that PO for the line', async () => {
    const changed = so('SO-CHG', '2026-12-10', 1);
    const sb = bedWorld({
      orders: [changed],
      lines: [soLine('line-chg', changed, BLUE_V)],
      lots: [],
      poItems: [bedPoItem('HC-PO-OWN', 'line-chg', RED_V, 1, 0, 'SUBMITTED')],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(lineIn(sb, 'line-chg').stock_status).toBe('PENDING');
    expect(plannedIn(mrp, 'line-chg').shortageQty).toBe(1);
    expect(plannedIn(mrp, 'line-chg').poNumber).toBeNull();
  });

  test('allocator == MRP: variant changed while its PO is open, BLUE DS stock on hand: the line takes it', async () => {
    const changed = so('SO-CHG', '2026-12-10', 1);
    const sb = bedWorld({
      orders: [changed],
      lines: [soLine('line-chg', changed, BLUE_V)],
      lots: [bedLot('lot-free', 'HC-DS001', BLUE_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-chg', RED_V, 1, 0, 'SUBMITTED')],
    });
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    expect(lineIn(sb, 'line-chg').stock_status).toBe('READY');
    expect(plannedIn(mrp, 'line-chg').stockQty).toBe(1);
    expect(plannedIn(mrp, 'line-chg').shortageQty).toBe(0);
  });

  test('2990 is unchanged: a linked line is still lit by its PO receipt whatever that PO variant', async () => {
    const order = so('2990-SO-9', '2026-12-10', 2);
    const sb = sharedWorld(2, {
      orders: [order],
      lines: [{ ...soLine('line-c2', order, BLUE_V), po_items: [{ qty: 1, received_qty: 1 }] }],
      poItems: [{ ...bedPoItem('2990-PO-9', 'line-c2', RED_V, 1, 1), company_id: 2 }],
      pos: [{ id: 'po-2990-PO-9', po_number: '2990-PO-9', company_id: 2 }],
    });
    await recomputeSoStockAllocation(sb);
    expect(lineIn(sb, 'line-c2').stock_status).toBe('READY');
  });
});

describe('14. a stock adjustment batched with a real PO is received against it (owner 2026-12-08, option A)', () => {
  const saLine = (batch: string, variants: Row, qty: number): Row => ({
    id: `sal-${batch}-${qty}`, company_id: 1, item_code: CODE, variant_key: vk(variants), batch_no: batch, qty,
  });
  const run = async (extra: { lines: Row[]; orders: Row[]; lots: Row[]; poItems: Row[]; sa: Row[] }) => {
    const sb = bedWorld(extra);
    sb.tables['stock_adjustment_lines'] = extra.sa;
    const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    await recomputeSoStockAllocation(sb);
    return { sb, mrp };
  };

  test('SA +1 with the PO number of a line whose PO is not received yet: the line is READY on its own PO, in both engines', async () => {
    const order = so('SO-OWN', '2026-12-10', 1);
    const { sb, mrp } = await run({
      orders: [order], lines: [soLine('line-own', order, RED_V)],
      lots: [bedLot('lot-sa', 'HC-PO-OWN', RED_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-own', RED_V, 1, 0, 'SUBMITTED')],
      sa: [saLine('HC-PO-OWN', RED_V, 1)],
    });
    expect(lineIn(sb, 'line-own').stock_status).toBe('READY');
    expect(plannedIn(mrp, 'line-own').stockQty).toBe(1);
    expect(plannedIn(mrp, 'line-own').shortageQty).toBe(0);
  });

  test('without the adjustment receipt the same lot lights nothing (the rule before option A)', async () => {
    const order = so('SO-OWN', '2026-12-10', 1);
    const { sb } = await run({
      orders: [order], lines: [soLine('line-own', order, RED_V)],
      lots: [bedLot('lot-sa', 'HC-PO-OWN', RED_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-own', RED_V, 1, 0, 'SUBMITTED')],
      sa: [],
    });
    expect(lineIn(sb, 'line-own').stock_status).toBe('PENDING');
  });

  test('the PO\'s own line is served before an older order', async () => {
    const own = so('SO-OWN', '2026-12-20', 1);
    const older = so('SO-OLDER', '2026-11-01', 1);
    const { sb } = await run({
      orders: [own, older], lines: [soLine('line-own', own, RED_V), soLine('line-older', older, RED_V)],
      lots: [bedLot('lot-sa', 'HC-PO-OWN', RED_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-own', RED_V, 1, 0, 'SUBMITTED')],
      sa: [saLine('HC-PO-OWN', RED_V, 1)],
    });
    expect(lineIn(sb, 'line-own').stock_status).toBe('READY');
    expect(lineIn(sb, 'line-older').stock_status).toBe('PENDING');
  });

  test('a free label (PO-SAD-001) binds to no PO: it is free stock, offered once it gets a DS number: it is pooled stock for any order', async () => {
    const own = so('SO-OWN', '2026-12-20', 1);
    const older = so('SO-OLDER', '2026-11-01', 1);
    const { sb } = await run({
      orders: [own, older], lines: [soLine('line-own', own, RED_V), soLine('line-older', older, RED_V)],
      lots: [bedLot('lot-sa', 'PO-SAD-001', RED_V)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-own', RED_V, 1, 0, 'SUBMITTED')],
      sa: [saLine('PO-SAD-001', RED_V, 1)],
    });
    expect(lineIn(sb, 'line-own').stock_status).toBe('PENDING');
    expect(lineIn(sb, 'line-older').stock_status).toBe('PENDING');
  });

  test('over the cap: SA +2 on a PO line with 1 outstanding binds 1; the other unit is free stock that waits for a DS number binds 1; the other unit is free stock under the PO batch', async () => {
    const own = so('SO-OWN', '2026-12-20', 1);
    const other = so('SO-OTHER', '2026-12-25', 1);
    const { sb } = await run({
      orders: [own, other], lines: [soLine('line-own', own, RED_V), soLine('line-other', other, RED_V)],
      lots: [bedLot('lot-sa', 'HC-PO-OWN', RED_V, 2)],
      poItems: [bedPoItem('HC-PO-OWN', 'line-own', RED_V, 1, 0, 'SUBMITTED')],
      sa: [saLine('HC-PO-OWN', RED_V, 2)],
    });
    expect(lineIn(sb, 'line-own').stock_status).toBe('READY');
    expect(lineIn(sb, 'line-other').stock_status).toBe('PENDING');
  });
});
