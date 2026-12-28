/* HR corrects or adds overtime (owner 2026-12-25): both rights are needed, a
   finalised month is closed, and what is saved is confirmed. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

type Row = Record<string, any>;
const s = vi.hoisted(() => ({ emp: {} as Row, own: null as number | null, claims: [] as Row[], inserted: [] as Row[], updated: [] as Row[], deletes: 0, locked: [] as string[], stale: false, refreshed: [] as string[], notices: [] as Row[] }));

vi.mock('../src/db/client', async () => {
  const schema = await import('../src/db/schema');
  return {
    getDb: () => ({
      select: (cols?: Row) => {
        let t: unknown;
        // Employees are asked for by id with their details, and by account for the caller's own.
        const rows = () => t === schema.hr_employees ? (cols && Object.keys(cols).length === 1 ? (s.own == null ? [] : [{ id: s.own }]) : [s.emp]) : s.claims;
        const o: any = { from: (x: unknown) => { t = x; return o; }, where: () => o, limit: () => Promise.resolve(rows()), then: (ok: any, no: any) => Promise.resolve(rows()).then(ok, no) };
        return o;
      },
      insert: () => ({ values: (v: Row) => { s.inserted.push(v); return { returning: () => Promise.resolve([{ id: 99 }]) }; } }),
      update: () => ({ set: (v: Row) => { s.updated.push(v); return { where: () => ({ returning: () => Promise.resolve(s.stale ? [] : [{ ...s.claims[0], ...v }]) }) }; } }),
      delete: () => ({ where: () => { s.deletes += 1; return Promise.resolve(); } }),
    }),
  };
});
vi.mock('../src/services/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('../src/services/hrRequestNotify', () => ({ HR_REVIEW_PERMISSION: { ot: 'hr.ot.confirm' }, notifyHrRequestDecided: async (_e: unknown, q: Row) => { s.notices.push(q); } }));
vi.mock('../src/routes/lib/hr-attendance-store', () => ({ payRulesResolver: async () => () => ({ variablePayCutoffDay: 22 }) }));
vi.mock('../src/routes/lib/hr-payroll-store', () => ({
  lockedPeriods: async () => new Set(s.locked),
  periodBounds: (p: string) => ({ first: `${p}-01`, last: `${p}-28` }),
  refreshDraftSlip: async (_d: unknown, _c: number, _e: number, p: string) => { s.refreshed.push(p); },
}));

import { hrOvertime } from '../src/routes/hr-overtime';

const HR = { id: 30, permissions: ['hr.employees.manage', 'hr.ot.confirm'] };
const call = (method: string, path: string, body: Row, user: Row = HR) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', user); c.set('companyId', 1); await next(); });
  app.route('/', hrOvertime);
  return app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, {});
};
const add = (over: Row = {}, user?: Row) => call('POST', '/overtime', { employeeId: 5, workDate: '2026-11-26', startHHMM: '19:30', endHHMM: '04:00', reason: 'Per OT form', ...over }, user);
const change = (over: Row = {}, user?: Row) => call('PUT', '/overtime/7', { startHHMM: '19:00', endHHMM: '22:00', reason: 'Per OT form', ...over }, user);
const claim = (over: Row = {}): Row => ({ id: 7, company_id: 1, employee_id: 5, work_date: '2026-12-04', start_min: 1080, end_min: 1349, note: 'Auto from punch', status: 'PENDING', source: 'AUTO', created_by: null, ...over });
const errorOf = async (r: Response) => [r.status, ((await r.json()) as { error: string }).error];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T04:00:00Z') });
  Object.assign(s, { emp: { id: 5, emp_no: 'ZZ5', user_id: 55, position: 'Storekeeper', status: 'ACTIVE', join_date: '2025-01-01', resigned_on: null }, own: null, claims: [], inserted: [], updated: [], deletes: 0, locked: [], stale: false, refreshed: [], notices: [] });
});

describe('who may', () => {
  test.each([['hr.ot.confirm'], ['hr.employees.manage']])('%s alone is not enough', async (p) => {
    s.claims = [claim()];
    const user = { id: 30, permissions: [p] };
    expect((await add({}, user)).status).toBe(403);
    expect((await change({}, user)).status).toBe(403);
    expect((await call('POST', '/overtime/7/unconfirm', { reason: 'x' }, user)).status).toBe(403);
    expect([...s.inserted, ...s.updated]).toEqual([]);
  });
  test('nobody sets their own, unless they hold *', async () => {
    s.own = 5;
    expect(await errorOf(await add())).toEqual([403, 'own_request']);
    expect((await add({}, { id: 1, permissions: ['*'] })).status).toBe(201);
  });
});

describe('adding', () => {
  test('is confirmed at once, replaces the unconfirmed punch figure and redoes the draft slip', async () => {
    s.claims = [claim({ work_date: '2026-11-26', start_min: 1080, end_min: 1200 })];
    expect((await add()).status).toBe(201);
    expect(s.inserted[0]).toMatchObject({ employee_id: 5, work_date: '2026-11-26', start_min: 1170, end_min: 1680, status: 'CONFIRMED', source: 'REPORTED', reviewed_by: 30 });
    expect(s.deletes).toBe(1);
    expect(s.refreshed).toEqual(['2026-12']); // 26 November is paid in December (cut-off 22)
  });
  test('never pays the same time twice', async () => {
    s.claims = [claim({ work_date: '2026-11-26', start_min: 1200, end_min: 1260, status: 'CONFIRMED' })];
    expect(await errorOf(await add())).toEqual([409, 'overlap']);
    expect(s.inserted).toEqual([]);
  });
  test('refuses a finalised month, a driver, a day they were not employed and a future day', async () => {
    s.locked = ['2026-12'];
    expect(await errorOf(await add())).toEqual([409, 'locked']);
    s.locked = ['2026-11'];
    expect((await add()).status).toBe(201);
    s.emp.position = 'Lorry Driver';
    expect(await errorOf(await add())).toEqual([409, 'driver']);
    Object.assign(s.emp, { position: 'Helper', status: 'RESIGNED', resigned_on: '2026-11-25' });
    expect(await errorOf(await add())).toEqual([409, 'not_employed']);
    expect((await add({ workDate: '2026-12-26' })).status).toBe(400);
  });
});

describe('changing', () => {
  test('saves the new window as confirmed and keeps the old one in the note', async () => {
    s.claims = [claim()];
    expect((await change()).status).toBe(200);
    expect(s.updated[0]).toMatchObject({ start_min: 1140, end_min: 1320, status: 'CONFIRMED', reject_reason: null, note: 'Auto from punch | HR: was 18:00-22:29. Per OT form' });
    expect(s.notices[0].requesterId).toBeNull(); // the punch made it, nobody is waiting
  });
  test('tells the worker who filed it, and not another HR user who added it', async () => {
    s.claims = [claim({ source: 'REPORTED', created_by: 55 })];
    await change();
    s.claims = [claim({ source: 'REPORTED', created_by: 31 })];
    await change();
    expect(s.notices.map((n) => n.requesterId)).toEqual([55, null]);
  });
  test('refuses when someone changed it first, and when the month is finalised', async () => {
    s.claims = [claim()];
    s.stale = true;
    expect(await errorOf(await change())).toEqual([409, 'changed']);
    s.locked = ['2026-12'];
    expect(await errorOf(await change())).toEqual([409, 'locked']);
  });
});

describe('taking back a confirmed one', () => {
  test('only a confirmed one, with a reason', async () => {
    s.claims = [claim()];
    expect(await errorOf(await call('POST', '/overtime/7/unconfirm', { reason: 'Outstation day' }))).toEqual([409, 'not_confirmed']);
    s.claims = [claim({ status: 'CONFIRMED' })];
    expect((await call('POST', '/overtime/7/unconfirm', { reason: ' ' })).status).toBe(400);
    expect((await call('POST', '/overtime/7/unconfirm', { reason: 'Outstation day' })).status).toBe(200);
    expect(s.updated).toHaveLength(1);
    expect(s.updated[0]).toMatchObject({ status: 'REJECTED', reject_reason: 'Outstation day' });
  });
});
