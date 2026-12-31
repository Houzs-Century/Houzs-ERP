import type { SupabaseClient } from '@supabase/supabase-js';
import { expect, test, vi } from 'vitest';
import { syncSoDeliveredFromDo } from './so-delivery-sync';

async function sync(fail: string | null, returned = 0): Promise<string[]> {
  const rows: Record<string, unknown[]> = {
    mfg_sales_orders: [{ status: 'DELIVERED', company_id: 1 }],
    mfg_sales_order_items: [{ id: 'l1', qty: 2, item_code: 'BED', item_group: 'BEDFRAME' }],
    delivery_order_items: [{ id: 'd1', so_item_id: 'l1', qty: 2, delivery_order_id: 'do1' }],
    delivery_return_items: returned > 0 ? [{ do_item_id: 'd1', qty_returned: returned }] : [],
    delivery_orders: [{ id: 'do1', do_number: 'DO-1', status: 'DELIVERED', line_count: 1 }],
  };
  const statuses: string[] = [];
  const from = (table: string) => {
    const answer = () => (table === fail ? { data: null, error: { message: 'down' } } : { data: rows[table] ?? [], error: null });
    const q: Record<string, unknown> = {
      maybeSingle: async () => ({ ...answer(), data: (answer().data ?? [])[0] ?? null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok),
      update: (patch: { status?: string }) => {
        if (table === 'mfg_sales_orders' && patch.status) statuses.push(patch.status);
        return q;
      },
    };
    for (const m of ['select', 'eq', 'in', 'is', 'not', 'neq', 'gte', 'order', 'limit', 'range', 'insert']) q[m] = () => q;
    return q;
  };
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await syncSoDeliveredFromDo({ from, rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient, ['SO-1'], null);
  quiet.mockRestore();
  return statuses;
}

test('goods that came back put the order back to ready to ship', async () => {
  expect(await sync(null, 2)).toEqual(['READY_TO_SHIP']);
});

test.each([null, 'mfg_sales_order_items', 'delivery_order_items', 'delivery_return_items'])(
  'a delivered order stays delivered when the read of %s breaks',
  async (table) => {
    expect(await sync(table)).toEqual([]);
  },
);

test('returned goods stay unreleased while the delivery orders themselves cannot be read', async () => {
  expect(await sync('delivery_orders', 2)).toEqual([]);
});
