import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_pin_function_search_path.sql');

const settings = async (): Promise<Record<string, string[] | null>> => Object.fromEntries((await sql<{ name: string; proconfig: string[] | null }[]>`
  SELECT p.oid::regprocedure::text AS name, p.proconfig FROM pg_proc p
   WHERE p.pronamespace IN ('scm'::regnamespace, 'public'::regnamespace) ORDER BY 1`).map((r) => [r.name, r.proconfig]));

describePg('the functions that ran under the caller\'s search_path are pinned to an empty one', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
      CREATE SCHEMA scm;
      CREATE TYPE scm.warehouse_type AS ENUM ('store', 'showroom');
      CREATE TABLE scm.warehouses (id int PRIMARY KEY, type scm.warehouse_type, is_showroom boolean, venue_name text);
      CREATE TABLE scm.doc_number_counters (series text PRIMARY KEY, next_n int NOT NULL, seed_source text, updated_at timestamptz);
      CREATE FUNCTION scm.canonicalize_venue(input text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
        BEGIN RETURN CASE lower(btrim(input)) WHEN 'pj showroom' THEN '2990s PJ' ELSE btrim(input) END; END $f$;
      CREATE FUNCTION scm.warehouses_canonicalize_venue_name() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN NEW.venue_name := scm.canonicalize_venue(NEW.venue_name); RETURN NEW; END $f$;
      CREATE FUNCTION scm.warehouse_sync_is_showroom() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN NEW.is_showroom := COALESCE(NEW.type = 'showroom', false); RETURN NEW; END $f$;
      CREATE TRIGGER a_venue BEFORE INSERT OR UPDATE ON scm.warehouses FOR EACH ROW EXECUTE FUNCTION scm.warehouses_canonicalize_venue_name();
      CREATE TRIGGER b_showroom BEFORE INSERT OR UPDATE ON scm.warehouses FOR EACH ROW EXECUTE FUNCTION scm.warehouse_sync_is_showroom();
      CREATE FUNCTION scm.next_doc_no_n(p_series text, p_floor integer) RETURNS integer LANGUAGE sql AS $f$
        INSERT INTO scm.doc_number_counters AS c (series, next_n, seed_source)
        VALUES (p_series, GREATEST(COALESCE(p_floor, 0), 0) + 2, 'seeded')
        ON CONFLICT (series) DO UPDATE SET next_n = GREATEST(c.next_n, GREATEST(COALESCE(p_floor, 0), 0) + 1) + 1, updated_at = now()
        RETURNING next_n - 1 $f$;
      CREATE FUNCTION public.memos_no_hard_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN RAISE EXCEPTION 'memos: % is a numbered document', OLD.ref_no USING ERRCODE = 'restrict_violation'; END $f$;
      CREATE FUNCTION scm.already_pinned() RETURNS int LANGUAGE sql SET search_path = scm, pg_temp AS 'SELECT 1';
      CREATE FUNCTION scm.not_on_the_list() RETURNS int LANGUAGE sql AS 'SELECT 1';
    `);
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await sql.end();
  });

  test('pins the listed functions that exist, leaves the rest, skips the missing, and runs twice', async () => {
    await apply();
    const EMPTY = ['search_path=""'];
    expect(await settings()).toEqual({
      'memos_no_hard_delete()': EMPTY,
      'scm.already_pinned()': ['search_path=scm, pg_temp'],
      'scm.canonicalize_venue(text)': EMPTY,
      'scm.next_doc_no_n(text,integer)': EMPTY,
      'scm.not_on_the_list()': null,
      'scm.warehouse_sync_is_showroom()': EMPTY,
      'scm.warehouses_canonicalize_venue_name()': EMPTY,
    });
    await apply();
  });

  test('the pinned functions answer as before, whatever the caller\'s search_path holds', async () => {
    const run = () => sql.begin(async (tx) => {
      await tx.unsafe('SET LOCAL search_path = decoy, pg_temp');
      await tx.unsafe(`INSERT INTO scm.warehouses (id, type, venue_name) VALUES (1, 'showroom', '  PJ Showroom '), (2, 'store', 'Depot')`);
      const rows = await tx<{ id: number; is_showroom: boolean; venue_name: string }[]>`SELECT id, is_showroom, venue_name FROM scm.warehouses ORDER BY id`;
      const numbers = [
        (await tx<{ n: number }[]>`SELECT scm.next_doc_no_n('SO', 7) AS n`)[0]!.n,
        (await tx<{ n: number }[]>`SELECT scm.next_doc_no_n('SO', 0) AS n`)[0]!.n,
      ];
      await tx.unsafe('TRUNCATE scm.warehouses, scm.doc_number_counters');
      return { rows: rows.map((r) => ({ ...r })), numbers };
    });
    await sql.unsafe(`
      CREATE SCHEMA decoy;
      CREATE FUNCTION decoy.lower(text) RETURNS text LANGUAGE sql AS $f$ SELECT 'hijacked' $f$;
      CREATE FUNCTION decoy.btrim(text) RETURNS text LANGUAGE sql AS $f$ SELECT 'hijacked' $f$;
    `);
    try {
      const before = await run();
      await apply();
      expect(await run()).toEqual(before);
      expect(before).toEqual({
        rows: [{ id: 1, is_showroom: true, venue_name: '2990s PJ' }, { id: 2, is_showroom: false, venue_name: 'Depot' }],
        numbers: [8, 9],
      });
    } finally {
      await sql.unsafe('DROP SCHEMA decoy CASCADE');
    }
  });
});
