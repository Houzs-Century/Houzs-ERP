// The crew's run of a NON-delivery-order job (2026-10-08): On the way -> Arrived
// -> POD for Setup / Dismantle, Service Case legs and manual DP jobs, through
// scm/routes/delivery-job-progress.ts. Pins who may act, that a POD needs a
// photo, where the photos are filed, and the ONE step each job advances (owner:
// the step a person would otherwise click right after the job, only when the
// document is still sitting on it).
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const assrSvc = vi.hoisted(() => ({
  saveAttachment: vi.fn(async () => 1),
  logActivity: vi.fn(async () => undefined),
  patchAssrCase: vi.fn(async () => true),
  transitionStage: vi.fn(async () => true),
}));
const projectsSvc = vi.hoisted(() => ({ setChecklistStatus: vi.fn(async () => true) }));
vi.mock('../src/services/assr', () => assrSvc);
// Keep the REAL getUserPhasesOnProject (the project row-scope gate now uses it,
// reading the project off env.DB = fakeDb); only setChecklistStatus is stubbed.
vi.mock('../src/services/projects', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/projects')>()),
  setChecklistStatus: projectsSvc.setChecklistStatus,
}));
vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

import { deliveryJobProgress } from '../src/scm/routes/delivery-job-progress';

type Row = Record<string, any>;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'upsert' = 'select';
  private patch: Row = {};
  private ignoreDup = false;
  constructor(private rows: Row[]) {}
  select() { return this; }
  update(v: Row) { this.op = 'update'; this.patch = v; return this; }
  upsert(v: Row, o?: { ignoreDuplicates?: boolean }) { this.op = 'upsert'; this.patch = v; this.ignoreDup = !!o?.ignoreDuplicates; return this; }
  is(col: string, val: unknown) { this.preds.push((r) => (val === null ? r[col] == null : r[col] === val)); return this; }
  or() { return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => r[col] === val); return this; }
  in(col: string, vals: unknown[]) { this.preds.push((r) => vals.includes(r[col])); return this; }
  gte() { return this; } limit() { return this; } order() { return this; }
  private run(): Row[] {
    if (this.op === 'upsert') {
      const hit = this.rows.find((r) => r.source_type === this.patch.source_type && r.source_id === this.patch.source_id && r.leg === this.patch.leg);
      if (hit) { if (!this.ignoreDup) Object.assign(hit, this.patch); return [hit]; }
      const row = { ...this.patch }; this.rows.push(row); return [row];
    }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  single() { const h = this.run(); return Promise.resolve({ data: h[0] ?? null, error: h.length ? null : { message: 'no rows' } }); }
  then(res: (v: any) => any, rej?: (e: any) => any) { return Promise.resolve({ data: this.run(), error: null }).then(res, rej); }
}

/* env.DB (the public-schema shim): answers the three reads the route makes and
   records every statement it runs. */
function fakeDb(state: { project?: Row; assr?: Row; checklist?: Row[]; drivers: Row[] }, ran: string[]) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() {
          ran.push(`FIRST ${sql.replace(/\s+/g, " ").trim()}`);
          if (/FROM projects/.test(sql)) return state.project ?? null;
          if (/FROM assr_cases/.test(sql)) return state.assr ?? null;
          return null;
        },
        async all() {
          // Already-filed keys, so the idempotency of a re-run is observable.
          if (/FROM project_phase_photos/.test(sql)) return { results: ran.filter((r) => r.startsWith('INSERT INTO project_phase_photos')).map((r) => ({ r2_key: JSON.parse(r.split(' :: ')[1]!)[2] })) };
          if (/FROM assr_attachments/.test(sql)) return { results: (assrSvc.saveAttachment.mock.calls as unknown as unknown[][]).filter((cl) => cl[1] === args[0]).map((cl) => ({ r2_key: cl[2] })) };
          if (/FROM project_checklist/.test(sql)) return { results: (state.checklist ?? []).filter((r) => r.status !== 'done') };
          if (/FROM scm\.drivers/.test(sql)) return { results: state.drivers.filter((r) => r.user_id === args[0]) };
          if (/FROM users/.test(sql)) return { results: args.filter((id) => id === 7).map((id) => ({ id, name: 'Faslie' })) };
          return { results: [] };
        },
        async run() { ran.push(`${sql.replace(/\s+/g, ' ').trim()} :: ${JSON.stringify(args)}`); return { meta: {} }; },
      };
      return stmt;
    },
  };
}

