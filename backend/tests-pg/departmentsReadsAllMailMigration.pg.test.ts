import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

/* Security audit ERP-10 (2026-12-15): Mail Center's company-wide reader is now
 * the departments.reads_all_mail flag, not the name. The backfill must tick
 * exactly the departments named Management today, so nobody's mail changes on
 * deploy, and a re-run must never re-tick one. Own schema; SKIPPED without
 * TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const SCHEMA = 'dept_mail_test';

async function migrationSql(): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_departments_reads_all_mail.sql'));
  if (files.length !== 1) throw new Error(`expected one migration, found ${files.length}`);
  return (await readFile(join(migrationsDir, files[0]!), 'utf8'))
    .replaceAll('public.', `${SCHEMA}.`)
    .replaceAll("table_schema = 'public'", `table_schema = '${SCHEMA}'`);
}

let sql: Sql;
const flags = async () =>
  Object.fromEntries((await sql.unsafe(`SELECT name, reads_all_mail FROM ${SCHEMA}.departments ORDER BY id`)).map((r) => [r.name, r.reads_all_mail]));

describePg('departments.reads_all_mail backfill (real postgres)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    }
    sql = postgres(url, { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TABLE ${SCHEMA}.departments (id serial PRIMARY KEY, name text NOT NULL UNIQUE);
      INSERT INTO ${SCHEMA}.departments (name) VALUES ('Sales'), (' Management '), ('Management Trainees');
    `);
  });
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql.end();
  });

  test('ticks only the department named Management', async () => {
    await sql.unsafe(await migrationSql());
    expect(await flags()).toEqual({ Sales: 0, ' Management ': 1, 'Management Trainees': 0 });
  });

  test('a re-run never re-ticks a department unticked since', async () => {
    await sql.unsafe(`UPDATE ${SCHEMA}.departments SET reads_all_mail = 0`);
    await sql.unsafe(await migrationSql());
    expect(await flags()).toEqual({ Sales: 0, ' Management ': 0, 'Management Trainees': 0 });
  });
});
