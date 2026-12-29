import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import assrApp from '../src/routes/assr';

const CO_A = 1;
const CO_B = 2;
const REP = 7101;
const COLLEAGUE = 7102;

const appAs = (userId: number) => {
  const parent = new Hono();
  parent.use('*', async (c, next) => {
    const permissions = ['service_cases.write'];
    c.set('user' as never, { id: userId, position_name: 'Sales Executive', permissions, permissions_set: new Set(permissions) } as never);
    c.set('userId' as never, userId as never);
    c.set('companies' as never, [{ id: CO_A, code: 'HOUZS' }, { id: CO_B, code: '2990' }] as never);
    c.set('companyId' as never, CO_A as never);
    c.set('allowedCompanyIds' as never, [CO_A] as never);
    await next();
  });
  parent.route('/', assrApp);
  return parent;
};

const req = (method: string, path: string, body?: unknown) =>
  appAs(REP).request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);

const visibility = async (id: number) =>
  (await env.DB.prepare('SELECT visible_to_customer AS v FROM assr_attachments WHERE id = ?').bind(id).first<{ v: number }>())?.v;

const archived = async (table: string, id: number) =>
  (await env.DB.prepare(`SELECT archived_at FROM ${table} WHERE id = ?`).bind(id).first<{ archived_at: string | null }>())?.archived_at;

beforeAll(async () => {
  try { await env.DB.prepare('ALTER TABLE assr_cases ADD COLUMN company_id INTEGER').run(); } catch { /* already there */ }
});

beforeEach(async () => {
  for (const table of ['assr_attachments', 'assr_activity', 'assr_cases']) await env.DB.exec(`DELETE FROM ${table}`);
  for (const [id, createdBy, company] of [[11, REP, CO_A], [22, COLLEAGUE, CO_A], [33, REP, CO_B]] as const) {
    await env.DB.prepare(
      `INSERT INTO assr_cases (id, assr_no, doc_no, customer_name, created_by, company_id) VALUES (?, ?, ?, 'Customer', ?, ?)`,
    ).bind(id, `ASSR-${id}`, `HC-SO-${id}`, createdBy, company).run();
    await env.DB.prepare(
      `INSERT INTO assr_attachments (id, assr_id, category, r2_key, file_name, visible_to_customer) VALUES (?, ?, 'complaint', ?, 'a.jpg', 0)`,
    ).bind(id, id, `assr/${id}/a.jpg`).run();
    await env.DB.prepare(`INSERT INTO assr_activity (id, assr_id, action, note) VALUES (?, ?, 'note', 'n')`).bind(id, id).run();
  }
});

describe('a case number that is not all digits', () => {
  test.each([
    ['POST', '/22x/survey-token'],
    ['POST', '/22.0/survey-token'],
    ['POST', '/%2022/survey-token'],
    ['POST', '/22x/notes'],
    ['POST', '/11x/survey-token'],
    ['GET', '/22x/customer-history'],
  ])('%s %s answers 404', async (method, path) => {
    const res = await req(method, path, method === 'POST' ? { note: 'x' } : undefined);
    expect(res.status).toBe(404);
  });

  test('the owner of a case still works on it by its plain number', async () => {
    const res = await req('POST', '/11/notes', { note: 'called the customer' });
    expect(res.status).toBe(200);
  });
});

describe('a file or note is changed only by someone who may see its case', () => {
  test.each([22, 33])('row of case %i is refused and left alone', async (id) => {
    expect((await req('PATCH', `/attachments/${id}/visibility`, { visible_to_customer: true })).status).toBe(404);
    expect((await req('POST', `/attachments/${id}/archive`)).status).toBe(404);
    expect((await req('POST', `/activity/${id}/archive`)).status).toBe(404);
    expect(await visibility(id)).toBe(0);
    expect(await archived('assr_attachments', id)).toBeNull();
    expect(await archived('assr_activity', id)).toBeNull();
  });

  test('the same three work on a case the caller raised', async () => {
    expect((await req('PATCH', '/attachments/11/visibility', { visible_to_customer: true })).status).toBe(200);
    expect(await visibility(11)).toBe(1);
    expect((await req('POST', '/activity/11/archive')).status).toBe(200);
    expect((await req('POST', '/attachments/11/archive')).status).toBe(200);
    expect(await archived('assr_attachments', 11)).not.toBeNull();
  });
});
