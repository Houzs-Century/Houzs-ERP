import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { afterAll, describe, expect, test } from 'vitest';
import type { DB } from '../src/db/client';
import { readJobs } from '../src/services/healthMeasures';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const UNDO = new Error('rollback');

describePg('System Health and a run that never finished', () => {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  afterAll(() => sql.end());

  test('a run cut off earlier today still shows after a later run finished', async () => {
    assertDisposableTestDatabase(url);
    const migration = await readFile(new URL('../src/db/migrations-pg/20261016T0900_job_runs.sql', import.meta.url), 'utf8');
    const table = /CREATE TABLE IF NOT EXISTS public\.job_runs \([\s\S]*?\n\);/.exec(migration)![0];
    const dialect = new PgDialect();
    let verdicts: Record<string, string> = {};
    await sql.begin(async (tx) => {
      await tx.unsafe(table);
      const run = (job: string, minutesAgo: number, status: string) =>
        tx`INSERT INTO public.job_runs (id, job, started_at, status) VALUES (${randomUUID()}, ${job}, now() - make_interval(mins => ${minutesAgo}::int), ${status})`;
      await run('cut-then-finished', 40, 'running');
      await run('cut-then-finished', 10, 'ok');
      await run('still-running', 14, 'running');
      await run('cut-off', 16, 'running');
      await run('keepwarm', 11, 'ok');
      await run('keepwarm', 6, 'error');
      await run('email-outbox', 12, 'ok');
      await run('email-outbox', 9, 'error');
      await run('email-outbox', 6, 'error');
      await run('email-outbox', 1, 'error');
      const db = {
        execute: (q: Parameters<PgDialect['sqlToQuery']>[0]) => {
          const compiled = dialect.sqlToQuery(q);
          return tx.unsafe(compiled.sql, compiled.params as never[]);
        },
      } as unknown as DB;
      const jobs = await readJobs(db, {}, Date.now());
      verdicts = Object.fromEntries(jobs.map((j) => [j.job, j.verdict]));
      throw UNDO;
    }).catch((e) => { if (e !== UNDO) throw e; });
    expect(verdicts).toMatchObject({ 'cut-then-finished': 'warning', 'still-running': 'ok', 'cut-off': 'critical', keepwarm: 'ok', 'email-outbox': 'critical' });
  });
});
