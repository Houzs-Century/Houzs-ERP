// Company scoping on the TMS (trips) by-id WRITE paths.
//
// WHY THESE EXIST. trips is a CROSS-COMPANY module: GET / widens to the
// caller's ALLOWED companies (`scopeToAllowedCompanies` -> `.in('company_id',
// allowed)`) so one dispatcher can work a shared queue. Every by-id WRITE,
// however, filtered on the uuid alone. The list you can see was bounded and the
// write was not, which is the whole leak in one sentence.
//
// It is worth being explicit about what was NOT protecting these paths, because
// the code reads as though something was:
//   · `if (error.code === '42501') ... 403` in PATCH /:id looks like a database
//     permission check. 42501 is RLS. Migration 0061 enabled RLS on every scm.*
//     table with NO policies, and the SCM client is the SERVICE-ROLE client
//     (db/supabase.ts getSupabaseService) — service_role bypasses RLS by
//     Postgres convention and by 0061's own stated intent. That branch cannot
//     fire on this path.
//   · the crew scope (resolveDeliveryScope / scopeMatchesAssignment) on
//     PATCH /:id/status bounds a Driver to their OWN trips, but every
//     ops/dispatcher/management caller resolves to `all` — no company in it.
//
// ASSERTED IN BOTH DIRECTIONS, as the sibling company-scope suites are: a scope
// sweep's real failure mode is not "the leak stayed open", it is "a company can
// no longer touch its own rows" — an outage nobody reports, because you cannot
// report data you cannot see. So each refusal is paired with the same-company
// call still working, each refusal also asserts the victim row is UNCHANGED (a
// 404 that still mutated passes a status-only assertion), and the UNRESOLVED
// allow-list is asserted to DEGRADE rather than block, because failing closed
// there would blank a single-company install on a cold isolate.
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import {
  patchTripHandler,
  patchTripStatusHandler,
  deleteTripHandler,
  deleteTripStopHandler,
  optimizeTripRouteHandler,
  putTripStopOrderHandler,
  postRouteDecisionHandler,
  listRouteDecisionsHandler,
  moveTripStopHandler,
} from '../src/scm/routes/trips';

const CO_A = 1; // HOUZS
const CO_B = 2; // 2990

type Row = Record<string, any>;

/* Permissive fake PostgREST builder — same shape as companyScopeHardening's, so
   the two suites stay comparable. Unknown tables read empty rather than throwing,
   because these handlers reach well past the statement under test (reverse-sync
   reconcile, crew-scope probes) and the assertions are about the company
   predicate, not the rest. */
class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'delete' | 'insert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private rows: Row[], private table: string, private log: string[]) {}
  select() { return this; }
  order() { return this; }
  limit() { return this; }
  range() { return this; }
  ilike() { return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  delete() { this.op = 'delete'; return this; }
  insert(p: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(p) ? p : [p]; return this; }
  upsert(p: Row) {
    const hit = this.rows.find((r) => r.do_id === p.do_id);
    if (hit) Object.assign(hit, p); else this.rows.push({ ...p });
    return Promise.resolve({ data: null, error: null });
  }
  eq(col: string, val: unknown) {
    this.preds.push((r) => String(r[col]) === String(val));
    return this;
  }
  neq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) !== String(val)); return this; }
  in(col: string, vals: unknown[]) {
    // Logged so a test can prove the predicate was APPLIED, not merely that the
    // result happened to be empty for some other reason.
    this.log.push(`${this.table}.${this.op}:in:${col}`);
    const s = new Set((vals ?? []).map(String));
    this.preds.push((r) => s.has(String(r[col])));
    return this;
  }
  gte() { return this; }
  lte() { return this; }
  not() { return this; }
  like() { return this; }
  is() { return this; }
  or() { return this; }
  private run(): Row[] {
    if (this.op === 'insert') { this.rows.push(...this.inserted); return this.inserted; }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    if (this.op === 'delete') for (const r of hit) this.rows.splice(this.rows.indexOf(r), 1);
    return hit;
  }
  maybeSingle() { const h = this.run(); return Promise.resolve({ data: h[0] ?? null, error: null }); }
  single() {
    const h = this.run();
    return Promise.resolve({ data: h[0] ?? null, error: h.length ? null : { message: 'no rows' } });
  }
  then(res: (v: any) => any, rej?: (e: any) => any) {
    return Promise.resolve({ data: this.run(), error: null }).then(res, rej);
  }
}

