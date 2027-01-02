/* Logistic Overview "Month by month": the screen looks confirmed deliveries up
   in `months`, so a month with deliveries but no delivery order dated in it yet
   has to be listed too. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../src/scm/lib/kv-swr', () => ({
  serveSwr: async (c: { json: (b: unknown) => Response }, o: { build: () => Promise<{ body: unknown }> }) => c.json((await o.build()).body),
}));
vi.mock('../src/scm/routes/lorry-capacity', () => ({ loadProjectJobs: async () => ({ data: [], error: null }) }));
vi.mock('../src/scm/lib/lorry-down-days', () => ({ loadDownWindows: async () => ({ windows: [], error: null }), downDates: () => new Map() }));

import { logisticOverview } from '../src/scm/routes/logistic-overview';

const order = (id: string, doDate: string, deliveredAt: string | null) => ({
  id, do_date: doDate, delivered_at: deliveredAt, status: deliveredAt ? 'DELIVERED' : 'LOADED', local_total_sen: 100,
});

async function months(orders: object[]) {
  const query = (rows: object[]): unknown => new Proxy({}, {
    get: (_t, k) => (k === 'then'
      ? (ok: (v: unknown) => unknown) => ok({ data: rows, error: null })
      : () => query(rows)),
  });
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => query(t === 'delivery_orders' ? orders : []) } as never);
    await next();
  });
  app.route('/', logisticOverview as never);
  const body = await (await app.request('/')).json() as { months: Array<{ month: string; doCount: number; doAmountSen: number }> };
  return body.months;
}

describe('logistic overview month list', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-02T12:00:00+08:00')); });
  afterEach(() => { vi.useRealTimers(); });

  test('lists this month when it has confirmed deliveries but no delivery order dated in it', async () => {
    expect(await months([order('a', '2026-12-30', '2027-01-02T03:00:00Z')])).toEqual([
      { month: '2026-12', doCount: 1, doAmountSen: 100 },
      { month: '2027-01', doCount: 0, doAmountSen: 0 },
    ]);
  });

  test('lists this month before anything has happened in it, and no month after it', async () => {
    expect((await months([order('a', '2026-12-30', null), order('b', '2027-02-03', '2027-02-03T03:00:00Z')])).map((m) => m.month))
      .toEqual(['2026-12', '2027-01']);
  });
});