const SESSION_KEYS = ['slips/2026/10/a.jpg', 'slips/2026/10/b.jpg', 'slips/2026/10/c.jpg'];
function app(opts: { caps?: string[]; tripDriver?: string; project?: Row; assr?: Row; checklist?: Row[]; staff?: string; caller?: Row; drivers?: Row[] } = {}) {
  const tables: Record<string, Row[]> = {
    drivers: opts.drivers ?? [{ id: 'drv-7', user_id: 7 }],
    helpers: [],
    trips: [{ id: 'trip-1', driver_id: opts.tripDriver ?? 'drv-7', helper_1_id: null, helper_2_id: null, status: 'PLANNED' }],
    trip_stops: [{ trip_id: 'trip-1', assr_case_id: 31, stop_type: 'PICKUP' }],
    dp_orders: [
      { id: 'dp-1', company_id: 1, job_type: 'SUPPLIER_PICKUP', trip_id: 'trip-1', status: 'SCHEDULED', party_name: 'Supplier A' },
      { id: 'dp-2', company_id: 1, job_type: 'LORRY_SERVICE', trip_id: 'trip-1', status: 'SCHEDULED', work_order_id: 'wo-1' },
      // Jobs made from another document: the POD goes back to it as well.
      { id: 'dp-3', company_id: 1, job_type: 'DELIVERY', trip_id: 'trip-1', status: 'SCHEDULED', dp_no: 'DP-3', do_id: 'do-1' },
      { id: 'dp-4', company_id: 1, job_type: 'SERVICE', trip_id: 'trip-1', status: 'SCHEDULED', dp_no: 'DP-4', assr_case_id: 31 },
      { id: 'dp-5', company_id: 1, job_type: 'SETUP', trip_id: 'trip-1', status: 'SCHEDULED', dp_no: 'DP-5', project_id: 9 },
      { id: 'dp-6', company_id: 1, job_type: 'DELIVERY', trip_id: 'trip-1', status: 'SCHEDULED', dp_no: 'DP-6', do_id: 'do-other-co' },
    ],
    delivery_orders: [
      { id: 'do-1', company_id: 1, status: 'DISPATCHED', pod_r2_key: null, pod_photo_keys: [] },
      { id: 'do-other-co', company_id: 2, status: 'DELIVERED', pod_r2_key: null, pod_photo_keys: [] },
    ],
    lorry_work_orders: [{ id: 'wo-1', photo_refs: ['old.jpg'] }],
    job_progress: [],
    // The driver's (user 7) own uploads; staff_id is the shared system staff for
    // everyone, so the uploader is the user id /slips init records. One key is
    // another person's for another stop; one is the helper's for dp-1's stop.
    pending_slip_uploads: [
      ...SESSION_KEYS.map((k, i) => ({ id: `s${i}`, r2_key: k, staff_id: 'sys', order_draft_id: 'field:u7:', status: 'uploaded', promoted_to_order_id: null, company_id: 1 })),
      { id: 'sx', r2_key: 'slips/2026/10/other.jpg', staff_id: 'sys', order_draft_id: 'field:u99:job:dp:dp-9:TRANSFER', status: 'uploaded', promoted_to_order_id: null, company_id: 1 },
      { id: 'sh', r2_key: 'slips/2026/10/helper.jpg', staff_id: 'sys', order_draft_id: 'field:u8:job:dp:dp-1:SUPPLIER_PICKUP', status: 'uploaded', promoted_to_order_id: null, company_id: 1 },
    ],
  };
  const ran: string[] = [];
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => new FakeQuery((tables[t] ||= [])) } as never);
    c.set('allowedCompanyIds' as never, [1] as never);
    c.set('user' as never, { id: opts.staff ?? 'stf-7' } as never);
    c.set('houzsUser' as never, (opts.caller ?? {
      id: 7, name: 'Faslie', position_name: 'Driver', department_name: 'Operation',
      permissions_set: new Set<string>(), position_capabilities: opts.caps ?? ['scm.do.dispatch'],
    }) as never);
    (c.env as Row) = { ...(c.env as Row | undefined), DB: fakeDb({ project: opts.project, assr: opts.assr, checklist: opts.checklist, drivers: tables.drivers! }, ran) };
    await next();
  });
  a.route('/', deliveryJobProgress);
  return { a, tables, ran };
}
const post = (a: Hono, path: string, body?: unknown) =>
  a.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const json = async (r: Response) => (await r.json().catch(() => ({}))) as Row;
