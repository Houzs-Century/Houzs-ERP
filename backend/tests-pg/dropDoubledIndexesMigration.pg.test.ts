import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_drop_indexes_doubled_by_a_unique_index.sql');

const indexes = async (): Promise<string[]> => (await sql<{ indexname: string }[]>`
  SELECT indexname FROM pg_indexes WHERE schemaname = 'scm' ORDER BY 1`).map((r) => r.indexname);
const COPIES = [
  'acc_bank_lines_stmt', 'acc_settlement_rows_batch', 'idx_crew_do',
  'idx_delivery_day_locks_lookup', 'idx_pending_slip_session', 'idx_warehouse_racks_warehouse',
];

describePg('a plain index is dropped only while a unique index on the same columns stands', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      CREATE SCHEMA scm;
      CREATE TABLE scm.acc_bank_statement_lines (statement_id int, line_no int, memo text,
        CONSTRAINT acc_bank_line_once UNIQUE (statement_id, line_no));
      CREATE INDEX acc_bank_lines_stmt ON scm.acc_bank_statement_lines (statement_id, line_no);
      CREATE INDEX acc_bank_lines_memo ON scm.acc_bank_statement_lines (memo);
      CREATE TABLE scm.acc_settlement_rows (batch_id int, line_no int, CONSTRAINT acc_settlement_row_line UNIQUE (batch_id, line_no));
      CREATE INDEX acc_settlement_rows_batch ON scm.acc_settlement_rows (batch_id, line_no);
      CREATE TABLE scm.delivery_day_locks (company_id int, warehouse_id int, delivery_date date,
        CONSTRAINT delivery_day_locks_uq UNIQUE (company_id, warehouse_id, delivery_date));
      CREATE INDEX idx_delivery_day_locks_lookup ON scm.delivery_day_locks (company_id, warehouse_id, delivery_date);
      CREATE TABLE scm.delivery_order_crew (do_id int CONSTRAINT delivery_order_crew_do_id_key UNIQUE);
      CREATE INDEX idx_crew_do ON scm.delivery_order_crew (do_id);
      CREATE TABLE scm.pending_slip_uploads (upload_session_id text CONSTRAINT pending_slip_uploads_upload_session_id_unique UNIQUE);
      CREATE INDEX idx_pending_slip_session ON scm.pending_slip_uploads (upload_session_id);
      CREATE TABLE scm.warehouse_racks (warehouse_id int, rack text);
      CREATE UNIQUE INDEX warehouse_racks_warehouse_rack_key ON scm.warehouse_racks (warehouse_id, rack);
      CREATE INDEX idx_warehouse_racks_warehouse ON scm.warehouse_racks (warehouse_id, rack);
    `);
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
    await sql.end();
  });

  test('drops the six copies, keeps every unique index and every other index, and runs twice', async () => {
    const before = await indexes();
    await apply();
    expect(await indexes()).toEqual(before.filter((name) => !COPIES.includes(name)));
    expect(await indexes()).toContain('acc_bank_lines_memo');
    await expect(sql`INSERT INTO scm.delivery_order_crew VALUES (1), (1)`).rejects.toThrow('delivery_order_crew_do_id_key');
    await apply();
  });

  test('a copy whose unique twin is gone stops the file and nothing is dropped', async () => {
    await sql.unsafe('DROP INDEX scm.warehouse_racks_warehouse_rack_key');
    const before = await indexes();
    await expect(apply()).rejects.toThrow(
      'scm.idx_warehouse_racks_warehouse is not a copy of the unique index scm.warehouse_racks_warehouse_rack_key. Nothing was dropped.');
    expect(await indexes()).toEqual(before);
  });

  test('a copy on other columns, or in another order, is not taken for a copy', async () => {
    await sql.unsafe(`
      DROP INDEX scm.acc_settlement_rows_batch;
      CREATE INDEX acc_settlement_rows_batch ON scm.acc_settlement_rows (line_no, batch_id);
    `);
    const before = await indexes();
    await expect(apply()).rejects.toThrow('scm.acc_settlement_rows_batch is not a copy');
    expect(await indexes()).toEqual(before);
  });

  test('a twin that covers only some rows does not count', async () => {
    await sql.unsafe(`
      ALTER TABLE scm.delivery_order_crew DROP CONSTRAINT delivery_order_crew_do_id_key;
      CREATE UNIQUE INDEX delivery_order_crew_do_id_key ON scm.delivery_order_crew (do_id) WHERE do_id > 0;
    `);
    const before = await indexes();
    await expect(apply()).rejects.toThrow('scm.idx_crew_do is not a copy');
    expect(await indexes()).toEqual(before);
  });
});
