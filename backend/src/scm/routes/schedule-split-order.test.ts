import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import { scheduleDeliveryHandler } from './delivery-planning';

const NEW_DAY = '2027-01-09';
const LORRY = '11111111-1111-4111-8111-111111111111';
const dO = (id: string, day: number, over: Row = {}): Row => ({
  id, do_number: `ZZTEST-${id}`, so_doc_no: 'ZZTEST-SO-1', company_id: 1, status: 'LOADED', amended_delivery_date: null, delivered_at: null, do_date: '2026-12-01', created_at: `2026-11-0${day}T00:00:00Z`, ...over,
});
const trip = (id: string, date: string, lorry: string): Row => ({ id, trip_no: `ZZTEST-${id}`, trip_date: date, lorry_id: lorry, driver_id: null, helper_1_id: null, helper_2_id: null, status: 'PLANNED', company_id: 1 });
const stop = (id: string, doId: string, tripId: string): Row => ({ id, do_id: doId, so_id: null, trip_id: tripId, stop_no: 1, stop_type: 'DELIVERY', company_id: 1, created_at: '2026-12-01T00:00:00Z' });

function world(dos: Row[], stops: Row[], order: Row = {}) {
  const sb = fakeSb({
    mfg_sales_orders: [{ doc_no: 'ZZTEST-SO-1', company_id: 1, status: 'CONFIRMED', version: 1, debtor_name: 'ZZTEST', amended_delivery_date: '2026-12-20', customer_delivery_date: '2026-12-10', delivery_state: null, edit_lease_token: null, edit_lease_expires_at: null, ...order }],
    delivery_orders: dos,
    trips: [trip('t20', '2026-12-20', LORRY), trip('t28', '2026-12-28', 'lorB'), trip('new', NEW_DAY, LORRY), trip('newB', NEW_DAY, 'lorB')],
    trip_stops: stops,
    lorries: [{ id: LORRY, plate: 'ZZT1', is_internal: true, company_id: 1 }, { id: 'lorB', plate: 'ZZT2', is_internal: true, company_id: 1 }],
    delivery_order_crew: [],
    entity_audit_log: [],
  });
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', { id: 'zz', email: 'zztest@houzs.test', app_metadata: {}, user_metadata: {}, aud: '', created_at: '' });
    c.set('companyId', 1 as Variables['companyId']);
    c.set('allowedCompanyIds', [1] as Variables['allowedCompanyIds']);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  a.onError((e, c) => c.json({ error: e.message }, 500));
  a.patch('/:type/:id/schedule', scheduleDeliveryHandler);
  const move = async (extra: Row = {}) => {
    const res = await a.request('/so/ZZTEST-SO-1/schedule', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scheduleDate: NEW_DAY, ...extra }) }, {} as Env);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const runOf = (doId: string) => (sb.tables.trip_stops ?? []).filter((s) => s.do_id === doId).map((s) => s.trip_id);
  return { sb, move, runOf };
}

describe('moving a split order moves the delivery order that follows it, and no other (review of #6827)', () => {
  it('the newest delivery order has its own date: it stays on its run, the older one moves', async () => {
    const w = world([dO('a', 1), dO('b', 2, { amended_delivery_date: '2026-12-28' })], [stop('s1', 'a', 't20'), stop('s2', 'b', 't28')]);
    expect((await w.move()).status).toBe(200);
    expect(w.runOf('a')).toEqual(['new']);
    expect(w.runOf('b')).toEqual(['t28']);
  });

  it('the newest delivery order was delivered: it stays on its run, the open one moves', async () => {
    const w = world([dO('a', 1), dO('b', 2, { status: 'DELIVERED', delivered_at: '2026-12-20T04:00:00Z' })], [stop('s1', 'a', 't20'), stop('s2', 'b', 't20')]);
    expect((await w.move()).status).toBe(200);
    expect(w.runOf('a')).toEqual(['new']);
    expect(w.runOf('b')).toEqual(['t20']);
  });

  it('a sole delivery order still moves with its order', async () => {
    const w = world([dO('a', 1)], [stop('s1', 'a', 't20')]);
    expect((await w.move()).status).toBe(200);
    expect(w.runOf('a')).toEqual(['new']);
  });

  it('a date refused because someone has the order open leaves the delivery order its own date', async () => {
    const w = world([dO('a', 1, { amended_delivery_date: '2026-12-28' })], [stop('s1', 'a', 't28')], { edit_lease_token: 'zz', edit_lease_expires_at: '2099-01-01T00:00:00Z' });
    expect((await w.move()).status).toBe(409);
    expect(w.sb.tables.delivery_orders?.[0]?.amended_delivery_date).toBe('2026-12-28');
    expect(w.runOf('a')).toEqual(['t28']);
  });

  const failing = (w: ReturnType<typeof world>, broken: (table: string, call: number) => string | null) => {
    const from = w.sb.from.bind(w.sb);
    const seen = new Map<string, number>();
    w.sb.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      const n = (seen.get(t) ?? 0) + 1;
      seen.set(t, n);
      const how = broken(t, n);
      const error = { code: 'ZZ', message: 'zz down' };
      const dead: Record<string, unknown> = new Proxy({}, { get: (_o, k) => (k === 'then' ? undefined : k === 'single' || k === 'maybeSingle' ? async () => ({ data: null, error }) : () => dead) });
      if (how === 'all') return dead;
      return how ? new Proxy(q, { get: (o, k) => (k === how ? () => dead : typeof o[k as string] === 'function' ? (o[k as string] as (...a: unknown[]) => unknown).bind(o) : o[k as string]) }) : q;
    }) as unknown as typeof w.sb.from;
  };
  const ownDay = () => world([dO('a', 1, { amended_delivery_date: '2026-12-28' })], [stop('s1', 'a', 't28')]);

  it('the order was saved but could not be read back: the date moved, so the delivery order follows it and its run moves', async () => {
    const w = ownDay();
    let written = false;
    failing(w, (t) => {
      if (t !== 'mfg_sales_orders' || !w.sb.tables.mfg_sales_orders?.[0] || w.sb.tables.mfg_sales_orders[0].amended_delivery_date !== NEW_DAY || written) return null;
      written = true;
      return 'all';
    });
    const out = await w.move();
    expect(written).toBe(true);
    expect(out.status).toBe(200);
    expect(w.sb.tables.delivery_orders?.[0]?.amended_delivery_date).toBeNull();
    expect(w.runOf('a')).toEqual(['newB']);
  });

  it('the write itself stopped with an error and the order did not move: the delivery order gets its own date back', async () => {
    const w = ownDay();
    failing(w, (t) => (t === 'mfg_sales_orders' ? 'update' : null));
    expect((await w.move()).status).toBe(500);
    expect(w.sb.tables.mfg_sales_orders?.[0]?.amended_delivery_date).toBe('2026-12-20');
    expect(w.sb.tables.delivery_orders?.[0]?.amended_delivery_date).toBe('2026-12-28');
    expect(w.runOf('a')).toEqual(['t28']);
  });

  it('the run cannot be read after the date is saved: the answer says so instead of a bare error', async () => {
    const w = world([dO('a', 1)], [stop('s1', 'a', 't20')]);
    const from = w.sb.from.bind(w.sb);
    w.sb.from = ((t: string) => {
      if (t === 'trip_stops') throw new Error('zz down');
      return from(t);
    }) as typeof w.sb.from;
    const out = await w.move();
    expect(out.status).toBe(200);
    expect(out.body.tripWiring).toMatchObject({ failed: true });
    expect(w.sb.tables.mfg_sales_orders?.[0]?.amended_delivery_date).toBe(NEW_DAY);
  });
});

