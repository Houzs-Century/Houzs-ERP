import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { toPgPlaceholders } from '../src/db/d1-compat';
import {
  POS_PIN_CAPS,
  POS_PIN_CLEAR_SQL,
  POS_PIN_REFUND_SQL,
  POS_PIN_RESERVE_SQL,
  POS_PIN_WINDOW_SECONDS,
  reserveVerdict,
  type ReserveRow,
} from '../src/services/posPinGuard';

/* Security audit ERP-01: the POS PIN guard's reserve statement on real Postgres
 * (CI's postgres:16 service, `npm run test:pg`). The old limiter read, then
 * verified, then wrote, so a parallel burst passed the read before any failure
 * landed. This proves the increment-first statement serialises a burst on the
 * row: of N simultaneous attempts exactly the cap are allowed.
 * SKIPPED without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
let sql: Sql;

const reserve = async (db: Sql, key: string, cap: number) => {
  const rows = await db.unsafe(toPgPlaceholders(POS_PIN_RESERVE_SQL), [key, POS_PIN_WINDOW_SECONDS, cap, 86_400] as never[]);
  return rows[0] as unknown as ReserveRow;
};

describePg('POS PIN guard (real postgres)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    }
    sql = postgres(url, { max: 24, onnotice: () => {} });
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      CREATE TABLE IF NOT EXISTS scm.pos_pin_attempts (
        staff_id     text PRIMARY KEY,
        fail_count   integer NOT NULL DEFAULT 0,
        window_start timestamptz NOT NULL DEFAULT now()
      );
    `);
  });

  beforeEach(async () => {
    await sql.unsafe(`DELETE FROM scm.pos_pin_attempts WHERE staff_id LIKE 'pgtest:%'`);
  });

  afterAll(async () => {
    await sql?.unsafe(`DELETE FROM scm.pos_pin_attempts WHERE staff_id LIKE 'pgtest:%'`);
    await sql?.end();
  });

  test('a burst of 20 simultaneous attempts lets exactly the cap through', async () => {
    const cap = POS_PIN_CAPS.staff;
    const rows = await Promise.all(Array.from({ length: 20 }, () => reserve(sql, 'pgtest:burst', cap)));
    const allowed = rows.filter((r) => reserveVerdict([{ kind: 'staff', row: r }]).allowed).length;
    expect(allowed).toBe(cap);
    expect(rows.map((r) => Number(r.fail_count)).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  test('a locked key stays locked: the window is not reset by further attempts', async () => {
    for (let i = 0; i < 8; i++) await reserve(sql, 'pgtest:lock', 5);
    const r = await reserve(sql, 'pgtest:lock', 5);
    expect(Number(r.fail_count)).toBe(9);
    const v = reserveVerdict([{ kind: 'staff', row: r }]);
    expect(v.allowed).toBe(false);
    expect(v.retryAfter).toBeGreaterThan(POS_PIN_WINDOW_SECONDS * 15);
  });

  test('an expired window starts again at one', async () => {
    for (let i = 0; i < 6; i++) await reserve(sql, 'pgtest:expire', 5);
    await sql.unsafe(`UPDATE scm.pos_pin_attempts SET window_start = now() - interval '2 days' WHERE staff_id = 'pgtest:expire'`);
    expect(Number((await reserve(sql, 'pgtest:expire', 5)).fail_count)).toBe(1);
  });

  test('success clears the staff key and refunds one slot elsewhere', async () => {
    await reserve(sql, 'pgtest:staff', 5);
    await reserve(sql, 'pgtest:dev', 20);
    await reserve(sql, 'pgtest:dev', 20);
    await sql.unsafe(toPgPlaceholders(POS_PIN_CLEAR_SQL), ['pgtest:staff']);
    await sql.unsafe(toPgPlaceholders(POS_PIN_REFUND_SQL), ['pgtest:dev']);
    const rows = await sql`SELECT staff_id, fail_count FROM scm.pos_pin_attempts WHERE staff_id LIKE 'pgtest:%' ORDER BY staff_id`;
    expect(rows).toEqual([{ staff_id: 'pgtest:dev', fail_count: 1 }]);
  });
});
