import { readFile } from 'node:fs/promises';
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres, { type TransactionSql } from 'postgres';
import { afterAll, describe, expect, test } from 'vitest';
import type { DB } from '../src/db/client';
import { closeQueueFailures, readOpenTransferItems, readQueues } from '../src/services/healthMeasures';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const UNDO = new Error('rollback');

const TABLES = `
  CREATE SCHEMA IF NOT EXISTS scm;
  DROP TABLE IF EXISTS public.email_outbox, public.email_log, public.mail_sync_state, public.job_runs, scm.venture_portal_outbox, scm.sync_command,
    scm.scan_jobs, scm.connect_payment_pushes, scm.stock_allocation_recompute_queue, scm.autocount_outbox, scm.wa_message_log, scm.transfer_log CASCADE;
  CREATE TABLE public.email_outbox (id text, status text, created_at timestamptz DEFAULT now());
  CREATE TABLE public.email_log (id serial, status text, created_at timestamptz DEFAULT now());
  CREATE TABLE public.mail_sync_state (account text PRIMARY KEY, last_success_at timestamptz);
  CREATE TABLE public.job_runs (job text, started_at timestamptz, status text);
  CREATE TABLE scm.venture_portal_outbox (doc_no text, status text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), sent_at timestamptz);
  CREATE TABLE scm.sync_command (status text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), completed_at timestamptz);
  CREATE TABLE scm.scan_jobs (status text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), review_state text);
  CREATE TABLE scm.connect_payment_pushes (status text, updated_at timestamptz DEFAULT now());
  CREATE TABLE scm.stock_allocation_recompute_queue (state text, requested_at timestamptz);
  CREATE TABLE scm.autocount_outbox (status text, created_at timestamptz DEFAULT now(), archived_at timestamptz);`;

