import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation } from './so-stock-allocation';

type Row = Record<string, unknown>;

function pagingFakeSb(tables: Record<string, Row[]>, hideFromUnorderedPages: (table: string, r: Row) => boolean) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const orderCols: string[] = [];
    let range: [number, number] | null = null;
    let pendingUpdate: Row | null = null;
    let pendingInsert: Row | Row[] | null = null;
    const src = () => (tables[table] ??= []);
    const rows = () => src().filter((r) => filters.every((f) => f(r)));
    const page = (all: Row[]): Row[] => {
      if (!range) return all;
      const [a, b] = range;
      if (orderCols.length > 0) {
        const sorted = [...all].sort((x, y) => {
          for (const c of orderCols) {
            const d = String(x[c] ?? '').localeCompare(String(y[c] ?? ''));
            if (d !== 0) return d;
          }
          return 0;
        });
        return sorted.slice(a, b + 1);
      }
      const hidden = all.filter((r) => hideFromUnorderedPages(table, r));
      const rest = all.filter((r) => !hideFromUnorderedPages(table, r));
      const arranged = a === 0 ? [...rest, ...hidden] : [...hidden, ...rest];
      return arranged.slice(a, b + 1);
    };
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
      return { data: page(rows()), error: null };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a chainable fake of the PostgREST builder
    const builder: any = {
      select: () => builder,
      insert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      upsert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      update: (p: Row) => { pendingUpdate = p; return builder; },
      eq: (c: string, v: unknown) => { filters.push((r) => String(r[c]) === String(v)); return builder; },
      in: (c: string, vs: unknown[]) => { const set = new Set(vs.map(String)); filters.push((r) => set.has(String(r[c]))); return builder; },
      gt: () => builder,
      not: (c: string, op: string, v: string | null) => {
        if (op === 'is' && v === null) { filters.push((r) => r[c] !== null && r[c] !== undefined); return builder; }
        if (op !== 'in') throw new Error(`fake: unsupported not(${op})`);
        const set = new Set(String(v).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')));
        filters.push((r) => !set.has(String(r[c.includes('.') ? c.split('.').pop()! : c])));
        return builder;
      },
      or: () => builder,
      order: (c: string) => { orderCols.push(c); return builder; },
      range: (a: number, b: number) => { range = [a, b]; return builder; },
      limit: () => builder,
      maybeSingle: async () => { const s = settle(); return { data: s.data[0] ?? null, error: null }; },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
    };
    return builder;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stands in for the untyped client the allocator takes
  return { from, tables } as any;
}

const KL = 'WH-KL';
const CODE = 'HAPPI SLEEP SOLITUDE MATT (Q)';

describe('allocation reads every page of on-hand stock', () => {
  test('a balance row an unordered page would skip still reaches the line (HC-SO-002297)', async () => {
    const filler = Array.from({ length: 1500 }, (_, i) => ({
      warehouse_id: `WH-${String(i).padStart(4, '0')}`, item_code: CODE, variant_key: '', qty: 0, company_id: 1,
    }));
    const sb = pagingFakeSb({
      stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
      mfg_sales_orders: [{
        doc_no: 'TEST-SO-0001', status: 'IN_PRODUCTION', created_at: '2026-08-01T00:00:00Z',
        customer_delivery_date: '2026-12-05', company_id: 1, processing_date: '2026-11-07', proceeded_at: null,
      }],
      mfg_sales_order_items: [{
        id: 'line-1', doc_no: 'TEST-SO-0001', item_code: CODE, item_group: 'mattress', variants: null, qty: 2,
        warehouse_id: KL, stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false, allocated_batch_no: null,
        po_items: [], company_id: 1,
      }],
      mfg_products: [{ code: CODE, category: 'MATTRESS' }],
      inventory_balances: [...filler, { warehouse_id: KL, item_code: CODE, variant_key: '', qty: 10, company_id: 1 }],
      v_inventory_lots_open: [],
      delivery_orders: [], delivery_order_items: [], delivery_returns: [], delivery_return_items: [],
      purchase_order_items: [], mfg_so_audit_log: [], mfg_so_status_changes: [],
    }, (table, r) => table === 'inventory_balances' && r.warehouse_id === KL);
    const res = await recomputeSoStockAllocation(sb);
    expect(res.ok).toBe(true);
    const line = sb.tables['mfg_sales_order_items'][0];
    expect(line.stock_status).toBe('READY');
    expect(line.stock_qty_ready).toBe(2);
  });
});
