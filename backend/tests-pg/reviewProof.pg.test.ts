/* The store-review Worker's database proof (src/review/proof.ts) on real PostgreSQL, in a database of its own. */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { proveDatabase } from '../src/review/proof';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'review_proof_test';
const ROLES = ['review_app', 'service_role', 'anon', 'authenticated', 'authenticator', 'review_proof_group'];

let admin: Sql;
let sql: Sql;
const made: string[] = [];

const prove = () =>
  proveDatabase(
    async (text, params) => (await sql.unsafe(text, params)) as unknown as Record<string, unknown>[],
    async () => ({ id: 'mark-1', archive: 'archive_earlier' }),
    'reviewer@example.test',
  );
const asReviewApp = () => sql.unsafe('SET ROLE review_app');

describePg('the review database proof on real Postgres', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('local TEST_DATABASE_URL only');
    admin = postgres(url, { max: 1, onnotice: () => {} });
    for (const role of ROLES) {
      const [found] = await admin`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
      if (!found) {
        await admin.unsafe(`CREATE ROLE ${role} NOLOGIN`);
        made.push(role);
      }
    }
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB}`);
    await admin.unsafe(`CREATE DATABASE ${DB}`);
    parsed.pathname = `/${DB}`;
    sql = postgres(parsed.toString(), { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      CREATE SCHEMA archive_earlier;
      CREATE TABLE public.review_copy_marker (id text PRIMARY KEY, archive_schema text NOT NULL);
      INSERT INTO public.review_copy_marker VALUES ('mark-1', 'archive_earlier');
      CREATE TABLE public.users (id int, email text, role_id int, position_id int, department_id int);
      INSERT INTO public.users VALUES (7, 'Reviewer@example.test', 3, 4, NULL);
      CREATE TABLE public.review_copy_guard (user_id int PRIMARY KEY);
      INSERT INTO public.review_copy_guard VALUES (7);
      CREATE FUNCTION public.noop() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
      CREATE TRIGGER review_copy_guard BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.noop();
      GRANT SELECT ON public.review_copy_marker, public.review_copy_guard, public.users TO review_app;
    `);
  });
  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB}`);
    for (const role of made) await admin?.unsafe(`DROP ROLE IF EXISTS ${role}`);
    await admin?.end();
  });
  beforeEach(async () => {
    await sql.unsafe('RESET ROLE');
    await sql.unsafe('ALTER ROLE review_app NOBYPASSRLS; REVOKE review_proof_group FROM review_app; REVOKE ALL ON SCHEMA archive_earlier FROM PUBLIC, service_role');
  });

  test('the restricted login passes and finds the account', async () => {
    await asReviewApp();
    expect(await prove()).toEqual({ account: { id: 7, roleId: 3, positionId: 4, departmentId: null }, problems: [] });
  });

  test('a missing archive schema is refused', async () => {
    await sql.unsafe('ALTER SCHEMA archive_earlier RENAME TO kept_elsewhere');
    await asReviewApp();
    const got = await prove();
    await sql.unsafe('RESET ROLE; ALTER SCHEMA kept_elsewhere RENAME TO archive_earlier');
    expect(got.problems).toEqual(['the schema holding the earlier content is not there']);
  });

  test('a switched-off account guard is refused', async () => {
    await sql.unsafe('ALTER TABLE public.users DISABLE TRIGGER review_copy_guard');
    await asReviewApp();
    const got = await prove();
    await sql.unsafe('RESET ROLE; ALTER TABLE public.users ENABLE TRIGGER review_copy_guard');
    expect(got.problems).toEqual(['the database does not hold the review account still']);
  });

  test('the administrator login is refused', async () => {
    expect((await prove()).problems).toEqual(['the database login is not review_app']);
  });

  test('bypass of row security is refused', async () => {
    await sql.unsafe('ALTER ROLE review_app BYPASSRLS');
    await asReviewApp();
    expect((await prove()).problems).toEqual(['the database login is a powerful role']);
  });

  test('membership of any other role is refused', async () => {
    await sql.unsafe('GRANT review_proof_group TO review_app');
    await asReviewApp();
    expect((await prove()).problems).toEqual(['the database login is a member of another role']);
  });

  test('earlier content open to the service role, or to everyone, is refused', async () => {
    await sql.unsafe('GRANT USAGE ON SCHEMA archive_earlier TO service_role');
    await asReviewApp();
    expect((await prove()).problems).toEqual(['earlier content is open to service_role']);
    await sql.unsafe('RESET ROLE; GRANT USAGE ON SCHEMA archive_earlier TO PUBLIC');
    await asReviewApp();
    expect((await prove()).problems[0]).toContain('review_app');
  });
});
