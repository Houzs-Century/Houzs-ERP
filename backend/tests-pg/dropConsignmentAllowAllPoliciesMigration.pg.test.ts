import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_drop_consignment_allow_all_policies.sql');

const TABLES: Array<[string, string]> = [
  ['consignment_sales_orders', 'cso_all'], ['consignment_sales_order_items', 'csoi_all'], ['consignment_sales_order_payments', 'csop_all'],
  ['consignment_delivery_orders', 'cdo_all'], ['consignment_delivery_order_items', 'cdoi_all'], ['consignment_delivery_order_payments', 'cdop_all'],
  ['consignment_delivery_returns', 'cdr_all'], ['consignment_delivery_return_items', 'cdri_all'],
  ['purchase_consignment_orders', 'pco_all'], ['purchase_consignment_order_items', 'pcoi_all'],
  ['purchase_consignment_receives', 'pcr_all'], ['purchase_consignment_receive_items', 'pcri_all'],
  ['purchase_consignment_returns', 'pcret_all'], ['purchase_consignment_return_items', 'pcreti_all'],
];
const policies = async (): Promise<string[]> => (await sql<{ name: string }[]>`
  SELECT tablename || '.' || policyname AS name FROM pg_policies WHERE schemaname = 'scm' ORDER BY 1`).map((r) => r.name);
const rowSecurityOff = async (): Promise<string[]> => (await sql<{ relname: string }[]>`
  SELECT relname FROM pg_class WHERE relnamespace = 'scm'::regnamespace AND relkind = 'r' AND NOT relrowsecurity ORDER BY 1`).map((r) => r.relname);

let madeRole = false;

describePg('the allow-everything policies on the consignment tables are dropped where nobody can use them', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    madeRole = (await sql`SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'`).length === 0;
    if (madeRole) await sql.unsafe('CREATE ROLE authenticated NOLOGIN');
  });
  beforeEach(async () => {
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      CREATE SCHEMA scm;
      ${TABLES.map(([table, policy]) => `
        CREATE TABLE scm.${table} (id int PRIMARY KEY);
        ALTER TABLE scm.${table} ENABLE ROW LEVEL SECURITY;
        CREATE POLICY ${policy} ON scm.${table} FOR ALL TO authenticated USING (true) WITH CHECK (true);`).join('')}
      CREATE TABLE scm.delivery_orders (id int PRIMARY KEY);
      ALTER TABLE scm.delivery_orders ENABLE ROW LEVEL SECURITY;
      CREATE POLICY do_all ON scm.delivery_orders FOR ALL TO authenticated USING (true) WITH CHECK (true);
      INSERT INTO scm.consignment_sales_orders VALUES (1);
    `);
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
    if (madeRole) await sql.unsafe('DROP ROLE authenticated');
    await sql.end();
  });

  test('drops the 14, keeps row security on, keeps other tables\' policies and every row, and runs twice', async () => {
    await apply();
    expect(await policies()).toEqual(['delivery_orders.do_all']);
    expect(await rowSecurityOff()).toEqual([]);
    expect(await sql`SELECT id FROM scm.consignment_sales_orders`).toHaveLength(1);
    await apply();
  });

  test('a table the authenticated role can reach keeps its policy', async () => {
    await sql.unsafe('GRANT USAGE ON SCHEMA scm TO authenticated; GRANT SELECT ON scm.purchase_consignment_orders TO authenticated;');
    await apply();
    expect(await policies()).toEqual(['delivery_orders.do_all', 'purchase_consignment_orders.pco_all']);
    const seen = await sql.begin(async (tx) => {
      await tx.unsafe('SET LOCAL ROLE authenticated');
      return (await tx`SELECT count(*)::int AS n FROM scm.purchase_consignment_orders`)[0]!.n;
    });
    expect(seen).toBe(0);
  });

  test('a right on the table without a right on the schema reaches nothing, so the policy goes', async () => {
    await sql.unsafe('GRANT SELECT ON scm.purchase_consignment_orders TO authenticated');
    await apply();
    expect(await policies()).toEqual(['delivery_orders.do_all']);
  });
});
