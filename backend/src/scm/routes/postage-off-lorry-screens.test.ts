import { Hono } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';

const TODAY = '2026-12-22';
vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
vi.mock('../lib/my-time', async (orig) => ({ ...(await orig<Record<string, unknown>>()), todayMyt: () => TODAY }));

const { default: loadingList } = await import('./loading-list');
const { lorryCapacity } = await import('./lorry-capacity');
const { soLiveLorries } = await import('./so-live-lorries');
const { default: trips, loadPackingDay } = await import('./trips');
const { deliveryPlanning } = await import('./delivery-planning');
const { readMonthDos } = await import('./acc-logistics');
const { buildOnTime } = await import('../lib/on-time-load');
const { loadDayRuns } = await import('../lib/lorry-day-runs');
const { loadOwnFleet } = await import('../lib/own-fleet-load');
const { liveDosOfSo, ownDatesByDoc, soDocsByDoOwnDate } = await import('../lib/do-own-date');
const { latestLiveDoIdForSo, syncTripCrewToDos } = await import('../lib/trip-crew-sync');
const { mintLorryDayScanToken } = await import('../lib/lorry-day-scan');
const { deliveryOrdersMfg } = await import('./delivery-orders-mfg');
const { deliveryPlanningBoardHandler } = await import('./delivery-planning');
const { FIXED_NOW, POSTAGE_BOARD, fixtureTables, postageBoardOf, runBoard, withPostageOrders } = await import('./delivery-planning.bands.fixture');

const L = '00000000-0000-4000-8000-000000000001';
const N = '00000000-0000-4000-8000-000000000002';
const P = '00000000-0000-4000-8000-000000000003';
const T1 = '00000000-0000-4000-8000-0000000000a1';
const T2 = '00000000-0000-4000-8000-0000000000a2';
type Body = { error?: string; message?: string; deliveryOrders: Row[]; lorries: Row[]; dos: Row[]; rows: Row[] };
type Scope = Parameters<typeof loadPackingDay>[1];
const LORRY_ONLY = ['DO-L', 'DO-N'];
const KINDS: Array<[string, string, string | null]> = [[L, 'DO-L', 'LORRY'], [N, 'DO-N', null], [P, 'DO-P', 'POSTAGE']];

let tables: Record<string, Row[]>;
const rows = (table: string) => tables[table]!;
const mine = (table: string) => rows(table).filter((r) => r.do_id === P || r.id === P);

function world(status = 'LOADED', over: Row = {}) {
  tables = {
    mfg_sales_orders: [{ id: 'so-1', doc_no: 'SO-1', company_id: 1, status: 'SHIPPED', customer_delivery_date: TODAY, amended_delivery_date: null, customer_state: 'Selangor', customer_country: 'Malaysia', postcode: '41000', address1: '1 Jalan A' }],
    mfg_sales_order_items: KINDS.map(([id]) => ({ id: `soi-${id}`, doc_no: 'SO-1', company_id: 1, item_code: 'PILLOW', item_group: 'accessory', qty: 1, cancelled: false, warehouse_id: 'wh' })),
    delivery_orders: KINDS.map(([id, no, type], i) => ({
      id, do_number: no, delivery_type: type, company_id: 1, so_doc_no: 'SO-1', status, do_date: TODAY, customer_delivery_date: TODAY, amended_delivery_date: null,
      delivered_at: status === 'DELIVERED' ? `${TODAY}T04:00:00Z` : null, created_at: `2026-12-2${i}T00:00:00Z`, local_total_sen: 100, debtor_name: 'Tan', driver_id: null, ...over,
    })),
    delivery_order_items: KINDS.map(([id, , type]) => ({ id: `doi-${id}`, delivery_order_id: id, so_item_id: `soi-${id}`, company_id: 1, item_code: 'PILLOW', item_group: 'accessory', qty: 1, line_total_sen: 100, parent: { status, delivery_type: type } })),
    delivery_order_crew: KINDS.map(([id]) => ({ id: `c-${id}`, do_id: id, company_id: 1, lorry_id: 'lorry', lorry_plate: 'VAA1', driver_1_id: null, driver_1_name: 'Ali' })),
    lorries: [{ id: 'lorry', plate: 'VAA1', company_id: 1, is_internal: true, active: true }],
    trips: [{ id: T1, company_id: 1, trip_date: TODAY, status: 'PLANNED', lorry_id: 'lorry', is_outsourced: false }, { id: T2, company_id: 1, trip_date: TODAY, status: 'PLANNED', lorry_id: 'lorry', is_outsourced: false }],
    trip_stops: [], delivery_return_items: [], delivery_issues: [], geocode_cache: [], warehouses: [], warehouse_racks: [], warehouse_rack_movements: [], purchase_order_items: [],
    drivers: [], helpers: [], threepl_do_charges: [], do_scan_tokens: [], lorry_day_scan_tokens: [], lorry_maintenance: [], companies: [{ id: 1, code: 'HOUZS' }],
  };
}
beforeEach(() => world());

