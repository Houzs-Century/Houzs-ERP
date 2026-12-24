import { describe, expect, test, vi } from 'vitest';

vi.mock('../../services/orgScope', () => ({ subtreeUserIds: async () => [7] }));
import { selfScopedSalesBlocked } from './so-self-scope';

function caller(ticked: boolean, orderExists = true) {
  const query = (table: string) => {
    const row = orderExists ? { doc_no: 'SO-1', salesperson_id: 'someone-else', access_staff_ids: [], open_to_all: false } : null;
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      in: async () => ({ data: table === 'staff' ? [{ id: 'me' }] : [], error: null }),
      maybeSingle: async () => ({ data: row, error: null }),
    };
    return q;
  };
  const vars: Record<string, unknown> = {
    supabase: { from: query },
    companyId: 2,
    houzsUser: { id: 7, position_name: 'Sales Executive', permissions_set: new Set(['scm.sales.orders']), can_view_other_sales: ticked },
  };
  return { env: {}, get: (k: string) => vars[k] };
}

describe("selfScopedSalesBlocked — another salesperson's order (2990-0089)", () => {
  test('a rep without the tick is blocked', async () => {
    expect(await selfScopedSalesBlocked(caller(false), 'SO-1')).toBe(true);
  });
  test('a ticked rep is not', async () => {
    expect(await selfScopedSalesBlocked(caller(true), 'SO-1')).toBe(false);
  });
  test("an order outside the caller's company stays blocked even with the tick", async () => {
    expect(await selfScopedSalesBlocked(caller(true, false), 'SO-1')).toBe(true);
  });
});
