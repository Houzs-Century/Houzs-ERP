import { env as testEnv } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { tmsInternalApp } from '../src/scm/routes/tms-internal-app';

const DO_ID = '6f1c2a3e-0000-4000-8000-000000000001';
const SECRET_IN_CALL = 'wrong-key-7731';
const IT_ROLE = 9401;
const IT = 9402;
const SALES = 9403;

const db = testEnv.DB as D1Database;
const env = { ...testEnv, TMS_SERVICE_TOKEN: 't', DATABASE_URL: '', SUPABASE_URL: 'https://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'test' } as unknown as Env;
const withDb = (prepare: (sql: string) => unknown) => ({ ...env, DB: { prepare } }) as unknown as Env;

type Call = { method?: string; path: string; key?: string; company?: string | null; body?: unknown };
function call({ method = 'POST', path, key = 't', company = '1', body }: Call, withEnv: Env = env, ctx?: ExecutionContext) {
  const headers: Record<string, string> = { authorization: `Bearer ${key}`, 'x-acting-user': 'user-42', 'content-type': 'application/json' };
  if (company !== null) headers['x-company-id'] = company;
  return tmsInternalApp.request(`/internal/tms${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, withEnv, ctx);
}
const delivered = (more: Partial<Call> = {}): Call => ({ path: `/delivery-orders/${DO_ID}/delivered`, body: { deliveredAt: 'soon' }, ...more });
const cancel = (more: Partial<Call> = {}): Call => ({ path: `/delivery-orders/${DO_ID}/cancel`, body: {}, ...more });
const lines = (more: Partial<Call> = {}): Call => ({ method: 'GET', path: '/delivery-orders/lines?ids=DO-2612-0042', ...more });

type Notice = { title: string; body: string; source: string; target_user_ids: string };
const notices = async () => (await db.prepare('SELECT title, body, source, target_user_ids FROM announcements ORDER BY created_at').all<Notice>()).results;
const endpoints = async () => (await notices()).map((n) => /answered 400 to (.+?)\. /.exec(n.body)?.[1] ?? '401').sort();
const grantIt = () => db.prepare(`INSERT OR REPLACE INTO roles (id, name, permissions) VALUES (${IT_ROLE}, 'Refusal IT', '["it.view"]')`).run();

beforeAll(async () => {
  await db.prepare(`CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, title TEXT, body TEXT, is_active INTEGER, expires_at TEXT, created_by INTEGER, created_at TEXT, translations TEXT, attachments TEXT,
    target_type TEXT, target_dept_ids TEXT, target_position_ids TEXT, target_user_ids TEXT, category TEXT, source TEXT)`).run();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-30T02:00:00.000Z');
  vi.stubGlobal('fetch', async () => Response.json([]));
  await db.prepare('DELETE FROM announcements').run();
  await db.prepare('DELETE FROM users WHERE id BETWEEN 9400 AND 9499').run();
  await db.prepare("UPDATE roles SET permissions = '[]'").run();
  await grantIt();
  await db.prepare("INSERT OR REPLACE INTO roles (id, name, permissions) VALUES (9404, 'Refusal plain', '[\"scm.access\"]')").run();
  for (const [id, role] of [[IT, IT_ROLE], [SALES, 9404]]) {
    await db.prepare("INSERT INTO users (id, email, name, role_id, status) VALUES (?, ?, ?, ?, 'active')").bind(id, `u${id}@example.test`, `U${id}`, role).run();
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('401', () => {
  test('rings IT once a day, whatever the endpoint and the company', async () => {
    for (const c of [delivered(), cancel({ company: '2' }), lines({ company: null }), { path: '/nope' }]) {
      expect((await call({ ...c, key: SECRET_IN_CALL })).status).toBe(401);
    }
    const rang = await notices();
    expect(rang).toHaveLength(1);
    expect(rang[0]).toMatchObject({ source: 'tms_alert', target_user_ids: JSON.stringify([IT]) });
    expect(rang[0].title).toContain('service key is missing or wrong');
  });

  test('two calls at the same moment ring once', async () => {
    await Promise.all([call(delivered({ key: 'x' })), call(cancel({ key: 'x' }))]);
    expect(await notices()).toHaveLength(1);
  });

  test('a new Malaysia day rings again, and the UTC midnight does not', async () => {
    vi.setSystemTime('2026-12-30T23:59:00.000Z');
    await call(delivered({ key: 'x' }));
    vi.setSystemTime('2026-12-31T15:59:00.000Z');
    await call(delivered({ key: 'x' }));
    expect(await notices()).toHaveLength(1);
    vi.setSystemTime('2026-12-31T16:00:00.000Z');
    await call(delivered({ key: 'x' }));
    expect(await notices()).toHaveLength(2);
  });
});

describe('400', () => {
  test('rings once a day for each endpoint, over all companies, and names the route pattern', async () => {
    for (const c of [
      delivered(), delivered({ company: '2' }), delivered({ path: '/delivery-orders/not-an-id/delivered' }), delivered({ company: null }),
      cancel(), lines(), lines({ company: 'HOUZS' }), { path: '/delivery-orders/postage-drafts', body: {} }, { path: '/alerts', body: {} },
    ]) expect((await call(c)).status).toBe(400);
    expect(await endpoints()).toEqual([
      'GET /internal/tms/delivery-orders/lines',
      'POST /internal/tms/alerts',
      'POST /internal/tms/delivery-orders/:doId/cancel',
      'POST /internal/tms/delivery-orders/:doId/delivered',
      'POST /internal/tms/delivery-orders/postage-drafts',
    ]);
    vi.setSystemTime('2026-12-31T02:00:00.000Z');
    await call(delivered());
    expect(await notices()).toHaveLength(6);
  });

  test('the drafts refusal behind the key check rings too', async () => {
    const res = await tmsInternalApp.request('/internal/tms/delivery-orders/postage-drafts', {
      method: 'POST', headers: { authorization: 'Bearer t', 'x-company-id': '1', 'x-acting-user': 'u', 'idempotency-key': DO_ID }, body: '{"parcels":[]}',
    }, env);
    expect(await res.json()).toEqual({ error: 'invalid_body', message: 'parcels is missing or empty' });
    expect(await endpoints()).toEqual(['POST /internal/tms/delivery-orders/postage-drafts']);
  });

  test('a path the ERP does not have is not repeated in the text', async () => {
    expect((await call({ path: '/DO-2612-0042', company: null })).status).toBe(400);
    expect(await endpoints()).toEqual(['a call to an endpoint it does not have']);
  });

  test('a 401 on the same day does not use up the 400', async () => {
    await call(delivered({ key: 'x' }));
    await call(delivered());
    expect(await notices()).toHaveLength(2);
  });
});

test('nothing of the request is in the text', async () => {
  await call(delivered({ key: SECRET_IN_CALL, company: '77' }));
  await call(lines({ company: '77' }));
  await call(delivered({ company: '77', body: { deliveredAt: 'Ali 012-3456789' } }));
  await call({ path: '/delivery-orders/postage-drafts', company: '77', body: { secretField: 1 } });
  const text = JSON.stringify(await notices());
  expect(await notices()).toHaveLength(4);
  expect(text).not.toMatch(/wrong-key|77|DO-2612|6f1c2a3e|012-3456789|Ali|secretField|user-42/);
});

describe('no bell', () => {
  test.each([
    ['200', 200, { method: 'GET', path: '/warehouses' }],
    ['404 for an unknown path', 404, { path: '/nope' }],
    ['404 for another company\'s DO', 404, { path: '/alerts', body: { kind: 'CREATE_FAILED', doId: DO_ID, title: 'a', body: 'b', dedupeKey: 'c' } }],
    ['503', 503, delivered({ body: { deliveredAt: '2026-12-24T06:40:00.000Z' } })],
  ])('for a %s', async (_name, status, c) => {
    expect((await call(c)).status).toBe(status);
    expect(await notices()).toEqual([]);
  });

  test.each([409, 500, 503] as const)('for a %s of a handler', async (status) => {
    const { Hono } = await import('hono');
    const { ringItWhenTmsIsRefused } = await import('../src/scm/lib/tms-refusal-bell');
    const app = new Hono<{ Bindings: Env }>().use('*', ringItWhenTmsIsRefused).post('/x', (c) => c.json({}, status));
    expect((await app.request('/x', { method: 'POST' }, env)).status).toBe(status);
    expect(await notices()).toEqual([]);
  });
});

test('with nobody to tell, the day is not used up', async () => {
  await db.prepare(`UPDATE roles SET permissions = '[]' WHERE id = ${IT_ROLE}`).run();
  await call(delivered({ key: 'x' }));
  await call(delivered());
  expect(await notices()).toEqual([]);
  await grantIt();
  await call(delivered({ key: 'x' }));
  await call(delivered());
  expect(await notices()).toHaveLength(2);
});

test('a TMS alert cannot use up the bell with the same dedupeKey', async () => {
  await call({ path: '/alerts', body: { kind: 'CREATE_FAILED', title: 'a', body: 'b', dedupeKey: 'ERP_REFUSED:401:2026-12-30' } });
  await call(delivered({ key: 'x' }));
  expect(await notices()).toHaveLength(2);
});

describe('the answer to the TMS', () => {
  const refused = { error: 'bad_service_token', message: 'Service token missing or wrong' };

  test('is the same when the bell fails, and the bell rings on the next refusal', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = withDb(() => { throw new Error('connection lost'); });
    const res = await call(delivered({ key: 'x' }), broken);
    expect([res.status, await res.json()]).toEqual([401, refused]);
    const bad = await call(delivered(), broken);
    expect([bad.status, await bad.json()]).toEqual([400, { error: 'invalid_body', message: 'deliveredAt must be a UTC time such as 2026-12-24T06:40:00.000Z' }]);
    expect(log).toHaveBeenCalled();
    await call(delivered({ key: 'x' }));
    expect(await notices()).toHaveLength(1);
  });

  test('does not wait for a slow bell', async () => {
    let letGo = () => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    const slow = withDb((sql) => {
      const st = db.prepare(sql);
      const wait = (s: D1PreparedStatement): unknown => ({
        bind: (...v: unknown[]) => wait(s.bind(...v)),
        all: async () => { await held; return s.all(); },
        first: async () => { await held; return s.first(); },
        run: async () => { await held; return s.run(); },
      });
      return wait(st);
    });
    const later: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { later.push(p); }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
    const res = await call(delivered({ key: 'x' }), slow, ctx);
    expect([res.status, await res.json()]).toEqual([401, refused]);
    expect(await notices()).toEqual([]);
    letGo();
    await Promise.all(later);
    expect(await notices()).toHaveLength(1);
  });
});
