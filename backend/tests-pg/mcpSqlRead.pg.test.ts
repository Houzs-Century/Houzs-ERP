import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SQL_READ_MAX_ROWS, SQL_READ_REFUSED, SqlReadRefused, sqlReadOnly } from '../src/services/mcp-sql-read';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* sqlRead for the proactive and quality slot tools (owner 2026-12-17): read-only is enforced by Postgres, not by
 * a regex. SKIPPED without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const SCHEMA = 'mcp_sql_read_pg';

let admin: Sql;
let reader: Sql;

describePg('sqlRead: a READ ONLY transaction, a timeout, a row cap, always rolled back', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`);
    await admin.unsafe(`CREATE TABLE ${SCHEMA}.zz_docs (id int PRIMARY KEY, owner text)`);
    await admin.unsafe(`INSERT INTO ${SCHEMA}.zz_docs VALUES (1, 'ZZTEST A'), (2, 'ZZTEST B')`);
    await admin.unsafe(`CREATE SEQUENCE ${SCHEMA}.zz_seq`);
    await admin.unsafe(`CREATE FUNCTION ${SCHEMA}.zz_write() RETURNS int LANGUAGE sql AS $$ INSERT INTO ${SCHEMA}.zz_docs VALUES (99, 'ZZTEST X') RETURNING id $$`);
    reader = postgres(url, { max: 1, prepare: false, onnotice: () => {}, connection: { search_path: SCHEMA } });
  });

  afterAll(async () => {
    await reader?.end();
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin?.end();
  });

  const count = async (): Promise<number> => Number((await admin.unsafe(`SELECT count(*)::int AS n FROM ${SCHEMA}.zz_docs`))[0]?.n);

  test('reads, with bound parameters', async () => {
    expect(await sqlReadOnly(reader, 'SELECT id, owner FROM zz_docs WHERE id = $1', [2])).toEqual([{ id: 2, owner: 'ZZTEST B' }]);
  });

  test('INSERT, UPDATE and DELETE fail; nothing changes', async () => {
    for (const q of ['INSERT INTO zz_docs VALUES (3, $1) RETURNING id', 'UPDATE zz_docs SET owner = $1 RETURNING id', 'DELETE FROM zz_docs WHERE owner <> $1 RETURNING id']) {
      await expect(sqlReadOnly(reader, q, ['ZZTEST'])).rejects.toThrow();
    }
    await expect(sqlReadOnly(reader, 'SELECT zz_write()')).rejects.toThrow(/read-only transaction/);
    await expect(sqlReadOnly(reader, "SELECT nextval('zz_seq')")).rejects.toThrow(/read-only transaction/);
    expect(await count()).toBe(2);
  });

  test('a data-modifying CTE fails', async () => {
    await expect(sqlReadOnly(reader, 'WITH d AS (DELETE FROM zz_docs RETURNING id) SELECT * FROM d')).rejects.toThrow();
    expect(await count()).toBe(2);
  });

  test('SET TRANSACTION READ WRITE, a COMMIT or a second statement cannot get out of it', async () => {
    await expect(sqlReadOnly(reader, 'SET TRANSACTION READ WRITE')).rejects.toThrow();
    await expect(sqlReadOnly(reader, 'SELECT 1 AS x; COMMIT; INSERT INTO zz_docs VALUES (4, $1)', ['ZZTEST'])).rejects.toThrow();
    await expect(sqlReadOnly(reader, 'SELECT 1 AS x) AS a; COMMIT; INSERT INTO zz_docs VALUES (5, 1); SELECT * FROM (SELECT 1')).rejects.toThrow();
    expect(await count()).toBe(2);
    expect((await reader.unsafe('SHOW transaction_read_only'))[0]?.transaction_read_only).toBe('off');
  });

  test('the statement timeout applies', async () => {
    await expect(sqlReadOnly(reader, 'SELECT pg_sleep(2) AS s', [], 100)).rejects.toThrow(/statement timeout/);
  });

  test(`at most ${SQL_READ_MAX_ROWS} rows`, async () => {
    expect(await sqlReadOnly(reader, 'SELECT g FROM generate_series(1, 2000) AS g')).toHaveLength(SQL_READ_MAX_ROWS);
  });

  test('functions that act outside the transaction are refused before they reach Postgres', async () => {
    for (const q of ['SELECT pg_advisory_lock(42) AS x', 'SELECT pg_try_advisory_lock(1, 2) AS x', 'SELECT PG_TERMINATE_BACKEND(1) AS x', 'SELECT pg_cancel_backend(1) AS x', "SELECT pg_notify('zz', 'zztest') AS x", "SELECT set_config('search_path', 'x', false) AS x", "SELECT pg_read_file('x') AS x"]) {
      await expect(sqlReadOnly(reader, q), q).rejects.toBeInstanceOf(SqlReadRefused);
    }
    const held = await admin.unsafe("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'");
    expect(held[0]?.n).toBe(0);
    expect(await sqlReadOnly(reader, 'SELECT count(*)::int AS n FROM zz_docs WHERE owner LIKE $1', ['ZZTEST%'])).toEqual([{ n: 2 }]);
  });

  test('the proven bypasses are refused: unicode-escaped names and SQL run from strings (review 2026-12-17)', async () => {
    const bypasses = [
      'SELECT U&"\\0070g_advisory_lock"(1) AS x',
      'SELECT u&"\\0070g_advisory_lock"(1) AS x',
      "SELECT U&'\\0070' AS x",
      "SELECT query_to_xml('select pg_'||'advisory_lock(1)', true, false, '') AS x",
      "SELECT query_to_xml_and_xmlschema('select 1', true, false, '') AS x",
      "SELECT cursor_to_xml('c', 1, true, false, '') AS x",
      "SELECT table_to_xml('zz_docs', true, false, '') AS x",
      "SELECT schema_to_xml('public', true, false, '') AS x",
      "SELECT database_to_xmlschema(true, false, '') AS x",
      "SELECT query_to_json('x') AS x",
    ];
    for (const q of bypasses) await expect(sqlReadOnly(reader, q), q).rejects.toBeInstanceOf(SqlReadRefused);
    const held = await admin.unsafe("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'");
    expect(held[0]?.n).toBe(0);
    expect(await sqlReadOnly(reader, "SELECT owner AS u FROM zz_docs WHERE owner = $1", ['ZZTEST A'])).toEqual([{ u: 'ZZTEST A' }]);
  });

  test('round 2: ts_stat, ts_rewrite, logical messages and the extension functions that run text SQL are refused (review 2026-12-17)', async () => {
    const bypasses = [
      "SELECT * FROM ts_stat('select to_tsvector(''a''||(select pg_'||'advisory_lock(1))::text)')",
      "SELECT numnode(ts_rewrite('a'::tsquery, 'select ''a''::tsquery, ''b''::tsquery from (select pg_'||'advisory_lock(2)) s'))",
      "SELECT pg_logical_emit_message(false, 'x', 'y')",
      "SELECT * FROM TS_STAT('select 1')",
      "SELECT * FROM pg_catalog.ts_rewrite('a'::tsquery, 'select 1')",
      "SELECT * FROM crosstab('select 1')",
      "SELECT * FROM connectby('t', 'a', 'b', '1', 0)",
      "SELECT http_get('x')",
      "SELECT net.http_post('x')",
      "SELECT http(('GET','x',null,null,null))",
    ];
    for (const q of bypasses) await expect(sqlReadOnly(reader, q), q).rejects.toBeInstanceOf(SqlReadRefused);
    const held = await admin.unsafe("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'");
    expect(held[0]?.n).toBe(0);
    const spi = await admin.unsafe("SELECT DISTINCT p.proname FROM pg_proc p WHERE p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'internal') AND p.prosrc ~* '(spi|query_to|cursor_to|ts_stat|rewrite_query)'");
    expect(spi.length).toBeGreaterThan(0);
    for (const r of spi) expect(SQL_READ_REFUSED.test(`SELECT ${String(r.proname)}(1)`), String(r.proname)).toBe(true);
    expect(SQL_READ_REFUSED.test("SELECT 1 FROM zz_docs WHERE owner LIKE 'http%'")).toBe(false);
  });
});