describePg('what was not delivered stays on System Health until a person handles it', () => {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const dialect = new PgDialect();
  afterAll(() => sql.end());

  async function onFreshTables(work: (tx: TransactionSql, db: DB) => Promise<void>) {
    assertDisposableTestDatabase(url);
    const read = (name: string) => readFile(new URL(`../src/db/migrations-pg/${name}`, import.meta.url), 'utf8');
    const log = await read('0185_scm_wa_message_log.sql');
    const mine = await read('20270101T1400_transfer_failures_stay_visible.sql');
    await sql.begin(async (tx) => {
      await tx.unsafe(TABLES);
      await tx.unsafe(log);
      await tx.unsafe(mine);
      await tx.unsafe(mine);
      const db = {
        execute: (q: Parameters<PgDialect['sqlToQuery']>[0]) => {
          const compiled = dialect.sqlToQuery(q);
          return tx.unsafe(compiled.sql, compiled.params as never[]);
        },
      } as unknown as DB;
      await work(tx, db);
      throw UNDO;
    }).catch((e) => { if (e !== UNDO) throw e; });
  }

  async function counts(db: DB) {
    const rows = await readQueues(db, { AUTOCOUNT_SYNC_DISABLED: 'true' });
    for (const r of rows) if (!r.ok) throw new Error(`${r.name}: ${r.error}`);
    return Object.fromEntries(rows.map((r) => [r.name, r.ok ? [r.waiting, r.failed, r.refused] : null]));
  }

  test('failures older than any window count, closing takes off only what the list showed, and nothing else moves', async () => {
    await onFreshTables(async (tx, db) => {
      await tx.unsafe(`
        INSERT INTO public.email_outbox (id, status, created_at, failed_at) VALUES ('a', 'failed', now() - interval '90 days', NULL),
          ('b', 'failed', now() - interval '5 days', now()), ('c', 'pending', now(), NULL);
        INSERT INTO scm.scan_jobs VALUES ('error', now() - interval '60 days', now() - interval '60 days'), ('queued', now(), now());
        INSERT INTO scm.scan_jobs (status, review_state) VALUES ('error', 'discarded');
        INSERT INTO scm.sync_command VALUES ('FAILED', now() - interval '60 days', now() - interval '60 days'), ('DONE', now(), now());
        INSERT INTO scm.connect_payment_pushes VALUES ('needs_manual', now() - interval '20 days'), ('recorded', now());
        INSERT INTO scm.transfer_log (transfer, item_key, status, reason, updated_at) VALUES
          ('connect_signal', 'balance_paid:HC-SO-Z1', 'refused', 'HTTP 422', now() - interval '3 days'),
          ('hris_clock', 'ZZ0001|2026-12-30T01:00:00.000Z', 'refused', 'no such employee', now() - interval '2 days');
        INSERT INTO public.mail_sync_state (account, last_success_at, failed_messages) VALUES
          ('shared@example.test', now(), '[{"key":"INBOX|7|41","at":"2026-12-01T00:00:00Z"},{"key":"INBOX|7|42","at":"2026-12-01T00:00:00Z","closed_at":"2026-12-02T00:00:00Z"}]');`);
      expect(await counts(db)).toMatchObject({
        email_outbox: [1, 2, 0], scan_jobs: [1, 1, 0], sync_command: [0, 1, 0], connect_payment_pushes: [0, 0, 1],
        connect_signals: [0, 0, 1], hris_clock: [0, 0, 1], mail_inbox: [0, 1, 0],
      });
      expect((await readOpenTransferItems(db)).map((i) => [i.queue, i.status, i.reason])).toEqual([
        ['hris_clock', 'refused', 'no such employee'], ['connect_signals', 'refused', 'HTTP 422'],
      ]);

      const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
      for (const name of ['email_outbox', 'scan_jobs', 'sync_command', 'connect_payment_pushes', 'connect_signals', 'hris_clock', 'mail_inbox']) {
        expect([name, await closeQueueFailures(db, name, dayAgo, 1)]).toEqual([name, 1]);
      }
      expect(await counts(db)).toMatchObject({
        email_outbox: [1, 1, 0], scan_jobs: [1, 0, 0], sync_command: [0, 0, 0], connect_payment_pushes: [0, 0, 0],
        connect_signals: [0, 0, 0], hris_clock: [0, 0, 0], mail_inbox: [0, 0, 0],
      });
      expect(await closeQueueFailures(db, 'stock_allocation_recompute_queue', dayAgo, 1)).toBeNull();
      expect(await tx`SELECT status, count(*)::int AS n FROM scm.connect_payment_pushes GROUP BY status ORDER BY status`)
        .toMatchObject([{ status: 'needs_manual', n: 1 }, { status: 'recorded', n: 1 }]);
    });
  });

  test('a customer payment that fails again after it was closed counts again', async () => {
    await onFreshTables(async (tx, db) => {
      await tx.unsafe(`INSERT INTO scm.connect_payment_pushes (status, updated_at) VALUES ('failed', now() - interval '2 days')`);
      expect(await closeQueueFailures(db, 'connect_payment_pushes', new Date(Date.now() - 86_400_000).toISOString(), 1)).toBe(1);
      expect((await counts(db)).connect_payment_pushes).toEqual([0, 0, 0]);
      await tx.unsafe(`UPDATE scm.connect_payment_pushes SET updated_at = now() + interval '1 minute'`);
      expect((await counts(db)).connect_payment_pushes).toEqual([0, 1, 0]);
    });
  });

  test('a Venture Portal order counts once, until a later delivery of it got through or a person closes it', async () => {
    await onFreshTables(async (tx, db) => {
      await tx.unsafe(`
        INSERT INTO scm.venture_portal_outbox (doc_no, status, created_at, updated_at, sent_at) VALUES
          ('SO-Z1', 'failed', now() - interval '40 days', now() - interval '40 days', NULL),
          ('SO-Z1', 'failed', now() - interval '39 days', now() - interval '39 days', NULL),
          ('SO-Z2', 'failed', now() - interval '40 days', now() - interval '40 days', NULL),
          ('SO-Z2', 'sent', now() - interval '30 days', now() - interval '30 days', now() - interval '30 days');`);
      expect((await counts(db)).venture_portal_outbox).toEqual([0, 1, 0]);
      await tx`UPDATE scm.venture_portal_outbox SET status = 'pending', queued_at = now() WHERE doc_no = 'SO-Z1'`;
      const queued = (await readQueues(db, { AUTOCOUNT_SYNC_DISABLED: 'true' })).find((r) => r.name === 'venture_portal_outbox');
      expect(queued).toMatchObject({ waiting: 2, failed: 1, oldest_waiting_min: 0, verdict: 'warning' });
    });
  });
});
