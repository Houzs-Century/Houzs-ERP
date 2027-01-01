import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_validate_account_fks_and_shipped_from_check.sql');

const validated = async (): Promise<Record<string, boolean>> => Object.fromEntries((await sql<{ conname: string; convalidated: boolean }[]>`
  SELECT conname, convalidated FROM pg_constraint
   WHERE connamespace = 'scm'::regnamespace AND contype IN ('f', 'c') ORDER BY conname`).map((r) => [r.conname, r.convalidated]));
const NONE = {
  delivery_order_items_shipped_from_object: false,
  journal_entry_lines_company_account_fk: false,
  payment_voucher_lines_company_debit_account_fk: false,
  payment_vouchers_company_credit_account_fk: false,
};
const ALL = Object.fromEntries(Object.keys(NONE).map((k) => [k, true]));

describePg('the four NOT VALID constraints are validated together or not at all', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      CREATE SCHEMA scm;
      CREATE TABLE scm.accounts (company_id bigint NOT NULL, account_code text NOT NULL, UNIQUE (company_id, account_code));
      CREATE TABLE scm.journal_entry_lines (id int PRIMARY KEY, company_id bigint, account_code text);
      CREATE TABLE scm.payment_vouchers (id int PRIMARY KEY, company_id bigint, credit_account_code text);
      CREATE TABLE scm.payment_voucher_lines (id int PRIMARY KEY, company_id bigint, debit_account_code text);
      CREATE TABLE scm.delivery_order_items (id int PRIMARY KEY, shipped_from jsonb);
      INSERT INTO scm.accounts VALUES (1, '100-0000'), (2, '100-0000');
      INSERT INTO scm.journal_entry_lines VALUES (1, 1, '100-0000'), (2, NULL, '999-9999');
      INSERT INTO scm.payment_vouchers VALUES (1, 2, '100-0000'), (2, 1, NULL);
      INSERT INTO scm.payment_voucher_lines VALUES (1, 1, '100-0000');
      INSERT INTO scm.delivery_order_items VALUES (1, NULL), (2, '{"lots":[]}');
    `);
  });
  const constrain = () => sql.unsafe(`
    ALTER TABLE scm.journal_entry_lines ADD CONSTRAINT journal_entry_lines_company_account_fk
      FOREIGN KEY (company_id, account_code) REFERENCES scm.accounts (company_id, account_code) ON DELETE RESTRICT NOT VALID;
    ALTER TABLE scm.payment_vouchers ADD CONSTRAINT payment_vouchers_company_credit_account_fk
      FOREIGN KEY (company_id, credit_account_code) REFERENCES scm.accounts (company_id, account_code) ON DELETE RESTRICT NOT VALID;
    ALTER TABLE scm.payment_voucher_lines ADD CONSTRAINT payment_voucher_lines_company_debit_account_fk
      FOREIGN KEY (company_id, debit_account_code) REFERENCES scm.accounts (company_id, account_code) ON DELETE RESTRICT NOT VALID;
    ALTER TABLE scm.delivery_order_items ADD CONSTRAINT delivery_order_items_shipped_from_object
      CHECK (shipped_from IS NULL OR jsonb_typeof(shipped_from) = 'object') NOT VALID;
  `);
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
    await sql.end();
  });

  test('clean rows: all four become validated, and a second run changes nothing', async () => {
    await constrain();
    expect(await validated()).toEqual(NONE);
    await apply();
    expect(await validated()).toEqual(ALL);
    await apply();
    expect(await validated()).toEqual(ALL);
  });

  test('one voucher line naming an unknown account stops the file and none is validated', async () => {
    await sql`INSERT INTO scm.payment_voucher_lines VALUES (2, 2, '404-0000')`;
    await constrain();
    await expect(apply()).rejects.toThrow(
      'Nothing was validated. Rows breaking a rule: journal lines 0, payment vouchers 0, voucher lines 1, delivery order lines 0.');
    expect(await validated()).toEqual(NONE);
  });

  test('one delivery line holding a list instead of an object stops the file the same way', async () => {
    await sql`INSERT INTO scm.delivery_order_items VALUES (3, '[]')`;
    await constrain();
    await expect(apply()).rejects.toThrow('delivery order lines 1.');
    expect(await validated()).toEqual(NONE);
  });
});