/** `allowed` undefined models the UNRESOLVED state (pre-migration / cold isolate). */
function harness(tables: Record<string, Row[]>, allowed: number[] | undefined, active = allowed?.[0]) {
  const log: string[] = [];
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, {
      from: (t: string) => new FakeQuery((tables[t] ||= []), t, log),
      rpc: async () => ({ data: true, error: null }),
    } as never);
    c.set('allowedCompanyIds' as never, allowed as never);
    c.set('companyId' as never, active as never);
    c.set('user' as never, { id: 'u1' } as never);
    // Wildcard permissions -> resolveDeliveryScope returns SCOPE_ALL, so the
    // per-assignee crew scope cannot be what makes a test pass. The only guard
    // left in play is the company predicate, which is the point.
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.patch('/trips/:id', patchTripHandler as never);
  app.patch('/trips/:id/status', patchTripStatusHandler as never);
  app.delete('/trips/:id/stops/:stopId', deleteTripStopHandler as never);
  app.delete('/trips/:id', deleteTripHandler as never);
  app.post('/trips/:id/optimize-route', optimizeTripRouteHandler as never);
  app.put('/trips/:id/stop-order', putTripStopOrderHandler as never);
  app.post('/trips/:id/route-decision', postRouteDecisionHandler as never);
  app.get('/trips/route-decisions', listRouteDecisionsHandler as never);
  app.post('/trips/move-stop', moveTripStopHandler as never);
  return { app, log };
}

const trips = (): Row[] => [
  { id: 't-a', trip_no: 'TRIP-A-1', company_id: CO_A, status: 'PLANNED', trip_date: '2026-08-13', notes: 'A' },
  { id: 't-b', trip_no: 'TRIP-B-1', company_id: CO_B, status: 'PLANNED', trip_date: '2026-08-13', notes: 'B' },
];

const patch = (app: Hono, url: string, body: Row) =>
  app.request(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, {} as never);

describe('PATCH /trips/:id — header edit', () => {
  test("A cannot edit B's trip, and B's trip is left untouched", async () => {
    const t = { trips: trips() };
    const h = harness(t, [CO_A]);
    const res = await patch(h.app, '/trips/t-b', { notes: 'hijacked' });
    expect(res.status).toBe(404);
    expect(t.trips.find((r) => r.id === 't-b')!.notes).toBe('B');
    // Prove the refusal came from the company predicate being applied.
    expect(h.log).toContain('trips.update:in:company_id');
  });

  test('A CAN still edit its own trip', async () => {
    const t = { trips: trips() };
    const res = await patch(harness(t, [CO_A]).app, '/trips/t-a', { notes: 'edited' });
    expect(res.status).toBe(200);
    expect(t.trips.find((r) => r.id === 't-a')!.notes).toBe('edited');
  });

  test('a both-company caller keeps the SHARED queue — A may edit B', async () => {
    // The point of scopeToAllowedCompanies over scopeToCompany: TMS is one
    // cross-company queue, so isolating to the ACTIVE company would be a
    // regression, not a fix.
    const t = { trips: trips() };
    const res = await patch(harness(t, [CO_A, CO_B], CO_A).app, '/trips/t-b', { notes: 'shared queue' });
    expect(res.status).toBe(200);
    expect(t.trips.find((r) => r.id === 't-b')!.notes).toBe('shared queue');
  });

  test('an UNRESOLVED allow-list degrades — it must not blank a single-company install', async () => {
    const t = { trips: trips() };
    const res = await patch(harness(t, undefined).app, '/trips/t-a', { notes: 'cold isolate' });
    expect(res.status).toBe(200);
    expect(t.trips.find((r) => r.id === 't-a')!.notes).toBe('cold isolate');
  });

  test('RESTRICTED-TO-NOTHING ([]) matches no trip', async () => {
    const t = { trips: trips() };
    const res = await patch(harness(t, [], undefined).app, '/trips/t-a', { notes: 'nope' });
    expect(res.status).toBe(404);
    expect(t.trips.find((r) => r.id === 't-a')!.notes).toBe('A');
  });
});