const vars = (sb: unknown): Record<string, unknown> => ({
  supabase: sb, companyId: 1, allowedCompanyIds: [1], user: { id: 'staff' },
  houzsUser: { id: 1, name: 'Mei', permissions: ['*'], permissions_set: new Set(['*']), position_capabilities: [] },
});
const ctx = (query: Record<string, string> = {}) => {
  const sb = fakeSb(tables);
  const v = vars(sb);
  const c = { get: (k: string) => v[k], req: { query: (k?: string) => (k ? query[k] : query) }, env: {} };
  return { sb, c: c as unknown as Scope & Parameters<typeof buildOnTime>[0] };
};
const call = async (router: unknown, path: string, method = 'GET', body?: unknown) => {
  const v = vars(fakeSb(tables));
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => { for (const [k, x] of Object.entries(v)) c.set(k as keyof Variables, x as Variables[keyof Variables]); await next(); });
  app.route('/', router as Hono<{ Bindings: Env; Variables: Variables }>);
  const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), first: async () => null, run: async () => ({}) }), all: async () => ({ results: [] }), first: async () => null }) } };
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env as unknown as Env);
  return { status: res.status, body: await res.json() as Body };
};

describe('lorry screens read the lorry DO and the DO with an empty type, never the postage DO', () => {
  test('Loading List', async () => {
    for (const status of ['DRAFT', 'LOADED']) {
      world(status);
      const r = await call(loadingList, '/?status=all');
      expect(r.body.deliveryOrders.map((d: Row) => d.do_number)).toEqual(LORRY_ONLY);
    }
  });

  test('Lorry Capacity counts two deliveries, not three', async () => {
    tables.trips = [];
    const r = await call(lorryCapacity, `/?from=${TODAY}&to=${TODAY}`);
    expect(r.body.lorries.find((l: Row) => l.plate === 'VAA1')).toMatchObject({ deliveries: 2, delivery_revenue_sen: 200 });
  });

  test('the live lorries of a sales order', async () => {
    const r = await call(soLiveLorries, '/SO-1/live-lorries');
    expect(r.body.dos.map((d: Row) => d.doNumber)).toEqual(LORRY_ONLY);
  });

  test('the packing list, by the DO day, by its own day and by its trip', async () => {
    const day = async () => {
      const { sb, c } = ctx();
      const d = await loadPackingDay(sb, c, TODAY, null, 'company');
      if ('error' in d) throw new Error(d.error);
      return d.dayDos.map((x) => x.do_number).sort();
    };
    expect(await day()).toEqual(LORRY_ONLY);
    world('LOADED', { amended_delivery_date: TODAY, customer_delivery_date: '2026-01-01' });
    expect(await day()).toEqual(LORRY_ONLY);
    world('LOADED', { customer_delivery_date: '2026-01-01', so_doc_no: 'SO-9' });
    tables.trip_stops = KINDS.map(([id], i) => ({ id: `s${i}`, trip_id: T1, company_id: 1, stop_no: i + 1, stop_type: 'DELIVERY', do_id: id }));
    expect(await day()).toEqual(LORRY_ONLY);
  });

  test('the driver history', async () => {
    world('DELIVERED');
    const r = await call(trips, `/history?from=${TODAY}&to=${TODAY}`);
    expect(r.body.rows.map((d: Row) => d.doNumber)).toEqual(LORRY_ONLY);
  });

  test('the monthly lorry cost', async () => {
    const r = await readMonthDos(fakeSb(tables), 1, '2026-12-01', '2026-12-31');
    expect(r.ok && r.dos.map((d) => d.doNumber)).toEqual(LORRY_ONLY);
    world('LOADED', { customer_delivery_date: null });
    const undated = await readMonthDos(fakeSb(tables), 1, '2026-12-01', '2026-12-31');
    expect(undated.ok && undated.dos.map((d) => d.doNumber)).toEqual(LORRY_ONLY);
  });

  test('own fleet cost', async () => {
    world('DELIVERED');
    const { sb } = ctx();
    const r = await loadOwnFleet({ sb, scope: (q) => q, payingCompanyId: 1, from: TODAY, to: TODAY, zoneMap: [] });
    const text = JSON.stringify(r);
    expect(text).toContain(L);
    expect(text).toContain(N);
    expect(text).not.toContain(P);
  });

  test('a lorry day with only a postage DO has no run', async () => {
    const env = {} as Env;
    expect((await loadDayRuns(fakeSb(tables) as unknown as SupabaseClient, env, TODAY)).runs).toHaveLength(1);
    tables.delivery_orders = mine('delivery_orders');
    expect((await loadDayRuns(fakeSb(tables) as unknown as SupabaseClient, env, TODAY)).runs).toEqual([]);
  });

  test('on time: an order gone wholly by courier is not counted, an order with a lorry DO is', async () => {
    world('DELIVERED');
    const total = async () => {
      const { c } = ctx({ from: TODAY, to: TODAY });
      const r = await buildOnTime(c);
      if (!r.ok) throw new Error(JSON.stringify(r.body));
      return JSON.stringify(r.body).includes('SO-1');
    };
    expect(await total()).toBe(true);
    tables.delivery_orders = mine('delivery_orders');
    tables.delivery_order_items = rows('delivery_order_items').filter((i) => i.delivery_order_id === P);
    tables.mfg_sales_order_items = rows('mfg_sales_order_items').filter((i) => i.id === `soi-${P}`);
    expect(await total()).toBe(false);
  });
});