const PHOTO = { photoKeys: ['slips/2026/10/a.jpg'] };

beforeEach(() => { for (const f of [...Object.values(assrSvc), ...Object.values(projectsSvc)]) f.mockClear(); });

describe('who may run a job', () => {
  test('the crew on the trip stamps On the way, and the trip starts', async () => {
    const { a, tables } = app();
    const res = await post(a, '/dp/dp-1/SUPPLIER_PICKUP/depart');
    expect(res.status).toBe(200);
    expect(tables.job_progress[0]!.departed_at).toBeTruthy();
    expect(tables.trips[0]!.status).toBe('IN_PROGRESS');
  });

  test("another crew's job is refused", async () => {
    const { a, tables } = app({ tripDriver: 'drv-OTHER' });
    const res = await post(a, '/dp/dp-1/SUPPLIER_PICKUP/arrive');
    expect(res.status).toBe(403);
    expect((await json(res)).error).toBe('not_your_job');
    expect(tables.job_progress).toHaveLength(0);
  });

  test('a leg that does not match the job type is not found', async () => {
    const { a } = app();
    expect((await post(a, '/dp/dp-1/TRANSFER/depart')).status).toBe(404);
  });

  test('a project leg is admitted for that leg crew only', async () => {
    const project = { id: 9, setup_driver_user_id: 7, dismantle_driver_user_id: 99 };
    const { a } = app({ project });
    expect((await post(a, '/project/9/SETUP/depart')).status).toBe(200);
    expect((await post(a, '/project/9/DISMANTLE/depart')).status).toBe(403);
  });

  test('a project leg crewed under the short Fleet name is still that driver job', async () => {
    const project = { id: 9, dismantle_crew: JSON.stringify({ drivers: [{ name: 'Zed' }] }) };
    const caller = { id: 7, name: 'ZEDEKIAH BIN EXAMPLE', position_name: 'Driver', department_name: 'Operation', permissions_set: new Set<string>(), position_capabilities: ['scm.do.dispatch'] };
    const drivers = [{ id: 'drv-7', user_id: 7, name: 'Zed', full_name: 'Zedekiah Bin Example' }];
    const { a } = app({ project, caller, drivers });
    expect((await post(a, '/project/9/DISMANTLE/arrive')).status).toBe(200);
    const { a: other } = app({ project, caller, drivers: [{ id: 'drv-7', user_id: 7, name: 'Yan', full_name: 'Zedekiah Bin Example' }] });
    expect((await post(other, '/project/9/DISMANTLE/arrive')).status).toBe(403);
  });

  // owner 2026-11-28, one phone per lorry: a 3PL lorry account PODs a project
  // setup/dismantle on its OWN plate, though the Driver person is someone else —
  // the POD counterpart of #6155's board visibility.
  const lorryAccount = (plate: string) => ({
    id: 16, name: plate, position_name: 'Outsource Transporter', department_name: 'Operation',
    permissions_set: new Set<string>(), position_capabilities: ['scm.do.dispatch'],
  });
  const lorryDrivers = [{ id: 'drv-lorry', user_id: 16, vehicle: null, name: 'W 1591 T' }]; // name IS the plate

  test('a lorry account runs a project DISMANTLE on its OWN plate, though the driver person is someone else', async () => {
    // Driver person on both legs is NOT this account; the dismantle lorry is its plate.
    const project = { id: 9, setup_driver_user_id: 1, dismantle_driver_user_id: 2, dismantle_lorry_plate: 'W1591T' };
    const { a } = app({ project, caller: lorryAccount('W 1591 T'), drivers: lorryDrivers });
    expect((await post(a, '/project/9/DISMANTLE/depart')).status).toBe(200);
    // The SETUP leg carries no plate (and the account is not its crew) → still refused.
    expect((await post(a, '/project/9/SETUP/depart')).status).toBe(403);
  });

  test('a lorry account also matches a plate carried in the leg crew JSON (what the board shows)', async () => {
    const project = { id: 9, setup_driver_user_id: 1, setup_crew: JSON.stringify([{ name: 'Someone', plate: 'W 1591 T' }]) };
    const { a } = app({ project, caller: lorryAccount('W 1591 T'), drivers: lorryDrivers });
    expect((await post(a, '/project/9/SETUP/depart')).status).toBe(200);
  });

  test("a lorry account cannot run a project leg on ANOTHER lorry's plate", async () => {
    const project = { id: 9, dismantle_driver_user_id: 2, dismantle_lorry_plate: 'MCF3084' };
    const { a } = app({ project, caller: lorryAccount('W 1591 T'), drivers: lorryDrivers });
    expect((await post(a, '/project/9/DISMANTLE/depart')).status).toBe(403);
  });

  test('an UNLINKED lorry account (no driver row → no plate) cannot run the project leg — fail-closed', async () => {
    const project = { id: 9, dismantle_lorry_plate: 'W1591T' };
    const { a } = app({ project, caller: lorryAccount('W 1591 T'), drivers: [] });
    expect((await post(a, '/project/9/DISMANTLE/depart')).status).toBe(403);
  });
});