describe('PATCH /trips/:id/status — step advance', () => {
  test("A cannot advance B's trip, and B stays PLANNED", async () => {
    const t = { trips: trips() };
    const res = await patch(harness(t, [CO_A]).app, '/trips/t-b/status', { status: 'IN_PROGRESS' });
    expect(res.status).toBe(404);
    expect(t.trips.find((r) => r.id === 't-b')!.status).toBe('PLANNED');
    expect(t.trips.find((r) => r.id === 't-b')!.clock_in_at).toBeUndefined();
  });

  test('A CAN still advance its own trip', async () => {
    const t = { trips: trips() };
    const res = await patch(harness(t, [CO_A]).app, '/trips/t-a/status', { status: 'IN_PROGRESS' });
    expect(res.status).toBe(200);
    expect(t.trips.find((r) => r.id === 't-a')!.status).toBe('IN_PROGRESS');
  });
});

describe('DELETE /trips/:id — cancel and hard delete', () => {
  test("A cannot cancel B's trip", async () => {
    const t = { trips: trips(), trip_stops: [] as Row[] };
    const res = await harness(t, [CO_A]).app.request('/trips/t-b', { method: 'DELETE' }, {} as never);
    expect(res.status).toBe(404);
    expect(t.trips.find((r) => r.id === 't-b')!.status).toBe('PLANNED');
  });

  test("A cannot HARD-delete B's trip — the row survives", async () => {
    /* The dangerous half: trip_stops CASCADEs off trips (mig 0053), so an
       unbounded hard delete took another company's stops with it. */
    const t = {
      trips: trips(),
      trip_stops: [{ id: 's-b', trip_id: 't-b', company_id: CO_B, stop_no: 1, stop_type: 'DELIVERY' }],
    };
    const res = await harness(t, [CO_A]).app.request('/trips/t-b?hard=true', { method: 'DELETE' }, {} as never);
    expect(res.status).toBe(404);
    expect(t.trips.some((r) => r.id === 't-b')).toBe(true);
  });

  test('A CAN still cancel its own trip', async () => {
    const t = { trips: trips(), trip_stops: [] as Row[] };
    const res = await harness(t, [CO_A]).app.request('/trips/t-a', { method: 'DELETE' }, {} as never);
    expect(res.status).toBe(200);
    expect(t.trips.find((r) => r.id === 't-a')!.status).toBe('CANCELLED');
  });

  test('A CAN still hard-delete its own trip', async () => {
    const t = { trips: trips(), trip_stops: [] as Row[] };
    const res = await harness(t, [CO_A]).app.request('/trips/t-a?hard=true', { method: 'DELETE' }, {} as never);
    expect(res.status).toBe(200);
    expect(t.trips.some((r) => r.id === 't-a')).toBe(false);
  });
});

describe('DELETE /trips/:id/stops/:stopId — one stop', () => {
  const stops = (): Row[] => [
    { id: 's-a', trip_id: 't-a', company_id: CO_A, stop_no: 1, stop_type: 'DELIVERY', do_id: null, so_id: null },
    { id: 's-b', trip_id: 't-b', company_id: CO_B, stop_no: 1, stop_type: 'DELIVERY', do_id: null, so_id: null },
  ];

  test("A cannot delete B's stop, and the stop survives", async () => {
    /* The stop is bounded on its OWN company_id (NOT NULL since mig 0083), not
       merely inherited through .eq('trip_id') — trip_id is caller-supplied. */
    const t = { trips: trips(), trip_stops: stops() };
    const res = await harness(t, [CO_A]).app.request('/trips/t-b/stops/s-b', { method: 'DELETE' }, {} as never);
    expect(res.status).toBe(404);
    expect(t.trip_stops.some((r) => r.id === 's-b')).toBe(true);
  });

  test('A CAN still delete its own stop', async () => {
    const t = { trips: trips(), trip_stops: stops() };
    const res = await harness(t, [CO_A]).app.request('/trips/t-a/stops/s-a', { method: 'DELETE' }, {} as never);
    expect(res.status).toBe(200);
    expect(t.trip_stops.some((r) => r.id === 's-a')).toBe(false);
  });
});

