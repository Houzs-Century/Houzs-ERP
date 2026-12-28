/* Security audit ERP-19 (2026-12-15): GET /api/users/:id/activity returned any
   user's audit trail, including another company's staff. */
import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/middleware/auth', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requirePermission: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));

import usersApp from '../src/routes/users';

const dbFor = (targetCompanies: number[]) => ({
  prepare: (sql: string) => ({
    bind: () => ({
      all: async () => ({
        results: sql.includes('user_companies')
          ? targetCompanies.map((company_id) => ({ company_id }))
          : [{ id: 1, action: 'user.login', summary: 'ZZTEST signed in' }],
      }),
    }),
  }),
});
const call = (targetCompanies: number[]) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', { id: 3, permissions: ['users.read'] }); c.set('allowedCompanyIds', [1]); await next(); });
  app.route('/api/users', usersApp);
  return app.request('/api/users/44/activity', {}, { DB: dbFor(targetCompanies) });
};

describe("a user's activity stays inside the reader's companies", () => {
  test('a member of a company the reader does not hold: 403, nothing returned', async () => {
    const res = await call([2]);
    expect(res.status).toBe(403);
    expect(((await res.json()) as Record<string, unknown>).activity).toBeUndefined();
  });

  test('a member of the reader\'s own company: the activity', async () => {
    const res = await call([1]);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { activity: unknown[] }).activity).toHaveLength(1);
  });
});

describe("a member's activity lists whose changes", () => {
  const read = async (permissions: string[]) => {
    const seen: Array<{ sql: string; args: unknown[] }> = [];
    const DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ all: async () => { seen.push({ sql, args }); return { results: sql.includes('user_companies') ? [{ company_id: 1 }] : [] }; } }) }) };
    const app = new Hono<any>();
    app.use('*', async (c, next) => { c.set('user', { id: 3, permissions }); c.set('allowedCompanyIds', [1]); await next(); });
    app.route('/api/users', usersApp);
    const res = await app.request('/api/users/44/activity', {}, { DB });
    return { ownOnly: ((await res.json()) as { own_only: boolean }).own_only, query: seen.find((q) => q.sql.includes('audit_events'))! };
  };

  test('without "*", only what the reader did there', async () => {
    const r = await read(['users.read']);
    expect(r.ownOnly).toBe(true);
    expect(r.query.sql).toContain('actor_id = ? AND impersonator_id IS NULL');
    expect(r.query.args).toEqual([44, '44', 3, 50]);
  });

  test('a Super Admin lists all of it', async () => {
    const r = await read(['*']);
    expect(r.ownOnly).toBe(false);
    expect(r.query.args).toEqual([44, '44', 50]);
  });
});
