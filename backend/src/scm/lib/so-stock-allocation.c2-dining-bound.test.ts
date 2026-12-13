/* 2990 DINING BINDS SO -> PO LIKE HOUZS (owner decision 2026-12-08, option A).
 * Trigger: 2990-PO-2612-042 was raised for 2990-SO-2611-158, but pooled MRP gave
 * its chairs to the earlier 2990-SO-2611-109, so -158 read short. A PO raised for
 * a 2990 dining line now serves only that line; only a line with no PO of its own
 * is short. 2990 sofa / bedframe / Sofa Accessory stay pooled; Houzs unchanged.
 */
import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation, isBoundLineForCompany } from './so-stock-allocation';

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
  test('2990 binds dining only; Houzs keeps every bound group', () => {
    expect(isBoundLineForCompany(2, 'dining', 'DINING CHAIR')).toBe(true);
    expect(isBoundLineForCompany(2, 'DINING', 'DINING TABLE TOP')).toBe(true);
    for (const g of ['sofa', 'bedframe', 'fabric_accessory', 'mattress', 'accessory', 'others']) {
      expect(isBoundLineForCompany(2, g, 'X (SP)')).toBe(false);
    }
    for (const g of ['sofa', 'bedframe', 'fabric_accessory', 'dining']) expect(isBoundLineForCompany(1, g, 'X')).toBe(true);
    expect(isBoundLineForCompany(1, 'mattress', 'AKEMI (SP)')).toBe(true);
    expect(isBoundLineForCompany(1, 'mattress', 'AKEMI (K)')).toBe(false);
    expect(isBoundLineForCompany(null, 'dining', 'DINING CHAIR')).toBe(false);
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