describe('the POD', () => {
  test('needs at least one photo, and only keys from the upload pipeline', async () => {
    const { a } = app();
    expect((await json(await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { photoKeys: [] }))).error).toBe('photo_required');
    expect((await json(await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { photoKeys: ['assr/9/x.jpg'] }))).error).toBe('photo_required');
  });

  test('a DP job completes: progress stamped, DP order COMPLETED, a second complete refused', async () => {
    const { a, tables } = app();
    const res = await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { ...PHOTO, notes: 'two boxes' });
    expect(res.status).toBe(200);
    const p = tables.job_progress[0]!;
    expect([p.departed_at, p.arrived_at, p.completed_at].every(Boolean)).toBe(true);
    expect(p.pod_photo_keys).toEqual(PHOTO.photoKeys);
    expect(tables.dp_orders[0]!.status).toBe('COMPLETED');
    expect((await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', PHOTO)).status).toBe(409);
  });

  test('a lorry service adds the photos to its work order', async () => {
    const { a, tables } = app();
    await post(a, '/dp/dp-2/LORRY_SERVICE/complete', PHOTO);
    expect(tables.lorry_work_orders[0]!.photo_refs).toEqual(['old.jpg', 'slips/2026/10/a.jpg']);
  });

  test('a project setup files the photos as setup phase photos and ticks the open Setup Image row', async () => {
    const project = { id: 9, setup_driver_user_id: 7 };
    const { a, ran } = app({ project, checklist: [{ id: 51, status: 'pending' }] });
    expect((await post(a, '/project/9/SETUP/complete', PHOTO)).status).toBe(200);
    expect(ran.some((s) => s.startsWith('INSERT INTO project_phase_photos') && s.includes('"setup"'))).toBe(true);
    expect(projectsSvc.setChecklistStatus).toHaveBeenCalledWith(expect.anything(), 51, 'done', 7);
  });
});