describe('POST /trips/:id/optimize-route', () => {
  test("A cannot renumber B's stops — and Google is never called for it", async () => {
    const t = {
      trips: trips(),
      trip_stops: [{ id: 's-b', trip_id: 't-b', company_id: CO_B, stop_no: 7, address: 'somewhere' }],
    };
    const res = await harness(t, [CO_A]).app.request('/trips/t-b/optimize-route?apply=true', { method: 'POST' }, {} as never);
    expect(res.status).toBe(404);
    expect(t.trip_stops.find((r) => r.id === 's-b')!.stop_no).toBe(7);
  });

  test('A reaches the optimiser for its own trip (unconfigured without a key)', async () => {
    const t = {
      trips: trips(),
      trip_stops: [{ id: 's-a', trip_id: 't-a', company_id: CO_A, stop_no: 1, address: 'somewhere' }],
    };
    const res = await harness(t, [CO_A]).app.request('/trips/t-a/optimize-route', { method: 'POST' }, {} as never);
    expect(res.status).toBe(200);
    expect((await res.json() as Row).configured).toBe(false);
  });
});

describe('PUT /trips/:id/stop-order — approved suggested route', () => {
  const tables = () => ({
    trips: trips(),
    trip_stops: [
      { id: 's-a1', trip_id: 't-a', company_id: CO_A, stop_type: 'DELIVERY', do_id: 'd-a1', stop_no: 1 },
      { id: 's-a2', trip_id: 't-a', company_id: CO_A, stop_type: 'DELIVERY', do_id: 'd-a2', stop_no: 2 },
      { id: 's-b1', trip_id: 't-b', company_id: CO_B, stop_type: 'DELIVERY', do_id: 'd-b1', stop_no: 1 },
      { id: 's-b2', trip_id: 't-b', company_id: CO_B, stop_type: 'DELIVERY', do_id: 'd-b2', stop_no: 2 },
    ],
    delivery_orders: [
      { id: 'd-a1', company_id: CO_A, so_doc_no: 'SO-A1' }, { id: 'd-a2', company_id: CO_A, so_doc_no: 'SO-A2' },
      { id: 'd-b1', company_id: CO_B, so_doc_no: 'SO-B1' }, { id: 'd-b2', company_id: CO_B, so_doc_no: 'SO-B2' },
    ],
  });
  const put = (app: Hono, url: string, body: Row) =>
    app.request(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, {} as never);

  test("A cannot reorder B's run, and B's stops keep their numbers", async () => {
    const t = tables();
    const h = harness(t, [CO_A]);
    const res = await put(h.app, '/trips/t-b/stop-order', { stops: [{ soDocNo: 'SO-B1', stopNo: 2 }, { soDocNo: 'SO-B2', stopNo: 1 }], record: { beforeOrder: ['SO-B1', 'SO-B2'], afterOrder: ['SO-B2', 'SO-B1'], kmBefore: 10, kmAfter: 8, lateBefore: 0, lateAfter: 0 } });
    expect(res.status).toBe(404);
    expect(t.trip_stops.filter((r) => r.trip_id === 't-b').map((r) => r.stop_no)).toEqual([1, 2]);
  });

  test('A reorders its own run, and the APPROVED decision is kept by the same request', async () => {
    const t = tables() as ReturnType<typeof tables> & { route_decisions?: Row[] };
    const h = harness(t, [CO_A]);
    const res = await put(h.app, '/trips/t-a/stop-order', { stops: [{ soDocNo: 'SO-A1', stopNo: 2 }, { soDocNo: 'SO-A2', stopNo: 1 }], record: { beforeOrder: ['SO-A1', 'SO-A2'], afterOrder: ['SO-A2', 'SO-A1'], kmBefore: 10, kmAfter: 8, lateBefore: 0, lateAfter: 0 } });
    expect(res.status).toBe(200);
    expect(t.trip_stops.filter((r) => r.trip_id === 't-a').map((r) => [r.id, r.stop_no])).toEqual([['s-a1', 2], ['s-a2', 1]]);
    expect(t.route_decisions).toEqual([expect.objectContaining({ decision: 'APPROVED', company_id: CO_A, trip_id: 't-a', km_before: 10, km_after: 8 })]);
  });

  test('a suggestion worked out on numbers the run no longer holds writes nothing', async () => {
    const t = tables();
    const h = harness(t, [CO_A]);
    const res = await put(h.app, '/trips/t-a/stop-order', { stops: [{ soDocNo: 'SO-A1', stopNo: 3 }, { soDocNo: 'SO-A2', stopNo: 1 }], record: { beforeOrder: ['SO-A1', 'SO-A2'], afterOrder: ['SO-A2', 'SO-A1'], kmBefore: 10, kmAfter: 8, lateBefore: 0, lateAfter: 0 } });
    expect(res.status).toBe(409);
    expect(t.trip_stops.filter((r) => r.trip_id === 't-a').map((r) => r.stop_no)).toEqual([1, 2]);
  });

  test('a stop that fails to save puts the ones already renumbered back', async () => {
    const t = tables();
    let failed = false;
    const errQ: any = new Proxy({}, { get: (_o, k) => (k === 'then' ? (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(res) : () => errQ) });
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, { from: (tbl: string) => {
        const q: any = new FakeQuery((t as Record<string, Row[]>)[tbl] ||= [], tbl, []);
        if (tbl === 'trip_stops') { const update = q.update.bind(q); q.update = (p: Row) => (p.stop_no === 1 && !failed ? ((failed = true), errQ) : update(p)); }
        return q;
      } } as never);
      c.set('allowedCompanyIds' as never, [CO_A] as never);
      c.set('companyId' as never, CO_A as never);
      c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
      await next();
    });
    app.put('/trips/:id/stop-order', putTripStopOrderHandler as never);
    const res = await put(app, '/trips/t-a/stop-order', { stops: [{ soDocNo: 'SO-A1', stopNo: 2 }, { soDocNo: 'SO-A2', stopNo: 1 }], record: { beforeOrder: ['SO-A1', 'SO-A2'], afterOrder: ['SO-A2', 'SO-A1'], kmBefore: 10, kmAfter: 8, lateBefore: 0, lateAfter: 0 } });
    expect(res.status).toBe(500);
    expect(t.trip_stops.filter((r) => r.trip_id === 't-a').map((r) => r.stop_no)).toEqual([1, 2]);
  });
});

