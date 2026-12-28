import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migration(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

let admin: Sql;

async function reset(sql: Sql): Promise<void> {
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname !== '/houzs_test') {
    throw new Error('PG integration tests run only against the disposable local houzs_test database');
  }
  await sql.unsafe(`
    DO $roles$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $roles$;
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP TABLE IF EXISTS scm.pos_sofa_combo_audit, scm.pos_sofa_combos, scm.sofa_combo_pricing, scm.fabric_trackings,
      scm.sofa_quick_picks, scm.personal_quick_picks CASCADE;
    DROP FUNCTION IF EXISTS scm.pos_sofa_combo_insert(bigint, jsonb, jsonb), scm.pos_sofa_combo_retire(bigint, uuid, jsonb),
      scm.pos_sofa_combos_guard(), scm.pos_sofa_combo_audit_guard() CASCADE;
    DROP TABLE IF EXISTS public.companies CASCADE;
    CREATE TABLE public.companies (id bigint PRIMARY KEY, code text);
    INSERT INTO public.companies VALUES (1, 'HOUZS'), (2, '2990');
    CREATE TABLE scm.sofa_quick_picks (id uuid);
    CREATE TABLE scm.personal_quick_picks (id uuid);
    CREATE TABLE scm.fabric_trackings (id text, company_id bigint, fabric_code text, sofa_price_tier text, PRIMARY KEY (company_id, id));
    INSERT INTO scm.fabric_trackings VALUES
      ('EM-01', 2, 'EM-01', 'PRICE_2'), ('MONZA_FL_113', 2, 'MONZA FL 113', 'PRICE_4'), ('PLAIN', 2, 'PLAIN', NULL),
      ('EM-01', 1, 'EM-01', 'PRICE_2');
  `);
  await sql.unsafe(await migration('_scm_pos_sofa_combos.sql'));
  await sql.unsafe(await migration('_scm_sofa_combo_accessories.sql'));
}

const insert = (row: object) => admin.unsafe<Array<Record<string, unknown>>>(
  `SELECT * FROM scm.pos_sofa_combo_insert(2, $1::text::jsonb, '{"user_id":42,"name":"Loo"}'::jsonb)`,
  [JSON.stringify({ base_model: 'Annsa', modules: [['2S']], tier: 'PRICE_1', selling_prices_by_height: { 24: 380000 }, effective_from: '2026-12-25', ...row })],
);

describePg('sofa price tiers by fabric (mig *_scm_pos_sofa_fabric_price_tiers)', () => {
  beforeAll(async () => { admin = postgres(url, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end({ timeout: 5 }); });
  beforeEach(async () => { await reset(admin); });

  const apply = async () => admin.unsafe(await migration('_scm_pos_sofa_fabric_price_tiers.sql'));
  const tiers = async () => Object.fromEntries((await admin.unsafe(
    `SELECT company_id || ' ' || fabric_code AS k, pos_sofa_price_tier AS t FROM scm.fabric_trackings ORDER BY 1`)).map((r) => [r.k, r.t]));

  test('fills 2990\'s fabrics from the converter, leaves the other company alone, and keeps a tier set since on a re-run', async () => {
    await apply();
    expect(await tiers()).toEqual({ '1 EM-01': null, '2 EM-01': 'PRICE_2', '2 MONZA FL 113': 'PRICE_4', '2 PLAIN': null });
    await admin.unsafe(`UPDATE scm.fabric_trackings SET pos_sofa_price_tier = 'PRICE_3' WHERE company_id = 2 AND id = 'MONZA_FL_113'`);
    await apply();
    expect((await tiers())['2 MONZA FL 113']).toBe('PRICE_3');
    await expect(admin.unsafe(`UPDATE scm.fabric_trackings SET pos_sofa_price_tier = 'PRICE_5'`)).rejects.toThrow(/check constraint/);
  });

  test('a combo saved before the migration has no tier prices; one saved after keeps and audits them', async () => {
    const [before] = await insert({});
    await apply();
    expect((await admin.unsafe(`SELECT tier_prices FROM scm.pos_sofa_combos WHERE id = $1`, [String(before!.id)]))[0]!.tier_prices).toEqual({});
    const tier_prices = { PRICE_4: { selling_prices_by_height: { 24: 800000 }, pwp_prices_by_height: { 24: null } } };
    const [saved] = await insert({ tier_prices });
    expect(saved!.tier_prices).toEqual(tier_prices);
    const [audit] = await admin.unsafe(`SELECT detail FROM scm.pos_sofa_combo_audit WHERE combo_id = $1`, [String(saved!.id)]);
    expect((audit!.detail as Record<string, unknown>).tier_prices).toEqual(tier_prices);
    expect((await insert({}))[0]!.tier_prices).toEqual({});
  });

  test('the combo table still refuses every other writer', async () => {
    await apply();
    const [saved] = await insert({});
    await expect(admin.unsafe(`UPDATE scm.pos_sofa_combos SET tier_prices = '{}' WHERE id = $1`, [String(saved!.id)]))
      .rejects.toThrow(/written only by the 2990 POS/);
  });
});