describe('a service case advances only from the step the leg belongs to', () => {
  const assr = (stage: string, sub_status: string | null) => ({ id: 31, stage, sub_status });

  test('pickup done: Pending Customer Pickup -> Pending Supplier Pickup, with the photo and a timeline note', async () => {
    const { a } = app({ assr: assr('pending_supplier_pickup', 'pending_customer_pickup') });
    expect((await post(a, '/assr/31/customer_pickup/complete', PHOTO)).status).toBe(200);
    expect(assrSvc.saveAttachment).toHaveBeenCalledWith(expect.anything(), 31, PHOTO.photoKeys[0], null, 'image/jpeg', 'completion', 7);
    expect(assrSvc.logActivity).toHaveBeenCalled();
    expect(assrSvc.patchAssrCase).toHaveBeenCalledWith(expect.anything(), 31, { sub_status: 'pending_supplier_pickup' }, 7);
  });

  test('a case already moved on is left where it is', async () => {
    const { a } = app({ assr: assr('pending_item_ready', null) });
    expect((await post(a, '/assr/31/customer_pickup/complete', PHOTO)).status).toBe(200);
    expect(assrSvc.patchAssrCase).not.toHaveBeenCalled();
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
  });

  test('delivery back done on the Delivery stage closes the case and sends NO survey email', async () => {
    const { a, tables } = app({ assr: assr('pending_delivery_service', null) });
    tables.trip_stops![0]!.stop_type = 'DELIVERY';
    expect((await post(a, '/assr/31/delivery/complete', PHOTO)).status).toBe(200);
    expect(assrSvc.transitionStage).toHaveBeenCalledWith(expect.anything(), 31, 'completed', 7, 'Delivered by the crew (POD)', undefined, undefined);
  });
});

describe('after completion: more photos, viewing them, the Stock Transfer record', () => {
  test('add-photos needs a completed job, appends, files them, and moves nothing', async () => {
    const assr = { id: 31, stage: 'pending_supplier_pickup', sub_status: 'pending_customer_pickup' };
    const { a, tables } = app({ assr });
    expect((await json(await post(a, '/assr/31/customer_pickup/add-photos', PHOTO))).error).toBe('not_completed');
    await post(a, '/assr/31/customer_pickup/complete', PHOTO);
    assrSvc.patchAssrCase.mockClear(); assrSvc.saveAttachment.mockClear();
    const res = await post(a, '/assr/31/customer_pickup/add-photos', { photoKeys: ['slips/2026/10/b.jpg', 'slips/2026/10/c.jpg'] });
    expect(res.status).toBe(200);
    expect(tables.job_progress[0]!.pod_photo_keys).toEqual(['slips/2026/10/a.jpg', 'slips/2026/10/b.jpg', 'slips/2026/10/c.jpg']);
    expect(assrSvc.saveAttachment).toHaveBeenCalledTimes(2);
    expect(assrSvc.patchAssrCase).not.toHaveBeenCalled();
  });

  test('photo/:n streams the n-th POD photo of a job the caller may see', async () => {
    const { a } = app();
    await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { photoKeys: ['slips/2026/10/a.jpg', 'slips/2026/10/b.jpg'] });
    const env = { DB: fakeDb({}, []), POD_BUCKET: { get: async (k: string) => ({ body: `IMG:${k}`, httpMetadata: { contentType: 'image/jpeg' } }) } };
    const res = await a.request('/dp/dp-1/SUPPLIER_PICKUP/photo/1', {}, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('IMG:slips/2026/10/b.jpg');
    expect((await a.request('/dp/dp-1/SUPPLIER_PICKUP/photo/5', {}, env)).status).toBe(404);
  });
});

