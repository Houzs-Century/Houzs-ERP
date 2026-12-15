import { describe, expect, it, vi } from 'vitest';

const { sbFrom, counters } = vi.hoisted(() => ({ sbFrom: vi.fn(), counters: { all: '100', moves: '7' } }));
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: sbFrom }) }));
vi.mock('../src/db/client', () => ({ getDb: () => ({
  get: async (q: { queryChunks: unknown[] }) => ({ changes: q.queryChunks.includes('inventory_movements') ? counters.moves : counters.all }),
}) }));

import { refreshProcurementOverviewSnapshots, procurementOverviewKey, procurementOverviewParams, procurementMovesCacheKey } from '../src/scm/routes/procurement-overview';
import { loadOpenDemand } from '../src/scm/lib/open-demand';
import { loadStockDemand } from '../src/scm/lib/receipt-so-assignment';

type Row = Record<string, unknown>;
type Read = { table: string; calls: Array<[string, unknown[]]> };

function fakeSb(rowsOf: (table: string) => Row[]) {
  const reads: Read[] = [];
  const from = (table: string) => {
    const read: Read = { table, calls: [] };
    reads.push(read);
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'not', 'in', 'filter', 'gte', 'lte', 'gt', 'is', 'or', 'order', 'range', 'neq']) {
      q[m] = (...a: unknown[]) => { read.calls.push([m, a]); return q; };
    }
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rowsOf(table), error: null }).then(ok);
    return q;
  };
  return { sb: { from }, reads };
}

