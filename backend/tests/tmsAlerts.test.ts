import { env as testEnv } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { tmsInternalApp } from '../src/scm/routes/tms-internal-app';

const DO_1 = '6f1c2a3e-0000-4000-8000-000000000001';
const DO_OF_2 = '6f1c2a3e-0000-4000-8000-000000000002';
const COMPANY_OF: Record<string, string> = { [DO_1]: '1', [DO_OF_2]: '2' };
let turnedOn = true;
const supabase = async (input: RequestInfo | URL) => {
  const asked = new URL(input instanceof Request ? input.url : String(input));
  if (asked.host === 'supabase.test' && asked.pathname === '/rest/v1/app_config') {
    return Response.json(turnedOn ? [{ key: 'scm.postage_by_spx', value: '{"on":true,"by":"Mei"}', updated_at: '2026-12-31T01:00:00.000Z' }] : []);
  }
  if (asked.host !== 'supabase.test' || asked.pathname !== '/rest/v1/delivery_orders') throw new Error(`unexpected request to ${asked.href}`);
  const id = (asked.searchParams.get('id') ?? '').replace(/^eq\./, '');
  const found = COMPANY_OF[id] !== undefined && asked.searchParams.get('company_id') === `eq.${COMPANY_OF[id]}`;
  return Response.json(found ? [{ id }] : []);
};

