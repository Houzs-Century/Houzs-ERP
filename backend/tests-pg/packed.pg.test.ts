import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { packedRows, packedSql, unseal } from '../src/db/packed';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const PAGE = `SELECT g AS id, 'Café 沙发 ' || g AS name, CASE WHEN g % 2 = 0 THEN NULL ELSE repeat('KL ', 40) END AS note FROM generate_series(1, $1::int) g ORDER BY g`;

describePg('packed reads on real Postgres', () => {
  let sql: Sql;
  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('refusing a non-local TEST_DATABASE_URL');
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    await sql.unsafe('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions');
  });
  afterAll(async () => { await sql?.end(); });

  const calls = () => vi.spyOn(sql, 'unsafe');

  test.each([0, 1, 1000, 20_000])('%i rows come back as the plain read gives them, in one statement', async (n) => {
    const plain = [...await sql.unsafe(PAGE, [n] as never[])];
    const spy = calls();
    try {
      expect(await packedRows(sql, PAGE, [n], true)).toEqual(plain);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { spy.mockRestore(); }
  });

  test('a 1,000-row page is under a third of its JSON size on the wire', async () => {
    const [row] = await sql.unsafe<{ packed: string }[]>(packedSql(PAGE), [1000] as never[]);
    const json = unseal(Uint8Array.from(atob(row!.packed.replace(/\s/g, '')), (ch) => ch.charCodeAt(0)));
    expect(row!.packed.length).toBeLessThan(new TextEncoder().encode(json).length / 3);
  });

  test('one changed byte or a cut-short answer throws', async () => {
    const [row] = await sql.unsafe<{ packed: string }[]>(packedSql(PAGE), [50] as never[]);
    const good = Uint8Array.from(atob(row!.packed.replace(/\s/g, '')), (ch) => ch.charCodeAt(0));
    const bad = good.slice();
    bad[bad.length >> 1]! ^= 1;
    expect(() => unseal(bad)).toThrow();
    expect(() => unseal(good.subarray(0, good.length - 5))).toThrow('cut short');
  });

  test('without pgcrypto the read is served plain, with the values packing gives', async () => {
    const whilePacked = [{ id: 1, amount: 1.1, day: '2026-12-30' }, { id: 2, amount: 2.2, day: '2026-12-31' }];
    await sql.unsafe('DROP EXTENSION pgcrypto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const typed = `SELECT g AS id, g * 1.10::numeric AS amount, date '2026-12-29' + g AS day FROM generate_series(1, $1::int) g`;
      expect(await packedRows(sql, typed, [2], true)).toEqual(whilePacked);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
      await sql.unsafe('CREATE EXTENSION pgcrypto WITH SCHEMA extensions');
    }
  });

  test('a timeout is thrown, never run a second time', async () => {
    await sql.unsafe(`SET statement_timeout = '100ms'`);
    const spy = calls();
    try {
      await expect(packedRows(sql, 'SELECT pg_sleep(1)::text AS s', [], true)).rejects.toMatchObject({ code: '57014' });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      await sql.unsafe('RESET statement_timeout');
    }
  });
});
