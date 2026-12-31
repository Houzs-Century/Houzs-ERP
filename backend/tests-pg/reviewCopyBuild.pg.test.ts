import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newPassword, scramVerifier } from '../scripts/lib/review-copy-target.mjs';
import { buildLocalSchema } from '../scripts/review-copy/local-schema.mjs';
import { emptyScreens, mytToday } from '../scripts/review-copy/seed.mjs';

/* backend/scripts/review-copy/build.mjs end to end: a schema-only dump of one
 * database loaded into another as review_app, then the invented seed.
 * The source schema is what the repo can rebuild (local-schema.mjs), which is
 * not the whole hosted schema: a green run proves the build and the seed against
 * these tables, and MODE=plan proves them against production's.
 * SKIPPED, not failed, without TEST_DATABASE_URL. Needs pg_dump (or PG_DUMP). */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const SOURCE = 'review_copy_source_test';
const TARGET = 'review_copy_build_test';
const password = newPassword();

const address = (database: string, user?: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  if (user) {
    u.username = user;
    u.password = password;
  }
  return u.toString();
};
const open = (to: string) => postgres(to, { max: 1, prepare: false, onnotice: () => {} });

const build = async (env: Record<string, string> = {}) => {
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../scripts/review-copy/build.mjs', import.meta.url))], {
    env: {
      ...process.env,
      PRODUCTION_DATABASE_URL: address(SOURCE),
      REVIEW_DATABASE_URL: address(TARGET, 'review_app'),
      STORE_REVIEW_COPY_EMAIL: 'reviewer@example.invalid',
      REVIEW_PASSWORD_HASH: 'c2FsdA==$aGFzaA==',
      MODE: 'plan',
      CONFIRM: '',
      ...env,
    },
  });
  return stdout;
};
const apply = () => build({ MODE: 'apply', CONFIRM: 'REBUILD THE REVIEW COPY' });

describePg('the review copy build', () => {
  let admin: Sql;
  let target: Sql;

  const clear = async () => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SOURCE} WITH (FORCE)`);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${TARGET} WITH (FORCE)`);
    await admin.unsafe('DROP ROLE IF EXISTS review_app');
  };

  beforeAll(async () => {
    admin = open(url);
    await clear();
    for (const role of ['anon', 'authenticated', 'service_role', 'authenticator']) {
      await admin.unsafe(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    }
    await admin.unsafe(`CREATE ROLE review_app LOGIN PASSWORD '${scramVerifier(password)}'`);
    await admin.unsafe(`CREATE DATABASE ${SOURCE}`);
    await admin.unsafe(`CREATE DATABASE ${TARGET}`);
    await admin.unsafe(`GRANT CREATE ON DATABASE ${TARGET} TO review_app`);

    const source = open(address(SOURCE));
    await buildLocalSchema(source);
    await source.unsafe(`CREATE TABLE public._pg_migrations (filename text PRIMARY KEY, checksum text);
      INSERT INTO public._pg_migrations VALUES ('0001_a.sql', 'x')`);
    await source.end();

    target = open(address(TARGET));
    await target.unsafe(`CREATE SCHEMA extensions; CREATE EXTENSION pg_trgm SCHEMA extensions; CREATE EXTENSION pgcrypto SCHEMA extensions;
      GRANT USAGE ON SCHEMA extensions TO review_app, service_role;
      CREATE SCHEMA archive_houzs_20260612; CREATE TABLE archive_houzs_20260612.kept (a int);
      DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION review_app; CREATE SCHEMA scm AUTHORIZATION review_app;
      GRANT USAGE ON SCHEMA public, scm TO service_role`);
  }, 120_000);

  afterAll(async () => {
    await target?.end();
    await clear();
    await admin.end();
  }, 60_000);

  const relations = async () => (await target`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'scm')`)[0].n;

  test('plan rehearses the whole build and leaves nothing', async () => {
    expect(await build()).toContain('rehearsal checked out and was rolled back');
    expect(await relations()).toBe(0);
  }, 120_000);

  test('apply without the phrase is refused', async () => {
    await expect(build({ MODE: 'apply' })).rejects.toThrow(/REBUILD THE REVIEW COPY/);
    expect(await relations()).toBe(0);
  }, 60_000);

  test('apply fills every phone screen, and a second apply rebuilds without doubling', async () => {
    expect(await apply()).toContain('verified on a fresh connection');
    const counts = () => target`SELECT (SELECT count(*) FROM scm.mfg_sales_orders)::int AS orders, (SELECT count(*) FROM public.users)::int AS people`;
    const [first] = await counts();
    expect(await apply()).toContain('verified on a fresh connection');
    expect((await counts())[0]).toEqual(first);
    expect(await emptyScreens(target)).toEqual([]);
    expect(await target`SELECT archive_schema FROM public.review_copy_marker`).toHaveLength(1);
    expect(await target`SELECT 1 FROM pg_tables WHERE schemaname = 'archive_houzs_20260612' AND tablename = 'kept'`).toHaveLength(1);
  }, 120_000);

  test('nothing a reviewer would do is already done today or later', async () => {
    const today = mytToday();
    const [done] = await target`SELECT
      (SELECT count(*) FROM public.hr_attendance WHERE work_date::text >= ${today})::int AS punches,
      (SELECT count(*) FROM scm.delivery_orders WHERE status::text = 'DELIVERED' AND delivered_at::date::text >= ${today})::int AS deliveries,
      (SELECT count(*) FROM scm.trip_stops s JOIN scm.trips t ON t.id = s.trip_id WHERE t.trip_date::text >= ${today})::int AS open_stops`;
    expect(done.punches).toBe(0);
    expect(done.deliveries).toBe(0);
    expect(done.open_stops).toBeGreaterThanOrEqual(2 * 14);
  });
});