describe('route decisions — record and list', () => {
  const body = { beforeOrder: ['SO-1', 'SO-2'], afterOrder: ['SO-2', 'SO-1'], kmBefore: 103.04, kmAfter: 75.51, lateBefore: 0, lateAfter: 0 };
  const post = (app: Hono, url: string, b: Row) =>
    app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }, {} as never);
  const tables = () => ({ trips: trips().map((t) => ({ ...t, lorry_id: t.id === 't-a' ? 'l-a' : 'l-b' })), route_decisions: [] as Row[], lorries: [{ id: 'l-a', plate: 'DEMO 1111' }] });

  test("A cannot record a decision on B's run", async () => {
    const t = tables();
    const res = await post(harness(t, [CO_A]).app, '/trips/t-b/route-decision', body);
    expect(res.status).toBe(404);
    expect(t.route_decisions).toHaveLength(0);
  });

  test("A records on its own run under the run's company and date, and lists only its own day's rows", async () => {
    const t = tables();
    t.route_decisions.push({ id: 'x', company_id: CO_B, route_date: '2026-08-13', decision: 'DECLINED', lorry_id: 'l-b' });
    const h = harness(t, [CO_A]);
    expect((await post(h.app, '/trips/t-a/route-decision', body)).status).toBe(200);
    expect(t.route_decisions[1]).toMatchObject({ decision: 'DECLINED', company_id: CO_A, trip_id: 't-a', lorry_id: 'l-a', route_date: '2026-08-13', km_before: 103, km_after: 75.5, decided_by_name: 'Tester' });
    const list = await (await h.app.request('/trips/route-decisions?date=2026-08-13', {}, {} as never)).json() as Row;
    expect(list.decisions.map((d: Row) => [d.decision, d.plate])).toEqual([['DECLINED', 'DEMO 1111']]);
  });

  test('a bad decision or date is refused', async () => {
    const h = harness(tables(), [CO_A]);
    expect((await post(h.app, '/trips/t-a/route-decision', { ...body, afterOrder: ['SO-1', 'SO-9'] })).status).toBe(400);
    expect((await post(h.app, '/trips/t-a/route-decision', { ...body, beforeOrder: ['X'.repeat(41), 'SO-2'] })).status).toBe(400);
    expect((await h.app.request('/trips/route-decisions?date=today', {}, {} as never)).status).toBe(400);
  });
});

