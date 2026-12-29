import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const { travelTimeMatrix } = vi.hoisted(() => ({ travelTimeMatrix: vi.fn() }));
vi.mock('../lib/maps', async (real) => ({ ...(await real<Record<string, unknown>>()), travelTimeMatrix }));
vi.mock('../middleware/auth', () => ({ supabaseAuth: (_c: unknown, next: () => Promise<void>) => next() }));

import type { Env, Variables } from '../env';
import { deliveryZones } from './delivery-zones';

const DEPOT = '11111111-1111-4111-8111-111111111111';
const DATE = '2026-12-29';
type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>, failing: string | null) {
  const from = (table: string) => {
    const eqs: Row = {};
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'gte', 'lte', 'in', 'neq', 'order', 'is', 'range', 'filter']) q[m] = () => q;
    q.eq = (col: string, v: unknown) => { eqs[col] = v; return q; };
    let serves: string | undefined;
    q.or = (f: string) => { serves = /warehouse_ids\.cs\.\{(.+?)\}/.exec(f)?.[1]; return q; };
    const rows = () => (tables[table] ?? []).filter((r) => !serves || (r.warehouse_ids as string[]).includes(serves)).filter((r) => Object.entries(eqs).every(([k, v]) => !(k in r) || r[k] === v));
    q.maybeSingle = () => Promise.resolve({ data: rows()[0] ?? null, error: null });
    q.then = (ok: (r: unknown) => unknown) => Promise.resolve(
      table === failing ? { data: null, error: { message: `${table} is down` } } : { data: rows(), error: null },
    ).then(ok);
    return q;
  };
  return { from };
}

const lorry = (id: string, over: Row): Row => ({
  id, plate: `TST ${id}`, warehouse_id: DEPOT, warehouse_ids: [DEPOT], active: true, is_internal: true,
  max_sets: 2, max_revenue_sen: null, capacity_layer: 'SETS', usual_driver_id: null, usual_helper_id: null, ...over,
});
const order = (doc: string, street: string): Row => ({ doc_no: doc, debtor_name: doc, address1: street, address2: null, postcode: '50000', customer_state: 'Kuala Lumpur', customer_country: null, building_type: null, local_total_sen: 100 });
const point = (address: string, lat: number): Row => ({ normalized_address: address, lat, lng: 101, formatted_address: address, location_type: 'ROOFTOP', geocoded_at: '2026-12-28T00:00:00Z' });
const twoSets = (doc: string): Row => ({ doc_no: doc, item_group: 'MATTRESS', item_code: null, qty: 1, cancelled: false, warehouse_id: DEPOT });

const BASE: Record<string, Row[]> = {
  warehouses: [{ id: DEPOT, name: 'Depot', location: 'Depot Road', city: null, state: null, postcode: '50000' }],
  lorries: [lorry('L1', { usual_driver_id: 'D1', usual_helper_id: 'H1' }), lorry('L2', { usual_driver_id: 'D2' })],
  drivers: [{ id: 'D1', name: 'Driver One', vehicle: null, active: true, in_house: true }, { id: 'D2', name: 'Driver Two', vehicle: null, active: true, in_house: true }],
  helpers: [{ id: 'H1', name: 'Helper One', active: true }],
  mfg_sales_orders: [order('SO-FAR', 'Far Street'), order('SO-NEAR', 'Near Street')],
  mfg_sales_order_items: [twoSets('SO-FAR'), twoSets('SO-NEAR')],
  geocode_cache: [point('depot road 50000', 3), point('near street 50000 kuala lumpur', 3.05), point('far street 50000 kuala lumpur', 3.2)],
};

type Reply = {
  trips: Array<{ sets: number; lorryId: string; driverName: string | null; driverNote: string | null; helperName: string | null; date: string; sequence: { sequence: Array<{ ref: string; order: number }> } | null }>;
  overflow: Array<{ orders: string[]; reason: string }>;
  excludedLorries: Array<{ plate: string; status: string }>;
  unassigned: Array<{ orders: string[]; reason: string }>;
};

