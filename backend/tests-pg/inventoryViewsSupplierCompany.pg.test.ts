import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const dir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(suffix));
  expect(files).toHaveLength(1);
  return readFile(join(dir, files[0]!), 'utf8');
}

describePg('the stock list shows the main supplier of its own company', () => {
  let sql: Sql;
  let views = '';

  beforeAll(async () => {
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    views = await migrationSql('_inventory_views_supplier_company.sql');
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      CREATE SCHEMA scm;
      CREATE TYPE scm.mfg_product_status AS ENUM ('ACTIVE', 'INACTIVE');
      CREATE TABLE scm.mfg_products (code text, name text, category text, size_label text, base_price_sen int, price1_sen int, branding text, barcode text, status scm.mfg_product_status DEFAULT 'ACTIVE', company_id bigint);
      CREATE TABLE scm.warehouses (id int, code text, name text, is_active boolean DEFAULT true, company_id bigint);
      CREATE TABLE scm.inventory_balances (warehouse_id int, item_code text, qty numeric, last_movement_at timestamptz, company_id bigint);
      CREATE TABLE scm.inventory_lots (warehouse_id int, item_code text, qty_remaining int, unit_cost_sen int, company_id bigint);
      CREATE TABLE scm.suppliers (id int, code text, name text, company_id bigint);
      CREATE TABLE scm.supplier_material_bindings (item_code text, supplier_id int, unit_price_sen int, is_main_supplier boolean, company_id bigint);
      INSERT INTO scm.mfg_products (code, name, company_id) VALUES ('ZZ-1', 'zz', 1), ('ZZ-1', 'zz', 2), ('ZZ-2', 'zz', 2);
      INSERT INTO scm.warehouses (id, code, name, company_id) VALUES (1, 'A', 'A', 1), (2, 'B', 'B', 2);
      INSERT INTO scm.suppliers VALUES (1, 'S1', 'One', 1), (2, 'S2', 'Two', 2);
      INSERT INTO scm.supplier_material_bindings VALUES ('ZZ-1', 1, 900, true, 1), ('ZZ-1', 2, 100, true, 2), ('ZZ-2', 1, 500, true, 1);`);
    await sql.unsafe(views);
  });

  afterAll(async () => {
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
    await sql.end();
  });

  const EXPECTED = [['1', 'ZZ-1', 'S1', 900], ['2', 'ZZ-1', 'S2', 100], ['2', 'ZZ-2', null, null]];

  test.each(['v_inventory_product_totals', 'v_inventory_all_skus'])('%s', async (view) => {
    const rows = await sql.unsafe(`SELECT company_id, item_code, main_supplier_code, main_supplier_price_sen FROM scm.${view} ORDER BY 1, 2`);
    expect(rows.map((r) => [r.company_id, r.item_code, r.main_supplier_code, r.main_supplier_price_sen])).toEqual(EXPECTED);
  });

  test('the columns are the ones the live views have, in order', async () => {
    const live = await migrationSql('_scm_inventory_product_totals_barcode.sql');
    const names = async () => (await sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'scm' AND table_name LIKE 'v_inventory%' ORDER BY table_name, ordinal_position`).map((r) => `${String(r.table_name)}.${String(r.column_name)}`);
    const after = await names();
    await sql.unsafe('DROP VIEW scm.v_inventory_product_totals');
    await sql.unsafe(live);
    expect(await names()).toEqual(after);
    await sql.unsafe(views);
  });
});
