import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';
import { defaultPolicyRow } from '../src/services/positionPolicy';

/* Security audit re-review N1 (2026-12-15): the backfill that gives every Title
 * a position_policy row. It must write, for each Title with no row, exactly what
 * services/positionPolicy.ts defaultPolicyRow computes (the name rule as it
 * resolves today), leave existing rows alone, and pick the sales cohort when any
 * holder sits in a sales department. Replays the real migration files in order. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
let sql: Sql;

async function applyBySuffix(db: Sql, suffix: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix}, found ${files.length}`);
  const stmts = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await db.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
}

const DEPTS: Array<[number, string]> = [[1, 'Sales Department'], [2, 'Operation Department'], [3, 'Finance Department'], [4, 'Management']];
/** id, name, slug, own department */
const TITLES: Array<[number, string, string, number | null]> = [
  [1, 'Super Admin', 'sa_x', 4],
  [2, 'Zeta Coordinator', 'zeta', 1],
  [3, 'Zeta Coordinator Ops', 'zeta_ops', 2],
  [4, 'Regional Sales Director', 'rsd', 1],
  [5, 'Finance Manager', 'fin_new', 3],
  [6, 'Procurement/Purchasing', 'proc_new', null],
  [7, 'Logistics', 'logistics', 2],
  [8, 'Driver', 'driver_new', 2],
  [9, 'Outsource Transporter', 'ot_new', 2],
  [10, 'Storekeeper Supervisor', 'sks_new', 2],
  [11, 'Warehouse Crew Penang', 'wc_penang', 2],
  [12, 'Calendar Viewer', 'cv_new', null],
  [13, 'Operation Executive', 'ops_exec_x', 2],
  [14, 'Mixed Coordinator', 'mixed', 2],
  [15, 'Owner', 'owner_x', null],
];
/** user id, position, department */
const HOLDERS: Array<[number, number, number]> = [[1, 3, 2], [2, 14, 2], [3, 14, 1]];

describePg('position_policy: every Title gets a row (real postgres)', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    await sql.unsafe(`
      DROP TABLE IF EXISTS public.position_policy CASCADE;
      DROP TABLE IF EXISTS public.users CASCADE;
      DROP TABLE IF EXISTS public.positions CASCADE;
      DROP TABLE IF EXISTS public.departments CASCADE;
      CREATE TABLE public.departments (id bigint PRIMARY KEY, name text);
      CREATE TABLE public.positions (id integer PRIMARY KEY, name text, slug text UNIQUE, department_id bigint);
      CREATE TABLE public.users (id integer PRIMARY KEY, position_id integer, department_id bigint);
    `);
    for (const [id, name] of DEPTS) await sql`INSERT INTO public.departments VALUES (${id}, ${name})`;
    for (const [id, name, slug, dept] of TITLES) await sql`INSERT INTO public.positions VALUES (${id}, ${name}, ${slug}, ${dept})`;
    for (const [id, pos, dept] of HOLDERS) await sql`INSERT INTO public.users VALUES (${id}, ${pos}, ${dept})`;
    await applyBySuffix(sql, '_position_policy.sql');
    await applyBySuffix(sql, '_position_policy_duty.sql');
    await applyBySuffix(sql, '_position_policy_outsource_fleet.sql');
    await sql`INSERT INTO public.position_policy (position_id, cohort, profile) VALUES (13, 'restricted', 'calendar_viewer')`;
    await applyBySuffix(sql, '_position_policy_every_title.sql');
  });

  afterAll(async () => {
    await sql?.unsafe(`DROP TABLE IF EXISTS public.position_policy, public.users, public.positions CASCADE`);
    await sql?.end();
  });

  test('every Title has a row afterwards', async () => {
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM public.positions p WHERE NOT EXISTS (SELECT 1 FROM public.position_policy pp WHERE pp.position_id = p.id)`;
    expect(n).toBe(0);
  });

  test('each backfilled row is exactly defaultPolicyRow (the name rule today)', async () => {
    const rows = await sql`SELECT position_id, cohort, profile, can_move_money, can_write_config, is_fleet, duty FROM public.position_policy WHERE updated_at = '2026-12-15 21:00:00+00'`;
    expect(rows.length).toBe(TITLES.length - 1);
    for (const r of rows) {
      const [id, name, , own] = TITLES.find(([i]) => i === r.position_id)!;
      const depts = [own, ...HOLDERS.filter(([, p]) => p === id).map(([, , d]) => d)].map((d) => DEPTS.find(([i]) => i === d)?.[1] ?? null);
      const want = defaultPolicyRow(id, name, depts);
      expect({ ...r, can_move_money: !!r.can_move_money, can_write_config: !!r.can_write_config, is_fleet: !!r.is_fleet }, name).toEqual(want);
    }
  });

  test('the reviewer\'s Title in Sales stays sales; a Title with any sales holder is sales; a row already there is untouched', async () => {
    const byId = async (id: number) => (await sql`SELECT cohort, profile FROM public.position_policy WHERE position_id = ${id}`)[0];
    expect(await byId(2)).toEqual({ cohort: 'sales', profile: 'rep' });
    expect(await byId(3)).toEqual({ cohort: 'full', profile: null });
    expect(await byId(14)).toEqual({ cohort: 'sales', profile: 'rep' });
    expect(await byId(4)).toEqual({ cohort: 'sales', profile: 'director' });
    expect(await byId(13)).toEqual({ cohort: 'restricted', profile: 'calendar_viewer' });
  });
});
