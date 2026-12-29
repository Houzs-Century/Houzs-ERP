import { readFileSync } from 'node:fs';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { unsealRows } from '../src/db/packed';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const MIGRATION = readFileSync('src/db/migrations-pg/20261229T2340_scm_packed_rows.sql', 'utf8');
const REVERSAL = [...MIGRATION.matchAll(/^--\s+(DROP .*;)$/gm)].map((m) => m[1]).join('\n');

const page = (n: number) => `SELECT g AS id, 'row 沙发 "q" \\ ' || md5(g::text) AS note, NULL::int AS none, g * 1.10::numeric AS amount,
  json_build_object('k', g) AS detail FROM generate_series(1, ${n}) g`;

describePg('scm.packed_rows on real Postgres', () => {
  let sql: Sql;
  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('refusing a non-local TEST_DATABASE_URL');
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    await sql.unsafe(`DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE hyperdrive_test; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE SCHEMA IF NOT EXISTS scm; CREATE SCHEMA IF NOT EXISTS extensions; GRANT USAGE ON SCHEMA scm, extensions TO service_role`).simple();
    await sql.unsafe(REVERSAL.replaceAll('DROP AGGREGATE', 'DROP AGGREGATE IF EXISTS').replaceAll('DROP FUNCTION', 'DROP FUNCTION IF EXISTS').replaceAll('DROP DOMAIN', 'DROP DOMAIN IF EXISTS')).simple();
    await sql.unsafe(MIGRATION).simple();
    await sql.unsafe('SET ROLE service_role');
  });
  afterAll(async () => { await sql?.end(); });

  test.each([0, 1, 5, 1000])('%i rows open to what json_agg gives', async (n) => {
    const [packed] = await sql.unsafe<{ body: Uint8Array }[]>(`SELECT scm.packed_rows(q) AS body FROM (${page(n)}) q`);
    const [plain] = await sql.unsafe<{ body: string }[]>(`SELECT coalesce(json_agg(q)::text, '[]') AS body FROM (${page(n)}) q`);
    expect(JSON.parse(unsealRows(packed!.body).toString())).toEqual(JSON.parse(plain!.body));
    if (n === 1000) expect(packed!.body.length).toBeLessThan(new TextEncoder().encode(plain!.body).length / 2);
  });

  test('the migration runs again, and its reversal leaves nothing that blocks it', async () => {
    await sql.unsafe('RESET ROLE');
    await sql.unsafe(MIGRATION).simple();
    await sql.unsafe(REVERSAL).simple();
    const left = await sql`SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'scm' AND proname LIKE 'packed%'`;
    expect([...left]).toEqual([]);
    await sql.unsafe(MIGRATION).simple();
  });

  test('a hyperdrive login may use the compressor', async () => {
    const [row] = await sql`SELECT has_schema_privilege('hyperdrive_test', 'extensions', 'USAGE') AS allowed`;
    expect(row).toEqual({ allowed: true });
  });
});
