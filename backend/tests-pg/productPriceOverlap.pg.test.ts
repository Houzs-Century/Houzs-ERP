import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { pgrestShim } from '../scripts/lib/pgrest-shim.mjs';
import { makeSupabaseDerivedCostIO } from '../src/scm/lib/auto-derive-cost';
import { batchImportMfgProductsHandler, patchMfgProductHandler } from '../src/scm/routes/mfg-products';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const LOCK_MIGRATION = fileURLToPath(new URL('../src/db/migrations-pg/20260920T1300_scm_company2_retail_price_lock.sql', import.meta.url));
const DROP = 'DROP TABLE IF EXISTS scm.mfg_products, scm.master_price_history, scm.retail_price_guard_log, scm.app_config, scm.supplier_material_bindings, scm.acc_item_groups CASCADE';
const TIMESTAMPS_AS_TEXT = { ts: { to: 1184, from: [1184], serialize: (x: string) => x, parse: (x: string) => x } };

type Json = Record<string, any>;
type Slot = { height: string; tier: string; priceSen?: number; sellingPriceSen?: number | null };

let admin: Sql;
let pool: Sql;
let app: Hono;

const product = async (id = 'sofa'): Promise<Json> => (await admin`SELECT * FROM scm.mfg_products WHERE id = ${id}`)[0]!;
const guardRows = async () => Number((await admin`SELECT count(*) AS n FROM scm.retail_price_guard_log`)[0]!.n);
const history = async (): Promise<string[]> => (await admin`SELECT field, old_value_sen, new_value_sen FROM scm.master_price_history ORDER BY field, changed_at`)
  .map((h) => `${h.field} ${h.old_value_sen} > ${h.new_value_sen}`);
const seat = (slots: Slot[], height: string, tier = 'PRICE_2') => slots.find((s) => s.height === height && s.tier === tier);

