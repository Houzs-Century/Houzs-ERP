/* Owner rule 2026-12-07: 「确保相同的warehouse 才行啊」. PC Receive (supplier
 * consignment) stock is allocated only to a sales order line of the SAME
 * warehouse, exactly like owned PO / GRN stock. Stock elsewhere needs a Stock
 * Transfer first.
 */
import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { computeVariantKey } from '../shared';
import { withArrowAliases } from './fake-postgrest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a PostgREST row is an open bag of columns; the four sibling allocator suites declare it identically.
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fake mimics supabase-js, whose builder is a self-returning chain no honest type describes here.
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
      maybeSingle: async () => { const s = settle(); return { data: (s.data as Row[])[0] ?? null, error: null }; },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
    };
    return builder;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handed to recomputeSoStockAllocation, whose own sb parameter is any (see its signature).
  return { from, tables } as any;
}

const WH_X = 'wh-x';
const WH_Y = 'wh-y';
const PCO = 'HC-PCO-2612-001';

const RED = { fabricCode: 'RED' };
const world = (opts: { lineWarehouse: string; company: number; group: string; code: string; category: string }) => {
  const vk = computeVariantKey(opts.group, RED);
  return fakeSb({
  warehouses: [
    { id: WH_X, code: 'X', name: 'WAREHOUSE X', type: 'others' },
    { id: WH_Y, code: 'Y', name: 'WAREHOUSE Y', type: 'others' },
  ],
  stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
  mfg_sales_orders: [{
    doc_no: 'TEST-SO-0001', status: 'CONFIRMED', created_at: '2026-12-01T00:00:00Z',
    customer_delivery_date: '2026-12-20', company_id: opts.company,
    processing_date: '2026-12-05', proceeded_at: null,
  }],
  mfg_sales_order_items: [{
    id: 'line-1', doc_no: 'TEST-SO-0001', item_code: opts.code, item_group: opts.group,
    variants: RED, qty: 1, warehouse_id: opts.lineWarehouse, stock_status: 'PENDING',
    stock_qty_ready: 0, cancelled: false, allocated_batch_no: null, po_items: [], company_id: opts.company,
  }],
  mfg_products: [{ code: opts.code, category: opts.category }],
  inventory_balances: [{ warehouse_id: WH_X, item_code: opts.code, variant_key: vk, qty: 3, company_id: opts.company }],
  inventory_lots: [{
    id: 'lot-pcr', company_id: opts.company, warehouse_id: WH_X, item_code: opts.code, variant_key: vk,
    batch_no: PCO, qty_remaining: 3, received_at: '2026-12-02T00:00:00Z',
    source_doc_type: 'STOCK_TRANSFER', source_doc_no: 'HC-PCR-2612-001',
  }],
  v_inventory_lots_open: [{
    warehouse_id: WH_X, item_code: opts.code, variant_key: vk, batch_no: PCO, qty_remaining: 3, received_at: '2026-12-02T00:00:00Z',
  }],
  purchase_orders: [],
  delivery_orders: [], delivery_order_items: [], delivery_returns: [], delivery_return_items: [],
  purchase_order_items: [], mfg_so_audit_log: [], mfg_so_status_changes: [],
  });
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- reaches into the fake's own table store, which has no exported type.
const lineOf = (sb: any) => sb.tables['mfg_sales_order_items'][0] as Row;

describe('PC Receive stock is promised only in its own warehouse', () => {
  const cases = [
    { name: 'pooled mattress (2990)', company: 2, group: 'mattress', code: 'AKEMI BULWARK MATT (K)', category: 'MATTRESS', lightsInX: true },
    { name: 'Houzs pooled mattress', company: 1, group: 'mattress', code: 'AKEMI BULWARK MATT (K)', category: 'MATTRESS', lightsInX: true },
    { name: 'Houzs bound bedframe', company: 1, group: 'bedframe', code: 'JAGER-(Q)', category: 'BEDFRAME', lightsInX: false },
  ];
  for (const c of cases) {
    test(`${c.name}: a PC Receive unit in warehouse X never makes a line in warehouse Y READY`, async () => {
      const sb = world({ ...c, lineWarehouse: WH_Y });
      const res = await recomputeSoStockAllocation(sb);
      expect(res.ok).toBe(true);
      expect(lineOf(sb).stock_status).toBe('PENDING');
      expect(lineOf(sb).stock_qty_ready).toBe(0);
    });
    test(`${c.name}: the same unit ${c.lightsInX ? 'lights' : 'without a DS number does not light (owner 2026-12-16)'} a line in warehouse X`, async () => {
      const sb = world({ ...c, lineWarehouse: WH_X });
      const res = await recomputeSoStockAllocation(sb);
      expect(res.ok).toBe(true);
      expect(lineOf(sb).stock_status).toBe(c.lightsInX ? 'READY' : 'PENDING');
      expect(lineOf(sb).stock_qty_ready).toBe(c.lightsInX ? 1 : 0);
    });
  }
});
