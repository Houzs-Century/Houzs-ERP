import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/scm/middleware/auth', () => ({
  supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));

vi.mock('../src/scm/lib/deliveryScope', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  resolveDeliveryScope: async () => ({ mode: 'all' }),
}));

import { dpOrders } from '../src/scm/routes/dp-orders';

type Row = Record<string, unknown>;

const HOUZS = 1;
const C2990 = 2;
const JOB = '11111111-1111-4111-8111-111111111111';
const LORRY = '22222222-2222-4222-8222-222222222222';
const DRIVER = '33333333-3333-4333-8333-333333333333';

function fakeDb() {
  const tables: Record<string, Row[]> = {
    dp_orders: [{
      id: JOB, company_id: C2990, status: 'PENDING_SCHEDULE', job_type: 'SUPPLIER_PICKUP', party_name: 'SUPPLIER A',
      requested_date: '2026-12-29', trip_id: null, trip_stop_id: null, dp_no: null, address1: 'A', postcode: '50000',
    }],
    lorries: [{ id: LORRY, plate: 'VAA1234', is_internal: true }],
    trips: [],
    trip_stops: [],
  };
  let seq = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const preds: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'insert' | 'update' = 'select';
    let payload: Row = {};
    const run = (): Row[] => {
      if (op === 'insert') {
        const row = { id: `${table}-${++seq}`, ...payload };
        rows.push(row);
        return [row];
      }
      const hit = rows.filter((r) => preds.every((p) => p(r)));
      if (op === 'update') for (const r of hit) Object.assign(r, payload);
      return hit.map((r) => ({ ...r }));
    };
    const one = async () => ({ data: run()[0] ?? null, error: null });
    const like = (col: string, pattern: string) => {
      preds.push((r) => String(r[col] ?? '').startsWith(pattern.replace(/%.*$/, '')));
      return q;
    };
    const q = {
      select: () => q, order: () => q, limit: () => q, range: () => q, like,
      insert: (p: Row) => { op = 'insert'; payload = p; return q; },
      update: (p: Row) => { op = 'update'; payload = p; return q; },
      eq: (col: string, val: unknown) => { preds.push((r) => r[col] === val); return q; },
      neq: (col: string, val: unknown) => { preds.push((r) => r[col] !== val); return q; },
      in: (col: string, vals: unknown[]) => { preds.push((r) => vals.includes(r[col])); return q; },
      maybeSingle: one, single: one,
      then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
    };
    return q;
  };
  return { sb: { from, rpc: async () => ({ data: 1, error: null }) }, tables };
}

function call(db: ReturnType<typeof fakeDb>, granted: number[] | undefined, path: string, body: unknown) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, db.sb as never);
    c.set('companyId' as never, HOUZS as never);
    c.set('allowedCompanyIds' as never, granted as never);
    c.set('user' as never, { id: 'u-1' } as never);
    c.set('houzsUser' as never, { id: 1 } as never);
    await next();
  });
  a.route('/dp-orders', dpOrders as unknown as Hono);
  return a.request(`/dp-orders/${JOB}/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, {});
}

const SEATS = [
  { path: 'crew', body: { driverId: DRIVER, lorryId: LORRY } },
  { path: 'schedule', body: { lorryId: LORRY, tripDate: '2026-12-29', driverId: DRIVER } },
];

describe('driver and lorry on a 2990 job while working in Houzs', () => {
  test.each(SEATS)('$path saves the driver and lorry when both companies are granted', async ({ path, body }) => {
    const db = fakeDb();
    const res = await call(db, [HOUZS, C2990], path, body);
    expect(res.status).toBe(200);

    const job = db.tables.dp_orders![0]!;
    const trip = db.tables.trips![0]!;
    expect(trip).toMatchObject({ lorry_id: LORRY, driver_id: DRIVER, trip_date: '2026-12-29' });
    expect(job).toMatchObject({ company_id: C2990, status: 'SCHEDULED', trip_id: trip.id });
    expect(job.dp_no).toMatch(/^DP-261229-/);
    expect(db.tables.trip_stops![0]).toMatchObject({ trip_id: trip.id, company_id: trip.company_id });
  });

  test.each(SEATS)('$path refuses the job when 2990 is not granted, and makes no run', async ({ path, body }) => {
    for (const granted of [[HOUZS], [], undefined]) {
      const db = fakeDb();
      const res = await call(db, granted, path, body);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(db.tables.trips).toEqual([]);
      expect(db.tables.dp_orders![0]).toMatchObject({ status: 'PENDING_SCHEDULE', trip_id: null, dp_no: null });
    }
  });
});

const HELPER = '44444444-4444-4444-8444-444444444444';

describe('the first crew edit on a job that has no run yet', () => {
  test.each([
    { seat: 'driver', body: { driverId: DRIVER }, saved: { driver_id: DRIVER } },
    { seat: 'helper', body: { helper1Id: HELPER }, saved: { helper_1_id: HELPER } },
    { seat: 'lorry', body: { lorryId: LORRY }, saved: { lorry_id: LORRY } },
  ])('$seat first makes one run with one stop, and leaves no empty run behind', async ({ body, saved }) => {
    const db = fakeDb();
    const res = await call(db, [HOUZS, C2990], 'crew', body);
    expect(res.status).toBe(200);

    expect(db.tables.trips).toHaveLength(1);
    expect(db.tables.trip_stops).toHaveLength(1);
    const trip = db.tables.trips![0]!;
    const stop = db.tables.trip_stops![0]!;
    expect(trip).toMatchObject(saved);
    expect(stop.trip_id).toBe(trip.id);
    expect(db.tables.dp_orders![0]).toMatchObject({ trip_id: trip.id, trip_stop_id: stop.id });
  });

  test('a lorry picked after the driver goes on the same run', async () => {
    const db = fakeDb();
    await call(db, [HOUZS, C2990], 'crew', { driverId: DRIVER });
    expect((await call(db, [HOUZS, C2990], 'crew', { lorryId: LORRY })).status).toBe(200);

    expect(db.tables.trips).toHaveLength(1);
    expect(db.tables.trips![0]).toMatchObject({ driver_id: DRIVER, lorry_id: LORRY });
    expect(db.tables.dp_orders![0]).toMatchObject({ status: 'SCHEDULED', trip_id: db.tables.trips![0]!.id });
  });
});
