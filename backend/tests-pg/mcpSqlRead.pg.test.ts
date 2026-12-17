import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SQL_READ_CALLS, SQL_READ_MAX_ROWS, SQL_READ_REFUSED, SqlReadRefused, sqlCallRefusal, sqlReadOnly } from '../src/services/mcp-sql-read';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* sqlRead for the proactive and quality slot tools (owner 2026-12-17): read-only is enforced by Postgres, not by
 * a regex. SKIPPED without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const SCHEMA = 'mcp_sql_read_pg';
/**
 * Functions `t.fn` attribute notation can call: at most one required argument, the first taking a row (a
 * polymorphic or record type, a table row type, or a domain). This sees only the database it runs on;
 * IT runs the same query with `AND p.provolatile = 'v'` on production.
 */
export const T_FN_REACHABLE = `SELECT p.oid::regprocedure::text AS proname, p.provolatile::text AS v FROM pg_proc p JOIN pg_type t ON t.oid = p.proargtypes[0] WHERE p.prokind <> 'p' AND p.pronargs >= 1 AND p.pronargs - p.pronargdefaults <= 1 AND (t.typname IN ('record', 'any', 'anyelement', 'anynonarray', 'anycompatible', 'anycompatiblenonarray') OR t.typtype IN ('c', 'd'))`;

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
    await admin.unsafe(`CREATE FUNCTION ${SCHEMA}.zz_doc_label(d ${SCHEMA}.zz_docs) RETURNS text LANGUAGE sql STABLE AS $$ SELECT d.owner $$`);
    await admin.unsafe(`CREATE FUNCTION ${SCHEMA}.zz_write() RETURNS int LANGUAGE sql AS $$ INSERT INTO ${SCHEMA}.zz_docs VALUES (99, 'ZZTEST X') RETURNING id $$`);
    await admin.unsafe(`CREATE VIEW ${SCHEMA}.zz_writes AS SELECT ${SCHEMA}.zz_write() AS id`);
    await admin.unsafe(`CREATE VIEW ${SCHEMA}.zz_next AS SELECT nextval('${SCHEMA}.zz_seq') AS n`);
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
    await expect(sqlReadOnly(reader, 'SELECT zz_write()')).rejects.toBeInstanceOf(SqlReadRefused);
    await expect(sqlReadOnly(reader, 'SELECT id FROM zz_writes')).rejects.toThrow(/read-only transaction/);
    await expect(sqlReadOnly(reader, "SELECT nextval('zz_seq')")).rejects.toBeInstanceOf(SqlReadRefused);
    await expect(sqlReadOnly(reader, 'SELECT n FROM zz_next')).rejects.toThrow(/read-only transaction/);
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
    await expect(sqlReadOnly(reader, 'SELECT pg_sleep(2) AS s', [], 100)).rejects.toBeInstanceOf(SqlReadRefused);
    await expect(sqlReadOnly(reader, 'SELECT count(*) AS n FROM generate_series(1, 500000000) AS g', [], 100)).rejects.toThrow(/statement timeout/);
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

  test('round 2: ts_stat, ts_rewrite, logical messages and the extension functions that run text SQL are refused by name too (review 2026-12-17)', async () => {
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
    expect(SQL_READ_REFUSED.test("SELECT 1 FROM zz_docs WHERE owner LIKE 'http%'")).toBe(false);
  });

  test('round 3: every function in this database that is not in SQL_READ_CALLS is refused by name (review 2026-12-17)', async () => {
    const names = (await admin.unsafe('SELECT DISTINCT proname FROM pg_proc')).map((r) => String(r.proname));
    expect(names.length).toBeGreaterThan(1000);
    const passed = names.filter((n) => sqlCallRefusal(`SELECT ${n}(1)`) === null);
    expect(passed.every((n) => SQL_READ_CALLS.has(n))).toBe(true);
    for (const n of ['pg_create_physical_replication_slot', 'pg_create_logical_replication_slot', 'pg_drop_replication_slot', 'pg_copy_physical_replication_slot', 'pg_replication_origin_create', 'ts_stat', 'query_to_xml']) {
      expect(names, n).toContain(n);
      expect(passed, n).not.toContain(n);
    }
  });

  test('round 3: a REPLICATION role cannot create, copy or drop a slot or a replication origin through sqlRead (review 2026-12-17)', async () => {
    const role = 'zztest_mcp_repl';
    await admin.unsafe(`DROP ROLE IF EXISTS ${role}`);
    await admin.unsafe(`CREATE ROLE ${role} NOLOGIN REPLICATION NOSUPERUSER`);
    await admin.unsafe(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${role}; GRANT SELECT ON ${SCHEMA}.zz_docs TO ${role}`);
    const repl = postgres(url, { max: 1, prepare: false, onnotice: () => {}, connection: { search_path: SCHEMA } });
    try {
      await repl.unsafe(`SET ROLE ${role}`);
      expect((await repl.unsafe('SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su, (SELECT rolreplication FROM pg_roles WHERE rolname = current_user) AS rep'))[0]).toEqual({ u: role, su: false, rep: true });
      for (const q of [
        "SELECT * FROM pg_create_physical_replication_slot('zztest_slot', true)",
        "SELECT * FROM pg_create_logical_replication_slot('zztest_slot_l', 'test_decoding')",
        "SELECT * FROM pg_copy_physical_replication_slot('zztest_slot', 'zztest_slot_2')",
        "SELECT pg_drop_replication_slot('zztest_slot')",
        "SELECT pg_replication_origin_create('zztest_origin')",
        "SELECT pg_replication_origin_session_setup('zztest_origin')",
        'SELECT * FROM "pg_create_physical_replication_slot"(\'zztest_slot\')',
      ]) await expect(sqlReadOnly(repl, q), q).rejects.toBeInstanceOf(SqlReadRefused);
      expect(await sqlReadOnly(repl, 'SELECT count(*)::int AS n FROM zz_docs')).toEqual([{ n: 2 }]);
    } finally {
      await repl.end();
    }
    const slots = await admin.unsafe("SELECT count(*)::int AS n FROM pg_replication_slots WHERE slot_name LIKE 'zztest%'");
    expect(slots[0]?.n).toBe(0);
    const origins = await admin.unsafe("SELECT count(*)::int AS n FROM pg_replication_origin WHERE roname LIKE 'zztest%'");
    expect(origins[0]?.n).toBe(0);
    await admin.unsafe(`REVOKE ALL ON ${SCHEMA}.zz_docs FROM ${role}; REVOKE USAGE ON SCHEMA ${SCHEMA} FROM ${role}`);
    await admin.unsafe(`DROP ROLE IF EXISTS ${role}`);
  });

  test('round 4: a quote inside a double-quoted name hides nothing (review 2026-12-17)', async () => {
    for (const q of [
      `SELECT 1 AS "a'", current_setting('server_version') AS "b'", txid_current() AS "c'"`,
      `SELECT 1 AS "a'", pg_stat_reset() AS "b'"`,
      `SELECT 1 AS "a'", pg_import_system_collations('pg_catalog') AS "b'"`,
    ]) await expect(sqlReadOnly(reader, q), q).rejects.toBeInstanceOf(SqlReadRefused);
    expect(await sqlReadOnly(reader, 'SELECT count(*)::int AS "n" FROM zz_docs')).toEqual([{ n: 2 }]);
  });

  test('round 5: attribute notation (CI database only; IT runs T_FN_REACHABLE on production) t.fn reaches only row-taking one-argument functions, and none is volatile (review 2026-12-17)', async () => {
    const rows = await admin.unsafe(T_FN_REACHABLE);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.some((r) => String(r.proname).startsWith(`${SCHEMA}.zz_doc_label(`)), 'a computed field over a table row is in the set').toBe(true);
    const volatile = rows.filter((r) => r.v === 'v').map((r) => String(r.proname));
    expect(volatile).toEqual([]);
    expect(await sqlReadOnly(reader, 'SELECT t.pg_typeof AS ty FROM zz_docs AS t WHERE t.id = $1', [1])).toEqual([{ ty: 'zz_docs' }]);
    await admin.unsafe(`CREATE FUNCTION ${SCHEMA}.zz_doc_touch(d ${SCHEMA}.zz_docs) RETURNS int LANGUAGE sql VOLATILE AS $$ SELECT d.id $$`);
    try {
      const caught = (await admin.unsafe(T_FN_REACHABLE)).filter((r) => r.v === 'v').map((r) => String(r.proname));
      expect(caught).toEqual([`${SCHEMA}.zz_doc_touch(${SCHEMA}.zz_docs)`]);
    } finally {
      await admin.unsafe(`DROP FUNCTION ${SCHEMA}.zz_doc_touch(${SCHEMA}.zz_docs)`);
    }
  });

  test('round 5: sqlRead refuses to run when standard_conforming_strings is off', async () => {
    const off = postgres(url, { max: 1, prepare: false, onnotice: () => {}, connection: { search_path: SCHEMA, standard_conforming_strings: 'off' } as Record<string, string> });
    try {
      await expect(sqlReadOnly(off, 'SELECT count(*) AS n FROM zz_docs')).rejects.toBeInstanceOf(SqlReadRefused);
    } finally {
      await off.end();
    }
  });
});
