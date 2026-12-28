import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const steps: string[] = [];

vi.mock('../db/client', () => ({
  getDb: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: 42, email: 'a@test.local', email_alias: null, name: 'A', status: 'active' }] }) }) }),
  }),
}));
vi.mock('../services/sessionCache', async (original) => ({
  ...(await original<typeof import('../services/sessionCache')>()),
  bustUserSessions: vi.fn(async (_env: unknown, id: number) => { steps.push(`end passes of ${id}`); }),
}));

const { default: users } = await import('./users');

const env = {
  DB: {
    prepare: (sql: string) => {
      const statement = {
        bind: () => statement,
        all: async () => ({ results: /FROM companies/.test(sql) ? [{ id: 1 }, { id: 2 }] : /FROM user_companies/.test(sql) ? [{ company_id: 1 }] : [] }),
        first: async () => null,
        run: async () => ({ meta: {} }),
      };
      return statement;
    },
    batch: async () => { steps.push('save companies'); return []; },
  },
};

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('user' as never, { id: 1, email: 'admin@test.local', permissions: ['*'], permissions_set: new Set(['*']) } as never);
  c.set('companies' as never, [{ id: 1 }, { id: 2 }] as never);
  c.set('allowedCompanyIds' as never, [1, 2] as never);
  await next();
});
app.route('/users', users);

const send = (method: string, path: string, body: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);

describe('a change of company access ends the passes of that person, after it is saved', () => {
  beforeEach(() => { steps.length = 0; });

  it('on PUT /users/:id/companies', async () => {
    expect((await send('PUT', '/users/42/companies', { companies: [1] })).status).toBe(200);
    expect(steps).toEqual(['save companies', 'end passes of 42']);
  });

  it('on PATCH /users/:id with company_ids', async () => {
    expect((await send('PATCH', '/users/42', { company_ids: [1] })).status).toBe(200);
    expect(steps).toEqual(['save companies', 'end passes of 42']);
  });
});