describe('accepting a suggested date never replaces a date someone already set', () => {
  it('refuses when the order has a date, and leaves that date', async () => {
    const w = world([], []);
    const r = await w.move({ onlyIfUndated: true });
    expect(r).toMatchObject({ status: 409, body: { error: 'already_dated' } });
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: '2026-12-20', version: 1 });
  });
  it('saves on an order with no date yet, with the usual history line', async () => {
    const w = world([], [], { amended_delivery_date: null });
    expect((await w.move({ onlyIfUndated: true })).status).toBe(200);
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: NEW_DAY });
  });
  it('refuses when the order has none but its delivery order was given its own date, and leaves that date', async () => {
    const w = world([dO('a', 1, { amended_delivery_date: '2027-01-02' })], [], { amended_delivery_date: null });
    const r = await w.move({ onlyIfUndated: true });
    expect(r).toMatchObject({ status: 409, body: { error: 'already_dated' } });
    expect(String(r.body.reason)).toContain('2027-01-02');
    expect(w.sb.tables.delivery_orders?.[0]).toMatchObject({ amended_delivery_date: '2027-01-02' });
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: null, version: 1 });
  });
  it('a Balance that got a date meanwhile is refused; one whose order date is still a delivery order\'s is saved', async () => {
    const dated = world([dO('a', 1, { amended_delivery_date: '2026-12-10' })], []);
    expect(await dated.move({ onlyIfUndated: true, balanceOnly: true })).toMatchObject({ status: 409, body: { error: 'already_dated' } });
    expect(dated.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: '2026-12-20' });
    const undated = world([dO('a', 1)], []);
    expect((await undated.move({ onlyIfUndated: true, balanceOnly: true })).status).toBe(200);
    expect(undated.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: NEW_DAY });
    expect(undated.sb.tables.delivery_orders?.[0]).toMatchObject({ amended_delivery_date: '2026-12-20' });
  });
  it('a postage delivery order is not a lorry date: its own date does not refuse the order, and it keeps that date', async () => {
    const w = world([dO('a', 1, { delivery_type: 'POSTAGE', amended_delivery_date: '2027-01-02' })], [], { amended_delivery_date: null });
    expect((await w.move({ onlyIfUndated: true })).status).toBe(200);
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: NEW_DAY });
    expect(w.sb.tables.delivery_orders?.[0]).toMatchObject({ amended_delivery_date: '2027-01-02' });
  });
  it('an order of a company the caller is not granted is not found, and nothing is written', async () => {
    const w = world([], [], { company_id: 2, amended_delivery_date: null });
    expect((await w.move({ onlyIfUndated: true })).status).toBe(404);
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: null, version: 1 });
  });
  it('without the flag a dated order still moves, as typing in the Delivery Date cell does', async () => {
    const w = world([], []);
    expect((await w.move()).status).toBe(200);
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: NEW_DAY });
  });
});

describe('a next-day run never joins a run the lorry already has', () => {
  it('refuses, naming that run, and writes nothing', async () => {
    const w = world([dO('a', 1)], []);
    const r = await w.move({ newRun: true, lorryId: LORRY, tripDate: NEW_DAY });
    expect(r).toMatchObject({ status: 409, body: { error: 'lorry_has_run' } });
    expect(String(r.body.reason)).toContain('ZZTEST-new');
    expect(w.sb.tables.mfg_sales_orders?.[0]).toMatchObject({ amended_delivery_date: '2026-12-20', version: 1 });
    expect(w.runOf('a')).toEqual([]);
  });
  it('without the flag the order joins that run, as on the board', async () => {
    const w = world([dO('a', 1)], []);
    expect((await w.move({ lorryId: LORRY, tripDate: NEW_DAY })).status).toBe(200);
    expect(w.runOf('a')).toEqual(['new']);
  });
});