test('the Delivery Planning board: no row for an order gone wholly by courier, only the lorry DO of a mixed one', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
  const r = await runBoard(deliveryPlanningBoardHandler, 'office', '', null, withPostageOrders(fixtureTables()));
  vi.useRealTimers();
  expect(postageBoardOf(r.body.orders as Row[])).toEqual(POSTAGE_BOARD);
});

test('the goods a board row opens to, without those a courier took', async () => {
  const r = await call(deliveryPlanning, '/SO-1/lines');
  expect((r.body as unknown as { items: Row[] }).items.map((i) => i.id)).toEqual([`soi-${L}`, `soi-${N}`]);
});

describe('the latest DO of an order, for a lorry', () => {
  test('is never the newer postage DO', async () => {
    expect(await latestLiveDoIdForSo(fakeSb(tables), 1, 'SO-1')).toBe(N);
    tables.delivery_orders = mine('delivery_orders');
    expect(await latestLiveDoIdForSo(fakeSb(tables), 1, 'SO-1')).toBeNull();
  });

  test('own dates: the postage DO gives the order no lorry day', async () => {
    world('LOADED', { amended_delivery_date: '2026-12-30' });
    const { sb, c } = ctx();
    expect((await liveDosOfSo(c, sb, 'SO-1', 'lorry')).map((d) => d.do_number)).toEqual(LORRY_ONLY);
    expect((await liveDosOfSo(c, sb, 'SO-1', 'both')).map((d) => d.do_number)).toEqual([...LORRY_ONLY, 'DO-P']);
    expect((await ownDatesByDoc(c, sb, ['SO-1'])).dates.get('SO-1')).toHaveLength(2);
    expect((await soDocsByDoOwnDate(c, sb, (q) => q, () => true)).docs).toEqual(['SO-1']);
    tables.delivery_orders = mine('delivery_orders');
    const only = ctx();
    expect((await soDocsByDoOwnDate(only.c, only.sb, (q) => q, () => true)).docs).toEqual([]);
  });

  test('a crew change on a trip does not reach a postage DO still on it', async () => {
    tables.delivery_order_crew = [];
    tables.trip_stops = KINDS.map(([id], i) => ({ id: `s${i}`, trip_id: T1, company_id: 1, stop_no: i + 1, stop_type: 'DELIVERY', do_id: id }));
    await syncTripCrewToDos(fakeSb(tables), T1, null, null);
    expect(rows('delivery_order_crew').map((r) => r.do_id).sort()).toEqual([L, N]);
  });

  test('a packing sheet QR cannot hold a postage DO', async () => {
    const mint = (doIds: string[]) => mintLorryDayScanToken(fakeSb(tables) as unknown as SupabaseClient, { companyId: 1, allowedCompanyIds: [1] }, { lorryPlate: 'VAA1', deliveryDate: TODAY, doIds, part: null }, null);
    expect(await mint([L, N, P])).toMatchObject({ status: 'foreign' });
    expect((await mint([L, N])).status).not.toBe('foreign');
  });
});

