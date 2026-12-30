import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';
import { FIXED_NOW, fixtureD1, fixtureTables } from './delivery-planning.bands.fixture';

const pg = vi.hoisted(() => ({ asked: [] as unknown[][] }));
const mrpCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../lib/list-mrp-source', async (orig) => ({
  ...(await orig<typeof import('../lib/list-mrp-source')>()),
  coverageMrp: async () => { mrpCalls.n += 1; return { skus: [], sofaSets: [] }; },
}));

const { deliveryPlanningBoardHandler } = await import('./delivery-planning');
const { loadOwnJobsSql } = await import('../lib/delivery-board-own-jobs');

type Order = { so_doc_no: string; row_type: string; crew: { lorry: string | null } | null };
const OFFICE = { id: 9, name: 'Dispatcher', permissions_set: new Set(['*']) };
const DRIVER = { id: 77, name: 'Ali', position_name: 'Driver', permissions_set: new Set<string>() };
const LORRY = { id: 88, name: 'VXX 9', position_name: 'Outsource Transporter', permissions_set: new Set<string>() };

function tables(): Record<string, Row[]> {
  const t = fixtureTables();
  const dp = t.dp_orders![0]!;
  t.drivers = [{ id: 'drv-1', user_id: 77, name: 'Ali', vehicle: null, full_name: null }, { id: 'drv-lorry', user_id: 88, name: 'VXX 9', vehicle: null, full_name: null }];
  t.lorries = [{ id: 'l-1', plate: 'VAA 1' }, { id: 'l-9', plate: 'vxx-9' }];
  t.trips = [
    { id: 't-ali', trip_no: 'TR-A', trip_date: '2026-11-12', status: 'PLANNED', driver_id: 'drv-1', helper_1_id: null, helper_2_id: null, lorry_id: 'l-1' },
    { id: 't-plate', trip_no: 'TR-P', trip_date: '2026-11-12', status: 'PLANNED', driver_id: 'drv-x', helper_1_id: null, helper_2_id: null, lorry_id: 'l-9' },
  ];
  t.trip_stops = [{ id: 's-1', assr_case_id: 1, stop_type: 'DELIVERY', trip_id: 't-ali', assr_leg_id: null }];
  t.dp_orders = [
    { ...dp, id: 5, trip_id: 't-ali' }, { ...dp, id: 6, trip_id: 't-plate' }, { ...dp, id: 7, trip_id: null },
    { ...dp, id: 8, trip_id: 't-ali', requested_date: '2027-06-01' }, { ...dp, id: 9, trip_id: 't-ali', requested_date: null },
  ];
  t.stock_transfers = [{ id: 'st-1', transfer_no: 'ST-1', company_id: 1, status: 'POSTED', to_warehouse_id: 'w', ack_required: true, acknowledged_at: null, created_at: '2026-11-01T00:00:00Z' }];
  t.stock_transfer_lines = [{ id: 'stl-1', stock_transfer_id: 'st-1', item_code: 'SOFA-1', variant_key: '', qty: 1 }];
  return t;
}

async function open(user: Record<string, unknown>, qs: string, data = tables()) {
  const sb = fakeSb(data);
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sb as unknown as Variables['supabase']);
    c.set('companyId', 1 as Variables['companyId']);
    c.set('allowedCompanyIds', [1] as Variables['allowedCompanyIds']);
    c.set('user', { id: 'u1' } as unknown as Variables['user']);
    c.set('houzsUser', user as unknown as Variables['houzsUser']);
    await next();
  });
  app.get('/delivery-planning', deliveryPlanningBoardHandler); // company-scope: test harness mounting the real board handler, which scopes itself
  mrpCalls.n = 0;
  const res = await app.request(`/delivery-planning${qs}`, undefined, { DB: fixtureD1 } as unknown as Env);
  const body = (await res.json()) as { orders: Order[] };
  expect(res.status, JSON.stringify(body).slice(0, 300)).toBe(200);
  return { sb, docs: body.orders.map((o) => o.so_doc_no).sort(), orders: body.orders };
}

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(FIXED_NOW); });
afterAll(() => { vi.useRealTimers(); });

describe('a fleet login gets only its own service-case and DP rows', () => {
  it('a driver: the legs and DP jobs on their own trips', async () => {
    expect((await open(DRIVER, '?band=1&page=0')).docs).toEqual(['ASSR-001#delivery', 'DP:5', 'SO-OPEN-2']);
    expect((await open(DRIVER, '?band=5&page=0')).docs).toEqual(['DP:8', 'DP:9', 'SO-DEL-OLD']);
  });

  it('a lorry account: the jobs on its plate, however the plate is spelled', async () => {
    const r = await open(LORRY, '?band=1&page=0');
    expect(r.docs).toEqual(['DP:6']);
    expect(r.orders[0]!.crew?.lorry).toBe('vxx-9');
  });
});

describe('the stock plan is read only when the answer has orders to mark', () => {
  it('a driver with no order in the band reads neither the transfers nor the plan', async () => {
    const r = await open(DRIVER, '?band=3&page=0');
    expect(r.sb.reads.filter((x) => x.table.startsWith('stock_transfer'))).toEqual([]);
    expect(mrpCalls.n).toBe(0);
  });

  it('a driver with an order in the band still reads them', async () => {
    await open(DRIVER, '?band=1&page=0');
    expect(mrpCalls.n).toBe(1);
  });

  it('an office board reads them once', async () => {
    await open(OFFICE, '?band=1&page=0');
    expect(mrpCalls.n).toBe(1);
  });
});

describe('DP jobs are read for the band asked', () => {
  it('each job is in one band, and the bands together are the whole board', async () => {
    const whole = (await open(OFFICE, '')).docs.filter((d) => d.startsWith('DP:'));
    const banded: string[] = [];
    for (let band = 1; band <= 5; band += 1) banded.push(...(await open(OFFICE, `?band=${band}&page=0`)).docs.filter((d) => d.startsWith('DP:')));
    expect(banded.sort()).toEqual(whole);
    expect(whole).toHaveLength(5);
  });
});

describe('loadOwnJobsSql', () => {
  it('sends the login\'s ids and plates, and keys each leg by case and job', async () => {
    const sql = { unsafe: async (_q: string, binds: unknown[]) => {
      pg.asked.push(binds);
      return [{ so_docs: ['SO-1'], legs: [{ assr_case_id: 4, stop_type: 'SERVICE' }, { assr_case_id: 5, stop_type: 'PICKUP' }], dp_trips: ['t-1'] }];
    } } as unknown as Parameters<typeof loadOwnJobsSql>[0];
    const own = await loadOwnJobsSql(sql, { mode: 'self', driverIds: new Set(['d']), helperIds: new Set(), lorryPlates: new Set(['VXX9']) });
    expect(pg.asked).toEqual([['["d"]', '[]', '["VXX9"]']]);
    expect(own).toEqual({ known: true, soDocs: new Set(['SO-1']), dpTripIds: new Set(['t-1']), assrLegs: new Set(['4#delivery', '5#customer_pickup']) });
  });
});
