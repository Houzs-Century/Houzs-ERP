import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* EXECUTES *_scm_vp_retail_prices.sql and *_scm_vp_resend_2990_orders.sql: 2990's
 * retail price list as the Venture Portal receives it — never a cost, never
 * another company's — and which orders are queued to be sent again.
 * Every cost in the fixture is 777xx, so one search proves none got out. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const HOUZS = 1;
const CO = 2;
type Obj = { [k: string]: unknown };
let sql: Sql;
let madeCompanies = false;

async function applyMigration(suffix: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix} migration, found ${files.length}`);
  const stmts = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await sql.begin(async (tx) => { for (const st of stmts) await tx.unsafe(st); });
}

const DROP_FIXTURE = `
  DROP TABLE IF EXISTS scm.venture_portal_retail_state, scm.venture_portal_outbox CASCADE;
  DROP FUNCTION IF EXISTS scm.vp_retail_snapshot(bigint), scm.vp_retail_digest(bigint), scm.vp_build_retail(bigint) CASCADE;
  DROP VIEW IF EXISTS scm.mfg_sales_orders_with_payment_totals CASCADE;
  DROP TABLE IF EXISTS scm.mfg_products, scm.product_models, scm.pos_sofa_combos, scm.special_addons,
    scm.fabric_tier_addon_config, scm.model_fabric_tier_overrides, scm.compartment_fabric_tier_overrides,
    scm.maintenance_config_history, scm.mfg_sales_orders CASCADE;
