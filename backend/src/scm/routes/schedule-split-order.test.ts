import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import { scheduleDeliveryHandler } from './delivery-planning';

const NEW_DAY = '2027-01-09';
const dO = (id: string, day: number, over: Row = {}): Row => ({
  id, do_number: `ZZTEST-${id}`, so_doc_no: 'ZZTEST-SO-1', company_id: 1, status: 'LOADED', amended_delivery_date: null, delivered_at: null, do_date: '2026-12-01', created_at: `2026-11-0${day}T00:00:00Z`, ...over,
});
const trip = (id: string, date: string, lorry: string): Row => ({ id, trip_no: `ZZTEST-${id}`, trip_date: date, lorry_id: lorry, driver_id: null, helper_1_id: null, helper_2_id: null, status: 'PLANNED', company_id: 1 });
const stop = (id: string, doId: string, tripId: string): Row => ({ id, do_id: doId, so_id: null, trip_id: tripId, stop_no: 1, stop_type: 'DELIVERY', company_id: 1, created_at: '2026-12-01T00:00:00Z' });

function world(dos: Row[], stops: Row[], order: Row = {}) {
  const sb = fakeSb({
    mfg_sales_orders: [{ doc_no: 'ZZTEST-SO-1', company_id: 1, status: 'CONFIRMED', version: 1, debtor_name: 'ZZTEST', amended_delivery_date: '2026-12-20', customer_delivery_date: '2026-12-10', delivery_state: null, edit_lease_token: null, edit_lease_expires_at: null, ...order }],
    delivery_orders: dos,
    trips: [trip('t20', '2026-12-20', 'lorA'), trip('t28', '2026-12-28', 'lorB'), trip('new', NEW_DAY, 'lorA'), trip('newB', NEW_DAY, 'lorB')],
    trip_stops: stops,
    lorries: [{ id: 'lorA', plate: 'ZZT1', is_internal: true, company_id: 1 }, { id: 'lorB', plate: 'ZZT2', is_internal: true, company_id: 1 }],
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
  a.patch('/:type/:id/schedule', scheduleDeliveryHandler);
  const move = async () => {
    const res = await a.request('/so/ZZTEST-SO-1/schedule', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scheduleDate: NEW_DAY }) }, {} as Env);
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
