import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* owner 2026-12-15: an order keeps the upgrade prices of its own SO date. Triggers
 * write that record, so this runs *_scm_upgrade_price_changes.sql on real Postgres.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const HOUZS = 1;
const CO = 2;
const MODEL = '00000000-0000-4000-8000-0000000000a1';
const HOUZS_MODEL = '00000000-0000-4000-8000-0000000000b1';

const DROP = `
  DROP TABLE IF EXISTS scm.upgrade_price_changes, scm.fabric_tier_addon_config, scm.fabric_library,
    scm.model_fabric_tier_overrides, scm.compartment_fabric_tier_overrides, scm.compartment_library,
    scm.product_models, scm.special_addons, scm.special_addons_history, public.companies CASCADE;
  DROP FUNCTION IF EXISTS scm.fn_apply_due_upgrade_prices();
  DROP FUNCTION IF EXISTS scm.fn_schedule_upgrade_price(bigint, text, text, date, jsonb);
  DROP FUNCTION IF EXISTS scm.fn_upgrade_price_log() CASCADE;
  DROP FUNCTION IF EXISTS scm.fn_upgrade_price_on(bigint, text, text, date);
  DROP FUNCTION IF EXISTS scm.fn_crew_actor() CASCADE;
`;

const TABLES = `
  CREATE TABLE public.companies (id bigint PRIMARY KEY, code text NOT NULL);
  INSERT INTO public.companies VALUES (${HOUZS}, 'HOUZS'), (${CO}, '2990');
  CREATE TABLE scm.fabric_tier_addon_config (
    id integer PRIMARY KEY, sofa_tier2_delta integer NOT NULL DEFAULT 0, sofa_tier3_delta integer NOT NULL DEFAULT 0,
    bedframe_tier2_delta integer NOT NULL DEFAULT 0, bedframe_tier3_delta integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, company_id bigint NOT NULL);
  CREATE TABLE scm.fabric_library (
    id text PRIMARY KEY, label text NOT NULL, active boolean NOT NULL DEFAULT true,
    sofa_tier text, bedframe_tier text, company_id bigint NOT NULL);
  CREATE TABLE scm.product_models (id uuid PRIMARY KEY, company_id bigint NOT NULL);
  CREATE TABLE scm.compartment_library (id text PRIMARY KEY);
  CREATE TABLE scm.model_fabric_tier_overrides (
    model_id uuid PRIMARY KEY REFERENCES scm.product_models(id) ON DELETE CASCADE,
    tier2_delta integer, tier3_delta integer, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, company_id bigint NOT NULL);
  CREATE TABLE scm.compartment_fabric_tier_overrides (
    compartment_id text NOT NULL REFERENCES scm.compartment_library(id) ON DELETE CASCADE,
    tier2_delta integer, tier3_delta integer, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, company_id bigint NOT NULL,
    PRIMARY KEY (compartment_id, company_id));
  CREATE TABLE scm.special_addons (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL, label text NOT NULL DEFAULT '', selling_price_sen integer NOT NULL DEFAULT 0,
    cost_price_sen integer NOT NULL DEFAULT 0, option_groups jsonb NOT NULL DEFAULT '[]', compartment_prices jsonb NOT NULL DEFAULT '[]',
    active boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now(), company_id bigint NOT NULL, UNIQUE (company_id, code));
  CREATE TABLE scm.special_addons_history (
    id text PRIMARY KEY, addons jsonb NOT NULL, effective_from date NOT NULL, created_at timestamptz NOT NULL, company_id bigint NOT NULL);
  CREATE FUNCTION scm.fn_crew_actor() RETURNS bigint LANGUAGE sql STABLE AS
    $$ SELECT (NULLIF(current_setting('request.headers', true), '')::json->>'x-houzs-user-id')::bigint $$;
`;