describe('POST /trips/move-stop — another lorry (Change lorry, Re-plan)', () => {
  const T1 = '11111111-1111-4111-8111-111111111111';
  const T2 = '22222222-2222-4222-8222-222222222222';
  const TB = '33333333-3333-4333-8333-333333333333';
  const DO1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const tables = (doStatus = 'DISPATCHED', targetStatus = 'PLANNED') => ({
    trips: [
      { id: T1, company_id: CO_A, status: 'IN_PROGRESS', trip_date: '2026-08-13', lorry_id: 'l-1', driver_id: 'drv-1' },
      { id: T2, company_id: CO_A, status: targetStatus, trip_date: '2026-08-13', lorry_id: 'l-2', driver_id: 'drv-2' },
      { id: TB, company_id: CO_B, status: 'PLANNED', trip_date: '2026-08-13', lorry_id: 'l-b', driver_id: 'drv-b' },
    ],
    trip_stops: [
      { id: 's-1', trip_id: T1, company_id: CO_A, stop_type: 'DELIVERY', do_id: DO1, stop_no: 1 },
      { id: 's-2', trip_id: T1, company_id: CO_A, stop_type: 'DELIVERY', do_id: 'd-2', stop_no: 2 },
      { id: 's-3', trip_id: T2, company_id: CO_A, stop_type: 'DELIVERY', do_id: 'd-3', stop_no: 1 },
    ],
    delivery_orders: [{ id: DO1, company_id: CO_A, status: doStatus }, { id: 'd-3', company_id: CO_A, status: 'DISPATCHED' }],
    delivery_order_crew: [{ do_id: DO1, company_id: CO_A, driver_1_id: 'drv-1', lorry_id: 'l-1' }],
    lorries: [{ id: 'l-2', plate: 'NEW 2222' }],
    drivers: [{ id: 'drv-2', name: 'Second Driver' }],
  });
  const post = (app: Hono, b: Row) =>
    app.request('/trips/move-stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }, {} as never);

  test("the moved order takes the new lorry's crew, so the new driver's phone and the packing list follow it", async () => {
    const t = tables();
    const res = await post(harness(t, [CO_A]).app, { doId: DO1, targetTripId: T2, position: 2 });
    expect(res.status).toBe(200);
    expect(t.trip_stops.map((r) => [r.id, r.trip_id, r.stop_no])).toEqual([['s-1', T2, 2], ['s-2', T1, 1], ['s-3', T2, 1]]);
    expect(t.delivery_order_crew.find((r) => r.do_id === DO1)).toMatchObject({ driver_1_id: 'drv-2', lorry_id: 'l-2', lorry_plate: 'NEW 2222' });
  });

  test('a delivered or on-the-road order, or a closed run, refuses and moves nothing', async () => {
    for (const [doStatus, tgt] of [['DELIVERED', 'PLANNED'], ['IN_TRANSIT', 'PLANNED'], ['DISPATCHED', 'COMPLETED'], ['DISPATCHED', 'CANCELLED']]) {
      const t = tables(doStatus, tgt);
      const res = await post(harness(t, [CO_A]).app, { doId: DO1, targetTripId: T2, position: 1 });
      expect(res.status).toBe(409);
      expect(t.trip_stops.find((r) => r.id === 's-1')).toMatchObject({ trip_id: T1, stop_no: 1 });
    }
  });

  test("A cannot move its order onto B's run", async () => {
    const t = tables();
    const res = await post(harness(t, [CO_A]).app, { doId: DO1, targetTripId: TB, position: 1 });
    expect(res.status).toBe(404);
    expect(t.trip_stops.find((r) => r.id === 's-1')!.trip_id).toBe(T1);
  });

  test('a driver (own-run scope) cannot move a stop', async () => {
    const t = tables();
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, { from: (tbl: string) => new FakeQuery(((t as Record<string, Row[]>)[tbl] ||= []), tbl, []) } as never);
      c.set('allowedCompanyIds' as never, [CO_A] as never);
      c.set('companyId' as never, CO_A as never);
      c.set('houzsUser' as never, { id: 7, name: 'Faslie', position_name: 'Driver', permissions_set: new Set(['scm.delivery.view']) } as never);
      await next();
    });
    app.post('/trips/move-stop', moveTripStopHandler as never);
    expect((await post(app, { doId: DO1, targetTripId: T2, position: 1 })).status).toBe(403);
    expect(t.trip_stops.find((r) => r.id === 's-1')!.trip_id).toBe(T1);
  });
});