describe('the server refuses to put a postage DO on a lorry', () => {
  const said = (what: string) => ({ error: 'postage_do', message: `DO-P goes by courier, so it cannot ${what}.` });
  const DRIVER = '00000000-0000-4000-8000-0000000000d1';

  test('adding a trip stop', async () => {
    const r = await call(trips, `/${T1}/stops`, 'POST', { doId: P });
    expect(r).toMatchObject({ status: 409, body: said('be put on a trip') });
    expect(rows('trip_stops')).toEqual([]);
    for (const id of [L, N]) expect((await call(trips, `/${T1}/stops`, 'POST', { doId: id })).body.error).not.toBe('postage_do');
    expect(rows('trip_stops').map((s) => s.do_id)).toEqual([L, N]);
  });

  test('adding a trip stop by the order number, once the order went wholly by courier', async () => {
    const add = () => call(trips, `/${T1}/stops`, 'POST', { soDocNo: 'SO-1' });
    expect((await add()).status).toBe(201);
    tables.trip_stops = [];
    tables.delivery_orders = mine('delivery_orders');
    tables.delivery_order_items = rows('delivery_order_items').filter((i) => i.delivery_order_id === P);
    tables.mfg_sales_order_items = rows('mfg_sales_order_items').filter((i) => i.id === `soi-${P}`);
    expect(await add()).toMatchObject({ status: 409, body: { error: 'postage_do', message: 'SO-1 goes by courier, so it cannot be put on a trip.' } });
    expect(rows('trip_stops')).toEqual([]);
  });

  test('moving a stop to another lorry', async () => {
    tables.trip_stops = KINDS.map(([id], i) => ({ id: `s${i}`, trip_id: T1, company_id: 1, stop_no: i + 1, stop_type: 'DELIVERY', do_id: id }));
    const move = (doId: string) => call(trips, '/move-stop', 'POST', { doId, targetTripId: T2, position: 1 });
    expect(await move(P)).toMatchObject({ status: 409, body: said('be put on a trip') });
    expect(rows('trip_stops').find((s) => s.do_id === P)!.trip_id).toBe(T1);
    for (const id of [L, N]) expect((await move(id)).body.error).not.toBe('postage_do');
  });

  test('scheduling the DO on Delivery Planning', async () => {
    const plan = (doId: string) => call(deliveryPlanning, `/do/${doId}/schedule`, 'PATCH', { driverId: DRIVER });
    expect(await plan(P)).toMatchObject({ status: 409, body: { error: 'postage_do' } });
    for (const id of [L, N]) expect((await plan(id)).body.error).not.toBe('postage_do');
  });

  test('scheduling an order that went wholly by courier; an order with a lorry DO goes on', async () => {
    const plan = () => call(deliveryPlanning, '/so/SO-1/schedule', 'PATCH', { driverId: DRIVER });
    expect((await plan()).body.error).not.toBe('postage_do');
    tables.delivery_orders = mine('delivery_orders');
    tables.delivery_order_items = rows('delivery_order_items').filter((i) => i.delivery_order_id === P);
    tables.mfg_sales_order_items = rows('mfg_sales_order_items').filter((i) => i.id === `soi-${P}`);
    expect(await plan()).toMatchObject({ status: 409, body: { error: 'postage_do', message: 'SO-1 goes by courier, so it cannot be put on a lorry.' } });
  });

  test('a driver or lorry on the DO itself; taking one off stays possible', async () => {
    const saves: Array<[string, string, Row]> = [['/crew', 'PUT', { driver1Id: null, lorryId: null }], ['', 'PATCH', { driverName: 'Ali' }], ['', 'PATCH', { vehicle: 'VAA1' }]];
    for (const [path, method, body] of saves) {
      expect(await call(deliveryOrdersMfg, `/${P}${path}`, method, body)).toMatchObject({ status: 409, body: said('have a driver or a lorry') });
      for (const id of [L, N]) expect((await call(deliveryOrdersMfg, `/${id}${path}`, method, body)).body.error).not.toBe('postage_do');
    }
    expect((await call(deliveryOrdersMfg, `/${P}`, 'PATCH', { driverName: null })).body.error).not.toBe('postage_do');
    expect(rows('delivery_orders').find((d) => d.id === P)!.vehicle).toBeUndefined();
  });

  test('the board fields of the DO', async () => {
    const save = (doId: string) => call(deliveryPlanning, `/do/${doId}/fields`, 'PATCH', { timeRange: '9AM' });
    expect(await save(P)).toMatchObject({ status: 409, body: { error: 'postage_do' } });
    for (const id of [L, N]) expect((await save(id)).body.error).not.toBe('postage_do');
  });
});
