import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { claimAllocationLock } from './allocation-lock';
import { recomputeSoStockAllocation } from './so-stock-allocation';

type Row = Record<string, unknown>;
const LOCK = 'stock_allocation_recompute_lock';
const QUEUE = 'stock_allocation_recompute_queue';
const SO = 'TEST-SO-0001';

/** One SO line that waits for goods which are in stock. `onRead` runs at each read of a table that is not the lock. */
function world(onRead: (table: string) => void = () => undefined) {
  const tables: Record<string, Row[]> = {
    [LOCK]: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
    mfg_sales_orders: [{ doc_no: SO, status: 'CONFIRMED', created_at: '2026-08-01T00:00:00Z', customer_delivery_date: '2026-09-01', processing_date: '2026-08-15', company_id: 2, version: 1 }],
    mfg_sales_order_items: [{ id: 'line-1', doc_no: SO, item_code: 'PILLOW', item_group: 'accessory', variants: null, qty: 1, warehouse_id: 'WH', stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false, company_id: 2 }],
    mfg_products: [{ code: 'PILLOW', category: 'ACCESSORY' }],
    warehouses: [{ id: 'WH', code: 'WH', name: 'Main', company_id: 2 }],
    inventory_balances: [{ warehouse_id: 'WH', item_code: 'PILLOW', variant_key: '', qty: 5, company_id: 2 }],
  };
  const from = (table: string) => {
    const filters: ((row: Row) => boolean)[] = [];
    let change: Row | null = null;
    let added: Row[] | null = null;
    const settle = () => {
      const all = (tables[table] ??= []);
      if (added) { all.push(...added); return { data: added, error: null }; }
      const hit = all.filter((row) => filters.every((f) => f(row)));
      if (change) for (const row of hit) Object.assign(row, change);
      else if (table !== LOCK) onRead(table);
      return { data: hit, error: null };
    };
    const query: Record<string, unknown> = {
      insert: (rows: Row | Row[]) => { added = [rows].flat(); return query; },
      upsert: (rows: Row | Row[]) => { added = [rows].flat(); return query; },
      update: (row: Row) => { change = row; return query; },
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return query; },
      or: (text: string) => {
        const now = /locked_until\.lt\.(.+)$/.exec(text)?.[1];
        if (now) filters.push((row) => row.locked_by === null || String(row.locked_until) < now);
        return query;
      },
      maybeSingle: () => { const { data, error } = settle(); return Promise.resolve({ data: data[0] ?? null, error }); },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
    };
    for (const same of ['select', 'not', 'gt', 'is', 'order', 'range', 'limit']) query[same] = () => query;
    return query;
  };
  return { sb: { from } as unknown as Pick<SupabaseClient, 'from'>, tables };
}

const line = (tables: Record<string, Row[]>) => tables.mfg_sales_order_items![0]!.stock_status;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T08:13:35Z') }); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the stock allocation lock', () => {
  test('a run that Cloudflare stopped halfway holds up the next one for a minute, not longer', async () => {
    const { sb, tables } = world();
    expect(await claimAllocationLock(sb)).not.toBeNull();

    vi.advanceTimersByTime(59_000);
    expect(await recomputeSoStockAllocation(sb)).toMatchObject({ reason: 'another_recompute_in_progress', queuedForRetry: true });
    expect(line(tables)).toBe('PENDING');

    vi.advanceTimersByTime(2_000);
    expect(await recomputeSoStockAllocation(sb)).toMatchObject({ ok: true, linesFlipped: 1 });
    expect(line(tables)).toBe('READY');
    expect(tables[LOCK]![0]).toMatchObject({ locked_by: null, locked_until: null });
  });

  test('a slow run keeps its lock for as long as it works', async () => {
    const started = Date.now();
    const left: number[] = [];
    const { sb, tables } = world(() => {
      left.push(Date.parse(String(tables[LOCK]![0]!.locked_until)) - Date.now());
      vi.advanceTimersByTime(9_000);
    });
    expect(await recomputeSoStockAllocation(sb)).toMatchObject({ ok: true, linesFlipped: 1 });
    expect(Date.now() - started).toBeGreaterThan(60_000);
    expect(Math.min(...left)).toBeGreaterThan(0);
  });

  test('a run that lost its lock writes nothing and is queued again', async () => {
    const { sb, tables } = world((table) => {
      if (table !== 'inventory_balances') return;
      vi.advanceTimersByTime(61_000);
      Object.assign(tables[LOCK]![0]!, { locked_by: 'other-run', locked_until: new Date(Date.now() + 60_000).toISOString() });
    });
    expect(await recomputeSoStockAllocation(sb)).toMatchObject({ ok: true, linesFlipped: 0, reason: 'another_recompute_in_progress', queuedForRetry: true });
    expect(line(tables)).toBe('PENDING');
    expect(tables[QUEUE]).toHaveLength(1);
    expect(tables[LOCK]![0]!.locked_by).toBe('other-run');
  });
});
