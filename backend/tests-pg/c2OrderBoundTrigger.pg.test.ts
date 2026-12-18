import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

/* Owner 2026-12-17 「确保是今天的SO 开始」: only a 2990 order CREATED from 2026-12-17 MYT binds its
 * bedframe / sofa lines. Runs the real 20261217T1700 migration against postgres:16; skipped without
 * TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
let sql: Sql;

async function migration(): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_scm_c2_order_bound.sql'));
  if (files.length !== 1) throw new Error(`expected one *_scm_c2_order_bound.sql, found ${files.length}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

async function line(docNo: string, id: string): Promise<boolean> {
  await sql`INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id) VALUES (${id}, ${docNo}, 2)`;
  const [r] = await sql`SELECT c2_order_bound FROM scm.mfg_sales_order_items WHERE id = ${id}`;
  return r!.c2_order_bound as boolean;
}

describePg('c2_order_bound: the sales order own creation decides (owner 2026-12-17)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG tests refuse a non-local TEST_DATABASE_URL');
    if (parsed.pathname !== '/houzs_test') throw new Error('PG tests require the disposable houzs_test database');
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      DROP TABLE IF EXISTS scm.mfg_sales_order_items, scm.mfg_sales_orders CASCADE;
      CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), so_date date);
      CREATE TABLE scm.mfg_sales_order_items (id text PRIMARY KEY, doc_no text NOT NULL, company_id bigint);
      INSERT INTO scm.mfg_sales_orders (doc_no, company_id, created_at, so_date) VALUES
        ('NEW', 2, '2026-12-16 16:00:00+00', '2026-12-17'),
        ('OLD', 2, '2026-12-16 15:59:59+00', '2026-12-16'),
        ('HOUZS', 1, '2026-12-20 03:00:00+00', '2026-12-20'),
        ('IMPORTED', 2, '2026-12-20 03:00:00+00', '2026-11-02');
      INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id) VALUES ('old-before', 'OLD', 2);
    `);
    await sql.unsafe(await migration());
  });
  afterAll(async () => { await sql?.end(); });

  test('a 2990 order created at 00:00 MYT on 2026-12-17 binds', async () => {
    expect(await line('NEW', 'n1')).toBe(true);
  });
  test('a 2990 order created one second earlier stays pooled', async () => {
    expect(await line('OLD', 'o1')).toBe(false);
  });
  test('a new line added today to an old 2990 order stays pooled, and the old line is not backfilled', async () => {
    expect(await line('OLD', 'o2')).toBe(false);
    const [r] = await sql`SELECT c2_order_bound FROM scm.mfg_sales_order_items WHERE id = 'old-before'`;
    expect(r!.c2_order_bound).toBe(false);
  });
  test('Houzs never carries the 2990 flag', async () => {
    expect(await line('HOUZS', 'h1')).toBe(false);
  });
  test('an old 2990 order imported today (older so_date) stays pooled', async () => {
    expect(await line('IMPORTED', 'i1')).toBe(false);
  });
  test('re-running the migration changes nothing', async () => {
    await sql.unsafe(await migration());
    const rows = await sql`SELECT id, c2_order_bound FROM scm.mfg_sales_order_items ORDER BY id`;
    expect(rows.filter((r) => r.c2_order_bound).map((r) => r.id)).toEqual(['n1']);
  });
});