const db = testEnv.DB as D1Database;
const env = { ...testEnv, TMS_SERVICE_TOKEN: 't', DATABASE_URL: '', SUPABASE_URL: 'https://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'test' } as unknown as Env;

const OPS_POSITION = 9101;
const OTHER_POSITION = 9102;
const IT_ROLE = 9201;
const PLAIN_ROLE = 9202;
const [OPS_1, OPS_2, OPS_BOTH, OPS_LEFT, OPS_NO_GRANT, SALES, IT] = [9301, 9302, 9303, 9304, 9305, 9306, 9307] as const;

const problem = { kind: 'COURIER_PROBLEM', doId: DO_1, title: 'Parcel DO-2612-0042: delivery failed', body: 'SPX code 5001. Customer not at home.', dedupeKey: 'COURIER_PROBLEM:1:5001' };
type Json = { sent?: boolean; alreadySent?: boolean; error?: string };
async function ring(body: unknown, company = '1', withEnv: Env = env) {
  const res = await tmsInternalApp.request('/internal/tms/alerts', {
    method: 'POST', headers: { authorization: 'Bearer t', 'x-company-id': company, 'x-acting-user': 'system', 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, withEnv);
  return { status: res.status, json: (await res.json()) as Json };
}
type Notice = { title: string; body: string; source: string; category: string; target_type: string; target_user_ids: string };
const notices = async () => (await db.prepare("SELECT title, body, source, category, target_type, target_user_ids FROM announcements ORDER BY created_at").all<Notice>()).results;
const readers = async () => (await notices()).map((n) => JSON.parse(n.target_user_ids) as number[]);

const RANG = { status: 200, json: { sent: true, alreadySent: false } };
const REPEAT = { status: 200, json: { sent: false, alreadySent: true } };
const NOBODY = { status: 200, json: { sent: false, alreadySent: false } };

beforeAll(async () => {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, title TEXT, body TEXT, is_active INTEGER, expires_at TEXT, created_by INTEGER, created_at TEXT, translations TEXT, attachments TEXT,
       target_type TEXT, target_dept_ids TEXT, target_position_ids TEXT, target_user_ids TEXT, category TEXT, source TEXT)`,
    'CREATE TABLE IF NOT EXISTS announcement_acks (announcement_id TEXT, user_id INTEGER, acked_at TEXT, PRIMARY KEY (announcement_id, user_id))',
    'CREATE TABLE IF NOT EXISTS position_capabilities (position_id INTEGER, capability TEXT, created_by INTEGER, PRIMARY KEY (position_id, capability))',
    'CREATE TABLE IF NOT EXISTS user_companies (user_id INTEGER, company_id INTEGER, PRIMARY KEY (user_id, company_id))',
  ]) await db.prepare(sql).run();
});

afterEach(() => vi.unstubAllGlobals());

beforeEach(async () => {
  turnedOn = true;
  vi.stubGlobal('fetch', supabase);
  for (const t of ['announcements', 'position_capabilities', 'user_companies']) await db.prepare(`DELETE FROM ${t}`).run();
  await db.prepare('DELETE FROM users WHERE id BETWEEN 9300 AND 9399').run();
  await db.prepare("UPDATE roles SET permissions = '[]'").run();
  await db.prepare(`INSERT OR REPLACE INTO roles (id, name, permissions) VALUES (${IT_ROLE}, 'IT', '["it.view"]'), (${PLAIN_ROLE}, 'Plain', '["scm.access"]')`).run();
  await db.prepare(`INSERT OR IGNORE INTO positions (id, name, slug) VALUES (${OPS_POSITION}, 'Alert ops', 'alert_ops'), (${OTHER_POSITION}, 'Alert other', 'alert_other')`).run();
  await db.prepare(`INSERT INTO position_capabilities (position_id, capability) VALUES (${OPS_POSITION}, 'scm.do.problems'), (${OTHER_POSITION}, 'scm.do.load')`).run();
  const user = (id: number, role: number, position: number | null, status = 'active') =>
    db.prepare('INSERT INTO users (id, email, name, role_id, position_id, status) VALUES (?, ?, ?, ?, ?, ?)').bind(id, `u${id}@example.test`, `U${id}`, role, position, status).run();
  await user(OPS_1, PLAIN_ROLE, OPS_POSITION);
  await user(OPS_2, PLAIN_ROLE, OPS_POSITION);
  await user(OPS_BOTH, PLAIN_ROLE, OPS_POSITION);
  await user(OPS_LEFT, PLAIN_ROLE, OPS_POSITION, 'disabled');
  await user(OPS_NO_GRANT, PLAIN_ROLE, OPS_POSITION);
  await user(SALES, PLAIN_ROLE, OTHER_POSITION);
  await user(IT, IT_ROLE, OTHER_POSITION);
  for (const [u, c] of [[OPS_1, 1], [OPS_2, 2], [OPS_BOTH, 1], [OPS_BOTH, 2], [OPS_LEFT, 1], [SALES, 1], [IT, 1]]) {
    await db.prepare('INSERT INTO user_companies (user_id, company_id) VALUES (?, ?)').bind(u, c).run();
  }
});

describe('POST /internal/tms/alerts: who hears it', () => {
  test('while postage by SPX is turned off COURIER_PROBLEM rings nobody, and rings when it comes again after', async () => {
    turnedOn = false;
    expect(await ring(problem)).toEqual(NOBODY);
    expect(await notices()).toEqual([]);
    turnedOn = true;
    expect(await ring(problem)).toEqual(RANG);
  });

  test('COURIER_PROBLEM rings the active holders of scm.do.problems of that company only, in the TMS words', async () => {
    expect(await ring(problem)).toEqual(RANG);
    expect(await notices()).toEqual([{
      title: problem.title, body: problem.body, source: 'tms_alert', category: 'WARNING', target_type: 'USER_IDS', target_user_ids: JSON.stringify([OPS_1, OPS_BOTH, OPS_NO_GRANT]),
    }]);
    await ring({ ...problem, doId: DO_OF_2 }, '2');
    expect((await readers())[1]).toEqual([OPS_2, OPS_BOTH, OPS_NO_GRANT]);
  });

  test.each(['UNKNOWN_STATUS_CODE', 'CREATE_FAILED'])('%s rings IT, whatever the company', async (kind) => {
    expect(await ring({ ...problem, kind, doId: DO_OF_2 }, '2')).toEqual(RANG);
    expect(await readers()).toEqual([[IT]]);
  });

  test('CREATE_FAILED needs no DO', async () => {
    const { doId: _doId, ...noDo } = problem;
    expect(await ring({ ...noDo, kind: 'CREATE_FAILED' })).toEqual(RANG);
  });
});

describe('POST /internal/tms/alerts: once per dedupeKey', () => {
  test('a repeat, even in other words and to other people, rings nobody', async () => {
    await ring(problem);
    expect(await ring({ ...problem, title: 'Other words' })).toEqual(REPEAT);
    await db.prepare('DELETE FROM position_capabilities').run();
    expect(await ring(problem)).toEqual(REPEAT);
    expect(await notices()).toHaveLength(1);
  });

  test('another key rings again with the same title, though nobody read the first notice', async () => {
    await ring(problem);
    expect(await ring({ ...problem, dedupeKey: 'COURIER_PROBLEM:1:5002' })).toEqual(RANG);
    expect(await notices()).toHaveLength(2);
  });

  test('the same key in another company is another alert', async () => {
    await ring(problem);
    expect(await ring({ ...problem, doId: DO_OF_2 }, '2')).toEqual(RANG);
  });

  test('with nobody to tell, the key is not used up: it rings once somebody has the right', async () => {
    await db.prepare('DELETE FROM position_capabilities').run();
    expect(await ring(problem)).toEqual(NOBODY);
    expect(await ring(problem)).toEqual(NOBODY);
    expect(await notices()).toEqual([]);
    await db.prepare(`INSERT INTO position_capabilities (position_id, capability) VALUES (${OPS_POSITION}, 'scm.do.problems')`).run();
    expect(await ring(problem)).toEqual(RANG);
  });

  test('two calls at the same moment ring once', async () => {
    const both = await Promise.all([ring(problem), ring(problem)]);
    expect(both.filter((r) => r.json.sent)).toHaveLength(1);
    expect(both.filter((r) => r.json.alreadySent)).toHaveLength(1);
    expect(await notices()).toHaveLength(1);
  });

  test('a notice that could not be saved is a 500, never "sent", and the same key rings later', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { prepare: (sql: string) => { if (sql.includes('INSERT INTO announcements')) throw new Error('connection lost'); return db.prepare(sql); } };
    const failed = await ring(problem, '1', { ...env, DB: broken } as unknown as Env);
    quiet.mockRestore();
    expect([failed.status, failed.json.error]).toEqual([500, 'internal_error']);
    expect(await ring(problem)).toEqual(RANG);
  });
});

describe('POST /internal/tms/alerts: refused', () => {
  test.each([DO_OF_2, '6f1c2a3e-0000-4000-8000-0000000000ff'])('DO %s is not in this company: 404, nobody told', async (doId) => {
    const r = await ring({ ...problem, doId });
    expect([r.status, r.json.error]).toEqual([404, 'not_found_in_company']);
    expect(await notices()).toEqual([]);
  });

  test.each([
    ['no JSON object', 'x'],
    ['an unknown kind', { ...problem, kind: 'OTHER' }],
    ['no doId', { ...problem, doId: undefined }],
    ['no doId for an unknown code', { ...problem, kind: 'UNKNOWN_STATUS_CODE', doId: undefined }],
    ['a doId that is no UUID', { ...problem, kind: 'CREATE_FAILED', doId: 'DO-1' }],
    ['an empty title', { ...problem, title: '' }],
    ['a title over 200', { ...problem, title: 'x'.repeat(201) }],
    ['no body', { ...problem, body: undefined }],
    ['a body over 2000', { ...problem, body: 'x'.repeat(2001) }],
    ['no dedupeKey', { ...problem, dedupeKey: undefined }],
    ['a dedupeKey over 200', { ...problem, dedupeKey: 'x'.repeat(201) }],
  ])('%s: 400 invalid_body, and only the ERP\'s own bell to IT', async (_name, body) => {
    const r = await ring(body);
    expect([r.status, r.json.error]).toEqual([400, 'invalid_body']);
    expect((await notices()).map((n) => n.title)).toEqual(['The ERP refused a request of the TMS as invalid']);
  });
});