`;
const build = async (co: number) => (await sql`SELECT scm.vp_build_retail(${co}::bigint) AS b`)[0]!.b as Obj | null;
const digest = async (co: number) => (await sql`SELECT scm.vp_retail_digest(${co}::bigint) AS d`)[0]!.d as string | null;
const list = (b: Obj | null, k: string) => (b?.[k] ?? []) as Obj[];

describePg('2990`s retail prices for the Venture Portal', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
    madeCompanies = (await sql`SELECT to_regclass('public.companies') IS NULL AS missing`)[0]!.missing as boolean;
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm; ${DROP_FIXTURE}
      ${madeCompanies ? 'CREATE TABLE public.companies (id bigint PRIMARY KEY, code text UNIQUE, name text);' : ''}
      INSERT INTO public.companies (id, code, name) VALUES (1, 'HOUZS', 'Houzs'), (2, '2990', '2990') ON CONFLICT DO NOTHING;
      CREATE TABLE scm.product_models (id uuid PRIMARY KEY, name text, active boolean NOT NULL DEFAULT true, company_id bigint);
      CREATE TABLE scm.mfg_products (id text PRIMARY KEY, code text, name text, category text, base_model text, size_label text, model_id uuid,
        status text, pos_active boolean, sell_price_sen integer, pwp_price_sen integer, cost_price_sen integer, base_price_sen integer,
        price1_sen integer, seat_height_prices jsonb, company_id bigint);
      CREATE TABLE scm.pos_sofa_combos (id uuid PRIMARY KEY, company_id bigint, base_model text, modules jsonb, accessories jsonb NOT NULL DEFAULT '[]',
        tier text, selling_prices_by_height jsonb, pwp_prices_by_height jsonb, label text, effective_from date, deleted_at timestamptz, created_at timestamptz DEFAULT now());
      CREATE TABLE scm.special_addons (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text, label text, selling_price_sen integer, cost_price_sen integer,
        option_groups jsonb, compartment_prices jsonb NOT NULL DEFAULT '[]', active boolean, company_id bigint);
      CREATE TABLE scm.fabric_tier_addon_config (id integer, company_id bigint, sofa_tier2_delta integer, sofa_tier3_delta integer, bedframe_tier2_delta integer, bedframe_tier3_delta integer);
      CREATE TABLE scm.model_fabric_tier_overrides (model_id text, company_id bigint, tier2_delta integer, tier3_delta integer);
      CREATE TABLE scm.compartment_fabric_tier_overrides (compartment_id text, company_id bigint, tier2_delta integer, tier3_delta integer);
      CREATE TABLE scm.maintenance_config_history (id text PRIMARY KEY, scope text, config jsonb, effective_from date, created_at timestamptz DEFAULT now(), company_id bigint);
      CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint);
      CREATE TABLE scm.venture_portal_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), doc_no text NOT NULL, op text NOT NULL, status text NOT NULL DEFAULT 'pending',
        portal_outcome text, sent_at timestamptz, created_at timestamptz DEFAULT now());
      CREATE UNIQUE INDEX ON scm.venture_portal_outbox (doc_no) WHERE status = 'pending';

      INSERT INTO scm.product_models VALUES ('00000000-0000-4000-8000-000000000001', 'Boaat', true, 2), ('00000000-0000-4000-8000-000000000002', 'Gone', false, 2);
      INSERT INTO scm.mfg_products (id, code, name, category, base_model, size_label, model_id, status, pos_active, sell_price_sen, pwp_price_sen, cost_price_sen, base_price_sen, price1_sen, seat_height_prices, company_id) VALUES
        ('a', 'BOAAT-2A', 'SOFA 2A', 'SOFA', 'BOAAT', NULL, '00000000-0000-4000-8000-000000000001', 'ACTIVE', true, NULL, 0, 77701, 77702, 77703,
          '[{"height":"24","tier":"PRICE_1","priceSen":77704,"sellingPriceSen":199000},{"height":"28","tier":"PRICE_1","priceSen":77705}]', 2),
        ('b', 'AKKA (K)', 'AKKA', 'MATTRESS', NULL, 'KING', NULL, 'ACTIVE', true, 299000, 0, 77706, 77707, NULL, NULL, 2),
        ('c', 'GONE', 'GONE', 'BEDFRAME', NULL, NULL, '00000000-0000-4000-8000-000000000002', 'ACTIVE', true, 100000, 0, 77708, NULL, NULL, '{}', 2),
        ('d', 'HOUZS-1', 'HOUZS', 'SOFA', NULL, NULL, NULL, 'ACTIVE', true, 123400, 0, 77709, NULL, NULL, NULL, 1);
      INSERT INTO scm.pos_sofa_combos (id, company_id, base_model, modules, tier, selling_prices_by_height, pwp_prices_by_height, effective_from, deleted_at) VALUES
        ('00000000-0000-4000-8000-0000000000a1', 2, 'BOAAT', '[["2A"],["L"]]', 'PRICE_1', '{"24": 299000}', '{"24": 55500}', '2026-01-01', NULL),
        ('00000000-0000-4000-8000-0000000000a2', 2, 'BOAAT', '[["L"],["2A"]]', 'PRICE_1', '{"24": 309000}', '{}', '2026-06-01', NULL),
        ('00000000-0000-4000-8000-0000000000a3', 2, 'BOAAT', '[["2A"],["L"]]', 'PRICE_1', '{"24": 999000}', '{}', '2999-01-01', NULL),
        ('00000000-0000-4000-8000-0000000000a4', 2, 'BOAAT', '[["1S"]]', 'PRICE_1', '{"24": 888000}', '{}', '2026-01-01', now());
      INSERT INTO scm.special_addons (code, label, selling_price_sen, cost_price_sen, option_groups, compartment_prices, active, company_id) VALUES
        ('LATEX', 'Latex Seat', 49000, 77710, '[{"label":"Side","choices":[{"label":"Both","extraSen":10000,"costSen":77711},{"label":"One","extraSen":0}]}]', '[{"compartment":"CNR","sellingPriceSen":99000}]', true, 2),
        ('OLD', 'Old add-on', 1000, 77712, NULL, '[]', false, 2);
      INSERT INTO scm.fabric_tier_addon_config VALUES (1, 1, 1, 1, 1, 1), (2, 2, 190, 290, 0, 0);
      INSERT INTO scm.compartment_fabric_tier_overrides VALUES ('CNR', 2, 250, 500), ('CNR', 1, 9, 9);
      INSERT INTO scm.maintenance_config_history (id, scope, config, effective_from, company_id) VALUES
        ('m1', 'master', '{"legHeights":[{"value":"6\\"","priceSen":77713,"sellingPriceSen":5000},{"value":"4\\"","priceSen":77714},"2\\""]}', '2026-01-01', 2);

      INSERT INTO scm.mfg_sales_orders VALUES ('2990-SO-1', 2), ('2990-SO-2', 2), ('2990-SO-3', 2), ('2990-SO-4', 2), ('2990-SO-5', 2), ('HC-SO-1', 1);
      INSERT INTO scm.venture_portal_outbox (doc_no, op, status, portal_outcome, sent_at) VALUES
        ('2990-SO-1', 'INSERT', 'sent', 'skipped', '2026-12-10 01:00+00'),
        ('2990-SO-2', 'INSERT', 'sent', 'skipped', '2026-12-10 01:00+00'), ('2990-SO-2', 'UPDATE', 'sent', 'skipped', '2026-12-15 01:00+00'),
        ('2990-SO-3', 'INSERT', 'sent', 'applied', '2026-12-10 01:00+00'),
        ('2990-SO-4', 'INSERT', 'sent', 'skipped', '2026-12-10 01:00+00'), ('2990-SO-4', 'UPDATE', 'pending', NULL, NULL),
        ('HC-SO-1', 'INSERT', 'sent', 'skipped', '2026-12-10 01:00+00');
    `);
    await applyMigration('_scm_vp_retail_prices.sql');
    await applyMigration('_scm_vp_retail_prices.sql');
    await applyMigration('_scm_vp_resend_2990_orders.sql');
    await applyMigration('_scm_vp_resend_2990_orders.sql');
  });

  afterAll(async () => {
    await sql.unsafe(`${DROP_FIXTURE} ${madeCompanies ? 'DROP TABLE IF EXISTS public.companies CASCADE;' : ''}`);
    await sql.end({ timeout: 5 });
  });

  test('every SKU of 2990 at its selling price, and whether the POS lists it', async () => {
    expect(list(await build(CO), 'products')).toEqual([
      { id: 'a', code: 'BOAAT-2A', name: 'SOFA 2A', category: 'SOFA', baseModel: 'BOAAT', modelId: '00000000-0000-4000-8000-000000000001', onSale: true,
        seatPrices: [{ height: '24', tier: 'PRICE_1', priceSen: 199000 }] },
      { id: 'b', code: 'AKKA (K)', name: 'AKKA', category: 'MATTRESS', size: 'KING', onSale: true, priceSen: 299000 },
      { id: 'c', code: 'GONE', name: 'GONE', category: 'BEDFRAME', modelId: '00000000-0000-4000-8000-000000000002', onSale: false, priceSen: 100000 },
    ]);
  });

  test('a sofa set is the version in force today, whatever order its modules were typed in', async () => {
    expect(list(await build(CO), 'combos').map((c) => [c.id, c.pricesSen])).toEqual([['00000000-0000-4000-8000-0000000000a2', { 24: 309000 }]]);
  });

  test('the add-ons: whole ringgit become sen, a free one is not listed', async () => {
    const b = await build(CO);
    expect(list(b, 'fabric')).toEqual([
      { on: 'sofa', tier: 'PRICE_2', priceSen: 19000 }, { on: 'sofa', tier: 'PRICE_3', priceSen: 29000 },
      { on: 'sofa with', ref: 'CNR', tier: 'PRICE_2', priceSen: 25000 }, { on: 'sofa with', ref: 'CNR', tier: 'PRICE_3', priceSen: 50000 },
    ]);
    expect(list(b, 'extras')).toEqual([
      { group: 'legHeights', label: '6"', priceSen: 5000 }, { group: 'special', label: 'Latex Seat', priceSen: 49000 },
      { group: 'special', label: 'Latex Seat', when: 'Both', priceSen: 10000 }, { group: 'special', label: 'Latex Seat', when: 'with CNR', priceSen: 99000 },
    ]);
  });

  test('no cost and no promotion price leaves, and no other company has a list', async () => {
    expect(JSON.stringify(await build(CO))).not.toMatch(/777\d\d|55500|cost|pwp/i);
    expect(await build(HOUZS)).toBeNull();
    expect(await digest(HOUZS)).toBeNull();
  });

  test('the digest moves with a retail price and not with a cost', async () => {
    const d = await digest(CO);
    const snap = (await sql`SELECT scm.vp_retail_snapshot(${CO}::bigint) AS s`)[0]!.s as { digest: string; body: Obj };
    expect(snap.digest).toBe(d);
    expect(snap.body.snapshotAt).toBeTruthy();
    await sql`UPDATE scm.mfg_products SET cost_price_sen = 1, base_price_sen = 1 WHERE company_id = 2`;
    expect(await digest(CO)).toBe(d);
    await sql`UPDATE scm.mfg_products SET sell_price_sen = 289000 WHERE id = 'b'`;
    expect(await digest(CO)).not.toBe(d);
  });

  test('queued again: only a 2990 order last answered `skipped` before the portal kept them, behind live rows', async () => {
    const rows = await sql`SELECT doc_no, op FROM scm.venture_portal_outbox WHERE status = 'pending' ORDER BY doc_no`;
    expect(rows.map((r) => [r.doc_no, r.op])).toEqual([['2990-SO-1', 'RECONCILE'], ['2990-SO-4', 'UPDATE']]);
  });

  test('nobody but the service role may call the builders', async () => {
    const rows = await sql`SELECT COALESCE(p.proacl::text, '') AS acl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'scm' AND p.proname IN ('vp_build_retail', 'vp_retail_digest', 'vp_retail_snapshot')`;
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(String(r.acl)).not.toMatch(/(^|[{,])=/);
  });
});
