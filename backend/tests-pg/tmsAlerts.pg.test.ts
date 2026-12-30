import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { d1Compat } from '../src/db/d1-compat';
import { parseTmsAlert, raiseTmsAlert } from '../src/scm/lib/tms-alerts';
import type { Env } from '../src/types';
import { autocommitClient } from './lib/autocommit-client';

/** Contract endpoint 8 on real Postgres: the notice table of the migrations, and calls at the same moment. */
const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'tms_alerts';
const migrations = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const DO_1 = '00000000-0000-4000-8000-000000000001';

let admin: Sql;
let sql: Sql;

function ring(dedupeKey: string, companyId = 1) {
  const parsed = parseTmsAlert({ kind: 'COURIER_PROBLEM', doId: DO_1, title: 'Parcel DO-1: delivery failed', body: 'SPX code 5001.', dedupeKey });
  if (!parsed.ok) throw new Error(parsed.message);
  return raiseTmsAlert({ DB: d1Compat(() => sql) } as unknown as Env, autocommitClient(sql) as unknown as Parameters<typeof raiseTmsAlert>[1], companyId, parsed.alert);
}
const notices = () => sql`SELECT target_user_ids, source, company_id FROM public.announcements`;

describePg('raiseTmsAlert on Postgres', () => {
  beforeAll(async () => {
    const host = new URL(url).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('refusing a non-local TEST_DATABASE_URL');
    admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${DB}`);
    const own = new URL(url);
    own.pathname = `/${DB}`;
    sql = postgres(own.toString(), {
      max: 6, prepare: false, fetch_types: false, onnotice: () => {},
      types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number | string) => String(x) } },
    });
    await sql.unsafe(`
      CREATE SCHEMA scm;
      CREATE TABLE scm.delivery_orders (id uuid PRIMARY KEY, company_id bigint);
      CREATE TABLE public.users (id integer PRIMARY KEY, status text, position_id integer);
      CREATE TABLE public.user_companies (user_id integer, company_id bigint);
      CREATE TABLE public.position_capabilities (position_id integer, capability text);
      CREATE TABLE scm.app_config (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO scm.app_config (key, value) VALUES ('scm.postage_by_spx', '{"on":true,"by":"Mei"}');
      INSERT INTO scm.delivery_orders VALUES ('${DO_1}', 1);
      INSERT INTO public.users VALUES (1, 'active', 9), (2, 'active', 9), (3, 'disabled', 9);
      INSERT INTO public.user_companies VALUES (1, 1), (2, 2), (3, 1);`).simple();
    for (const file of ['0058_announcements.sql', '0071_announcements_source.sql']) {
      for (const s of splitSqlStatements(await readFile(join(migrations, file), 'utf8')) as string[]) await sql.unsafe(s);
    }
    await sql.unsafe('ALTER TABLE public.announcements ADD COLUMN company_id bigint NOT NULL DEFAULT 1');
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin?.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await sql.unsafe("TRUNCATE public.announcements, public.position_capabilities; INSERT INTO public.position_capabilities VALUES (9, 'scm.do.problems')").simple();
  });

  test('six calls at the same moment save one notice, and one of them says sent', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => ring('K1')));
    expect(all.filter((r) => r?.sent)).toEqual([{ sent: true, alreadySent: false }]);
    expect(all.filter((r) => r?.alreadySent)).toHaveLength(5);
    expect(await notices()).toEqual([{ target_user_ids: '[1]', source: 'tms_alert', company_id: 1 }]);
  });

  test('a save that Postgres refuses throws, leaves nothing, and the same key rings later', async () => {
    await sql.unsafe("ALTER TABLE public.announcements ADD CONSTRAINT refuse CHECK (source <> 'tms_alert')");
    await expect(ring('K2')).rejects.toThrow(/refuse/);
    await sql.unsafe('ALTER TABLE public.announcements DROP CONSTRAINT refuse');
    expect(await notices()).toHaveLength(0);
    expect(await ring('K2')).toEqual({ sent: true, alreadySent: false });
  });

  test('nobody has the right: both false, key free; a DO of another company: null', async () => {
    await sql`DELETE FROM public.position_capabilities`;
    expect(await ring('K3')).toEqual({ sent: false, alreadySent: false });
    expect(await ring('K3', 2)).toBeNull();
    await sql`INSERT INTO public.position_capabilities VALUES (9, 'scm.do.problems')`;
    expect(await ring('K3')).toEqual({ sent: true, alreadySent: false });
    await sql`DELETE FROM public.position_capabilities`;
    expect(await ring('K3')).toEqual({ sent: false, alreadySent: true });
  });
});
