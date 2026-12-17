/* Security audit ERP-16 (2026-12-15): an approver could approve their own leave,
   make-up punch or overtime, which writes the hr_attendance rows payroll prices,
   and a scoped confirmer could review employees outside their pin. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

const state = { own: 50 as number | null, target: 50, updates: 0 };

vi.mock('../src/db/client', async () => {
  const schema = await import('../src/db/schema');
  const rowsFor = (tbl: unknown) => {
    if (tbl === schema.hr_employees) return state.own == null ? [] : [{ id: state.own, emp_no: 'ZZ1', name: 'ZZTEST', status: 'ACTIVE' }];
    return [{ employee_id: state.target }];
  };
  const q = (rows: () => unknown[]) => {
    const o: any = { from: (t: unknown) => { o.t = t; return o; }, where: () => o, limit: () => Promise.resolve(rows.call(o)), orderBy: () => Promise.resolve([]), innerJoin: () => o };
    return o;
  };
  return {
    getDb: () => ({
      select: () => { const o: any = q(function (this: any) { return rowsFor(this.t); }); return o; },
      update: () => { state.updates += 1; const o: any = { set: () => o, where: () => o, returning: () => Promise.resolve([]) }; return o; },
    }),
  };
});

import { attendance } from '../src/routes/attendance';

const call = (path: string, user: Record<string, unknown>) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', user); c.set('companyId', 1); await next(); });
  app.route('/', attendance);
  return app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: path.startsWith('/ot/') ? 'confirm' : 'approve' }) }, {});
};
const approver = { id: 30, name: 'ZZTEST Sup', permissions: ['hr.leave.approve', 'hr.punch.approve', 'hr.ot.confirm'] };
const owner = { id: 1, name: 'ZZTEST Owner', permissions: ['*'] };
const pinned = { id: 82, name: 'ZZTEST Pinned', permissions: ['hr.leave.approve', 'hr.punch.approve', 'hr.ot.confirm'] };
const PATHS = ['/leave/9/review', '/punch-fix/9/review', '/ot/9/review'];

beforeEach(() => { state.own = 50; state.target = 50; state.updates = 0; });

describe('no one reviews their own HR request', () => {
  test.each(PATHS)('%s on your own request is 403 and writes nothing', async (path) => {
    const res = await call(path, approver);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('own_request');
    expect(state.updates).toBe(0);
  });

  test.each(PATHS)("%s on a colleague's request goes ahead", async (path) => {
    state.target = 51;
    await call(path, approver);
    expect(state.updates).toBe(1);
  });

  test.each(PATHS)('%s: the Owner (*) may still review their own', async (path) => {
    await call(path, owner);
    expect(state.updates).toBe(1);
  });
});

describe('a pinned confirmer reviews only their pinned employees', () => {
  test.each(PATHS)('%s outside the pin is 404 and writes nothing', async (path) => {
    state.own = null; state.target = 51;
    expect((await call(path, pinned)).status).toBe(404);
    expect(state.updates).toBe(0);
  });

  test.each(PATHS)('%s inside the pin goes ahead', async (path) => {
    state.own = null; state.target = 6;
    await call(path, pinned);
    expect(state.updates).toBe(1);
  });
});
