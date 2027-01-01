import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* EXECUTES *_scm_vp_retail_prices.sql, *_scm_vp_retail_levels.sql,
 * *_scm_vp_retail_promotions.sql and *_scm_vp_resend_2990_orders.sql: 2990's retail price list as the Venture Portal
 * receives it — never a cost, never another company's — and which orders are
 * queued to be sent again.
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
    scm.maintenance_config_history, scm.mfg_sales_orders, scm.fabric_trackings, scm.fabric_library, scm.fabric_colours,
    scm.pwp_rules, scm.free_item_campaigns, scm.model_default_free_gifts, scm.special_delivery_fee_rules, scm.delivery_fee_config, scm.addons CASCADE;
`;
const build = async (co: number) => (await sql`SELECT scm.vp_build_retail(${co}::bigint) AS b`)[0]!.b as Obj | null;
const digest = async (co: number) => (await sql`SELECT scm.vp_retail_digest(${co}::bigint) AS d`)[0]!.d as string | null;
const list = (b: Obj | null, k: string) => (b?.[k] ?? []) as Obj[];
const levels = (b: Obj | null, id: string) => list(b, 'products').find((p) => p.id === id)?.levelPrices;
const combo = (b: Obj | null, id: string) => list(b, 'combos').find((c) => String(c.id).endsWith(id))!;
const ADDED = { body: ['fabrics', 'promotions', 'delivery', 'orderAddOns'], product: ['levelPrices'], combo: ['pickOrder', 'includes', 'levelPricesSen', 'levelPwpPricesSen'] };
const without = (o: Obj, keys: string[]): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const asSentBefore = (b: Obj | null) => ({
  ...without(b ?? {}, ADDED.body),
  products: list(b, 'products').map((p) => without(p, ADDED.product)),
  combos: list(b, 'combos').map((c) => without(c, ADDED.combo)),
});
/** Every key in the body, as a path: a seat height and a price level are data, so they read as one. */
const keyPaths = (v: unknown, at = ''): string[] => {
  if (Array.isArray(v)) return v.flatMap((x) => keyPaths(x, `${at}[]`));
  if (v === null || typeof v !== 'object') return [at];
  const data = /(pricesSen|PricesSen)$/.test(at) || /PricesSen\.\*$/.test(at);
  return Object.entries(v).flatMap(([k, x]) => keyPaths(x, `${at}.${data ? '*' : k}`));
};
let before: Obj | null = null;
let withLevels: Obj | null = null;
const model = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
/** One Model of each kind on the POS, one off it, and rules of every shape the POS can save. */
const PROMOTIONS = `
  INSERT INTO scm.product_models (id, name, active, company_id, category) VALUES ('${model(1)}', 'MATT ONE', true, 2, 'MATTRESS'), ('${model(2)}', 'BED ONE', true, 2, 'BEDFRAME'), ('${model(3)}', 'BED OFF', true, 2, 'BEDFRAME'),
    ('${model(4)}', 'SOFA ONE', true, 2, 'SOFA'), ('${model(5)}', 'PILLOW', true, 2, 'ACCESSORY');
  INSERT INTO scm.mfg_products (id, code, name, category, model_id, status, pos_active, cost_price_sen, company_id) VALUES ('p1', 'M1-(K)', 'MATT ONE K', 'MATTRESS', '${model(1)}', 'ACTIVE', true, 77740, 2), ('p2', 'B1-(K)', 'BED ONE K', 'BEDFRAME', '${model(2)}', 'ACTIVE', true, 77741, 2),
    ('p3', 'B2-(K)', 'BED OFF K', 'BEDFRAME', '${model(3)}', 'ACTIVE', false, 77742, 2), ('p4', 'S1-2A', 'SOFA ONE 2A', 'SOFA', '${model(4)}', 'ACTIVE', true, 77743, 2), ('p5', 'PILLOW', 'SOFT PILLOW', 'ACCESSORY', '${model(5)}', 'ACTIVE', true, 77744, 2);
  INSERT INTO scm.pwp_rules (id, company_id, trigger_category, trigger_eligible_model_ids, trigger_combo_ids, trigger_size_codes, trigger_compartments, reward_category, eligible_reward_model_ids, reward_combo_ids, reward_size_codes, qty_per_trigger, type, active, created_at, created_by) VALUES
    ('${model(21)}', 2, 'MATTRESS', '["${model(1)}"]', '[]', '["K","Q"]', '[]', 'BEDFRAME', '["${model(2)}","${model(3)}"]', '[]', '[]', 2, 'pwp', true, '2026-01-01', 'STAFF NAME'),
    ('${model(22)}', 2, 'MATTRESS', '["${model(1)}"]', '[]', '[]', '[]', 'BEDFRAME', '["${model(2)}"]', '[]', '[]', 1, 'pwp', false, '2026-01-02', 'STAFF NAME'),
    ('${model(23)}', 2, 'SOFA', '["${model(4)}"]', '[]', '[]', '["CNR"]', 'MATTRESS', '[]', '[]', '["K"]', 1, NULL, true, '2026-01-03', 'STAFF NAME'),
    ('${model(24)}', 2, 'SOFA', '[]', '["00000000-0000-4000-8000-0000000000a1"]', '[]', '[]', 'SOFA', '[]', '["00000000-0000-4000-8000-0000000000a1","00000000-0000-4000-8000-0000000000b1"]', '[]', 1, 'promo', true, '2026-01-04', 'STAFF NAME'),
    ('${model(25)}', 2, 'MATTRESS', '["${model(1)}"]', '[]', '[]', '[]', 'BEDFRAME', '["${model(3)}"]', '[]', '[]', 1, 'pwp', true, '2026-01-05', 'STAFF NAME'),
    ('${model(26)}', 1, 'MATTRESS', '[]', '[]', '[]', '[]', 'MATTRESS', '[]', '[]', '[]', 1, 'pwp', true, '2026-01-06', 'STAFF NAME');
  INSERT INTO scm.free_item_campaigns (id, company_id, name, active, max_free_qty, eligible, created_by) VALUES
    ('${model(31)}', 2, 'Draw', true, 3, '[{"modelId":"${model(5)}","scope":"model"},{"modelId":"${model(1)}","scope":"variant","sizeCodes":["S"]},{"modelId":"${model(2)}","scope":"variant","sizeCodes":[]}]', 'STAFF NAME'),
    ('${model(32)}', 2, 'TEST ONE', false, 1, '[{"modelId":"${model(5)}","scope":"model"}]', 'STAFF NAME');
  INSERT INTO scm.model_default_free_gifts (model_id, company_id, gifts, updated_by) VALUES
    ('${model(1)}', 2, '[{"giftProductId":"p5","qty":2,"campaignName":null,"condition":{"scope":"variant","sizeCodes":["K"]}},{"giftProductId":"gone","qty":1},{"giftProductId":"p5","qty":1,"campaignName":"Opening week"}]', 'STAFF NAME'),
    ('${model(3)}', 2, '[{"giftProductId":"p5","qty":9}]', 'STAFF NAME');
  INSERT INTO scm.delivery_fee_config VALUES (1, 2, 250, 125, 'STAFF NAME'), (2, 1, 9, 9, 'STAFF NAME');
  INSERT INTO scm.special_delivery_fee_rules VALUES ('${model(41)}', 2, '[{"modelId":"${model(1)}","scope":"model"}]', 500, 250, NULL, 'STAFF NAME'),
    ('${model(42)}', 2, '[{"modelId":"${model(4)}","scope":"compartment","compartments":["CNR"]},{"modelId":"${model(3)}","scope":"model"}]', 400, 0, 'Corner sofas', 'STAFF NAME'),
    ('${model(43)}', 2, '[{"modelId":"${model(3)}","scope":"model"}]', 999, 999, NULL, 'STAFF NAME'), ('${model(44)}', 2, '[{"modelId":"${model(1)}","scope":"model"}]', 0, 0, NULL, 'STAFF NAME'),
    ('${model(45)}', 1, '[{"modelId":"${model(1)}","scope":"model"}]', 8, 8, NULL, 'STAFF NAME');
  INSERT INTO scm.addons (id, label, description, kind, price, per_floor_item, unit, enabled, sort_order, company_id) VALUES ('take-away', 'Take the old one away', 'Any size', 'qty', 70, NULL, 'piece', true, 1, 2),
    ('stairs', 'Carry up the stairs', ' ', 'floors_items', 0, 90, 'floor', true, 2, 2), ('once', 'Evening slot', NULL, 'flat', 60, NULL, NULL, true, 3, 2), ('free', 'Free thing', NULL, 'qty', 0, NULL, NULL, true, 4, 2),
    ('aaaa', 'testing', NULL, 'flat', 200, NULL, NULL, false, 5, 2), ('other', 'Houzs add-on', NULL, 'flat', 50, NULL, NULL, true, 1, 1);
