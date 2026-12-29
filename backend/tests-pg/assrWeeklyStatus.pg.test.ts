import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { d1Compat } from '../src/db/d1-compat';
import { runWeeklyServiceCaseStatus } from '../src/services/assrWeeklyStatus';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const DROP = 'DROP TABLE IF EXISTS public.assr_cases, scm.wa_message_log, scm.app_config CASCADE';

type LogRow = { source: string; daysAgo: number; success?: boolean };

let sql: Sql;
let posted: string[];

const env = () => ({
  DB: d1Compat(() => sql),
  CONNECT_WEBHOOK_URL: 'https://connect.test',
  CONNECT_WEBHOOK_KEY: 'test-key',
}) as never;

const refOf = (n: number) => `ASSR/TEST-${n}`;
const phoneOf = (n: number) => `+6010000000${n}`;

async function openCase(n: number, log: LogRow[], over: { stage?: string; archivedAt?: string } = {}): Promise<void> {
  await sql`INSERT INTO public.assr_cases (assr_no, customer_name, phone, stage, archived_at, company_id)
            VALUES (${refOf(n)}, 'Test Customer', ${phoneOf(n)}, ${over.stage ?? 'pending_review'}, ${over.archivedAt ?? null}, 1)`;
  for (const row of log) {
    await sql`INSERT INTO scm.wa_message_log (batch_id, company_id, doc_no, phone, payload, success, source, created_at)
              VALUES (gen_random_uuid(), 1, 'SO-TEST', ${phoneOf(n)}, '{}', ${row.success ?? true}, ${row.source},
                      now() - make_interval(days => ${row.daysAgo}))`;
  }
}

describePg('weekly service-case status: who counts as contacted this week', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    const logMigration = (await readdir(migrationsDir)).filter((f) => f.endsWith('_scm_wa_message_log.sql'));
    expect(logMigration).toHaveLength(1);
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP}`);
    await sql.unsafe(await readFile(join(migrationsDir, logMigration[0]!), 'utf8'));
    await sql.unsafe(`
      CREATE TABLE scm.app_config (key text PRIMARY KEY, value text NOT NULL);
      INSERT INTO scm.app_config (key, value) VALUES ('scm.assr_weekly_status', 'on');
      CREATE TABLE public.assr_cases (id bigserial PRIMARY KEY, assr_no text NOT NULL, customer_name text, phone text,
        stage text NOT NULL, archived_at text, company_id bigint NOT NULL);`);
  });

  beforeEach(async () => {
    await sql.unsafe('TRUNCATE public.assr_cases, scm.wa_message_log');
    posted = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      posted.push((JSON.parse(init.body) as { attributes: { assr_no: string } }).attributes.assr_no);
      return new Response(JSON.stringify({ ok: true, triggered: ['run'] }), { status: 200 });
    });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  afterAll(async () => {
    await sql?.unsafe(DROP);
    await sql?.end();
  });

  test('the silent contact sync does not count, so the customer is still told', async () => {
    await openCase(1, [{ source: 'connect-sync-cron', daysAgo: 0 }, { source: 'connect-sync-cron', daysAgo: 3 }]);
    await openCase(2, [{ source: 'connect-sync', daysAgo: 1 }]);
    await openCase(3, []);

    const result = await runWeeklyServiceCaseStatus(env());

    expect(posted.sort()).toEqual([refOf(1), refOf(2), refOf(3)]);
    expect(result).toEqual({ mode: 'on', scanned: 3, sent: 3, skipped: 0, failed: 0 });
  });

  test('a message that went out this week, or the customer’s own answer, does count', async () => {
    await openCase(1, [{ source: 'delivery-planning', daysAgo: 3 }, { source: 'connect-sync-cron', daysAgo: 0 }]);
    await openCase(2, [{ source: 'chat-callback', daysAgo: 6 }]);

    const result = await runWeeklyServiceCaseStatus(env());

    expect(posted).toEqual([]);
    expect(result).toEqual({ mode: 'on', scanned: 2, sent: 0, skipped: 2, failed: 0 });
  });

  test('a failed send, one older than 7 days, and last week’s own update do not count', async () => {
    await openCase(1, [{ source: 'delivery-planning', daysAgo: 2, success: false }]);
    await openCase(2, [{ source: 'delivery-planning', daysAgo: 8 }, { source: 'chat-callback', daysAgo: 8 }]);
    await openCase(3, [{ source: 'assr-weekly-status', daysAgo: 6 }]);

    const result = await runWeeklyServiceCaseStatus(env());

    expect(posted.sort()).toEqual([refOf(1), refOf(2), refOf(3)]);
    expect(result).toEqual({ mode: 'on', scanned: 3, sent: 3, skipped: 0, failed: 0 });
  });

  test('a closed or archived case is never told', async () => {
    await openCase(1, [], { stage: 'completed' });
    await openCase(2, [], { stage: 'voided' });
    await openCase(3, [], { archivedAt: '2026-01-01 00:00:00' });

    expect(await runWeeklyServiceCaseStatus(env())).toEqual({ mode: 'on', scanned: 0, sent: 0, skipped: 0, failed: 0 });
    expect(posted).toEqual([]);
  });
});
