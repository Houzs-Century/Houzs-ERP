import { readFile } from 'node:fs/promises';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { markStaleJobRuns } from '../src/services/jobRuns';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migration = new URL('../src/db/migrations-pg/20261016T0900_job_runs.sql', import.meta.url);

let sql: Sql;

// getSql insists on TLS for a non-Hyperdrive address; the local test server has none.
vi.mock('../src/db/pg', async (original) => ({
  ...(await original()),
  getSql: () => postgres(url, { max: 1, onnotice: () => {} }),
}));

describePg('markStaleJobRuns on real Postgres', () => {
  beforeAll(async () => {
    const host = new URL(url).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('local TEST_DATABASE_URL only');
    sql = postgres(url, { max: 2, onnotice: () => {} });
    await sql.unsafe('DROP TABLE IF EXISTS public.job_runs');
    await sql.unsafe(await readFile(migration, 'utf8'));
  });
  afterAll(async () => {
    await sql?.end();
  });

  test('only a run left "running" for over 3 hours is marked failed', async () => {
    await sql`INSERT INTO public.job_runs (id, job, started_at, status) VALUES
      (gen_random_uuid(), 'dead',     now() - interval '4 hours',    'running'),
      (gen_random_uuid(), 'fresh',    now() - interval '10 minutes', 'running'),
      (gen_random_uuid(), 'finished', now() - interval '4 hours',    'ok')`;

    expect(await markStaleJobRuns({ DATABASE_URL: url } as never)).toBe(1);

    const rows = await sql`SELECT job, status, error, finished_at FROM public.job_runs ORDER BY job`;
    expect(rows.map((r) => [r.job, r.status, r.finished_at !== null])).toEqual([
      ['dead', 'error', true],
      ['finished', 'ok', false],
      ['fresh', 'running', false],
    ]);
    expect(rows[0]!.error).toBe('never finished - the worker stopped mid-run (marked stale after 3 h)');
  });
});