const PRICES = `
  INSERT INTO scm.fabric_tier_addon_config (id, sofa_tier2_delta, sofa_tier3_delta, company_id) VALUES (1, 0, 0, ${HOUZS}), (2, 130, 260, ${CO});
  INSERT INTO scm.fabric_library (id, label, sofa_tier, bedframe_tier, company_id) VALUES
    ('EM', 'Embrace', 'PRICE_2', NULL, ${CO}), ('WEA', 'Weave', NULL, NULL, ${CO}), ('HZ', 'Houzs series', NULL, NULL, ${HOUZS});
  INSERT INTO scm.product_models VALUES ('${MODEL}', ${CO}), ('${HOUZS_MODEL}', ${HOUZS});
  INSERT INTO scm.compartment_library VALUES ('CNR'), ('L(LHF)');
  INSERT INTO scm.compartment_fabric_tier_overrides (compartment_id, tier2_delta, tier3_delta, company_id) VALUES ('CNR', 250, 500, ${CO});
  INSERT INTO scm.special_addons (code, selling_price_sen, cost_price_sen, compartment_prices, company_id) VALUES
    ('Latex Seat', 51000, 30000, '[{"compartment": "CNR", "sellingPriceSen": 101000}]', ${CO}),
    ('Headboard', 12500, 100, '[]', ${CO}), ('Headboard', 0, 100, '[]', ${HOUZS});
  INSERT INTO scm.special_addons_history (id, addons, effective_from, created_at, company_id) VALUES
    ('old', '[{"code": "Latex Seat", "sellingPriceSen": 1}]', '2026-10-01', '2026-10-01', ${CO}),
    ('last', '[{"code": "Latex Seat", "sellingPriceSen": 50000, "optionGroups": [], "compartmentPrices": [{"compartment": "CNR", "sellingPriceSen": 100000}]},
               {"code": "Headboard", "sellingPriceSen": 12500, "optionGroups": [], "compartmentPrices": []},
               {"code": "Gone", "sellingPriceSen": 700}]', '2026-11-18', '2026-11-18', ${CO}),
    ('after', '[{"code": "Latex Seat", "sellingPriceSen": 2}]', '2026-12-15', '2026-12-15 20:00+08', ${CO});
`;

type Price = Record<string, unknown>;
type Change = { starts_on: string; changes: Price; waiting: boolean };

let sql: Sql;

