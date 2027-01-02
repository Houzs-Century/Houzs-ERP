import { createClient } from '@supabase/supabase-js';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../src/scm/lib/houzs-perms', async (real) => ({
  ...(await real<object>()),
  requireHouzsPerm: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));
const { trips } = await import('../src/scm/routes/trips');
const { fleetMaintenance } = await import('../src/scm/routes/fleet-maintenance');

const pad = (n: number) => String(n).padStart(6, '0');
const get = async (route: Hono, sb: unknown, path: string) => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, 1 as never);
    c.set('allowedCompanyIds' as never, [1] as never);
    await next();
  });
  app.route('/', route);
  const res = await app.request(path, {}, {} as never);
  expect(res.status).toBe(200);
  return res.json() as Promise<Record<string, unknown>>;
};

it('delivery history gives every delivery between the two days asked for, and none outside them', async () => {
  const order = (i: number, doDate: string): Row => ({ id: pad(i), company_id: 1, do_number: `DO-${pad(i)}`, do_date: doDate, status: 'DELIVERED' });
  const body = await get(trips as unknown as Hono, fakeSb({
    delivery_orders: [...Array.from({ length: 1_300 }, (_, i) => order(i, '2026-12-10')), order(9_001, '2026-11-30'), order(9_002, '2027-01-01')],
    delivery_order_crew: [],
  }, {}, [], [], 1_000), '/history?from=2026-12-01&to=2026-12-31');
  const days = (body.rows as Array<{ day: string }>).map((r) => r.day);
  expect(days).toHaveLength(1_300);
  expect(new Set(days)).toEqual(new Set(['2026-12-10']));
});

/* The real client: a page size given after `.limit(30)` replaces it, which the fake does not copy. */
it('a vehicle asks for its newest 30 mileage readings and last service, not all of them', async () => {
  const asked = new Map<string, string | null>();
  const sb = createClient('https://test.invalid', 'test', { global: { fetch: async (input) => {
    const url = new URL(String(input));
    const table = url.pathname.split('/').pop()!;
    asked.set(table, url.searchParams.get('limit'));
    return Response.json(table === 'lorries' ? { id: 'l-1', plate: 'TEST 1', active: true, is_internal: true, warehouse_id: null } : []);
  } } });
  await get(fleetMaintenance as unknown as Hono, sb, '/vehicles/l-1');
  expect(asked.get('lorry_mileage_readings')).toBe('30');
  expect(asked.get('lorry_service_records')).toBe('1');
});