async function plan(tables: Record<string, Row[]>, over: { body?: Row; failing?: string; mapsKey?: string }) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    const set = c.set as unknown as (k: string, v: unknown) => void;
    set.call(c, 'supabase', fakeDb({ ...BASE, ...tables }, over.failing ?? null));
    set.call(c, 'companyId', 1);
    set.call(c, 'allowedCompanyIds', [1]);
    await next();
  });
  app.route('/', deliveryZones);
  const body = { soDocNos: ['SO-FAR', 'SO-NEAR'], depotWarehouseId: DEPOT, startDate: DATE, dayPlan: true, ...over.body };
  return app.request('/sequence-assign', { method: 'POST', body: JSON.stringify(body) }, { GOOGLE_MAPS_API_KEY: over.mapsKey ?? 'test' } as unknown as Env);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-28T04:00:00Z'));
  travelTimeMatrix.mockReset();
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('no network in a test'))));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('POST /delivery-zones/sequence-assign with dayPlan', () => {
  it('puts the day on one lorry with its own driver and helper, nearest stop first, with no paid map call', async () => {
    const res = await plan({}, {});
    expect(res.status).toBe(200);
    const r = await res.json() as Reply;
    expect(r.trips).toHaveLength(1);
    expect(r.trips[0]).toMatchObject({ lorryId: 'L1', driverName: 'Driver One', driverNote: null, helperName: 'Helper One', date: DATE });
    expect(r.trips[0]!.sequence!.sequence.map((s) => [s.ref, s.order])).toEqual([['SO-NEAR', 1], ['SO-FAR', 2]]);
    expect(travelTimeMatrix).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('orders the stops from saved map points when no maps key is set', async () => {
    const r = await (await plan({}, { mapsKey: '' })).json() as Reply;
    expect(r.trips[0]!.sequence!.sequence.map((s) => s.ref)).toEqual(['SO-NEAR', 'SO-FAR']);
  });

  it('uses a lorry linked to the other company\'s record of the same building', async () => {
    const twin = '22222222-2222-4222-8222-222222222222';
    const warehouses = [...BASE.warehouses!, { ...BASE.warehouses![0], id: twin }];
    const r = await (await plan({ warehouses }, { body: { depotWarehouseId: twin } })).json() as Reply;
    expect(r.trips.map((t) => t.lorryId)).toEqual(['L1']);
  });

  it('starts the run from the record the lorries are linked to, not a vaguer record of the same building', async () => {
    const twin = '22222222-2222-4222-8222-222222222222';
    const warehouses = [{ ...BASE.warehouses![0], id: twin, location: 'Some Town' }, ...BASE.warehouses!];
    const geocode_cache = [...BASE.geocode_cache!, point('some town 50000', 3.5)];
    const r = await (await plan({ warehouses, geocode_cache }, { body: { depotWarehouseId: twin } })).json() as Reply;
    expect(r.trips[0]!.sequence!.sequence.map((s) => s.ref)).toEqual(['SO-NEAR', 'SO-FAR']);
  });

  it('leaves out a lorry that already has a run that day, and says so', async () => {
    const r = await (await plan({ trips: [{ trip_date: DATE, lorry_id: 'L1', driver_id: 'D1', helper_1_id: 'H1', helper_2_id: null }] }, {})).json() as Reply;
    expect(r.trips.map((t) => [t.lorryId, t.driverName])).toEqual([['L2', 'Driver Two']]);
    expect(r.excludedLorries).toEqual([{ id: 'L1', plate: 'TST L1', status: 'Already has a run that day' }]);
  });

  it('names no other driver when the lorry\'s own driver is on leave', async () => {
    const r = await (await plan({ driver_leave: [{ driver_id: 'D1', helper_id: null, start_date: DATE, end_date: DATE, reason: null }] }, {})).json() as Reply;
    expect(r.trips[0]).toMatchObject({ lorryId: 'L1', driverName: null, driverNote: 'Driver One is on leave' });
  });

  it('gives a driver two lorries share to the one that can go out', async () => {
    const lorries = [lorry('L1', { usual_driver_id: 'D1', road_tax_expiry: '2026-01-01' }), lorry('L2', { usual_driver_id: 'D1' })];
    const r = await (await plan({ lorries }, {})).json() as Reply;
    expect(r.trips.map((t) => [t.lorryId, t.driverName])).toEqual([['L2', 'Driver One']]);
  });

  it('never puts a driver or helper two lorries share on both runs', async () => {
    const lorries = ['L1', 'L2'].map((id) => lorry(id, { max_sets: 1, usual_driver_id: 'D1', usual_helper_id: 'H1' }));
    const r = await (await plan({ lorries }, {})).json() as Reply;
    expect(r.trips.map((t) => [t.driverName, t.driverNote, t.helperName])).toEqual([
      ['Driver One', null, 'Helper One'], [null, 'the usual driver is already on another lorry', null],
    ]);
  });

  it('leaves over what the lorries cannot carry that day instead of moving it to the next day', async () => {
    const r = await (await plan({ lorries: [lorry('L1', { max_sets: 1 })] }, {})).json() as Reply;
    expect(r.trips.map((t) => t.date)).toEqual([DATE]);
    expect(r.overflow).toHaveLength(1);
    expect(r.overflow[0]).toMatchObject({ date: DATE, reason: 'own lorries are full on this day' });
  });

  it('leaves a run over when the only lorry big enough is out, instead of overfilling a small one', async () => {
    const lorries = [lorry('BIG', { max_sets: 4 }), lorry('SMALL', { max_sets: 1 })];
    const r = await (await plan({ lorries, mfg_sales_order_items: [twoSets('SO-FAR'), twoSets('SO-FAR'), twoSets('SO-NEAR')], trips: [{ trip_date: DATE, lorry_id: 'BIG', driver_id: null, helper_1_id: null, helper_2_id: null }] }, {})).json() as Reply;
    expect(r.trips.every((t) => t.lorryId === 'SMALL')).toBe(true);
  });

  it('counts sets by each order\'s own company, when both companies use one product code', async () => {
    const line = (doc: string): Row => ({ ...twoSets(doc), item_group: null, item_code: 'X1' });
    const r = await (await plan({
      mfg_sales_orders: [{ ...order('SO-FAR', 'Far Street'), company_id: 1 }, { ...order('SO-NEAR', 'Near Street'), company_id: 2 }],
      mfg_sales_order_items: [line('SO-FAR'), line('SO-NEAR')],
      mfg_products: [{ company_id: 1, code: 'X1', category: 'MATTRESS' }, { company_id: 2, code: 'X1', category: 'ACCESSORY' }],
    }, {})).json() as Reply;
    expect(r.trips.map((t) => t.sets)).toEqual([1]);
  });

  it('uses the building hours set by each order\'s own company', async () => {
    const condo = (doc: string, street: string, company: number): Row => ({ ...order(doc, street), building_type: 'Condo', company_id: company });
    const rule = (company: number, from: string): Row => ({ company_id: company, building_type: 'Condo', service_duration_minutes: 90, earliest_delivery_time: from, latest_delivery_time: null, is_active: true });
    const r = await (await plan({
      mfg_sales_orders: [condo('SO-FAR', 'Far Street', 1), condo('SO-NEAR', 'Near Street', 2)],
      delivery_residence_rules: [rule(1, '10:00'), rule(2, '20:00')],
    }, {})).json() as { trips: Array<{ stops: Array<{ ref: string; earliestTime: string | null }> }> };
    expect(Object.fromEntries(r.trips.flatMap((t) => t.stops).map((s) => [s.ref, s.earliestTime]))).toEqual({ 'SO-FAR': '10:00', 'SO-NEAR': '20:00' });
  });

  it('names every order when the warehouse has no own lorry', async () => {
    const r = await (await plan({ lorries: [] }, {})).json() as Reply;
    expect(r.trips).toEqual([]);
    expect(r.unassigned.flatMap((u) => u.orders).sort()).toEqual(['SO-FAR', 'SO-NEAR']);
  });

  it('a failed read of the day\'s runs is an error, never a plan that double-books', async () => {
    expect((await plan({}, { failing: 'trips' })).status).toBe(500);
  });

  it('without dayPlan a failed read of the drivers is an error too', async () => {
    expect((await plan({}, { failing: 'drivers', body: { dayPlan: false } })).status).toBe(500);
  });

  it('without dayPlan the road matrix is still asked for', async () => {
    travelTimeMatrix.mockResolvedValue({ configured: true, ok: false, reason: 'x', durationSeconds: [], distanceMetres: [] });
    await plan({}, { body: { dayPlan: false } });
    expect(travelTimeMatrix).toHaveBeenCalled();
  });
});