async function migrate(prices: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_scm_upgrade_price_changes.sql'));
  if (files.length !== 1) throw new Error(`expected one *_scm_upgrade_price_changes.sql, found ${files.length}`);
  const stmts = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP} ${TABLES} ${prices}`);
  await sql.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
}

const today = async (plus = 0): Promise<string> =>
  (await sql`SELECT ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date + ${plus}::int)::text AS d`)[0]!.d as string;
const on = async (day: string, kind: string, ref = '', co = CO): Promise<Price> =>
  (await sql`SELECT scm.fn_upgrade_price_on(${co}::bigint, ${kind}, ${ref}, ${day}::date) AS v`)[0]!.v as Price;
const rowsOf = async (kind: string, ref = '', co = CO): Promise<Change[]> =>
  (await sql`SELECT starts_on::text, changes, applied_at IS NULL AS waiting FROM scm.upgrade_price_changes
              WHERE company_id = ${co} AND kind = ${kind} AND ref = ${ref} ORDER BY starts_on`) as unknown as Change[];
const schedule = async (kind: string, ref: string, day: string, changes: Price, co = CO): Promise<boolean> =>
  (await sql`SELECT scm.fn_schedule_upgrade_price(${co}::bigint, ${kind}, ${ref}, ${day}::date, ${JSON.stringify(changes)}::text::jsonb) AS ok`)[0]!.ok as boolean;
const apply = async (): Promise<{ applied: number; failed: string[] }> =>
  (await sql`SELECT scm.fn_apply_due_upgrade_prices() AS r`)[0]!.r as { applied: number; failed: string[] };
const startStateLongAgo = () => sql`UPDATE scm.upgrade_price_changes SET starts_on = DATE '2026-01-01' WHERE starts_on = DATE '2026-12-16'`;
const comeDue = () => sql`UPDATE scm.upgrade_price_changes SET starts_on = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date WHERE applied_at IS NULL`;

describePg('upgrade prices with a start date', () => {
  beforeAll(() => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  });
  beforeEach(() => migrate(PRICES));
  afterAll(async () => { await sql.unsafe(DROP); await sql.end(); });

  describe('the start state', () => {
    test('an order before 2026-12-16 keeps what 2990 charged then; the new prices count from that day', async () => {
      expect(await on('2026-12-15', 'amounts')).toMatchObject({ sofa_tier2_delta: 125, sofa_tier3_delta: 250, bedframe_tier2_delta: 0 });
      expect(await on('2026-12-16', 'amounts')).toMatchObject({ sofa_tier2_delta: 130, sofa_tier3_delta: 260, bedframe_tier2_delta: 0 });
      expect(await on('2026-12-15', 'special', 'Latex Seat')).toMatchObject({
        selling_price_sen: 50000, compartment_prices: [{ compartment: 'CNR', sellingPriceSen: 100000 }],
      });
      expect(await on('2026-12-16', 'special', 'Latex Seat')).toMatchObject({
        selling_price_sen: 51000, compartment_prices: [{ compartment: 'CNR', sellingPriceSen: 101000 }],
      });
    });

    test('a price that did not change has one record, from the beginning, and so has the other company', async () => {
      const first = [expect.objectContaining({ starts_on: '2000-01-01', waiting: false })];
      for (const [kind, ref, co] of [
        ['compartment', 'CNR', CO], ['series', 'EM', CO], ['series', 'WEA', CO], ['special', 'Headboard', CO],
        ['amounts', '', HOUZS], ['series', 'HZ', HOUZS], ['special', 'Headboard', HOUZS],
      ] as const) expect(await rowsOf(kind, ref, co)).toEqual(first);
      expect(await rowsOf('special', 'Gone')).toEqual([]);
    });

    test('a corner price already cleared and a series already raised start on 2026-12-16 too', async () => {
      await migrate(`${PRICES}
        DELETE FROM scm.compartment_fabric_tier_overrides;
        UPDATE scm.fabric_library SET sofa_tier = 'PRICE_2' WHERE id = 'WEA';`);
      expect(await on('2026-12-15', 'compartment', 'CNR')).toEqual({ tier2_delta: 250, tier3_delta: 500 });
      expect(await on('2026-12-16', 'compartment', 'CNR')).toEqual({ tier2_delta: null, tier3_delta: null });
      expect(await on('2026-12-15', 'series', 'WEA')).toEqual({ sofa_tier: null, bedframe_tier: null });
      expect(await on('2026-12-16', 'series', 'WEA')).toEqual({ sofa_tier: 'PRICE_2', bedframe_tier: null });
    });
  });

  describe('a price changed now', () => {
    beforeEach(startStateLongAgo);

    test('counts from today, whoever wrote it, and only the column that changed', async () => {
      await sql.begin(async (tx) => {
        await tx`SELECT set_config('request.headers', '{"x-houzs-user-id": "77"}', true)`;
        await tx`UPDATE scm.fabric_library SET sofa_tier = 'PRICE_3', label = 'Embrace 2' WHERE id = 'EM'`;
      });
      expect(await on(await today(-1), 'series', 'EM')).toEqual({ sofa_tier: 'PRICE_2', bedframe_tier: null });
      expect((await rowsOf('series', 'EM'))[1]).toEqual({ starts_on: await today(), changes: { sofa_tier: 'PRICE_3' }, waiting: false });
      expect(await sql`SELECT changed_by::int FROM scm.upgrade_price_changes WHERE ref = 'EM' AND starts_on = ${await today()}`).toEqual([{ changed_by: 77 }]);
    });

    test('twice in one day is one record; a label or a cost is none', async () => {
      await sql`UPDATE scm.special_addons SET selling_price_sen = 13000 WHERE code = 'Headboard' AND company_id = ${CO}`;
      await sql`UPDATE scm.special_addons SET selling_price_sen = 14000, option_groups = '[{"label": "Side"}]' WHERE code = 'Headboard' AND company_id = ${CO}`;
      await sql`UPDATE scm.special_addons SET cost_price_sen = 1, label = 'HB', active = false WHERE company_id = ${HOUZS}`;
      expect((await rowsOf('special', 'Headboard')).slice(1)).toEqual([
        { starts_on: await today(), changes: { selling_price_sen: 14000, option_groups: [{ label: 'Side' }] }, waiting: false },
      ]);
      expect(await rowsOf('special', 'Headboard', HOUZS)).toHaveLength(1);
    });

    test('a new series counts from the beginning; a model or compartment price from the day it is set to the day it is cleared', async () => {
      await sql`INSERT INTO scm.fabric_library (id, label, sofa_tier, company_id) VALUES ('NEW', 'New', 'PRICE_2', ${CO})`;
      expect(await on('2026-01-01', 'series', 'NEW')).toEqual({ sofa_tier: 'PRICE_2', bedframe_tier: null });
      await sql`INSERT INTO scm.model_fabric_tier_overrides (model_id, tier2_delta, company_id) VALUES (${MODEL}, 0, ${CO})`;
      expect(await on(await today(-1), 'model', MODEL)).toEqual({});
      expect(await on(await today(), 'model', MODEL)).toEqual({ tier2_delta: 0 });
      await sql`DELETE FROM scm.compartment_fabric_tier_overrides WHERE compartment_id = 'CNR'`;
      expect(await on(await today(-1), 'compartment', 'CNR')).toMatchObject({ tier2_delta: 250, tier3_delta: 500 });
      expect(await on(await today(), 'compartment', 'CNR')).toEqual({ tier2_delta: null, tier3_delta: null });
    });

    test('a deleted add-on keeps its price for the orders that carry it', async () => {
      await sql`DELETE FROM scm.special_addons WHERE code = 'Latex Seat'`;
      expect(await on(await today(), 'special', 'Latex Seat')).toMatchObject({ selling_price_sen: expect.any(Number) });
      expect(await rowsOf('special', 'Latex Seat')).toHaveLength(2);
    });
  });

  describe('a price for a later day', () => {
    beforeEach(startStateLongAgo);

    test('waits: the live price stays, and the record starts on its day', async () => {
      const day = await today(10);
      expect(await schedule('amounts', '', day, { sofa_tier2_delta: 200, sofa_tier3_delta: 260, bedframe_tier2_delta: 0 })).toBe(true);
      expect((await rowsOf('amounts')).at(-1)).toEqual({ starts_on: day, changes: { sofa_tier2_delta: 200 }, waiting: true });
      expect(await sql`SELECT sofa_tier2_delta FROM scm.fabric_tier_addon_config WHERE company_id = ${CO}`).toEqual([{ sofa_tier2_delta: 130 }]);
      expect(await apply()).toEqual({ applied: 0, failed: [] });
    });

    test('a second save for the same day adds to it, and one that changes nothing leaves no record', async () => {
      const day = await today(10);
      await schedule('series', 'EM', day, { sofa_tier: 'PRICE_3' });
      await schedule('series', 'EM', day, { bedframe_tier: 'PRICE_1' });
      expect((await rowsOf('series', 'EM')).at(-1)!.changes).toEqual({ sofa_tier: 'PRICE_3', bedframe_tier: 'PRICE_1' });
      await schedule('series', 'EM', day, { sofa_tier: 'PRICE_2', bedframe_tier: null });
      expect(await rowsOf('series', 'EM')).toHaveLength(1);
      await schedule('special', 'Headboard', day, { option_groups: [], selling_price_sen: 12500 });
      expect(await rowsOf('special', 'Headboard')).toHaveLength(1);
    });

    test('an item this company does not have is refused', async () => {
      expect(await schedule('series', 'HZ', await today(10), { sofa_tier: 'PRICE_2' })).toBe(false);
      expect(await schedule('special', 'No such', await today(10), { selling_price_sen: 1 })).toBe(false);
      expect(await rowsOf('series', 'HZ')).toEqual([]);
    });

    test('goes on the live tables when its day comes, every kind, and is recorded once', async () => {
      const day = await today(10);
      await schedule('amounts', '', day, { sofa_tier2_delta: 200 });
      await schedule('series', 'WEA', day, { sofa_tier: 'PRICE_2' });
      await schedule('model', MODEL, day, { tier2_delta: 90, tier3_delta: null });
      await schedule('compartment', 'CNR', day, { tier2_delta: null, tier3_delta: null });
      await schedule('compartment', 'L(LHF)', day, { tier2_delta: 10, tier3_delta: 20 });
      await schedule('special', 'Latex Seat', day, { selling_price_sen: 60000, compartment_prices: [{ compartment: 'CNR', sellingPriceSen: 1 }] });
      const records = async () => (await sql`SELECT count(*)::int AS n FROM scm.upgrade_price_changes`)[0]!.n as number;
      const before = await records();
      await comeDue();
      expect(await apply()).toEqual({ applied: 6, failed: [] });
      expect(await sql`SELECT sofa_tier2_delta, sofa_tier3_delta FROM scm.fabric_tier_addon_config ORDER BY company_id`)
        .toEqual([{ sofa_tier2_delta: 0, sofa_tier3_delta: 0 }, { sofa_tier2_delta: 200, sofa_tier3_delta: 260 }]);
      expect(await sql`SELECT sofa_tier FROM scm.fabric_library WHERE id = 'WEA'`).toEqual([{ sofa_tier: 'PRICE_2' }]);
      expect(await sql`SELECT tier2_delta, tier3_delta FROM scm.model_fabric_tier_overrides`).toEqual([{ tier2_delta: 90, tier3_delta: null }]);
      expect(await sql`SELECT compartment_id, tier2_delta FROM scm.compartment_fabric_tier_overrides`).toEqual([{ compartment_id: 'L(LHF)', tier2_delta: 10 }]);
      expect(await sql`SELECT selling_price_sen, cost_price_sen, compartment_prices FROM scm.special_addons WHERE code = 'Latex Seat'`)
        .toEqual([{ selling_price_sen: 60000, cost_price_sen: 30000, compartment_prices: [{ compartment: 'CNR', sellingPriceSen: 1 }] }]);
      expect(await records()).toBe(before);
      expect(await apply()).toEqual({ applied: 0, failed: [] });
    });

    test('an edit made now before its day stands until that day', async () => {
      await schedule('amounts', '', await today(10), { sofa_tier3_delta: 300 });
      await sql`UPDATE scm.fabric_tier_addon_config SET sofa_tier2_delta = 150, sofa_tier3_delta = 280 WHERE company_id = ${CO}`;
      expect(await on(await today(9), 'amounts')).toMatchObject({ sofa_tier2_delta: 150, sofa_tier3_delta: 280 });
      expect(await on(await today(10), 'amounts')).toMatchObject({ sofa_tier2_delta: 150, sofa_tier3_delta: 300 });
    });

    test('one that cannot be written stays waiting and is named; the others go through', async () => {
      await schedule('special', 'Headboard', await today(10), { selling_price_sen: 'not a price' });
      await schedule('series', 'WEA', await today(10), { sofa_tier: 'PRICE_2' });
      await comeDue();
      const r = await apply();
      expect(r.applied).toBe(1);
      expect(r.failed).toEqual([expect.stringMatching(/^special Headboard: /)]);
      expect((await rowsOf('special', 'Headboard')).at(-1)!.waiting).toBe(true);
    });

    test('one for a model deleted in the meantime is dropped quietly', async () => {
      await schedule('model', HOUZS_MODEL, await today(10), { tier2_delta: 90, tier3_delta: null }, HOUZS);
      await sql`DELETE FROM scm.product_models WHERE id = ${HOUZS_MODEL}`;
      await comeDue();
      expect(await apply()).toEqual({ applied: 1, failed: [] });
      expect(await sql`SELECT count(*)::int AS n FROM scm.model_fabric_tier_overrides`).toEqual([{ n: 0 }]);
    });
  });
});
