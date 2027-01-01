import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { d1Compat } from '../src/db/d1-compat';
import { passIsStopped, revokeUser } from '../src/services/session-revocation';
import { storedTokenKey } from '../src/services/storedToken';
import type { Env } from '../src/types';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const SCHEMA = 'session_revocations_test';
const MIGRATION = fileURLToPath(new URL('../src/db/migrations-pg/20270101T1500_session_revocations.sql', import.meta.url));
const NOW = Date.now();
const HOLDER = { uid: 42, sid: 'sid', iatMs: NOW, role_id: 3, position_id: 7, department_id: null, manager_id: null };
let sql: Sql;
let env: Env;

describePg('session_revocations (real postgres)', () => {
  beforeAll(async () => {
    const { hostname } = new URL(url);
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
      throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    }
    sql = postgres(url, { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TABLE ${SCHEMA}.users (id bigint PRIMARY KEY, status text, role_id bigint, position_id integer, department_id bigint, manager_id bigint);
      CREATE TABLE ${SCHEMA}.sessions (token text PRIMARY KEY, user_id bigint, expires_at text);
      SET search_path TO ${SCHEMA};
      INSERT INTO users VALUES (42, 'active', 3, 7, NULL, NULL);
    `);
    const migration = (await readFile(MIGRATION, 'utf8')).replaceAll('public.', `${SCHEMA}.`);
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    await sql`INSERT INTO sessions VALUES (${await storedTokenKey('tok')}, 42, ${new Date(NOW + 3_600_000).toISOString()})`;
    const noKv = { get: () => Promise.reject(new Error('KV must not be read')), put: async () => {} };
    env = { DB: d1Compat(() => sql), SESSION_CACHE: noKv } as unknown as Env;
  });

  afterAll(async () => {
    await sql?.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql?.end();
  });

  test('a live pass stands, a mark stops it, and a pass issued later stands again', async () => {
    expect(await passIsStopped(env, 'tok', HOLDER, NOW)).toBe(false);
    await revokeUser(env, 42, NOW + 10);
    await revokeUser(env, 42, NOW + 20);
    expect(await passIsStopped(env, 'tok', HOLDER, NOW)).toBe(true);
    expect(await passIsStopped(env, 'tok', { ...HOLDER, iatMs: NOW + 20 }, NOW)).toBe(false);
  });

  test('deleting the member clears the mark', async () => {
    await sql`DELETE FROM sessions`;
    await sql`DELETE FROM users WHERE id = 42`;
    expect((await sql`SELECT count(*)::int AS n FROM session_revocations`)[0]!.n).toBe(0);
    expect(await passIsStopped(env, 'tok', HOLDER, NOW)).toBe(true);
  });
});
