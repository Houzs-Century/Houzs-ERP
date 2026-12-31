import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../src/services/orgScope', () => ({ subtreeUserIds: async () => [7, 8] }));

import sales from '../src/routes/sales';

type Sql = { sql: string; binds: unknown[] };

function world(user: Record<string, unknown>, entry: Record<string, unknown>) {
  const seen: Sql[] = [];
  const DB = {
    prepare: (sql: string) => {
      const s: Sql = { sql, binds: [] };
      seen.push(s);
      const stmt = {
        bind: (...b: unknown[]) => { s.binds = b; return stmt; },
        first: async () => (/FROM sales_entries/.test(sql) ? (/COUNT/.test(sql) ? { count: 0 } : entry) : null),
        all: async () => ({ results: [] }),
        run: async () => ({}),
      };
      return stmt;
    },
  };
  const app = new Hono();
  app.use('*', async (c, next) => { c.set('user' as never, user as never); await next(); });
  app.route('/api/sales', sales);
  return { get: (p: string) => app.request(`/api/sales${p}`, {}, { DB } as never), seen };
}

const base = { id: 7, permissions: [], permissions_set: new Set<string>(), page_access: { sales: 'partial' }, scope_to_pic: false };
const REP = { ...base, position_name: 'Sales Executive' };
const OFFICE = { ...base, id: 30, position_name: 'Logistics Admin', department_name: 'Operations' };
const listSql = (seen: Sql[]) => seen.find((s) => /COUNT/.test(s.sql))!;

describe('sales entries', () => {
  test("a salesperson's list is narrowed to own and downline", async () => {
    const w = world(REP, {});
    expect((await w.get('/entries')).status).toBe(200);
    expect(listSql(w.seen).sql).toContain('s.created_by IN (?,?) OR s.sales_person_id IN (?,?)');
    expect(listSql(w.seen).binds).toEqual(expect.arrayContaining([7, 8]));
  });
  test('a non-sales holder of the Sales page is not narrowed', async () => {
    const w = world(OFFICE, {});
    await w.get('/entries');
    expect(listSql(w.seen).sql).not.toContain('created_by IN');
  });
  test('a salesperson who may see every order is not narrowed', async () => {
    const w = world({ ...REP, permissions_set: new Set(['scm.so.view_all']) }, {});
    await w.get('/entries');
    expect(listSql(w.seen).sql).not.toContain('created_by IN');
  });
  test("another salesperson's entry is a 404; own and downline's open", async () => {
    expect((await world(REP, { id: 1, created_by: 9, sales_person_id: 9 }).get('/entries/1')).status).toBe(404);
    expect((await world(REP, { id: 1, created_by: 8, sales_person_id: null }).get('/entries/1')).status).toBe(200);
    expect((await world(REP, { id: 1, created_by: 9, sales_person_id: 7 }).get('/entries/1')).status).toBe(200);
    expect((await world(OFFICE, { id: 1, created_by: 9 }).get('/entries/1')).status).toBe(200);
  });
});
