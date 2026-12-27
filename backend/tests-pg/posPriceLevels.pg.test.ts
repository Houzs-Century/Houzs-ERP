import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { SOFA_PRICE_TIERS } from '../src/scm/shared';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migration(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

let admin: Sql;

const DROP_FIXTURE = `
  DROP TABLE IF EXISTS scm.pos_sofa_combos, scm.fabric_trackings, scm.product_models, scm.mfg_products CASCADE;
  DROP FUNCTION IF EXISTS scm.pos_sofa_combo_insert(bigint, jsonb, jsonb) CASCADE;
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
    CREATE TABLE scm.pos_sofa_combos (id uuid);
    CREATE TABLE scm.fabric_trackings (id text, company_id bigint, fabric_code text, sofa_price_tier text, PRIMARY KEY (company_id, id));
    INSERT INTO scm.fabric_trackings VALUES
      ('1', 2, 'BF-01', 'PRICE_3'), ('2', 2, 'EM-01', 'PRICE_4'), ('3', 2, 'MONZA FL 113', 'PRICE_4'), ('4', 2, 'PLAIN', NULL), ('5', 2, 'SOFA-ONLY', 'PRICE_3'),
      ('1', 1, 'BF-01', 'PRICE_3');
    CREATE TABLE scm.product_models (id text, company_id bigint, category text, allowed_options jsonb);
    INSERT INTO scm.product_models VALUES
      ('aria', 2, 'BEDFRAME', '{"fabrics": ["EM-01"]}'), ('cody', 2, 'BEDFRAME', NULL), ('orion', 2, 'BEDFRAME', '{"fabrics": null}'),
      ('annsa', 2, 'SOFA', '{"fabrics": ["SOFA-ONLY"]}'), ('houzs', 1, 'BEDFRAME', '{"fabrics": ["MONZA FL 113"]}');
    CREATE TABLE scm.mfg_products (id text PRIMARY KEY, company_id bigint, sell_price_sen integer);
    INSERT INTO scm.mfg_products VALUES ('ARIA-K', 2, 169000);
  `);
  await admin.unsafe(await migration('_scm_pos_sofa_fabric_price_tiers.sql'));
}

describePg('Price 1-6 for sofas and bedframes (mig *_scm_pos_price_levels)', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await admin?.unsafe(DROP_FIXTURE);
    await admin?.end({ timeout: 5 });
  });
  beforeEach(reset);

  const apply = async () => admin.unsafe(await migration('_scm_pos_price_levels.sql'));
  const levels = async () => Object.fromEntries((await admin.unsafe(
    `SELECT company_id || ' ' || fabric_code AS k, pos_sofa_price_tier AS s, pos_bedframe_price_tier AS b FROM scm.fabric_trackings ORDER BY 1`)).map((r) => [r.k, [r.s, r.b]]));

  test('every fabric a 2990 bedframe is made in stays at Price 2, any other follows its sofa level, and no sofa level moves', async () => {
    await apply();
    expect(await levels()).toEqual({
      '1 BF-01': [null, null], '2 BF-01': ['PRICE_3', 'PRICE_2'], '2 EM-01': ['PRICE_4', 'PRICE_2'], '2 MONZA FL 113': ['PRICE_4', 'PRICE_4'],
      '2 PLAIN': [null, null], '2 SOFA-ONLY': ['PRICE_3', 'PRICE_3'],
    });
  });

  test('a second run keeps a level set since', async () => {
    await apply();
    await admin.unsafe(`UPDATE scm.fabric_trackings SET pos_bedframe_price_tier = 'PRICE_HTL', pos_sofa_price_tier = 'PRICE_FTL' WHERE company_id = 2 AND fabric_code = 'BF-01'`);
    const before = await levels();
    await apply();
    expect(await levels()).toEqual(before);
    expect(before['2 BF-01']).toEqual(['PRICE_FTL', 'PRICE_HTL']);
  });

  test('takes the six levels and nothing else, for each', async () => {
    await apply();
    for (const column of ['pos_sofa_price_tier', 'pos_bedframe_price_tier']) {
      for (const level of SOFA_PRICE_TIERS) await admin.unsafe(`UPDATE scm.fabric_trackings SET ${column} = $1`, [level]);
      await expect(admin.unsafe(`UPDATE scm.fabric_trackings SET ${column} = 'PRICE_5'`)).rejects.toThrow(/check constraint/);
    }
  });

  test('a product starts with no price at another level, and keeps its own', async () => {
    await apply();
    expect(await admin.unsafe(`SELECT sell_price_sen, pos_tier_prices FROM scm.mfg_products`)).toEqual([{ sell_price_sen: 169000, pos_tier_prices: {} }]);
  });
});
