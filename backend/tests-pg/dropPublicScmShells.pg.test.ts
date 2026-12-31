import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);

async function applyMigration(): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_drop_public_scm_shells.sql'));
  if (files.length !== 1) throw new Error(`expected one *_drop_public_scm_shells.sql, found ${files.length}`);
  const statements = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await sql.begin(async (tx) => { for (const s of statements) await tx.unsafe(s); });
}

const tables = async (): Promise<string[]> => (await sql<{ name: string }[]>`
  SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'v') AND n.nspname IN ('public', 'scm') ORDER BY 1`).map((r) => r.name);

describePg('the empty public copies of scm tables are dropped, and only those', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
      CREATE SCHEMA scm;
      CREATE TABLE scm.grns (id int PRIMARY KEY);
      CREATE TABLE scm.inventory_movements (id int PRIMARY KEY);
      CREATE TABLE scm.supplier_material_bindings (id int PRIMARY KEY);
      INSERT INTO scm.grns VALUES (1);
      CREATE TABLE public.grns (id int PRIMARY KEY);
      CREATE TABLE public.inventory_movements (id int PRIMARY KEY, qty int);
      CREATE VIEW public.inventory_balances AS SELECT sum(qty) AS qty FROM public.inventory_movements;
      CREATE TABLE public.supplier_material_bindings (id int PRIMARY KEY);
      CREATE TABLE public.mfg_purchase_order_items (
        id int PRIMARY KEY,
        binding_id int CONSTRAINT mfg_purchase_order_items_binding_id_fkey REFERENCES public.supplier_material_bindings(id)
      );
      CREATE TABLE public.sales_orders (id int PRIMARY KEY);
    `);
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await sql.end();
  });

  test('drops the copies and their view, keeps scm and every other public table', async () => {
    await applyMigration();
    expect(await tables()).toEqual([
      'public.mfg_purchase_order_items', 'public.sales_orders', 'scm.grns', 'scm.inventory_movements', 'scm.supplier_material_bindings',
    ]);
    expect(await sql`SELECT id FROM scm.grns`).toHaveLength(1);
    await applyMigration();
  });

  test('one row in one copy stops the file and nothing is dropped', async () => {
    const before = await tables();
    await sql`INSERT INTO public.supplier_material_bindings VALUES (1)`;
    await expect(applyMigration()).rejects.toThrow('public.supplier_material_bindings has rows. Nothing was dropped.');
    expect(await tables()).toEqual(before);
  });

  test('a table with no scm twin is not taken for a copy', async () => {
    const before = await tables();
    await sql.unsafe('ALTER TABLE scm.grns RENAME TO grns_moved');
    await expect(applyMigration()).rejects.toThrow('scm.grns does not exist');
    expect(await tables()).toEqual(before.map((t) => (t === 'scm.grns' ? 'scm.grns_moved' : t)));
  });
});