const kv = () => {
  const store = new Map<string, string>();
  return {
    get: async (k: string, o?: { type?: string }) => { const v = store.get(k); return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  } as unknown as KVNamespace;
};

describe('the Procurement Overview cron shares reads between the views of one company', () => {
  it('reads stock movements once per company, not once per view, and bills once per period', async () => {
    const { sb, reads } = fakeSb(() => []);
    sbFrom.mockReset().mockImplementation(sb.from);
    await refreshProcurementOverviewSnapshots({ SESSION_CACHE: kv() } as never, '2026-12-02');
    const count = (t: string) => reads.filter((r) => r.table === t).length;
    expect(count('inventory_movements')).toBe(2);
    expect(count('purchase_order_items')).toBe(2);
    expect(count('purchase_invoices')).toBe(4);
    const moveCols = reads.find((r) => r.table === 'inventory_movements')?.calls.find(([m]) => m === 'select')?.[1][0];
    expect(moveCols).not.toMatch(/\bqty\b/);
  });
});

describe('the period sales-order lines read drops in SQL what the turnover code drops anyway', () => {
  it('filters cancelled, zero-value and code-less lines in the query', async () => {
    const { sb, reads } = fakeSb((t) => (t === 'mfg_sales_orders' ? [{ doc_no: 'SO1' }] : []));
    sbFrom.mockReset().mockImplementation(sb.from);
    await refreshProcurementOverviewSnapshots({ SESSION_CACHE: kv() } as never, '2026-12-02');
    const lineRead = reads.find((r) => r.table === 'mfg_sales_order_items' && r.calls.some(([m, a]) => m === 'select' && String(a[0]).includes('total_sen')));
    expect(lineRead?.calls).toContainEqual(['or', ['cancelled.is.null,cancelled.eq.false']]);
    expect(lineRead?.calls).toContainEqual(['gt', ['total_sen', 0]]);
    expect(lineRead?.calls).toContainEqual(['not', ['item_code', 'is', null]]);
  });
});

describe('loadOpenDemand reads deliveries only for open order lines', () => {
  it('takes delivered qty from the embedded delivery lines and ignores draft deliveries', async () => {
    const { sb, reads } = fakeSb(() => [{
      id: 'l1', item_code: 'A', item_group: null, variants: null, qty: 5, line_delivery_date: '2026-12-10', so: { customer_delivery_date: null },
      dos: [{ qty: 2, do: { status: 'DELIVERED' } }, { qty: 3, do: { status: 'DRAFT' } }],
    }]);
    const r = await loadOpenDemand(sb, 2, (q) => q, () => true);
    expect(reads.map((x) => x.table)).toEqual(['mfg_sales_order_items']);
    expect(r.ok && [...r.demand.values()]).toEqual([{ scheduled: 3, unscheduled: 0 }]);
  });
});

describe('loadStockDemand filters orders on the server', () => {
  it('sends the status and as-of filters and drops lines bought for their customer', async () => {
    const so = { status: 'CONFIRMED', so_date: '2026-11-01', customer_delivery_date: '2026-12-05', amended_delivery_date: null };
    const { sb, reads } = fakeSb((t) => (t === 'purchase_order_items' ? [{ so_item_id: 'l2' }] : t === 'mfg_sales_order_items' ? [
      { id: 'l1', doc_no: 'SO-1', item_code: 'A', qty: 4, so, dos: [{ qty: 1, do: { status: 'DELIVERED', do_date: '2026-11-20' } }, { qty: 9, do: { status: 'CANCELLED', do_date: '2026-11-21' } }] },
      { id: 'l2', doc_no: 'SO-2', item_code: 'A', qty: 2, so, dos: [] },
    ] : []));
    const demand = await loadStockDemand(sb, 1, ['A'], '2026-12-02', true);
    const lineRead = reads.find((x) => x.table === 'mfg_sales_order_items') as Read;
    expect(lineRead.calls).toContainEqual(['not', ['so.status', 'in', '("CANCELLED","DRAFT")']]);
    expect(lineRead.calls).toContainEqual(['lte', ['so.so_date', '2026-12-02']]);
    expect(reads.map((x) => x.table)).toEqual(['mfg_sales_order_items', 'purchase_order_items', 'po_receipt_so_assignments']);
    expect(demand.map((d) => [d.soItemId, d.delivered])).toEqual([['l1', [{ date: '2026-11-20', qty: 1 }]]]);
  });
});

describe('the Procurement Overview cron re-reads stock movements only when that table changed', () => {
  const rowsOf = (t: string): Row[] => t === 'inventory_movements' ? [
    { warehouse_id: 'w1', item_code: 'A', variant_key: '', movement_type: 'IN', movement_date: '2026-09-02', created_at: '2026-09-02T01:00:00Z', total_cost_sen: 1000 },
    { warehouse_id: 'w1', item_code: 'A', variant_key: '', movement_type: 'OUT', movement_date: '2026-11-20', created_at: '2026-11-20T01:00:00Z', total_cost_sen: 400 },
  ] : t === 'v_inventory_value' ? [{ warehouse_id: 'w1', warehouse_code: 'WH1', item_code: 'A', variant_key: '', product_name: 'Bed A', qty_on_hand: 3, value_sen: 900 }]
    : t === 'warehouses' ? [{ id: 'w1', code: 'WH1', type: 'warehouse' }] : [];
  const reportOf = (store: Map<string, string>) => JSON.parse(store.get(procurementOverviewKey(1, procurementOverviewParams(() => undefined, '2026-12-03'))) as string).v;

  it('serves an unchanged table from the kept copy, with the same report, and reads it again once it changes', async () => {
    const store = new Map<string, string>();
    const cache = { get: async (k: string, o?: { type?: string }) => { const v = store.get(k); return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v; },
      put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } } as unknown as KVNamespace;
    const run = async (all: string, moves: string) => {
      counters.all = all; counters.moves = moves;
      const { sb, reads } = fakeSb(rowsOf);
      sbFrom.mockReset().mockImplementation(sb.from);
      await refreshProcurementOverviewSnapshots({ SESSION_CACHE: cache } as never, '2026-12-03');
      return reads.filter((r) => r.table === 'inventory_movements').length;
    };

    expect(await run('100', '7')).toBe(2);
    const first = reportOf(store);
    expect(first.body.deadStock.top[0]).toMatchObject({ itemCode: 'A', lastOut: '2026-11-20' });
    expect(JSON.parse(store.get(procurementMovesCacheKey(1)) as string).counter).toBe('7');

    expect(await run('101', '7')).toBe(0);
    expect(reportOf(store)).toEqual(first);

    expect(await run('102', '8')).toBe(2);
    expect(reportOf(store)).toEqual(first);
    counters.all = '100'; counters.moves = '7';
  });
});