describe('route decisions — MOVED (Re-plan at-risk stop)', () => {
  const L2 = '44444444-4444-4444-8444-444444444444';
  const body = { beforeOrder: ['SO-1', 'SO-2', 'SO-3'], afterOrder: ['SO-1', 'SO-3'], kmBefore: 80, kmAfter: 61.2, lateBefore: 2, lateAfter: 0, movedSoDocNo: 'SO-2', toLorryId: L2 };
  const post = (app: Hono, b: Row) =>
    app.request('/trips/t-a/route-decision', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }, {} as never);
  const tables = () => ({ trips: trips().map((t) => ({ ...t, lorry_id: 'l-a' })), route_decisions: [] as Row[], lorries: [{ id: 'l-a', plate: 'DEMO 1111' }, { id: L2, plate: 'DEMO 2222' }] });

  test('a move is kept as MOVED with the lorry it went to, and listed with both plates', async () => {
    const t = tables();
    const h = harness(t, [CO_A]);
    expect((await post(h.app, body)).status).toBe(200);
    expect(t.route_decisions[0]).toMatchObject({ decision: 'MOVED', to_lorry_id: L2, after_order: ['SO-1', 'SO-3'], late_before: 2 });
    const list = await (await h.app.request('/trips/route-decisions?date=2026-08-13', {}, {} as never)).json() as Row;
    expect(list.decisions.map((d: Row) => [d.decision, d.plate, d.to_plate])).toEqual([['MOVED', 'DEMO 1111', 'DEMO 2222']]);
  });

  test('the after order must be the before order minus the moved order', async () => {
    const h = harness(tables(), [CO_A]);
    expect((await post(h.app, { ...body, afterOrder: ['SO-3', 'SO-1'] })).status).toBe(400);
    expect((await post(h.app, { ...body, movedSoDocNo: 'SO-9' })).status).toBe(400);
    expect((await post(h.app, { ...body, toLorryId: 'not-a-uuid' })).status).toBe(400);
  });
});