describe('review fixes (2026-10-08)', () => {
  test('claiming the POD photos marks their upload sessions promoted, so the slip reaper keeps them', async () => {
    const { a, tables } = app();
    expect((await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', PHOTO)).status).toBe(200);
    expect(tables.pending_slip_uploads!.find((r) => r.r2_key === PHOTO.photoKeys[0])!.status).toBe('promoted');
  });

  test("another user's upload (or any other key) is refused and nothing completes", async () => {
    const { a, tables } = app();
    const res = await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { photoKeys: ['slips/2026/10/other.jpg'] });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe('photo_not_accepted');
    expect(tables.job_progress.filter((r) => r.completed_at)).toHaveLength(0);
    expect(tables.dp_orders[0]!.status).toBe('SCHEDULED');
  });

  test("the helper's photo for the same stop goes with the driver's Complete (the crew share the stop)", async () => {
    const { a, tables } = app();
    const res = await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { photoKeys: ['slips/2026/10/a.jpg', 'slips/2026/10/helper.jpg'] });
    expect(res.status).toBe(200);
    expect(tables.job_progress[0]!.pod_photo_keys).toEqual(['slips/2026/10/a.jpg', 'slips/2026/10/helper.jpg']);
  });

  test('two Completes at the same moment: one wins, the other is told who completed it', async () => {
    const { a, tables } = app();
    const [r1, r2] = await Promise.all([
      post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', PHOTO),
      post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', { photoKeys: ['slips/2026/10/helper.jpg'] }),
    ]);
    const lost = r1.status === 409 ? r1 : r2;
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const b = await json(lost);
    expect(b.error).toBe('already_completed');
    expect(b.reason).toMatch(/already completed by Faslie at \d{4}\/\d\d\/\d\d \d\d:\d\d/);
    expect(tables.job_progress.filter((r) => r.completed_at)).toHaveLength(1);
  });

  test('a second complete runs no side effect twice (one close for one complete)', async () => {
    const { a, tables } = app({ assr: { id: 31, stage: 'pending_delivery_service', sub_status: null } });
    tables.trip_stops![0]!.stop_type = 'DELIVERY';
    expect((await post(a, '/assr/31/delivery/complete', PHOTO)).status).toBe(200);
    expect((await post(a, '/assr/31/delivery/complete', PHOTO)).status).toBe(409);
    expect(assrSvc.transitionStage).toHaveBeenCalledTimes(1);
  });

  test("a Service Case leg is closed only by the crew of THAT leg's stop", async () => {
    // The driver's trip carries the PICKUP stop; the delivery-back leg is not theirs.
    const { a } = app({ assr: { id: 31, stage: 'pending_delivery_service', sub_status: null } });
    const res = await post(a, '/assr/31/delivery/complete', PHOTO);
    expect(res.status).toBe(403);
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
  });

  test('a cancelled DP job cannot be completed', async () => {
    const { a, tables } = app();
    tables.dp_orders[0]!.status = 'CANCELLED';
    expect((await json(await post(a, '/dp/dp-1/SUPPLIER_PICKUP/complete', PHOTO))).error).toBe('job_cancelled');
  });

  test('a failed follow-up un-completes the job so a retry works', async () => {
    const assr = { id: 31, stage: 'pending_supplier_pickup', sub_status: 'pending_customer_pickup' };
    const { a, tables } = app({ assr });
    assrSvc.saveAttachment.mockRejectedValueOnce(new Error('storage down'));
    const first = await post(a, '/assr/31/customer_pickup/complete', PHOTO);
    expect(first.status).toBe(500);
    expect(tables.job_progress[0]!.completed_at).toBeNull();
    expect((await post(a, '/assr/31/customer_pickup/complete', PHOTO)).status).toBe(200);
  });

  test('project and Service Case reads carry the caller company predicate', async () => {
    const { a, ran } = app({ project: { id: 9, setup_driver_user_id: 7 }, assr: { id: 31, stage: 'x', sub_status: null } });
    await a.request('/project/9/SETUP');
    await a.request('/assr/31/customer_pickup');
    expect(ran.filter((q) => q.startsWith('FIRST') && /FROM projects/.test(q))[0]).toContain('p.company_id IN (1)');
    expect(ran.filter((q) => q.startsWith('FIRST') && /FROM assr_cases/.test(q))[0]).toContain('company_id IN (1)');
  });
});

