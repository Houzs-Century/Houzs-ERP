import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { GUARD_COUNT_SQL, SEAT_COUNTS_SQL } from '../scripts/lib/retail-price-sentinel.mjs';
import { posComboToEngine, type PosComboRow } from '../src/scm/lib/pos-sofa-combos';
import { SOFA_PRICE_TIERS, comboAtPwpPrices, computeSofaSellingAtTier, sofaModulePriceBookFromSkus, type Cell, type MfgSeatHeightPrice, type SofaPriceTier } from '../src/scm/shared';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* mig *_scm_2990_sofa_prices_to_price_2 against real Postgres, with the retail
 * lock and the combo guard it has to get past. Every price it moves is somebody's
 * sofa, so besides the rows themselves the fixture is priced by the real engine
 * before and after, at every level. */
const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migration(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

type Slot = MfgSeatHeightPrice;
const p1 = (height: string, sellingPriceSen: number | null, over: Partial<Slot> = {}): Slot => ({ height, tier: 'PRICE_1', ...over, sellingPriceSen });
const p2 = (height: string, sellingPriceSen: number, over: Partial<Slot> = {}): Slot => ({ height, tier: 'PRICE_2', ...over, sellingPriceSen });
const leather = (height: string, sellingPriceSen: number): Slot => ({ height, tier: 'PRICE_4', sellingPriceSen });

/** code, company, category, seat_height_prices before, and after (absent = unchanged). */
const SKUS: Array<[string, number, string, Slot[] | null, Slot[]?]> = [
  ['ANNSA-2A(LHF)', 2, 'SOFA',
    [p1('24', 240000, { priceSen: 90000 }), { height: '24', tier: 'PRICE_2', priceSen: 95000 }, p1('28', 260000), leather('28', 500000)],
    [p1('24', null, { priceSen: 90000 }), p2('24', 240000, { priceSen: 95000 }), p1('28', null), leather('28', 500000), p2('28', 260000)]],
  // A slot with no tier is Price 2, and 24" already sells at a Price 2 of its own.
  ['ANNSA-L(RHF)', 2, 'SOFA',
    [p1('24', 190000), p2('24', 210000), { height: '28', priceSen: 70000 }, p1('28', 200000)],
    [p1('24', 190000), p2('24', 210000), { height: '28', priceSen: 70000, sellingPriceSen: 200000 }, p1('28', null)]],
  ['ANNSA-1NA', 2, 'SOFA', [p1('24', null), { height: '28', tier: 'PRICE_1', priceSen: 40000 }]],
  ['ANNSA-CNR', 2, 'SOFA', null],
  ['ARIA-Q', 2, 'BEDFRAME', [p1('24', 1)]],
  ['ANNSA-2A(LHF)', 1, 'SOFA', [p1('24', 123400)]],
];

let admin: Sql;

/** Before every test, and after the last: the other suites share this database. */
const DROP_FIXTURE = `
  DROP TABLE IF EXISTS scm.pos_sofa_combo_audit, scm.pos_sofa_combos, scm.sofa_combo_pricing, scm.fabric_trackings, scm.sofa_quick_picks,
    scm.personal_quick_picks, scm.mfg_products, scm.master_price_history, scm.retail_price_guard_log, scm.mfg_sales_order_items CASCADE;
  DROP FUNCTION IF EXISTS scm.pos_sofa_combo_insert(bigint, jsonb, jsonb), scm.pos_sofa_combo_retire(bigint, uuid, jsonb),
    scm.pos_sofa_combos_guard(), scm.pos_sofa_combo_audit_guard() CASCADE;
  DROP TABLE IF EXISTS public.companies CASCADE;
`;

async function reset(): Promise<void> {
  await admin.unsafe(`
    DO $roles$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $roles$;
    CREATE SCHEMA IF NOT EXISTS scm;
    ${DROP_FIXTURE}
    CREATE TABLE public.companies (id bigint PRIMARY KEY, code text);
    INSERT INTO public.companies VALUES (1, 'HOUZS'), (2, '2990');
    CREATE TABLE scm.sofa_quick_picks (id uuid);
    CREATE TABLE scm.personal_quick_picks (id uuid);
    CREATE TABLE scm.fabric_trackings (id text, company_id bigint, sofa_price_tier text);
    CREATE TABLE scm.mfg_sales_order_items (company_id bigint, item_code text);
    CREATE TABLE scm.mfg_products (
      id text PRIMARY KEY, company_id bigint NOT NULL, code text NOT NULL, category text NOT NULL, seat_height_prices jsonb,
      updated_at timestamptz NOT NULL DEFAULT '2026-01-01');
    CREATE TABLE scm.master_price_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_code text NOT NULL, field text NOT NULL, old_value_sen integer, new_value_sen integer,
      reason text, changed_at timestamptz NOT NULL DEFAULT now(), changed_by uuid, company_id bigint NOT NULL);
  `);
  for (const [code, company, category, slots] of SKUS) {
    await admin.unsafe(`INSERT INTO scm.mfg_products (id, company_id, code, category, seat_height_prices) VALUES ($1, $2, $3, $4, $5::text::jsonb)`,
      [`${company}-${code}`, company, code, category, JSON.stringify(slots)]);
    for (const s of slots ?? []) {
      if (s.sellingPriceSen == null) continue;
      await admin.unsafe(`INSERT INTO scm.master_price_history (item_code, field, new_value_sen, company_id, changed_at) VALUES ($1, $2, $3, $4, '2026-06-01')`,
        [code, `seat_height_selling:${s.height}|${s.tier ?? 'PRICE_2'}`, s.sellingPriceSen, company]);
    }
  }
  for (const file of ['_scm_company2_retail_price_lock.sql', '_scm_pos_sofa_combos.sql', '_scm_sofa_combo_accessories.sql', '_scm_pos_sofa_fabric_price_tiers.sql']) {
    await admin.unsafe(await migration(file));
  }
}

const apply = async () => admin.unsafe(await migration('_scm_2990_sofa_prices_to_price_2.sql'));
const TWO_L = [['2A(LHF)', '2A(RHF)'], ['L(LHF)', 'L(RHF)']];
const save = async (row: object, company = 2): Promise<string> => String((await admin.unsafe(
  `SELECT id FROM scm.pos_sofa_combo_insert($2, $1::text::jsonb, '{"user_id":42,"name":"Loo"}'::jsonb)`,
  [JSON.stringify({ base_model: 'ANNSA', modules: TWO_L, tier: 'PRICE_1', effective_from: '2026-06-01', ...row }), company]))[0]!.id);
const combos = () => admin.unsafe<PosComboRow[]>(`SELECT * FROM scm.pos_sofa_combos ORDER BY created_at, id`);
const skus = () => admin.unsafe<Array<{ id: string; code: string; company_id: string; seat_height_prices: Slot[] | null }>>(`SELECT * FROM scm.mfg_products ORDER BY id`);

const LAYOUTS: Cell[][] = [
  [{ id: 'a', moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 }, { id: 'b', moduleId: 'L(RHF)', x: 158, y: 0, rot: 0 }],
  [{ id: 'a', moduleId: 'L(RHF)', x: 0, y: 0, rot: 0 }],
];
/** What every layout, seat height and voucher is charged at each level. */
async function charged(): Promise<Record<SofaPriceTier, Record<string, number>>> {
  const ours = (await skus()).filter((r) => Number(r.company_id) === 2 && r.code.startsWith('ANNSA'));
  const rows = (await combos()).filter((r) => Number(r.company_id) === 2).map(posComboToEngine);
  const out = Object.fromEntries(SOFA_PRICE_TIERS.map((tier) => [tier, {}])) as Record<SofaPriceTier, Record<string, number>>;
  for (const height of ['24', '28']) {
    const book = sofaModulePriceBookFromSkus(ours.map((r) => ({ code: r.code, sellPriceSen: null, seatHeightPrices: r.seat_height_prices })), 'ANNSA', height);
    for (const tier of SOFA_PRICE_TIERS) {
      LAYOUTS.forEach((cells, i) => {
        for (const voucher of [false, true]) {
          out[tier][`${height} layout ${i}${voucher ? ' voucher' : ''}`] = computeSofaSellingAtTier(cells, height, book, voucher ? rows.map(comboAtPwpPrices) : rows, tier).total;
        }
      });
    }
  }
  return out;
}

describePg('2990\'s usual sofa prices move from Price 1 to Price 2', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await admin?.unsafe(DROP_FIXTURE);
    await admin?.end({ timeout: 5 });
  });
  beforeEach(reset);

  test('each module, at each seat height without a Price 2, keeping costs, order and everything that is not a 2990 sofa', async () => {
    await apply();
    const after = Object.fromEntries((await skus()).map((r) => [r.id, r.seat_height_prices]));
    for (const [code, company, , before, moved] of SKUS) expect(after[`${company}-${code}`], `${company} ${code}`).toEqual(moved ?? before);
  });

  test('records both halves, so the daily price check still agrees, and the retail lock had nothing to put back', async () => {
    await apply();
    const rows = await admin.unsafe(`SELECT item_code, field, old_value_sen, new_value_sen FROM scm.master_price_history WHERE reason LIKE 'Price 1 moved%' ORDER BY 1, 2`);
    expect(rows.map((r) => [r.item_code, r.field, r.old_value_sen, r.new_value_sen])).toEqual([
      ['ANNSA-2A(LHF)', 'seat_height_selling:24|PRICE_1', 240000, null], ['ANNSA-2A(LHF)', 'seat_height_selling:24|PRICE_2', null, 240000],
      ['ANNSA-2A(LHF)', 'seat_height_selling:28|PRICE_1', 260000, null], ['ANNSA-2A(LHF)', 'seat_height_selling:28|PRICE_2', null, 260000],
      ['ANNSA-L(RHF)', 'seat_height_selling:28|PRICE_1', 200000, null], ['ANNSA-L(RHF)', 'seat_height_selling:28|PRICE_2', null, 200000],
    ]);
    const [seat] = await admin.unsafe(SEAT_COUNTS_SQL, [2]);
    expect(seat).toMatchObject({ expected_slots: '7', live_slots: '7', missing: '0', disagreeing: '0', unaudited: '0' });
    expect((await admin.unsafe(GUARD_COUNT_SQL, [2]))[0]!.rows).toBe('0');
  });

  test('every version of every combo, under its own id, with the row it was kept in the audit', async () => {
    await save({ selling_prices_by_height: { 24: 380000, 28: null }, pwp_prices_by_height: { 24: 299000 } });
    const retired = await save({ selling_prices_by_height: { 24: 1 } });
    await admin.unsafe(`SELECT scm.pos_sofa_combo_retire(2, $1, '{}'::jsonb)`, [retired]);
    const houzs = await save({ selling_prices_by_height: { 24: 5 } }, 1);
    const before = await combos();
    await apply();
    const after = await combos();
    expect(after).toEqual(before.map((r) => (r.id === houzs ? r : { ...r, tier: 'PRICE_2' })));
    const audit = await admin.unsafe(`SELECT combo_id, detail FROM scm.pos_sofa_combo_audit WHERE action = 'move_tier'`);
    expect(audit).toHaveLength(2);
    for (const a of audit) {
      const was = before.find((r) => r.id === a.combo_id)!;
      expect(a.detail).toEqual({
        tier: 'PRICE_1', selling_prices_by_height: was.selling_prices_by_height, pwp_prices_by_height: was.pwp_prices_by_height, tier_prices: {},
      });
    }
  });

  test('a combo with some Price 2 of its own keeps it, and its Price 1 beside it', async () => {
    await save({
      selling_prices_by_height: { 24: 380000, 28: 390000 }, pwp_prices_by_height: { 24: 299000, 28: 310000 },
      tier_prices: {
        PRICE_2: { selling_prices_by_height: { 24: 420000, 28: null }, pwp_prices_by_height: { 24: null } },
        PRICE_4: { selling_prices_by_height: { 28: 800000 }, pwp_prices_by_height: {} },
      },
    });
    await apply();
    expect((await combos())[0]).toMatchObject({
      tier: 'PRICE_2', selling_prices_by_height: { 24: 420000, 28: 390000 }, pwp_prices_by_height: { 28: 310000 },
      tier_prices: {
        PRICE_1: { selling_prices_by_height: { 24: 380000 }, pwp_prices_by_height: { 24: 299000 } },
        PRICE_4: { selling_prices_by_height: { 28: 800000 }, pwp_prices_by_height: {} },
      },
    });
  });

  test('a combo already keyed at Price 2 with Price 1 left blank has nothing left at Price 1', async () => {
    const blank = { 24: null, DEFAULT: null };
    await save({ selling_prices_by_height: blank, pwp_prices_by_height: blank, tier_prices: { PRICE_2: { selling_prices_by_height: { 24: null, DEFAULT: 499000 }, pwp_prices_by_height: blank } } });
    await apply();
    expect((await combos())[0]).toMatchObject({ tier: 'PRICE_2', selling_prices_by_height: { 24: null, DEFAULT: 499000 }, tier_prices: {} });
  });

  test('a sofa sells at Price 2 for what it did at Price 1, with or without a voucher, and nothing else moves', async () => {
    // Every module at Price 1 only, as 2990's were on the day.
    await admin.unsafe(`UPDATE scm.mfg_products SET seat_height_prices = $1::text::jsonb WHERE id = '2-ANNSA-L(RHF)'`,
      [JSON.stringify([p1('24', 190000), p1('28', 200000), { height: '24', tier: 'PRICE_2', sellingPriceSen: null }])]);
    await save({ selling_prices_by_height: { 24: 380000, 28: 390000 }, pwp_prices_by_height: { 24: 299000 } });
    const before = await charged();
    expect(before.PRICE_1).toMatchObject({ '24 layout 0': 380000, '24 layout 0 voucher': 299000, '28 layout 1': 200000 });
    await apply();
    expect((await skus()).find((r) => r.id === '2-ANNSA-L(RHF)')!.seat_height_prices).toEqual([p1('24', null), p1('28', null), p2('24', 190000), p2('28', 200000)]);
    const nothing = Object.fromEntries(Object.keys(before.PRICE_1).map((key) => [key, 0]));
    expect(await charged()).toEqual({ ...before, PRICE_1: nothing, PRICE_2: before.PRICE_1 });
  });

  test('leaves the combo guard on and its two writers working', async () => {
    const id = await save({ selling_prices_by_height: { 24: 380000 } });
    await apply();
    await expect(admin.unsafe(`UPDATE scm.pos_sofa_combos SET tier = 'PRICE_1' WHERE id = $1`, [id])).rejects.toThrow(/written only by the 2990 POS/);
    await save({ tier: 'PRICE_2', selling_prices_by_height: { 24: 400000 } });
    expect((await admin.unsafe(`SELECT scm.pos_sofa_combo_retire(2, $1, '{}'::jsonb) AS done`, [id]))[0]!.done).toBe(true);
  });

  test('a second run moves nothing more', async () => {
    await save({ selling_prices_by_height: { 24: 380000 } });
    await apply();
    const state = async () => [await skus(), await combos(), (await admin.unsafe(`SELECT count(*) FROM scm.master_price_history`))[0], (await admin.unsafe(`SELECT count(*) FROM scm.pos_sofa_combo_audit`))[0]];
    const once = await state();
    await apply();
    expect(await state()).toEqual(once);
  });
});