const send = async (path: string, method: string, body: Json) => {
  const res = await app.request(path, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { status: res.status, body: (await res.json()) as Json };
};
const patch = (id: string, body: Json) => () => send(`/mfg-products/${id}`, 'PATCH', body);

async function overlapping<T>(id: string, saves: Array<() => Promise<T>>): Promise<T[]> {
  const holder = postgres(url, { max: 1, prepare: false });
  const running: Array<Promise<T>> = [];
  try {
    await holder.begin(async (tx) => {
      await tx`SELECT 1 FROM scm.mfg_products WHERE id = ${id} FOR UPDATE`;
      for (const [i, save] of saves.entries()) {
        running.push(save());
        await expect.poll(async () => Number((await admin`
          SELECT count(*) AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'UPDATE%mfg_products%'`)[0]!.n), { timeout: 5_000, interval: 10 }).toBe(i + 1);
      }
    });
    return await Promise.all(running);
  } finally {
    await holder.end({ timeout: 5 });
  }
}

describePg('overlapping saves of one product', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, prepare: false, onnotice: () => undefined });
    pool = postgres(url, { max: 8, prepare: false, types: TIMESTAMPS_AS_TEXT as never });
    app = new Hono();
    app.use('*', async (c, next) => {
      const company = Number(c.req.header('x-company') ?? 2);
      for (const [key, value] of Object.entries({
        supabase: pgrestShim(pool), companyId: company, allowedCompanyIds: [company],
        user: { id: '00000000-0000-4000-8000-000000000001' },
        houzsUser: { id: 1, name: 'Tester', permissions_set: new Set(['*']) },
      })) c.set(key as never, value as never);
      await next();
    });
    app.patch('/mfg-products/:id', patchMfgProductHandler as never);
    app.post('/import', batchImportMfgProductsHandler as never);
  });
  afterAll(async () => {
    await admin?.unsafe(DROP);
    await pool?.end({ timeout: 5 });
    await admin?.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await admin.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      ${DROP};
      CREATE TABLE scm.mfg_products (
        id text PRIMARY KEY, company_id bigint NOT NULL, code text NOT NULL, name text NOT NULL, category text NOT NULL, model_id uuid,
        base_price_sen integer, price1_sen integer, cost_price_sen integer NOT NULL DEFAULT 0, cost_pct_bp integer, sell_price_sen integer,
        pwp_price_sen integer NOT NULL DEFAULT 0, pos_tier_prices jsonb NOT NULL DEFAULT '{}', default_variants jsonb, seat_height_prices jsonb,
        base_model text, size_label text, status text NOT NULL DEFAULT 'ACTIVE', updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE scm.master_price_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint NOT NULL, item_code text NOT NULL, field text NOT NULL,
        old_value_sen integer, new_value_sen integer, reason text, changed_at timestamptz NOT NULL DEFAULT now(), changed_by uuid);
      CREATE TABLE scm.acc_item_groups (code text, name text, is_active boolean);
      INSERT INTO scm.acc_item_groups VALUES ('SOFA', 'Sofa', true);
      CREATE TABLE scm.app_config (company_id bigint, key text, value text);
      CREATE TABLE scm.supplier_material_bindings (id uuid, company_id bigint, item_code text, material_kind text, is_cost_anchor boolean, price_matrix jsonb);
      INSERT INTO scm.mfg_products (id, company_id, code, name, category, sell_price_sen, base_price_sen, seat_height_prices) VALUES
        ('sofa', 2, 'TEST-1A', 'Test sofa', 'SOFA', NULL, NULL,
          '[{"height":"24","tier":"PRICE_2","priceSen":1000,"sellingPriceSen":5000},
            {"height":"26","tier":"PRICE_2","priceSen":1100,"sellingPriceSen":6000},
            {"height":"28","tier":"PRICE_2","priceSen":1200}]'),
        ('bed', 2, 'TEST-K', 'Test bed', 'BEDFRAME', 7000, 3000, NULL);
    `);
    await admin.unsafe(await readFile(LOCK_MIGRATION, 'utf8'));
  });

  const loaded = async (): Promise<Slot[]> => (await product()).seat_height_prices as Slot[];
  const withSelling = (slots: Slot[], height: string, sen: number | null): Slot[] => slots.map((s) => (s.height === height ? { ...s, sellingPriceSen: sen } : s));
  const withCost = (slots: Slot[], height: string, sen: number): Slot[] => slots.map((s) => (s.height === height ? { ...s, priceSen: sen } : s));

  test('a save that carries an older copy no longer drops a seat price the other save just added', async () => {
    const slots = await loaded();
    const results = await overlapping('sofa', [
      patch('sofa', { seatHeightPrices: [...withSelling(slots, '28', 9000), { height: '30', tier: 'PRICE_2', sellingPriceSen: 9500 }] }),
      patch('sofa', { seatHeightPrices: slots }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const after = await loaded();
    expect([seat(after, '28')?.sellingPriceSen, seat(after, '30')?.sellingPriceSen]).toEqual([9000, 9500]);
    expect(await guardRows()).toBe(0);
    expect(await history()).toEqual(['seat_height_selling:28|PRICE_2 null > 9000', 'seat_height_selling:30|PRICE_2 null > 9500']);
  });

  test('two people change two seats at once and both changes stay', async () => {
    const slots = await loaded();
    const was = { seatHeightPrices: slots };
    const results = await overlapping('sofa', [
      patch('sofa', { was, seatHeightPrices: withSelling(slots, '24', 5500) }),
      patch('sofa', { was, seatHeightPrices: withSelling(slots, '26', 6600) }),
      patch('sofa', { was, seatHeightPrices: withCost(slots, '24', 1500) }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const after = await loaded();
    expect(seat(after, '24')).toMatchObject({ sellingPriceSen: 5500, priceSen: 1500 });
    expect(seat(after, '26')).toMatchObject({ sellingPriceSen: 6600, priceSen: 1100 });
    expect(await guardRows()).toBe(0);
    expect(await history()).toEqual(['seat_height:24|PRICE_2 1000 > 1500', 'seat_height_selling:24|PRICE_2 5000 > 5500', 'seat_height_selling:26|PRICE_2 6000 > 6600']);
  });

  test('two people change the same seat price: the second is refused and told the price now', async () => {
    const slots = await loaded();
    const was = { seatHeightPrices: slots };
    const [first, second] = await overlapping('sofa', [
      patch('sofa', { was, seatHeightPrices: withSelling(slots, '24', 5500) }),
      patch('sofa', { was, seatHeightPrices: withSelling(slots, '24', 5800), name: 'Renamed' }),
    ]);
    expect([first!.status, second!.status]).toEqual([200, 409]);
    expect(second!.body).toMatchObject({
      error: 'price_changed',
      reason: 'Someone else changed this product while you were editing. The selling price for seat 24 at Price 2 is now RM 55.00. Nothing was saved for this product.',
      clashes: [{ field: 'seatHeightPrices', height: '24', tier: 'PRICE_2', part: 'sellingPriceSen', current: 5500 }],
    });
    expect(seat(await loaded(), '24')?.sellingPriceSen).toBe(5500);
    expect((await product()).name).toBe('Test sofa');
    expect(await history()).toEqual(['seat_height_selling:24|PRICE_2 5000 > 5500']);
  });

  test('the same new price typed twice is not a clash, and is recorded once', async () => {
    const slots = await loaded();
    const save = patch('sofa', { was: { seatHeightPrices: slots }, seatHeightPrices: withSelling(slots, '24', 5500) });
    expect((await overlapping('sofa', [save, save])).map((r) => r.status)).toEqual([200, 200]);
    expect(await history()).toEqual(['seat_height_selling:24|PRICE_2 5000 > 5500']);
  });

  test('prices that are not by seat: another price stays, the same price is refused', async () => {
    const was = { basePriceSen: 3000, sellPriceSen: 7000 };
    const results = await overlapping('bed', [
      patch('bed', { was, sellPriceSen: 7700 }),
      patch('bed', { was, basePriceSen: 3300 }),
      patch('bed', { was, sellPriceSen: 7900 }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 409]);
    expect(results[2]!.body.reason).toContain('The selling price is now RM 77.00.');
    expect(await product('bed')).toMatchObject({ sell_price_sen: 7700, base_price_sen: 3300 });
  });

  test('two price levels of one bedframe saved at once are both kept', async () => {
    const results = await overlapping('bed', [
      patch('bed', { posTierPrices: { PRICE_3: { sellingPriceSen: 8000 } } }),
      patch('bed', { posTierPrices: { PRICE_4: { sellingPriceSen: 9000 } } }),
      patch('bed', { was: { posTierPrices: {} }, posTierPrices: { PRICE_3: { sellingPriceSen: 8100 } } }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 409]);
    expect(results[2]!.body.reason).toContain('The selling price at Price 3 is now RM 80.00.');
    expect((await product('bed')).pos_tier_prices).toEqual({ PRICE_3: { sellingPriceSen: 8000 }, PRICE_4: { sellingPriceSen: 9000 } });
  });

  test('a supplier cost refresh that overlaps a price change does not undo it', async () => {
    const slots = await loaded();
    const io = makeSupabaseDerivedCostIO(pgrestShim(pool) as never);
    await overlapping<unknown>('sofa', [
      patch('sofa', { seatHeightPrices: withSelling(slots, '24', 5500) }),
      () => io.writeProductCost('sofa', { seat_height_prices: [{ height: '24', tier: 'PRICE_2', priceSen: 1700 }] } as never),
    ]);
    expect(seat(await loaded(), '24')).toMatchObject({ sellingPriceSen: 5500, priceSen: 1700 });
    expect(await guardRows()).toBe(0);
  });

  test('an import that overlaps a price change does not undo it', async () => {
    const slots = await loaded();
    const [, imported] = await overlapping('sofa', [
      patch('sofa', { seatHeightPrices: withSelling(slots, '24', 5500) }),
      () => send('/import', 'POST', { rows: [{ code: 'TEST-1A', seatHeightPrices: [{ height: '24', tier: 'PRICE_2', priceSen: 1700 }] }] }),
    ]);
    expect(imported!.body).toMatchObject({ upserted: 1, failed: 0 });
    expect(seat(await loaded(), '24')).toMatchObject({ sellingPriceSen: 5500, priceSen: 1700 });
    expect(await guardRows()).toBe(0);
  });
});
