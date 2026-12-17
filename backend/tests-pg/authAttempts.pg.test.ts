import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { d1Compat } from '../src/db/d1-compat';
import { clearAuthAttempts, pruneAuthAttempts, reserveAuthAttempt } from '../src/services/authAttempts';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

let sql: Sql;
const db = () => d1Compat(() => sql) as never;
const LIMIT = { max: 5, windowSec: 900 };

describePg('auth_attempts on real Postgres (security audit ERP-07)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('local TEST_DATABASE_URL only');
    sql = postgres(url, { max: 20, onnotice: () => {} });
    await sql.unsafe('DROP TABLE IF EXISTS public.auth_attempts');
    await sql.unsafe(await migrationSql('_auth_attempts.sql'));
    await sql.unsafe(await migrationSql('_auth_attempts.sql'));
  });
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await sql.unsafe('DELETE FROM public.auth_attempts');
  });

  test('of 20 simultaneous guesses on one key exactly the cap pass', async () => {
    const now = 1_800_000_000;
    const verdicts = await Promise.all(Array.from({ length: 20 }, () => reserveAuthAttempt(db(), 'login-email:zztest@test.local', LIMIT, now)));
    expect(verdicts.filter((v) => v.allowed)).toHaveLength(5);
    const refused = verdicts.find((v) => !v.allowed);
    expect(refused && !refused.allowed && refused.retryAfterSec).toBe(900);
  });

  test('a new window starts the count again; clear and prune remove rows', async () => {
    const t0 = 1_800_000_000;
    for (let i = 0; i < 6; i++) await reserveAuthAttempt(db(), 'totp-user:1', LIMIT, t0);
    expect((await reserveAuthAttempt(db(), 'totp-user:1', LIMIT, t0 + 899)).allowed).toBe(false);
    expect((await reserveAuthAttempt(db(), 'totp-user:1', LIMIT, t0 + 900)).allowed).toBe(true);
    await clearAuthAttempts(db(), 'totp-user:1');
    await reserveAuthAttempt(db(), 'totp-user:2', LIMIT, t0);
    await pruneAuthAttempts(db(), t0 + 86_401);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM public.auth_attempts`;
    expect(n).toBe(0);
  });
});
