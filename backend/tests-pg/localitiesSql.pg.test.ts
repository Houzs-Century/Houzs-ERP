/* GET /localities over SQL on real Postgres against the PostgREST path on the same rows:
 * the same body byte for byte, nothing sent again while the list is unchanged, every edit seen at once.
 * SKIPPED, not failed, without TEST_DATABASE_URL, matching the other pg suites. */
import { Hono } from 'hono';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../src/db/pg', async (orig) => ({ ...(await orig<typeof import('../src/db/pg')>()), getSql: () => h.client }));

import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { resetListSqlMemo } from '../src/scm/lib/list-sql';
import { LOCALITIES_SQL, resetHeldLocalities } from '../src/scm/lib/localities-sql';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { localities } from '../src/scm/routes/localities';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const WH = '33333333-3333-4333-8333-333333333333';
const ROWS = Array.from({ length: 2300 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  postcode: String(10000 + (i % 1700)),
  city: `TOWN ${String(i % 40).padStart(2, '0')}${i % 40 === 7 ? ' "QUOTED", \\ é 新山' : ''}`,
  state: `STATE ${i % 9}`,
  state_code: i % 11 === 0 ? null : `S${i % 9}`,
  country: i % 13 === 0 ? null : 'Malaysia',
  warehouse_id: i % 5 === 0 ? WH : null,
}));

let sql: Sql;

async function get(databaseUrl: string, ifNoneMatch: string | null): Promise<Response> {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('supabase' as never, fakeSb({ my_localities: ROWS.map((r) => ({ ...r })) }) as never);
    await next();
  });
  app.route('/', localities);
  return app.request('/', { headers: ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {} }, { DATABASE_URL: databaseUrl });
}

describePg('GET /localities over SQL', () => {
  beforeAll(async () => {
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
    h.client = sql;
  });
  beforeEach(async () => {
    resetHeldLocalities();
    resetListSqlMemo();
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; DROP TABLE IF EXISTS scm.my_localities CASCADE;
      CREATE TABLE scm.my_localities (id uuid PRIMARY KEY, postcode text, city text, state text, state_code text, country text, warehouse_id uuid)`);
    await sql`INSERT INTO scm.my_localities SELECT * FROM jsonb_populate_recordset(NULL::scm.my_localities, ${JSON.stringify([...ROWS].reverse())}::text::jsonb)`;
  });
  afterAll(async () => {
    await sql.unsafe('DROP TABLE IF EXISTS scm.my_localities CASCADE');
    await sql.end();
  });

  test('the same list, byte for byte, as the PostgREST path', async () => {
    const before = await get('', null);
    const now = await get(url, null);
    expect([before.status, now.status]).toEqual([200, 200]);
    const body = await now.text();
    expect(body).toBe(await before.text());
    expect((JSON.parse(body) as { localities: unknown[] }).localities).toHaveLength(ROWS.length);
    expect(now.headers.get('etag')).toMatch(/^W\/"l1-[0-9a-f]{64}"$/);
    expect([now.headers.get('cache-control'), now.headers.get('content-type')]).toEqual([before.headers.get('cache-control'), before.headers.get('content-type')]);
  });

  test('a browser that holds the list gets 304; one that does not gets the whole list again', async () => {
    const first = await get(url, null);
    const body = await first.text();
    expect((await get(url, first.headers.get('etag'))).status).toBe(304);
    expect(await (await get(url, null)).text()).toBe(body);
    expect(await (await get(url, 'W/"0123456789abcdef0123456789abcdef"')).text()).toBe(body);
    resetHeldLocalities();
    expect((await get(url, first.headers.get('etag'))).status).toBe(304);
    expect(await (await get(url, null)).text()).toBe(body);
  });

  test('the database sends the rows only when they changed', async () => {
    const [first] = await sql.unsafe(LOCALITIES_SQL, ['', '']);
    expect(first!.body).not.toBeNull();
    for (const params of [[first!.digest, ''], ['', first!.digest]]) expect((await sql.unsafe(LOCALITIES_SQL, params))[0]).toEqual({ digest: first!.digest, body: null });
  });

  test('an edit, a new row and a delete are each seen by the next read', async () => {
    let etag = (await get(url, null)).headers.get('etag');
    const id = ROWS[3]!.id;
    for (const [change, holds] of [
      [`UPDATE scm.my_localities SET warehouse_id = '${WH}' WHERE id = '${id}'`, `"warehouseId":"${WH}"`],
      [`UPDATE scm.my_localities SET city = 'NEW TOWN' WHERE id = '${id}'`, 'NEW TOWN'],
      [`DELETE FROM scm.my_localities WHERE id = '${id}'`, null],
      [`INSERT INTO scm.my_localities VALUES ('${id}', '99999', 'BACK', 'STATE 1', 'S1', 'Malaysia', NULL)`, 'BACK'],
    ] as const) {
      await sql.unsafe(change);
      const res = await get(url, etag);
      expect(res.status).toBe(200);
      const row = ((await res.json()) as { localities: Array<{ id: string }> }).localities.find((r) => r.id === id);
      if (holds === null) expect(row).toBeUndefined();
      else expect(JSON.stringify(row)).toContain(holds);
      etag = res.headers.get('etag');
    }
  });

  test('when the SQL read fails, the PostgREST path answers', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sql.unsafe('DROP TABLE scm.my_localities');
    const res = await get(url, null);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { localities: unknown[] }).localities).toHaveLength(ROWS.length);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
