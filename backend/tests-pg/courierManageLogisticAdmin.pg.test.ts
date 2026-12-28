import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { isValidPositionCapability } from '../src/services/positionCapabilities';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const SCHEMA = 'courier_tick_test';

async function migrationSql(): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_courier_manage_logistic_admin.sql'));
  if (files.length !== 1) throw new Error(`expected one migration, found ${files.length}`);
  return (await readFile(join(migrationsDir, files[0]!), 'utf8')).replaceAll('public.', `${SCHEMA}.`);
}

let sql: Sql;
const grants = async () =>
  (await sql.unsafe(`SELECT p.slug, c.capability FROM ${SCHEMA}.position_capabilities c JOIN ${SCHEMA}.positions p ON p.id = c.position_id ORDER BY 1, 2`))
    .map((r) => `${r.slug}:${r.capability}`);

describePg('Logistic Admin starts with Courier manage (real postgres)', () => {
  beforeAll(async () => {
    const { hostname } = new URL(url);
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
      throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    }
    sql = postgres(url, { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TABLE ${SCHEMA}.positions (id serial PRIMARY KEY, slug text NOT NULL UNIQUE);
      CREATE TABLE ${SCHEMA}.position_capabilities (
        position_id integer NOT NULL REFERENCES ${SCHEMA}.positions(id), capability text NOT NULL, PRIMARY KEY (position_id, capability));
      INSERT INTO ${SCHEMA}.positions (slug) VALUES ('logistic'), ('storekeeper'), ('sales_executive');
      INSERT INTO ${SCHEMA}.position_capabilities VALUES (1, 'scm.do.load');
    `);
  });
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql.end();
  });

  test('only Logistic Admin gets it, its other ticks stay, and a second run changes nothing', async () => {
    const expected = ['logistic:scm.do.courier_manage', 'logistic:scm.do.load'];
    await sql.unsafe(await migrationSql());
    expect(await grants()).toEqual(expected);
    await sql.unsafe(await migrationSql());
    expect(await grants()).toEqual(expected);
    expect(isValidPositionCapability('scm.do.courier_manage')).toBe(true);
  });
});
