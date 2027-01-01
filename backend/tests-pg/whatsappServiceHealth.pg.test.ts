import { readFile } from 'node:fs/promises';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres, { type TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { connectServiceQuery } from '../src/services/healthMeasures';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const UNDO = new Error('rollback');
const CUTOFF = '2026-12-28T04:00:00.000Z';

type Send = { at: string; success: boolean; http_code: number | null; error: string | null };
type Health = {
  last_success_at: Date | null;
  last_failure_at: Date | null;
  last_error: string | null;
  attempts_24h: number;
  failures_24h: number;
};

const ok = (at: string): Send => ({ at, success: true, http_code: 200, error: null });
const failed = (at: string, http_code: number | null, error: string | null): Send => ({ at, success: false, http_code, error });

const WHOLE_TABLE_READ = `SELECT
    max(created_at) FILTER (WHERE success) AS last_success_at,
    max(created_at) FILTER (WHERE NOT success) AS last_failure_at,
    (SELECT coalesce(error, 'HTTP ' || http_code::text) FROM scm.wa_message_log
      WHERE NOT success ORDER BY created_at DESC LIMIT 1) AS last_error,
    count(*) FILTER (WHERE created_at >= $1)::int AS attempts_24h,
    count(*) FILTER (WHERE NOT success AND created_at >= $1)::int AS failures_24h
  FROM scm.wa_message_log`;

describePg('System Health WhatsApp row', () => {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const dialect = new PgDialect();
  let table = '';
  let indexes = '';

  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    const read = (name: string) => readFile(new URL(`../src/db/migrations-pg/${name}`, import.meta.url), 'utf8');
    table = await read('0185_scm_wa_message_log.sql');
    indexes = await read('20261229T1100_scm_wa_message_log_read_indexes.sql');
  });
  afterAll(() => sql.end());

  const run = (tx: TransactionSql, query: SQL, prefix: string) => {
    const compiled = dialect.sqlToQuery(query);
    return tx.unsafe(prefix + compiled.sql, compiled.params as never[]);
  };

  async function onFreshTable(work: (tx: TransactionSql) => Promise<void>) {
    await sql.begin(async (tx) => {
      await tx.unsafe('CREATE SCHEMA IF NOT EXISTS scm; DROP TABLE IF EXISTS scm.wa_message_log CASCADE;');
      await tx.unsafe(table);
      await tx.unsafe(indexes);
      await work(tx);
      throw UNDO;
    }).catch((e) => { if (e !== UNDO) throw e; });
  }

  async function health(sends: Send[]) {
    let now: Health | null = null;
    let before: Health | null = null;
    await onFreshTable(async (tx) => {
      for (const s of sends) {
        await tx`INSERT INTO scm.wa_message_log (batch_id, doc_no, phone, payload, success, http_code, error, created_at)
                 VALUES (gen_random_uuid(), 'SO-1', '0', '{}', ${s.success}, ${s.http_code}, ${s.error}, ${s.at})`;
      }
      [now] = await run(tx, connectServiceQuery('messages', CUTOFF), '') as unknown as Health[];
      [before] = await tx.unsafe(WHOLE_TABLE_READ, [CUTOFF]) as unknown as Health[];
    });
    expect(now).toEqual(before);
    return now;
  }

  test('newest success, newest failure and the 24 hour counts, with the cutoff itself counted', async () => {
    expect(await health([
      ok('2026-12-27T01:00:00.000Z'),
      failed('2026-12-28T03:59:59.999Z', 500, 'too old to count'),
      ok(CUTOFF),
      failed('2026-12-28T05:00:00.000Z', 429, 'older failure'),
      failed('2026-12-28T06:00:00.000Z', 502, null),
      ok('2026-12-28T07:00:00.000Z'),
    ])).toEqual({
      last_success_at: new Date('2026-12-28T07:00:00.000Z'),
      last_failure_at: new Date('2026-12-28T06:00:00.000Z'),
      last_error: 'HTTP 502',
      attempts_24h: 4,
      failures_24h: 2,
    });
  });

  test('a success and a failure older than 24 hours still show, with zero counts', async () => {
    expect(await health([
      ok('2026-12-01T01:00:00.000Z'),
      failed('2026-12-02T01:00:00.000Z', null, 'timed out'),
    ])).toEqual({
      last_success_at: new Date('2026-12-01T01:00:00.000Z'),
      last_failure_at: new Date('2026-12-02T01:00:00.000Z'),
      last_error: 'timed out',
      attempts_24h: 0,
      failures_24h: 0,
    });
  });

  test('an empty log is one row of nothing', async () => {
    expect(await health([])).toEqual({
      last_success_at: null, last_failure_at: null, last_error: null, attempts_24h: 0, failures_24h: 0,
    });
  });

  test('a long log is read through its indexes, never whole', async () => {
    let plan = '';
    await onFreshTable(async (tx) => {
      await tx`INSERT INTO scm.wa_message_log (batch_id, doc_no, phone, payload, success, created_at)
               SELECT gen_random_uuid(), 'SO-' || n, '0', repeat('x', 500), n % 1000 <> 0,
                      ${CUTOFF}::timestamptz + interval '1 hour' - make_interval(mins => n)
                 FROM generate_series(1, 5000) n`;
      await tx.unsafe('ANALYZE scm.wa_message_log');
      const rows = await run(tx, connectServiceQuery('messages', CUTOFF), 'EXPLAIN ');
      plan = rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('idx_wa_log_failed');
    expect(plan).toContain('idx_wa_log_created');
    expect(plan).not.toContain('Seq Scan');
  });
});
