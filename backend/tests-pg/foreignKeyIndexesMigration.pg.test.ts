import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_foreign_key_indexes.sql');

const foreignKeysWithNoIndex = async (): Promise<string[]> => (await sql<{ conname: string }[]>`
  SELECT c.conname FROM pg_constraint c
   WHERE c.contype = 'f' AND c.connamespace = 'scm'::regnamespace
     AND NOT EXISTS (
       SELECT 1 FROM pg_index i
        WHERE i.indrelid = c.conrelid AND i.indisvalid AND i.indpred IS NULL
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] <@ c.conkey)
   ORDER BY 1`).map((r) => r.conname);

describePg('every foreign key the audit named gets an index', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      CREATE SCHEMA scm;
      CREATE TABLE scm.companies (id bigint PRIMARY KEY);
      CREATE TABLE scm.staff (id uuid PRIMARY KEY);
      CREATE TABLE scm.warehouses (id uuid PRIMARY KEY);
      CREATE TABLE scm.accounts (company_id bigint NOT NULL, account_code text NOT NULL, UNIQUE (company_id, account_code));
      CREATE TABLE scm.journal_entries (id int PRIMARY KEY,
        created_by uuid CONSTRAINT journal_entries_created_by_staff_id_fk REFERENCES scm.staff (id) ON DELETE SET NULL,
        posted_by uuid CONSTRAINT journal_entries_posted_by_staff_id_fk REFERENCES scm.staff (id) ON DELETE SET NULL);
      CREATE TABLE scm.journal_entry_lines (id int PRIMARY KEY, company_id bigint, account_code text,
        CONSTRAINT journal_entry_lines_company_account_fk FOREIGN KEY (company_id, account_code)
          REFERENCES scm.accounts (company_id, account_code) ON DELETE RESTRICT);
      CREATE INDEX idx_jel_account ON scm.journal_entry_lines (account_code);
      CREATE INDEX idx_journal_entry_lines_company_id ON scm.journal_entry_lines (company_id);
      CREATE TABLE scm.mfg_sales_order_items (id int PRIMARY KEY,
        warehouse_id uuid CONSTRAINT mfg_sales_order_items_warehouse_id_warehouses_id_fk REFERENCES scm.warehouses (id) ON DELETE SET NULL);
      CREATE TABLE scm.lorry_positions (id int PRIMARY KEY,
        company_id bigint CONSTRAINT lorry_positions_company_id_fkey REFERENCES scm.companies (id));
    `);
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
    await sql.end();
  });

  test('the five keys start uncovered and end covered; a second run adds nothing', async () => {
    expect(await foreignKeysWithNoIndex()).toEqual([
      'journal_entries_created_by_staff_id_fk', 'journal_entries_posted_by_staff_id_fk', 'journal_entry_lines_company_account_fk',
      'lorry_positions_company_id_fkey', 'mfg_sales_order_items_warehouse_id_warehouses_id_fk',
    ]);
    await apply();
    expect(await foreignKeysWithNoIndex()).toEqual([]);
    const count = async () => (await sql`SELECT 1 FROM pg_indexes WHERE schemaname = 'scm'`).length;
    const after = await count();
    await apply();
    expect(await count()).toBe(after);
  });
});
