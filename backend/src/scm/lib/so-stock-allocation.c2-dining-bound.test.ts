/* 2990 DINING BINDS SO -> PO LIKE HOUZS (owner decision 2026-12-08, option A).
 * Trigger: 2990-PO-2612-042 was raised for 2990-SO-2611-158, but pooled MRP gave
 * its chairs to the earlier 2990-SO-2611-109, so -158 read short. A PO raised for
 * a 2990 dining line now serves only that line; only a line with no PO of its own
 * is short. 2990 sofa / bedframe / Sofa Accessory stay pooled on an order created
 * before 2026-12-17 (owner 2026-12-17, tests at the end); Houzs unchanged.
 */
import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation, isBoundLineForCompany, isOwnPoOnlyLine } from './so-stock-allocation';

type Row = Record<string, any>;

function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    let pendingInsert: Row | Row[] | null = null;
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
      return { data: rows(), error: null };
    };
    const builder: any = {
      select: () => builder,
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

const WH = 'WH-PG';

type World = {
  group: string;
  code: string;
  company: number;
  ownPo: { status: string; qty: number; received: number } | null;
  lots: Row[];
  pooled: Row[];
};

const order = (docNo: string, delivery: string, company: number): Row => ({
  doc_no: docNo, status: 'IN_PRODUCTION', created_at: '2026-11-24T00:00:00Z', customer_delivery_date: delivery,
  company_id: company, processing_date: '2026-11-25',
});

const soLine = (id: string, docNo: string, w: World, qty: number, ownPo: boolean): Row => ({
  id, doc_no: docNo, item_code: w.code, item_group: w.group, variants: {}, qty, warehouse_id: WH,
  stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false, allocated_batch_no: null, company_id: w.company,
  so: { status: 'IN_PRODUCTION' },
  po_items: ownPo && w.ownPo ? [{ qty: w.ownPo.qty, received_qty: w.ownPo.received }] : [],
});

const world = (w: World) => fakeSb({
  stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
  warehouses: [{ id: WH, code: 'PG', name: 'PENANG WAREHOUSE', type: 'warehouse', company_id: w.company }],
  state_warehouse_mappings: [],
  mfg_sales_orders: [order('SO-109', '2026-12-20', w.company), order('SO-158', '2027-01-03', w.company)],
  mfg_sales_order_items: [soLine('line-109', 'SO-109', w, 4, false), soLine('line-158', 'SO-158', w, 4, true)],
  mfg_products: [{ code: w.code, category: w.group.toUpperCase() }],
  inventory_balances: w.pooled,
  v_inventory_lots_open: [],
  inventory_lots: w.lots,
  purchase_orders: [{ id: 'po-042', po_number: 'PO-042', company_id: w.company, status: w.ownPo?.status ?? 'SUBMITTED' }],
  purchase_order_items: w.ownPo
    ? [{ id: 'poi-042', purchase_order_id: 'po-042', item_code: w.code, item_group: w.group, variants: {}, so_item_id: 'line-158',
      qty: w.ownPo.qty, received_qty: w.ownPo.received, company_id: w.company, po: { status: w.ownPo.status, po_number: 'PO-042' } }]
    : [],
  purchase_order_item_allocations: [],
  grn_items: [], stock_adjustment_lines: [],
  delivery_orders: [], delivery_order_items: [], delivery_returns: [], delivery_return_items: [],
  mfg_so_audit_log: [], mfg_so_status_changes: [],
});

const lot = (batch: string | null, qty: number, company: number, code = 'DINING CHAIR'): Row => ({
  id: `lot-${batch ?? 'none'}`, company_id: company, warehouse_id: WH, item_code: code, variant_key: '',
  batch_no: batch, qty_remaining: qty, received_at: '2026-12-29T00:00:00Z',
});
const balance = (qty: number, company: number, code = 'DINING CHAIR'): Row => ({
  company_id: company, warehouse_id: WH, item_code: code, variant_key: '', qty,
});

const line = (sb: any, id: string) => sb.tables['mfg_sales_order_items'].find((l: Row) => l.id === id);

const dining = (over: Partial<World>): World => ({ group: 'dining', code: 'DINING CHAIR', company: 2, ownPo: null, lots: [], pooled: [], ...over });

describe('isBoundLineForCompany — the one binding gate', () => {
  test('2990 binds dining always; on an older order nothing else; Houzs keeps every bound group', () => {
    expect(isBoundLineForCompany(2, 'dining', 'DINING CHAIR', false)).toBe(true);
    expect(isBoundLineForCompany(2, 'DINING', 'DINING TABLE TOP', null)).toBe(true);
    for (const g of ['sofa', 'bedframe', 'fabric_accessory', 'mattress', 'accessory', 'others']) {
      expect(isBoundLineForCompany(2, g, 'X (SP)', false)).toBe(false);
      expect(isBoundLineForCompany(2, g, 'X (SP)', null)).toBe(false);
    }
    for (const g of ['sofa', 'bedframe', 'fabric_accessory', 'dining']) {
      expect(isBoundLineForCompany(1, g, 'X', null)).toBe(true);
      expect(isBoundLineForCompany(1, g, 'X', false)).toBe(true);
    }
    expect(isBoundLineForCompany(1, 'mattress', 'AKEMI (SP)', null)).toBe(true);
    expect(isBoundLineForCompany(1, 'mattress', 'AKEMI (K)', true)).toBe(false);
    expect(isBoundLineForCompany(null, 'dining', 'DINING CHAIR', true)).toBe(false);
  });

  test('2990 on an order created from 2026-12-17 (c2_order_bound): the same groups bind as Houzs (owner 2026-12-17)', () => {
    expect(isBoundLineForCompany(2, 'bedframe', 'NOVA-(Q)', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'SOFA', 'KOBE-2S', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'fabric_accessory', 'SQUARE PILLOW', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'mattress', 'CLOUD (SP)', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'mattress', 'CLOUD (Q)', true)).toBe(false);
    for (const g of ['accessory', 'others']) expect(isBoundLineForCompany(2, g, 'X (SP)', true)).toBe(false);
    for (const [g, code] of [['bedframe', 'NOVA-(Q)'], ['mattress', 'CLOUD (SP)'], ['fabric_accessory', 'SQUARE PILLOW'], ['mattress', 'CLOUD (Q)']] as const) {
      expect(isBoundLineForCompany(2, g, code, true)).toBe(isBoundLineForCompany(1, g, code, null));
    }
  });

  test('an older 2990 order keeps pooling every group except dining (owner 2026-12-17, option A)', () => {
    for (const [g, code] of [['bedframe', 'NOVA-(Q)'], ['SOFA', 'KOBE-2S'], ['fabric_accessory', 'SQUARE PILLOW'], ['mattress', 'CLOUD (SP)']] as const) {
      expect(isBoundLineForCompany(2, g, code, false)).toBe(false);
    }
    expect(isBoundLineForCompany(2, 'dining', 'AN-DINING LEG', false)).toBe(true);
  });

  test('dining is own-PO only: Houzs always, 2990 on an order created from 2026-12-17 (owner 2026-12-17)', () => {
    expect(isOwnPoOnlyLine(1, 'dining')).toBe(true);
    expect(isOwnPoOnlyLine(2, 'dining', true)).toBe(true);
    expect(isOwnPoOnlyLine(2, 'DINING', true)).toBe(true);
    expect(isOwnPoOnlyLine(2, 'dining', false)).toBe(false);
    expect(isOwnPoOnlyLine(2, 'dining')).toBe(false);
    expect(isOwnPoOnlyLine(2, 'bedframe', true)).toBe(false);
    expect(isOwnPoOnlyLine(1, 'bedframe')).toBe(false);
    expect(isOwnPoOnlyLine(null, 'dining', true)).toBe(false);
  });
});

describe('2990 dining: the PO raised for a line serves only that line', () => {
  test('own PO received and on hand: the later order (SO-158) is READY on it, the earlier one with no PO stays short', async () => {
    const sb = world(dining({ ownPo: { status: 'RECEIVED', qty: 4, received: 4 }, lots: [lot('PO-042', 4, 2)], pooled: [balance(4, 2)] }));
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
    expect(line(sb, 'line-158').stock_qty_ready).toBe(4);
    expect(line(sb, 'line-109').stock_status).toBe('PENDING');
  });

  test('own PO still open: SO-158 waits for it and does not take un-batched stock; SO-109 has no PO and is short', async () => {
    const sb = world(dining({ ownPo: { status: 'SUBMITTED', qty: 4, received: 0 }, lots: [lot(null, 4, 2)], pooled: [balance(4, 2)] }));
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('PENDING');
    expect(line(sb, 'line-109').stock_status).toBe('PENDING');
  });

  test('another order\'s received own-PO units are never given to the earlier order', async () => {
    const sb = world(dining({ ownPo: { status: 'RECEIVED', qty: 4, received: 4 }, lots: [lot('PO-042', 8, 2)], pooled: [balance(8, 2)] }));
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
    expect(line(sb, 'line-109').stock_status).toBe('PENDING');
  });
});

describe('guards: 2990 non-dining stays pooled', () => {
  for (const [group, code] of [['bedframe', 'NOVA-(Q)'], ['fabric_accessory', 'SB02']] as const) {
    test(`2990 ${group}: un-batched stock still goes to the earlier order`, async () => {
      const sb = world({ group, code, company: 2, ownPo: { status: 'SUBMITTED', qty: 4, received: 0 }, lots: [lot(null, 4, 2, code)], pooled: [balance(4, 2, code)] });
      await recomputeSoStockAllocation(sb);
      expect(line(sb, 'line-109').stock_status).toBe('READY');
      expect(line(sb, 'line-158').stock_status).toBe('PENDING');
    });
  }
});

/* OWNER 2026-12-17: 2990 BEDFRAME / SOFA bind like Houzs, only on sales orders
 * CREATED from 2026-12-17 (the line's c2_order_bound, stamped by the database
 * from the order's created_at). Free stock still fills a bound line with no PO
 * (no DS number in 2990); goods an older pooled order stands on stay its own. */
const FABRIC = { fabricCode: 'KN-01' };
const lotV = (batch: string | null, qty: number, code: string): Row => ({ ...lot(batch, qty, 2, code), variant_key: 'fabriccode=kn-01' });
const lotOf = (group: string, batch: string | null, qty: number, code: string): Row => (['mattress', 'dining'].includes(group) ? lot(batch, qty, 2, code) : lotV(batch, qty, code));
const balOf = (group: string, qty: number, code: string): Row => (['mattress', 'dining'].includes(group) ? balance(qty, 2, code) : balV(qty, code));
const balV = (qty: number, code: string): Row => ({ ...balance(qty, 2, code), variant_key: 'fabriccode=kn-01' });
const bedframeWorld = (o: { ownPo: World['ownPo']; lots: Row[]; pooled: Row[]; newOrder: boolean; oldReady?: number }) => {
  const sb = world({ group: 'bedframe', code: 'NOVA-(Q)', company: 2, ownPo: o.ownPo, lots: o.lots, pooled: o.pooled });
  for (const l of sb.tables['mfg_sales_order_items'] as Row[]) {
    l.variants = FABRIC;
    l.c2_order_bound = l.id === 'line-158' ? o.newOrder : false;
    if (l.id === 'line-109' && o.oldReady) { l.stock_status = 'READY'; l.stock_qty_ready = o.oldReady; }
  }
  for (const p of sb.tables['purchase_order_items'] as Row[]) p.variants = FABRIC;
  return sb;
};

describe('2990 bedframe on an order created from 2026-12-17 binds SO -> PO', () => {
  test('the new order is READY on its own PO; the older pooled order is not covered by it', async () => {
    const sb = bedframeWorld({ ownPo: { status: 'RECEIVED', qty: 4, received: 4 }, lots: [lotV('PO-042', 4, 'NOVA-(Q)')], pooled: [balV(4, 'NOVA-(Q)')], newOrder: true });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
    expect(line(sb, 'line-109').stock_status).toBe('PENDING');
  });

  test('an OLD order that got a PO raised today stays pooled: the earlier order still takes the stock', async () => {
    const sb = bedframeWorld({ ownPo: { status: 'SUBMITTED', qty: 4, received: 0 }, lots: [lotV(null, 4, 'NOVA-(Q)')], pooled: [balV(4, 'NOVA-(Q)')], newOrder: false });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-109').stock_status).toBe('READY');
    expect(line(sb, 'line-158').stock_status).toBe('PENDING');
  });

  test('a new bound line with no PO is filled by free stock, no DS number needed', async () => {
    const sb = bedframeWorld({ ownPo: null, lots: [lotV(null, 4, 'NOVA-(Q)')], pooled: [balV(4, 'NOVA-(Q)')], newOrder: true });
    sb.tables['mfg_sales_order_items'] = (sb.tables['mfg_sales_order_items'] as Row[]).filter((l) => l.id === 'line-158');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
    expect(line(sb, 'line-158').stock_qty_ready).toBe(4);
  });

  test('free stock an older pooled order is READY on stays with it; the new line takes only the rest', async () => {
    const sb = bedframeWorld({ ownPo: null, lots: [lotV(null, 6, 'NOVA-(Q)')], pooled: [balV(6, 'NOVA-(Q)')], newOrder: true, oldReady: 4 });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-109').stock_status).toBe('READY');
    expect(line(sb, 'line-109').stock_qty_ready).toBe(4);
    expect(line(sb, 'line-158').stock_status).toBe('PARTIAL');
    expect(line(sb, 'line-158').stock_qty_ready).toBe(2);
  });

  test('a new bound line whose own PO is still open waits for it and does not take free stock', async () => {
    const sb = bedframeWorld({ ownPo: { status: 'SUBMITTED', qty: 4, received: 0 }, lots: [lotV(null, 4, 'NOVA-(Q)')], pooled: [balV(4, 'NOVA-(Q)')], newOrder: true });
    sb.tables['mfg_sales_order_items'] = (sb.tables['mfg_sales_order_items'] as Row[]).filter((l) => l.id === 'line-158');
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('PENDING');
  });
});

describe('2990 sofa on an order created from 2026-12-17 binds its set to its own PO', () => {
  const sofaWorld = (newOrder: boolean) => {
    const lots = [lotV('PO-042', 4, 'KOBE-2S')];
    const sb = world({ group: 'sofa', code: 'KOBE-2S', company: 2, ownPo: { status: 'RECEIVED', qty: 4, received: 4 }, lots, pooled: [balV(4, 'KOBE-2S')] });
    sb.tables['v_inventory_lots_open'] = lots.map((l) => ({ ...l }));
    for (const l of sb.tables['mfg_sales_order_items'] as Row[]) { l.variants = FABRIC; l.c2_order_bound = l.id === 'line-158' ? newOrder : false; }
    for (const p of sb.tables['purchase_order_items'] as Row[]) p.variants = FABRIC;
    return sb;
  };

  test('new order: its own PO batch serves its set; the earlier pooled order does not take it', async () => {
    const sb = sofaWorld(true);
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
    expect(line(sb, 'line-109').stock_status).toBe('PENDING');
  });

  test('old order: the set stays pooled, the earlier delivery takes the covering batch first', async () => {
    const sb = sofaWorld(false);
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-109').stock_status).toBe('READY');
    expect(line(sb, 'line-109').allocated_batch_no).toBe('PO-042');
  });
});

/* OWNER 2026-12-17: every Houzs-bound group binds the same on a 2990 order
 * created from 2026-12-17, and 2990 dining on such an order is own-PO only like
 * Houzs dining. Older 2990 orders keep their rule (option A). */
/* Mattress and dining carry no variant attributes (their key is always blank),
 * Sofa Accessory carries the fabric. */
const BLANK_VARIANT_GROUPS = new Set(['mattress', 'dining']);
const groupWorld = (group: string, code: string, o: { ownPo: World['ownPo']; lots: Row[]; pooled: Row[]; newOrder: boolean; only158?: boolean }) => {
  const sb = world({ group, code, company: 2, ownPo: o.ownPo, lots: o.lots, pooled: o.pooled });
  const v = BLANK_VARIANT_GROUPS.has(group) ? {} : FABRIC;
  for (const l of sb.tables['mfg_sales_order_items'] as Row[]) { l.variants = v; l.c2_order_bound = l.id === 'line-158' ? o.newOrder : false; }
  for (const p of sb.tables['purchase_order_items'] as Row[]) p.variants = v;
  if (o.only158) sb.tables['mfg_sales_order_items'] = (sb.tables['mfg_sales_order_items'] as Row[]).filter((l) => l.id === 'line-158');
  return sb;
};

describe('2990 on an order created from 2026-12-17 follows the Houzs rules for every bound group', () => {
  test.each([
    ['(SP) mattress', 'mattress', 'CLOUD (SP)'],
    ['Sofa Accessory', 'fabric_accessory', 'SQUARE PILLOW'],
  ])('%s: the new order is READY on its own PO; the earlier pooled order is not covered by it', async (_n, group, code) => {
    const sb = groupWorld(group, code, { ownPo: { status: 'RECEIVED', qty: 4, received: 4 }, lots: [lotOf(group, 'PO-042', 4, code)], pooled: [balOf(group, 4, code)], newOrder: true });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
    expect(line(sb, 'line-109').stock_status).toBe('PENDING');
  });

  test.each([
    ['(SP) mattress', 'mattress', 'CLOUD (SP)'],
    ['Sofa Accessory', 'fabric_accessory', 'SQUARE PILLOW'],
  ])('%s on an OLD order stays pooled: the earlier delivery takes the stock', async (_n, group, code) => {
    const sb = groupWorld(group, code, { ownPo: { status: 'SUBMITTED', qty: 4, received: 0 }, lots: [lotOf(group, null, 4, code)], pooled: [balOf(group, 4, code)], newOrder: false });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-109').stock_status).toBe('READY');
    expect(line(sb, 'line-158').stock_status).toBe('PENDING');
  });

  test('a plain mattress on a new order still pools (only (SP) binds, as in Houzs)', async () => {
    const sb = groupWorld('mattress', 'CLOUD (Q)', { ownPo: { status: 'SUBMITTED', qty: 4, received: 0 }, lots: [lotOf('mattress', null, 4, 'CLOUD (Q)')], pooled: [balOf('mattress', 4, 'CLOUD (Q)')], newOrder: true });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-109').stock_status).toBe('READY');
    expect(line(sb, 'line-158').stock_status).toBe('PENDING');
  });

  test('new 2990 dining with no PO of its own does NOT take free stock (own-PO only, like Houzs)', async () => {
    const sb = groupWorld('dining', 'DINING CHAIR', { ownPo: null, lots: [lotOf('dining', null, 4, 'DINING CHAIR')], pooled: [balOf('dining', 4, 'DINING CHAIR')], newOrder: true, only158: true });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('PENDING');
  });

  test('new 2990 dining is READY on its own received PO', async () => {
    const sb = groupWorld('dining', 'DINING CHAIR', { ownPo: { status: 'RECEIVED', qty: 4, received: 4 }, lots: [lotOf('dining', 'PO-042', 4, 'DINING CHAIR')], pooled: [balOf('dining', 4, 'DINING CHAIR')], newOrder: true, only158: true });
    await recomputeSoStockAllocation(sb);
    expect(line(sb, 'line-158').stock_status).toBe('READY');
  });

});

describe('Houzs unchanged by the 2990 cutoff', () => {
  test('a Houzs bedframe binds whatever c2_order_bound says', () => {
    expect(isBoundLineForCompany(1, 'bedframe', 'NOVA-(Q)', false)).toBe(true);
    expect(isBoundLineForCompany(1, 'mattress', 'AKEMI (K)', true)).toBe(false);
  });
});
