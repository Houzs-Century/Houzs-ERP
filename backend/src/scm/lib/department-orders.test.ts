import { describe, expect, test } from 'vitest';
import { groupsOfOrders, type PerfLine } from '../../acc/performance-pnl';
import { orderShares, readOrdersBehind } from './department-orders';
import { fakeSb } from './fake-postgrest';

const order = (doc_no: string, delivery_fee_sen = 0) => ({ doc_no, so_date: '2026-09-05', status: 'CONFIRMED', delivery_fee_sen });
const line = (doc_no: string, item_group: string, total_sen: number, line_cost_sen: number, over: Partial<PerfLine> = {}): PerfLine => (
  { doc_no, item_group, item_code: `${item_group}-1`, qty: 1, total_sen, unit_cost_sen: line_cost_sen, line_cost_sen, cancelled: false, ...over });

describe('orderShares: what each order put on the product groups of a figure', () => {
  const ORDERS = [order('A', 9_000), order('B'), order('C', 7_000), order('D')];
  const LINES = [
    line('A', 'SOFA', 500_000, 210_000), line('A', 'MATTRESS', 120_000, 40_000), line('A', 'SOFA', 77_000, 1, { cancelled: true }),
    line('B', 'MATTRESS', 300_000, 90_000), line('B', 'MATTRESS', -300_000, 0),
    line('C', 'SERVICE', 7_000, 0, { item_code: 'SVC-DELIVERY' }), line('C', 'SOFA', 0, 5_000),
    line('Z', 'SOFA', 999_000, 999_000),
  ];
  const shares = (groups: string[], side: 'salesSen' | 'cogsSen') => orderShares(ORDERS, LINES, new Set(groups), side).map((s) => [s.order.doc_no, s.sen]);

  test('its sales or its cost of those groups alone; one with nothing on them is left out', () => {
    expect(shares(['sofa'], 'salesSen')).toEqual([['A', 500_000]]);
    expect(shares(['sofa'], 'cogsSen')).toEqual([['A', 210_000], ['C', 5_000]]);
    expect(shares(['mattress'], 'salesSen')).toEqual([['A', 120_000]]);
    expect(shares(['mattress'], 'cogsSen')).toEqual([['A', 40_000], ['B', 90_000]]);
    expect(shares([], 'salesSen')).toEqual([]);
  });

  test("a delivery fee written on the order alone is the order's service, one with a line of its own counts once", () => {
    expect(shares(['service'], 'salesSen')).toEqual([['A', 9_000], ['C', 7_000]]);
  });

  test("together they are the report's own figure, group by group", () => {
    for (const side of ['salesSen', 'cogsSen'] as const) {
      for (const g of groupsOfOrders(ORDERS, LINES)) expect(orderShares(ORDERS, LINES, new Set([g.key]), side).reduce((x, s) => x + s.sen, 0), `${g.key} ${side}`).toBe(g[side]);
    }
  });
});

describe('readOrdersBehind', () => {
  const at = { from: '2026-09-01', to: '2026-09-30', groups: new Set(['sofa']), side: 'salesSen' as const, here: () => true, placeOf: () => ({ dept: 'showroom' as const, unit: null }) };
  const world = (gone: string[] = []) => fakeSb({
    mfg_sales_orders: [
      { company_id: 2, doc_no: 'S-1', so_date: '2026-09-30', status: 'DELIVERED', debtor_name: 'BUYER ONE', delivery_fee_sen: 0, project_id: 8, venue: null },
      { company_id: 2, doc_no: 'S-2', so_date: '2026-10-01', status: 'CONFIRMED', debtor_name: 'NEXT MONTH', delivery_fee_sen: 0, project_id: null, venue: null },
      { company_id: 1, doc_no: 'S-1', so_date: '2026-09-30', status: 'CONFIRMED', debtor_name: "ANOTHER COMPANY'S", delivery_fee_sen: 0, project_id: null, venue: null },
      { company_id: 2, doc_no: 'S-3', so_date: '2026-09-02', status: 'CONFIRMED', debtor_name: null, delivery_fee_sen: 0, project_id: 9, venue: null },
    ],
    mfg_sales_order_items: [line('S-1', 'SOFA', 100, 40), line('S-2', 'SOFA', 200, 80), line('S-3', 'SOFA', 300, 120)].map((l, i) => ({ ...l, id: i, company_id: 2 })),
  }, { mfg_sales_orders: gone });

  test("the company's orders dated in the window, with their customers, where they were sold", async () => {
    const read = await readOrdersBehind(world(), 2, at);
    expect(read).toEqual({ ok: true, orders: [
      { doc: 'S-3', day: '2026-09-02', customer: null, dept: 'showroom', sen: 300 }, { doc: 'S-1', day: '2026-09-30', customer: 'BUYER ONE', dept: 'showroom', sen: 100 },
    ], old: [] });
    const one = await readOrdersBehind(world(), 2, { ...at, placeOf: (o) => ({ dept: o.project_id === 9 ? 'exhibition' : 'showroom', unit: null }), here: (p) => p.dept === 'exhibition' });
    expect(one.ok && one.orders.map((o) => o.doc)).toEqual(['S-3']);
  });

  test('a read that fails says so, never a shorter list', async () => {
    expect(await readOrdersBehind(world(['debtor_name']), 2, at)).toEqual({ ok: false, reason: expect.stringContaining('their customers: ') });
    expect(await readOrdersBehind(world(['venue']), 2, at)).toMatchObject({ ok: false });
  });
});