describe('a Delivery Planning job files its POD on the document it was made from (2026-11-17)', () => {
  test('linked to a Delivery Order: the photos join that DO POD; a re-run adds nothing twice', async () => {
    const { a, tables } = app();
    expect((await post(a, '/dp/dp-3/DELIVERY/complete', PHOTO)).status).toBe(200);
    const d = tables.delivery_orders!.find((r) => r.id === 'do-1')!;
    expect(d.pod_photo_keys).toEqual(['slips/2026/10/a.jpg']);
    // Not delivered yet: the "has a POD" flag the board reads is left to the DO own delivery.
    expect(d.pod_r2_key).toBeNull();
    expect((await post(a, '/dp/dp-3/DELIVERY/add-photos', { photoKeys: ['slips/2026/10/a.jpg', 'slips/2026/10/b.jpg'] })).status).toBe(200);
    expect((await post(a, '/dp/dp-3/DELIVERY/add-photos', { photoKeys: ['slips/2026/10/b.jpg'] })).status).toBe(200);
    expect(d.pod_photo_keys).toEqual(['slips/2026/10/a.jpg', 'slips/2026/10/b.jpg']);
  });

  test('a delivered DO also gets its first photo as pod_r2_key', async () => {
    const { a, tables } = app();
    const d = tables.delivery_orders!.find((r) => r.id === 'do-1')!;
    d.status = 'DELIVERED'; d.pod_r2_key = 'slips/old.jpg';
    expect((await post(a, '/dp/dp-3/DELIVERY/complete', PHOTO)).status).toBe(200);
    expect(d.pod_photo_keys).toEqual(['slips/old.jpg', 'slips/2026/10/a.jpg']);
    expect(d.pod_r2_key).toBe('slips/old.jpg');
  });

  test("a DO in another company is not written, and the job still completes", async () => {
    const { a, tables } = app();
    expect((await post(a, '/dp/dp-6/DELIVERY/complete', PHOTO)).status).toBe(200);
    expect(tables.delivery_orders!.find((r) => r.id === 'do-other-co')!.pod_photo_keys).toEqual([]);
    expect(tables.dp_orders.find((r) => r.id === 'dp-6')!.status).toBe('COMPLETED');
  });

  test('linked to a Service Case: completion attachments + a timeline entry, once per photo', async () => {
    const { a, ran } = app({ assr: { id: 31, stage: 'pending_delivery_service', sub_status: null } });
    expect((await post(a, '/dp/dp-4/SERVICE/complete', PHOTO)).status).toBe(200);
    expect(assrSvc.saveAttachment).toHaveBeenCalledWith(expect.anything(), 31, 'slips/2026/10/a.jpg', null, 'image/jpeg', 'completion', 7);
    expect(assrSvc.logActivity).toHaveBeenCalledWith(expect.anything(), 31, 'attachment_added', null, 'Service job DP-4 POD',
      'Service job DP-4 completed by the crew (1 POD photo)', 7, expect.anything());
    // The case lookup carries the caller's companies; the job does not move the case.
    expect(ran.find((q) => q.startsWith('FIRST SELECT id FROM assr_cases'))).toContain('company_id IN (1)');
    expect(assrSvc.transitionStage).not.toHaveBeenCalled();
    await post(a, '/dp/dp-4/SERVICE/add-photos', { photoKeys: ['slips/2026/10/a.jpg', 'slips/2026/10/b.jpg'] });
    expect(assrSvc.saveAttachment).toHaveBeenCalledTimes(2);
    expect(assrSvc.logActivity).toHaveBeenCalledTimes(2);
    await post(a, '/dp/dp-4/SERVICE/add-photos', { photoKeys: ['slips/2026/10/b.jpg'] });
    expect(assrSvc.saveAttachment).toHaveBeenCalledTimes(2);
    expect(assrSvc.logActivity).toHaveBeenCalledTimes(2);
  });

  test('a Service Case outside the caller companies gets nothing', async () => {
    const { a } = app();
    expect((await post(a, '/dp/dp-4/SERVICE/complete', PHOTO)).status).toBe(200);
    expect(assrSvc.saveAttachment).not.toHaveBeenCalled();
  });

  test('linked to a project: the setup job photos file as setup phase photos, once', async () => {
    const { a, ran } = app({ project: { id: 9 } });
    expect((await post(a, '/dp/dp-5/SETUP/complete', PHOTO)).status).toBe(200);
    await post(a, '/dp/dp-5/SETUP/add-photos', PHOTO);
    const inserts = ran.filter((s) => s.startsWith('INSERT INTO project_phase_photos'));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toContain('[9,"setup","slips/2026/10/a.jpg"');
    expect(projectsSvc.setChecklistStatus).not.toHaveBeenCalled();
  });
});