`;

describePg('2990`s retail prices for the Venture Portal', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
    madeCompanies = (await sql`SELECT to_regclass('public.companies') IS NULL AS missing`)[0]!.missing as boolean;
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm; ${DROP_FIXTURE}
      ${madeCompanies ? 'CREATE TABLE public.companies (id bigint PRIMARY KEY, code text UNIQUE, name text);' : ''}
      INSERT INTO public.companies (id, code, name) VALUES (1, 'HOUZS', 'Houzs'), (2, '2990', '2990') ON CONFLICT DO NOTHING;
      CREATE TABLE scm.product_models (id uuid PRIMARY KEY, name text, active boolean NOT NULL DEFAULT true, company_id bigint, category text);
      CREATE TABLE scm.pwp_rules (id uuid PRIMARY KEY, company_id bigint, trigger_category text, trigger_eligible_model_ids jsonb NOT NULL DEFAULT '[]', trigger_combo_ids jsonb NOT NULL DEFAULT '[]', reward_category text,
        eligible_reward_model_ids jsonb NOT NULL DEFAULT '[]', reward_combo_ids jsonb NOT NULL DEFAULT '[]', trigger_size_codes jsonb NOT NULL DEFAULT '[]', trigger_compartments jsonb NOT NULL DEFAULT '[]',
        reward_size_codes jsonb NOT NULL DEFAULT '[]', reward_compartments jsonb NOT NULL DEFAULT '[]', qty_per_trigger integer NOT NULL DEFAULT 1, type text, active boolean NOT NULL, created_at timestamptz NOT NULL, created_by text);
      CREATE TABLE scm.free_item_campaigns (id uuid PRIMARY KEY, company_id bigint, name text NOT NULL, active boolean NOT NULL, max_free_qty integer NOT NULL DEFAULT 1, eligible jsonb NOT NULL DEFAULT '[]', created_by text);
      CREATE TABLE scm.model_default_free_gifts (model_id uuid PRIMARY KEY, company_id bigint, gifts jsonb NOT NULL DEFAULT '[]', updated_by text);
      CREATE TABLE scm.special_delivery_fee_rules (id uuid PRIMARY KEY, company_id bigint, target jsonb NOT NULL DEFAULT '[]', standalone_fee integer NOT NULL DEFAULT 0, cross_cat_followup_fee integer NOT NULL DEFAULT 0, label text, updated_by text);
      CREATE TABLE scm.delivery_fee_config (id integer, company_id bigint, base_fee integer NOT NULL, cross_category_fee integer NOT NULL, updated_by text);
      CREATE TABLE scm.addons (id text PRIMARY KEY, label text NOT NULL, description text, kind text NOT NULL, price integer NOT NULL, per_floor_item integer, unit text, stock integer, enabled boolean NOT NULL, service_sku text, sort_order integer NOT NULL DEFAULT 0, company_id bigint);
      CREATE TABLE scm.mfg_products (id text PRIMARY KEY, code text, name text, category text, base_model text, size_label text, model_id uuid,
        status text, pos_active boolean, sell_price_sen integer, pwp_price_sen integer, cost_price_sen integer, base_price_sen integer,
        price1_sen integer, seat_height_prices jsonb, pos_tier_prices jsonb NOT NULL DEFAULT '{}', company_id bigint);
      CREATE TABLE scm.pos_sofa_combos (id uuid PRIMARY KEY, company_id bigint, base_model text, modules jsonb, accessories jsonb NOT NULL DEFAULT '[]',
        tier text, selling_prices_by_height jsonb, pwp_prices_by_height jsonb, tier_prices jsonb NOT NULL DEFAULT '{}', label text, effective_from date, deleted_at timestamptz, created_at timestamptz DEFAULT now());
      CREATE TABLE scm.fabric_trackings (id text PRIMARY KEY, fabric_code text, fabric_description text, series text, supplier text, supplier_code text, price_sen integer, sofa_price_tier text, bedframe_price_tier text,
        pos_sofa_price_tier text, pos_bedframe_price_tier text, is_active boolean NOT NULL DEFAULT true, company_id bigint);
      CREATE TABLE scm.fabric_library (id text, label text, sofa_tier text, bedframe_tier text, default_surcharge integer, active boolean NOT NULL DEFAULT true, company_id bigint, PRIMARY KEY (company_id, id));
      CREATE TABLE scm.fabric_colours (fabric_id text, colour_id text, label text, active boolean NOT NULL DEFAULT true, company_id bigint, PRIMARY KEY (company_id, fabric_id, colour_id));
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

      INSERT INTO scm.product_models VALUES ('00000000-0000-4000-8000-000000000001', 'Boaat', true, 2), ('00000000-0000-4000-8000-000000000002', 'Gone', false, 2),
        ('00000000-0000-4000-8000-000000000003', 'BACK CUSHION', true, 2);
      INSERT INTO scm.mfg_products (id, code, name, category, base_model, size_label, model_id, status, pos_active, sell_price_sen, pwp_price_sen, cost_price_sen, base_price_sen, price1_sen, seat_height_prices, company_id) VALUES
        ('a', 'BOAAT-2A', 'SOFA 2A', 'SOFA', 'BOAAT', NULL, '00000000-0000-4000-8000-000000000001', 'ACTIVE', true, NULL, 0, 77701, 77702, 77703,
          '[{"height":"24","tier":"PRICE_1","priceSen":77704,"sellingPriceSen":199000},{"height":"28","tier":"PRICE_1","priceSen":77705}]', 2),
        ('b', 'AKKA (K)', 'AKKA', 'MATTRESS', NULL, 'KING', NULL, 'ACTIVE', true, 299000, 0, 77706, 77707, NULL, NULL, 2),
        ('c', 'GONE', 'GONE', 'BEDFRAME', NULL, NULL, '00000000-0000-4000-8000-000000000002', 'ACTIVE', true, 100000, 0, 77708, NULL, NULL, '{}', 2),
        ('d', 'HOUZS-1', 'HOUZS', 'SOFA', NULL, NULL, NULL, 'ACTIVE', true, 123400, 0, 77709, NULL, NULL, NULL, 1);
      INSERT INTO scm.mfg_products (id, code, name, category, base_model, status, pos_active, sell_price_sen, pwp_price_sen, cost_price_sen, base_price_sen, price1_sen, seat_height_prices, pos_tier_prices, company_id) VALUES
        ('e', 'SOFAX-L', 'SOFA L', 'SOFA', 'SOFAX', 'ACTIVE', true, NULL, NULL, 77715, 77716, 77717,
          '[{"height":"30","tier":"PRICE_4","priceSen":77718,"sellingPriceSen":211000},{"height":"24","tier":"PRICE_HTL","priceSen":77719,"sellingPriceSen":212000},{"height":"24","priceSen":77720,"sellingPriceSen":213000},
            {"height":"24","tier":"PRICE_2","priceSen":77721,"sellingPriceSen":999900},{"height":"24","tier":"PRICE_3","priceSen":77722,"sellingPriceSen":0},{"height":"24","tier":"PRICE_4","priceSen":77723,"sellingPriceSen":null},
            {"height":"24","tier":"PRICE_9","priceSen":77724,"sellingPriceSen":111100}]', '{}', 2),
        ('f', 'BEDX-(K)', 'BEDX', 'BEDFRAME', 'BEDX', 'ACTIVE', true, 221000, 121000, 77725, 77726, 77727, '[{"height":"K","priceSen":77728}]',
          '{"PRICE_4":{"sellingPriceSen":222000,"pwpPriceSen":212000},"PRICE_FTL":{"sellingPriceSen":223000},"PRICE_3":{"pwpPriceSen":121000},"PRICE_1":{"sellingPriceSen":0}}', 2);
      INSERT INTO scm.pos_sofa_combos (id, company_id, base_model, modules, tier, selling_prices_by_height, pwp_prices_by_height, effective_from, deleted_at) VALUES
        ('00000000-0000-4000-8000-0000000000a1', 2, 'BOAAT', '[["2A"],["L"]]', 'PRICE_1', '{"24": 299000}', '{"24": 55500}', '2026-01-01', NULL),
        ('00000000-0000-4000-8000-0000000000a2', 2, 'BOAAT', '[["L"],["2A"]]', 'PRICE_1', '{"24": 309000}', '{}', '2026-06-01', NULL),
        ('00000000-0000-4000-8000-0000000000a3', 2, 'BOAAT', '[["2A"],["L"]]', 'PRICE_1', '{"24": 999000}', '{}', '2999-01-01', NULL),
        ('00000000-0000-4000-8000-0000000000a4', 2, 'BOAAT', '[["1S"]]', 'PRICE_1', '{"24": 888000}', '{}', '2026-01-01', now());
      INSERT INTO scm.pos_sofa_combos (id, company_id, base_model, modules, accessories, tier, selling_prices_by_height, pwp_prices_by_height, tier_prices, effective_from, created_at) VALUES
        ('00000000-0000-4000-8000-0000000000b1', 2, 'SOFAX', '[["2A(LHF)","2A(RHF)"],["L(LHF)","L(RHF)"]]', '[]', 'PRICE_2', '{"24": 301000, "30": 302000, "28": null, "26": 0}', '{"24": 305000, "30": null}',
          '{"PRICE_3":{"selling_prices_by_height":{"24":303000},"pwp_prices_by_height":{}},"PRICE_HTL":{"selling_prices_by_height":{"24":304000},"pwp_prices_by_height":{"24":306000}},"PRICE_4":{"selling_prices_by_height":{"24":null},"pwp_prices_by_height":{}}}', '2026-12-31', '2026-12-31 01:00+00'),
        ('00000000-0000-4000-8000-0000000000b2', 2, 'SOFAX', '[["1NA"],["2A(LHF)"],["L(RHF)"]]', '[]', 'PRICE_2', '{"24": 307000}', '{}', '{}', '2026-12-31', '2026-12-31 02:00+00'),
        ('00000000-0000-4000-8000-0000000000b3', 2, 'SOFAX', '[["2A(LHF)"],["L(RHF)"]]', '[{"modelId":"00000000-0000-4000-8000-000000000003","qty":2},{"modelId":"00000000-0000-4000-8000-0000000000ff","qty":1}]', 'PRICE_2', '{"36_32": 308000}', '{}', '{}', '2026-10-01', '2026-10-01 01:00+00'),
        ('00000000-0000-4000-8000-0000000000b4', 2, 'SOFAX', '[["1S"]]', '[]', NULL, '{"24": 199000}', '{}', '{}', '2026-12-31', '2026-12-31 09:00+00');
      INSERT INTO scm.fabric_library (id, label, sofa_tier, bedframe_tier, default_surcharge, active, company_id) VALUES
        ('AA', 'AA', 'PRICE_2', NULL, 77729, true, 2), ('BB', 'BB', 'PRICE_3', 'PRICE_2', 0, true, 2), ('CC-HTL', 'CC-HTL', NULL, NULL, 0, true, 2),
        ('ZZ13', 'ZZ13', 'PRICE_2', NULL, 0, false, 2), ('DD', 'DD', 'PRICE_1', NULL, 0, true, 2), ('AA', 'HOUZS AA', 'PRICE_3', 'PRICE_3', 0, true, 1);
      INSERT INTO scm.fabric_colours (fabric_id, colour_id, label, active, company_id) VALUES
        ('AA', 'AA-05', 'Shade five', true, 2), ('ZZ13', 'AA-05', 'Old name', true, 2), ('BB', 'BB-01', NULL, true, 2), ('CC-HTL', 'CC HTL 910', 'HALF THICK LEATHER 910', true, 2),
        ('AA', 'AA-99', 'Retired', true, 2), ('DD', 'DD-06', 'DD-06', true, 2), ('AA', 'HC-1', 'Houzs colour', true, 1);
      INSERT INTO scm.fabric_trackings (id, fabric_code, series, supplier, supplier_code, price_sen, sofa_price_tier, bedframe_price_tier, pos_sofa_price_tier, pos_bedframe_price_tier, is_active, company_id) VALUES
        ('1', 'AA-05', 'SERIES ONE', 'SUPPLIER NAME', 'SUP-77', 77730, 'PRICE_3', 'PRICE_3', 'PRICE_2', 'PRICE_2', true, 2), ('2', 'AA-05', 'OLD SERIES', 'SUPPLIER NAME', 'SUP-77', 77731, 'PRICE_1', NULL, 'PRICE_1', NULL, false, 2),
        ('3', 'BB-01', 'SERIES TWO', 'SUPPLIER NAME', 'SUP-77', 77732, 'PRICE_1', 'PRICE_4', NULL, NULL, true, 2), ('4', 'CC HTL 910', 'SERIES THREE', 'SUPPLIER NAME', 'SUP-77', 77733, 'PRICE_3', 'PRICE_2', 'PRICE_HTL', 'PRICE_3', true, 2),
        ('5', 'AA-99', 'SERIES ONE', 'SUPPLIER NAME', 'SUP-77', 77734, 'PRICE_2', NULL, 'PRICE_2', NULL, false, 2);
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
    before = await build(CO);
    await applyMigration('_scm_vp_retail_levels.sql');
    await applyMigration('_scm_vp_retail_levels.sql');
    withLevels = await build(CO);
    await applyMigration('_scm_vp_retail_promotions.sql');
    await applyMigration('_scm_vp_retail_promotions.sql');
    await sql.unsafe(PROMOTIONS);
    await applyMigration('_scm_vp_resend_2990_orders.sql');
    await applyMigration('_scm_vp_resend_2990_orders.sql');
  });

  afterAll(async () => {
    await sql.unsafe(`${DROP_FIXTURE} ${madeCompanies ? 'DROP TABLE IF EXISTS public.companies CASCADE;' : ''}`);
    await sql.end({ timeout: 5 });
  });

  test('every SKU of 2990 at its selling price, and whether the POS lists it', async () => {
    expect(list(await build(CO), 'products').slice(0, 3).map((p) => without(p, ADDED.product))).toEqual([
      { id: 'a', code: 'BOAAT-2A', name: 'SOFA 2A', category: 'SOFA', baseModel: 'BOAAT', modelId: '00000000-0000-4000-8000-000000000001', onSale: true,
        seatPrices: [{ height: '24', tier: 'PRICE_1', priceSen: 199000 }] },
      { id: 'b', code: 'AKKA (K)', name: 'AKKA', category: 'MATTRESS', size: 'KING', onSale: true, priceSen: 299000 },
      { id: 'c', code: 'GONE', name: 'GONE', category: 'BEDFRAME', modelId: '00000000-0000-4000-8000-000000000002', onSale: false, priceSen: 100000 },
    ]);
  });

  test('a sofa set is the version in force today, whatever order its modules were typed in', async () => {
    expect(list(await build(CO), 'combos').filter((c) => c.baseModel === 'BOAAT').map((c) => [c.id, c.pricesSen])).toEqual([['00000000-0000-4000-8000-0000000000a2', { 24: 309000 }]]);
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

  test('what was sent before the price levels is sent the same: the 2990 Sales page reads it', async () => {
    const now = await build(CO);
    expect(before).not.toBeNull();
    const old = new Set(list(before, 'products').map((p) => p.id));
    expect({ ...asSentBefore(now), products: (asSentBefore(now).products as Obj[]).filter((p) => old.has(p.id)) }).toEqual(before);
    expect(Object.keys(now!).sort()).toEqual([...Object.keys(before!), ...ADDED.body].sort());
    const levelsOnly = without(now!, ['promotions', 'delivery', 'orderAddOns']);
    const known = new Set(list(withLevels, 'products').map((p) => p.id));
    expect({ ...levelsOnly, products: list(now, 'products').filter((p) => known.has(p.id)) }).toEqual(withLevels);
  });

  test('a sofa module at each level it is sold at: no row where the price is blank or 0, and no other level in its place', async () => {
    expect(levels(await build(CO), 'e')).toEqual([
      { height: '24', level: 'PRICE_2', priceSen: 213000 }, { height: '24', level: 'PRICE_HTL', priceSen: 212000 }, { height: '30', level: 'PRICE_4', priceSen: 211000 },
    ]);
  });

  test('a bedframe at each level, with its PWP price; a mattress once, without a level; nothing for a SKU with no price', async () => {
    const b = await build(CO);
    expect(levels(b, 'f')).toEqual([
      { level: 'PRICE_2', priceSen: 221000, pwpPriceSen: 121000 }, { level: 'PRICE_4', priceSen: 222000, pwpPriceSen: 212000 }, { level: 'PRICE_FTL', priceSen: 223000 },
    ]);
    expect(levels(b, 'b')).toEqual([{ priceSen: 299000 }]);
    await sql`UPDATE scm.mfg_products SET sell_price_sen = NULL WHERE id = 'b'`;
    expect(levels(await build(CO), 'b')).toBeUndefined();
    await sql`UPDATE scm.mfg_products SET sell_price_sen = 299000 WHERE id = 'b'`;
  });

  test('a sofa set at each level and size it has a price for, and its PWP prices', async () => {
    const b = await build(CO);
    expect(combo(b, 'b1').levelPricesSen).toEqual({ PRICE_2: { 24: 301000, 30: 302000 }, PRICE_3: { 24: 303000 }, PRICE_HTL: { 24: 304000 } });
    expect(combo(b, 'b1').levelPwpPricesSen).toEqual({ PRICE_2: { 24: 305000 }, PRICE_HTL: { 24: 306000 } });
    expect(combo(b, 'b2').levelPwpPricesSen).toBeUndefined();
    expect(combo(b, 'b3').levelPricesSen).toEqual({ PRICE_2: { '36_32': 308000 } });
    expect(Object.keys(combo(b, 'b4').levelPricesSen as Obj).sort()).toEqual(['PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_4', 'PRICE_FTL', 'PRICE_HTL']);
  });

  test('sets in the order the POS tries them, within one sofa: most cushions, newest start, newest row, one for any fabric last', async () => {
    const b = await build(CO);
    expect(['b3', 'b2', 'b1', 'b4', 'a2'].map((id) => combo(b, id).pickOrder)).toEqual([1, 2, 3, 4, 1]);
  });

  test('the cushions a set needs, also one whose Model is gone', async () => {
    const b = await build(CO);
    expect(combo(b, 'b3').includes).toEqual([
      { modelId: '00000000-0000-4000-8000-000000000003', model: 'BACK CUSHION', qty: 2 }, { modelId: '00000000-0000-4000-8000-0000000000ff', qty: 1 },
    ]);
    expect(combo(b, 'b1').includes).toBeUndefined();
  });

  test('each fabric once, at the level and Add-on the POS reads, under the name customers know', async () => {
    const none = { sofaAddOn: 'none', bedframeAddOn: 'none' };
    expect(list(await build(CO), 'fabrics')).toEqual([
      { series: 'SERIES ONE', code: 'AA-05', name: 'Shade five', active: true, sofaLevel: 'PRICE_2', bedframeLevel: 'PRICE_2', sofaAddOn: 'A', bedframeAddOn: 'none' },
      { series: 'SERIES ONE', code: 'AA-99', name: 'Retired', active: false, sofaLevel: 'PRICE_2', bedframeLevel: 'PRICE_2', sofaAddOn: 'A', bedframeAddOn: 'none' },
      { series: 'SERIES TWO', code: 'BB-01', name: 'BB-01', active: true, sofaLevel: 'PRICE_1', bedframeLevel: 'PRICE_1', sofaAddOn: 'B', bedframeAddOn: 'A' },
      { series: 'SERIES THREE', code: 'CC HTL 910', name: 'HALF THICK LEATHER 910', active: true, sofaLevel: 'PRICE_HTL', bedframeLevel: 'PRICE_3', ...none },
      { series: 'DD', code: 'DD-06', name: 'DD-06', active: true, sofaLevel: 'PRICE_2', bedframeLevel: 'PRICE_2', ...none },
    ]);
  });

  test('the promotions running now, named as the POS names them, with what is not on the POS left out', async () => {
    const one = { category: 'MATTRESS', modelId: model(1), model: 'MATT ONE' };
    const bed = { category: 'BEDFRAME', modelId: model(2), model: 'BED ONE' };
    const pillow = { category: 'ACCESSORY', modelId: model(5), model: 'PILLOW' };
    const gift = [{ code: 'PILLOW', name: 'SOFT PILLOW' }];
    expect(list(await build(CO), 'promotions')).toEqual([
      { id: `${model(1)}:1`, name: 'Free gift with MATT ONE', type: 'free_gift', active: true, buy: [{ ...one, sizes: ['K'] }], get: gift, qty: 2 },
      { id: `${model(1)}:3`, name: 'Opening week', type: 'free_gift', active: true, buy: [one], get: gift, qty: 1 },
      { id: model(31), name: 'Draw', type: 'free_item', active: true, buy: [], get: [{ ...one, sizes: ['S'] }, pillow], qty: 3 },
      { id: model(24), name: 'Promo 1', type: 'promo', active: true, qty: 1,
        buy: [{ category: 'SOFA', comboId: '00000000-0000-4000-8000-0000000000a1', baseModel: 'BOAAT', modules: [['2A'], ['L']] }],
        get: [{ category: 'SOFA', comboId: '00000000-0000-4000-8000-0000000000b1', baseModel: 'SOFAX', modules: [['2A(LHF)', '2A(RHF)'], ['L(LHF)', 'L(RHF)']] }] },
      { id: model(21), name: 'PWP 1', type: 'pwp', active: true, buy: [{ ...one, sizes: ['K', 'Q'] }], get: [bed], qty: 2 },
      { id: model(23), name: 'PWP 3', type: 'pwp', active: true, buy: [{ category: 'SOFA', modelId: model(4), model: 'SOFA ONE', compartments: ['CNR'] }], get: [{ category: 'MATTRESS', sizes: ['K'] }], qty: 1 },
    ]);
  });

  test('the delivery fees, and the products with one of their own; a fee of 0 in a rule is the normal fee', async () => {
    expect((await build(CO))!.delivery).toEqual({
      baseSen: 25000, crossCategorySen: 12500, rules: [
        { id: model(41), on: [{ category: 'MATTRESS', modelId: model(1), model: 'MATT ONE' }], feeSen: 50000, crossCategorySen: 25000 },
        { id: model(42), label: 'Corner sofas', on: [{ category: 'SOFA', modelId: model(4), model: 'SOFA ONE', compartments: ['CNR'] }], feeSen: 40000 },
      ] });
  });

  test('the order add-ons that are on and cost something, stairs with the floors that are free', async () => {
    expect(list(await build(CO), 'orderAddOns')).toEqual([
      { id: 'take-away', name: 'Take the old one away', about: 'Any size', priceSen: 7000, per: 'piece' },
      { id: 'stairs', name: 'Carry up the stairs', priceSen: 9000, per: 'floor_item', freeFloors: 2 },
      { id: 'once', name: 'Evening slot', priceSen: 6000, per: 'order' },
    ]);
  });

  test('an Add-on made free for one product or compartment says so; one left to the normal amount does not', async () => {
    const was = list(await build(CO), 'fabric');
    await sql`INSERT INTO scm.model_fabric_tier_overrides VALUES (${model(4)}, 2, 0, NULL)`;
    await sql`INSERT INTO scm.compartment_fabric_tier_overrides VALUES ('STOOL', 2, NULL, 0)`;
    const added = list(await build(CO), 'fabric').filter((f) => !was.some((w) => JSON.stringify(w) === JSON.stringify(f)));
    expect(added).toEqual([{ on: 'model', ref: 'SOFA ONE', tier: 'PRICE_2', priceSen: 0 }, { on: 'sofa with', ref: 'STOOL', tier: 'PRICE_3', priceSen: 0 }]);
    expect(list(await build(CO), 'fabric')).toHaveLength(was.length + 2);
    await sql`DELETE FROM scm.model_fabric_tier_overrides WHERE model_id = ${model(4)}`;
    await sql`DELETE FROM scm.compartment_fabric_tier_overrides WHERE compartment_id = 'STOOL'`;
  });

  test('a rule switched off, or a product taken off the POS, leaves with the next list', async () => {
    const d = await digest(CO);
    await sql`UPDATE scm.pwp_rules SET active = false WHERE id = ${model(21)}`;
    await sql`UPDATE scm.mfg_products SET pos_active = false WHERE id = 'p4'`;
    const b = await build(CO);
    expect(list(b, 'promotions').map((p) => p.name)).toEqual(['Free gift with MATT ONE', 'Opening week', 'Draw', 'Promo 1']);
    expect(list((b!.delivery as Obj), 'rules').map((r) => r.id)).toEqual([model(41)]);
    expect(await digest(CO)).not.toBe(d);
    await sql`UPDATE scm.pwp_rules SET active = true WHERE id = ${model(21)}`;
    await sql`UPDATE scm.mfg_products SET pos_active = true WHERE id = 'p4'`;
    expect(await digest(CO)).toBe(d);
  });

  test('only the keys named here leave: a new one has to be added to this list by hand', async () => {
    expect([...new Set(keyPaths(await build(CO)))].sort()).toEqual([
      '.combos[].baseModel', '.combos[].effectiveFrom', '.combos[].id', '.combos[].includes[].model', '.combos[].includes[].modelId', '.combos[].includes[].qty',
      '.combos[].levelPricesSen.*.*', '.combos[].levelPwpPricesSen.*.*', '.combos[].modules[][]', '.combos[].pickOrder', '.combos[].pricesSen.*', '.combos[].tier', '.companyId',
      '.extras[].group', '.extras[].label', '.extras[].priceSen', '.extras[].when', '.fabric[].on', '.fabric[].priceSen', '.fabric[].ref', '.fabric[].tier',
      '.fabrics[].active', '.fabrics[].bedframeAddOn', '.fabrics[].bedframeLevel', '.fabrics[].code', '.fabrics[].name', '.fabrics[].series', '.fabrics[].sofaAddOn', '.fabrics[].sofaLevel',
      '.delivery.baseSen', '.delivery.crossCategorySen', '.delivery.rules[].crossCategorySen', '.delivery.rules[].feeSen', '.delivery.rules[].id', '.delivery.rules[].label',
      ...['.delivery.rules[].on[]', '.promotions[].buy[]', '.promotions[].get[]'].flatMap((at) => ['category', 'compartments[]', 'model', 'modelId', 'sizes[]'].map((k) => `${at}.${k}`)).filter((k) => !['.delivery.rules[].on[].sizes[]', '.promotions[].get[].compartments[]'].includes(k)),
      ...['buy', 'get'].flatMap((side) => ['baseModel', 'comboId', 'modules[][]'].map((k) => `.promotions[].${side}[].${k}`)), '.promotions[].get[].code', '.promotions[].get[].name',
      '.promotions[].active', '.promotions[].id', '.promotions[].name', '.promotions[].qty', '.promotions[].type',
      '.orderAddOns[].about', '.orderAddOns[].freeFloors', '.orderAddOns[].id', '.orderAddOns[].name', '.orderAddOns[].per', '.orderAddOns[].priceSen',
      '.products[].baseModel', '.products[].category', '.products[].code', '.products[].id', '.products[].levelPrices[].height', '.products[].levelPrices[].level', '.products[].levelPrices[].priceSen', '.products[].levelPrices[].pwpPriceSen',
      '.products[].modelId', '.products[].name', '.products[].onSale', '.products[].priceSen', '.products[].seatPrices[].height', '.products[].seatPrices[].priceSen', '.products[].seatPrices[].tier', '.products[].size',
    ].sort());
  });

  test('no cost and no supplier leaves, and no other company has a list', async () => {
    expect(JSON.stringify(await build(CO))).not.toMatch(/777\d\d|cost|suppl|SUP-77|STAFF NAME|testing|TEST ONE|Houzs add-on/i);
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
