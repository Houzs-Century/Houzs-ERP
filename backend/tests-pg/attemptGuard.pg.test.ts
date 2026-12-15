import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { toPgPlaceholders } from '../src/db/d1-compat';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';
import {
  ATTEMPT_POLICIES,
  CLEAR_ATTEMPTS_SQL,
  REFUND_ATTEMPT_SQL,
  RESERVE_ATTEMPT_SQL,
  type AttemptKind,
  type ReserveRow,
} from '../src/services/attemptGuard';

/* Security audit ERP-01 review M1: the PIN guard on real Postgres.
 *
 * The first cut wrote `fail_count` / `window_start` with text keys into
 * scm.pos_pin_attempts. Production's table is the 2990 one (staff_id uuid PK ->
 * scm.staff, count, reset_at; see migrations-pg/0167), so every PIN login would
 * have been refused 503. This suite builds the scm schema in PRODUCTION's shape,
 * replays the real migration file the way pg-migrate.mjs does (split, one
 * transaction), and drives the worker's own SQL through toPgPlaceholders.
 * SKIPPED without TEST_DATABASE_URL (CI: backend-postgres -> npm run test:pg). */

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

const reserve = async (db: Sql, key: string, kind: AttemptKind) => {
  const p = ATTEMPT_POLICIES[kind];
  const rows = await db.unsafe(toPgPlaceholders(RESERVE_ATTEMPT_SQL), [key, p.cap, p.windowSeconds, p.lockBaseSeconds, p.lockMaxSeconds] as never[]);
  return rows[0] as unknown as ReserveRow;
};
const row = async (key: string) =>
  (await sql`SELECT fail_count, strikes, locked_until IS NOT NULL AS locked FROM scm.attempt_guard WHERE key = ${key}`)[0];

describePg('attempt guard (real postgres, production scm shape)', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 24, prepare: false, onnotice: () => {} });
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS scm CASCADE;
      CREATE SCHEMA scm;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
          CREATE ROLE service_role NOLOGIN BYPASSRLS;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA scm TO service_role;
      CREATE TABLE scm.staff (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
      CREATE TABLE scm.pos_pin_attempts (
        staff_id uuid PRIMARY KEY REFERENCES scm.staff(id) ON DELETE CASCADE,
        count    integer NOT NULL DEFAULT 0,
        reset_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await applyBySuffix(sql, '_scm_attempt_guard.sql');
  });

  beforeEach(async () => {
    await sql`DELETE FROM scm.attempt_guard`;
  });

  afterAll(async () => {
    await sql?.unsafe(`DROP SCHEMA IF EXISTS scm CASCADE`);
    await sql?.end();
  });

  test('the worker SQL runs against production: text keys, and the 2990 table is never touched', async () => {
    const r = await reserve(sql, 'staff:11111111-2222-4333-8444-555555555555', 'staff');
    expect(r.allowed).toBe(true);
    expect(await row('staff:11111111-2222-4333-8444-555555555555')).toMatchObject({ fail_count: 1 });
    expect((await sql`SELECT count(*)::int AS n FROM scm.pos_pin_attempts`)[0]!.n).toBe(0);
  });

  test('a burst of 20 simultaneous guesses lets exactly the cap through', async () => {
    const rows = await Promise.all(Array.from({ length: 20 }, () => reserve(sql, 'staff:burst', 'staff')));
    expect(rows.filter((r) => r.allowed === true).length).toBe(ATTEMPT_POLICIES.staff.cap);
    expect(rows.filter((r) => r.newly_locked === true).length).toBe(1);
  });

  test('a locked key is refused without being counted again', async () => {
    for (let i = 0; i < 6; i++) await reserve(sql, 'staff:lock', 'staff');
    const before = await row('staff:lock');
    for (let i = 0; i < 10; i++) {
      const r = await reserve(sql, 'staff:lock', 'staff');
      expect(r.allowed).toBe(false);
      expect(Number(r.retry_after)).toBeGreaterThan(ATTEMPT_POLICIES.staff.lockBaseSeconds - 5);
    }
    expect(await row('staff:lock')).toEqual(before);
    expect(before).toMatchObject({ strikes: 1, locked: true });
  });

  test('each further lock doubles, up to the policy maximum; the company key never passes a minute', async () => {
    for (let strike = 0; strike < 3; strike++) {
      await sql`UPDATE scm.attempt_guard SET locked_until = now() - interval '1 second' WHERE key = 'staff:esc'`;
      let last: ReserveRow | undefined;
      for (let i = 0; i < 6; i++) last = await reserve(sql, 'staff:esc', 'staff');
      expect(Number(last!.retry_after)).toBe(Math.min(15 * 60 * 2 ** strike, 24 * 60 * 60));
    }
    let co: ReserveRow | undefined;
    for (let strike = 0; strike < 3; strike++) {
      await sql`UPDATE scm.attempt_guard SET locked_until = now() - interval '1 second' WHERE key = 'co:2'`;
      for (let i = 0; i <= ATTEMPT_POLICIES.company.cap; i++) co = await reserve(sql, 'co:2', 'company');
      expect(Number(co!.retry_after)).toBe(60);
    }
  });

  test('an expired window starts again at one; strikes decay after a quiet day', async () => {
    for (let i = 0; i < 4; i++) await reserve(sql, 'staff:expire', 'staff');
    await sql`UPDATE scm.attempt_guard SET window_start = now() - interval '1 hour', strikes = 3, updated_at = now() - interval '2 days' WHERE key = 'staff:expire'`;
    await reserve(sql, 'staff:expire', 'staff');
    expect(await row('staff:expire')).toMatchObject({ fail_count: 1, strikes: 0 });
  });

  test('a right guess clears the personal key and refunds a shared one', async () => {
    await reserve(sql, 'staff:ok', 'staff');
    await reserve(sql, 'dev:3', 'device');
    await reserve(sql, 'dev:3', 'device');
    await sql.unsafe(toPgPlaceholders(CLEAR_ATTEMPTS_SQL), ['staff:ok']);
    await sql.unsafe(toPgPlaceholders(REFUND_ATTEMPT_SQL), ['dev:3']);
    expect(await row('staff:ok')).toBeUndefined();
    expect(await row('dev:3')).toMatchObject({ fail_count: 1 });
  });
});
