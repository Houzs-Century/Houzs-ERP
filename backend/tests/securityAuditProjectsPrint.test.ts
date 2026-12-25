/* Security audit ERP-11 (2026-12-15): GET /api/projects-print/:id checked only
   the company, so a member without the Projects page, or a crew-scoped helper on
   another event, could print any project debrief of their company. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

const loaded: number[] = [];
let crewPhases: string[] = [];
vi.mock('../src/services/projects', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getProjectDetail: async (_env: unknown, id: number) => { loaded.push(id); return { project: { id }, finance: null, finance_lines: [], checklist: [], defects: [] }; },
  getUserPhasesOnProject: async () => crewPhases,
}));

import projectsPrint from '../src/routes/projects_print';

type U = Record<string, unknown>;
const statement = { bind: () => statement, all: async () => ({ results: [] }), first: async () => null };
const DB = { prepare: () => statement };
const call = (user: U) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', user); c.set('companyId', 1); await next(); });
  app.route('/api/projects-print', projectsPrint);
  return app.request('/api/projects-print/42', {}, { DB });
};

const noPage = { id: 3, name: 'ZZTEST Clerk', permissions: [], page_access: {} };
const helper = { id: 4, name: 'ZZTEST Helper', permissions: [], page_access: { 'projects.list': 'partial' }, position_policy: { duty: 'helper' } };

beforeEach(() => { loaded.length = 0; crewPhases = []; });

describe('projects print follows the project detail gates', () => {
  test('no Projects page access: 403 before the project is read', async () => {
    const res = await call(noPage);
    expect(res.status).toBe(403);
    expect(loaded).toEqual([]);
  });

  test('a crew-scoped helper not crewed on the event gets 404', async () => {
    const res = await call(helper);
    expect(res.status).toBe(404);
  });

  test('the same helper crewed on the event gets past the crew check', async () => {
    crewPhases = ['setup'];
    const res = await call(helper);
    expect([403, 404]).not.toContain(res.status);
    expect(loaded).toEqual([42]);
  });

  test.each([null, 7])('money prints only for someone who may see it, with or without a Title (%s)', async (position_id) => {
    const staff = { id: 5, name: 'ZZTEST Staff', position_id, permissions: [] as string[], permissions_set: new Set<string>(), page_access: { 'projects.list': 'full' } };
    const plain = await (await call(staff)).text();
    expect(plain).toContain('data-sec=');
    expect(plain).not.toContain('Finance Snapshot</h2>');
    const viewer = await (await call({ ...staff, permissions: ['projects.finance.view'], permissions_set: new Set(['projects.finance.view']) })).text();
    expect(viewer).toContain('Finance Snapshot</h2>');
  });
});
