import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { pgTransactionSupabase, settleScmStatements } from '../src/scm/lib/pg-supabase-transaction';
import { loadTyped } from '../src/scm/lib/forecast-typed';
import { saveTyped, type TypedChange } from '../src/scm/routes/accounting-forecast-performance';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* owner 2026-12-15: Finance types over the Forecast P&L's Performance view. The table comes from
 * *_acc_forecast_performance.sql and the save runs on the real transaction client: one line's departments go in
 * together or not at all, a % keeps its decimals, and the company of the row is the boundary.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const CO = 1;
const DROP = 'DROP TABLE IF EXISTS scm.acc_forecast_performance CASCADE';
const ctx = { json: (body: unknown, status = 200) => new Response(JSON.stringify(body), { status }) } as unknown as Parameters<typeof saveTyped>[0];

let sql: Sql;

const migrate = async () => {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_acc_forecast_performance.sql'));
  if (files.length !== 1) throw new Error(`expected one *_acc_forecast_performance.sql, found ${files.length}`);
  const stmts = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await sql.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
};

/** runScmPgCommand's own shape: one transaction, rolled back when a statement fails. */
const save = (change: TypedChange, companyId = CO): Promise<unknown> => sql.begin(async (tx) => {
  const res = await saveTyped(ctx, pgTransactionSupabase(tx as unknown as Sql), companyId, 'Finance', change);
  await settleScmStatements(tx as unknown as Sql);
  return res.json();
});
const months = (companyId = CO) => sql.begin(async (tx) => {
  const got = await loadTyped(pgTransactionSupabase(tx as unknown as Sql) as unknown as Parameters<typeof loadTyped>[0], companyId);
  await settleScmStatements(tx as unknown as Sql);
  return got;
});

describePg('what Finance types over the Performance view', () => {
  beforeAll(() => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
  });
  beforeEach(async () => {
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP};`);
    await migrate();
  });
  afterAll(async () => {
    await sql.unsafe(DROP);
    await sql.end({ timeout: 5 });
  });

  test('the table runs twice and takes one figure a row: an amount or a %, an amount only on the sales and the service', async () => {
    await migrate();
    const put = (line: string, amount: number | null, pct: number | null, month = '2027-01') => sql.begin((tx) => tx`
      INSERT INTO scm.acc_forecast_performance (company_id, month, department, line, amount_sen, pct_bp) VALUES (${CO}, ${month}, 'ga', ${line}, ${amount}, ${pct})`);
    await put('acc:900-S001', 5, null);
    await expect(put('acc:900-S001', 6, null)).rejects.toThrow(/acc_forecast_performance_pkey/);
    await expect(put('acc:900-A001', 5, 5)).rejects.toThrow(/one_figure/);
    await expect(put('acc:900-A001', null, null)).rejects.toThrow(/one_figure/);
    await expect(put('fair:sales', null, 100)).rejects.toThrow(/income_is_amount/);
    await expect(put('total:expenses', 5, null)).rejects.toThrow(/line_check/);
    await expect(put('acc:900-A001', 5, null, '2027-13')).rejects.toThrow(/month_check/);
    const rls = await sql`SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'scm.acc_forecast_performance'::regclass`;
    expect(rls[0]!.on).toBe(true);
  });

  test('typed, typed again, taken off: the line as it now stands, its decimals kept, the other company apart', async () => {
    const line = { month: '2027-01', line: 'acc:900-S001' };
    expect(await save({ ...line, cells: { exhibition: { bp: 1499.9999 }, operation: { bp: 0.0001 }, ga: { amtSen: -125_050 } } }))
      .toEqual({ ...line, cells: { exhibition: { bp: 1499.9999 }, ga: { amtSen: -125_050 }, operation: { bp: 0.0001 } } });
    await save({ ...line, cells: { ga: { amtSen: 7 } } }, 2);
    expect(await save({ ...line, cells: { exhibition: { amtSen: 900_000_000_000 }, operation: null } }))
      .toEqual({ ...line, cells: { exhibition: { amtSen: 900_000_000_000 }, ga: { amtSen: -125_050 } } });
    await save({ month: '2027-02', line: 'fair:sales', cells: { exhibition: { amtSen: 0 } } });
    expect(await months()).toEqual({ ok: true, months: {
      '2027-01': { 'acc:900-S001': { exhibition: { amtSen: 900_000_000_000 }, ga: { amtSen: -125_050 } } }, '2027-02': { 'fair:sales': { exhibition: { amtSen: 0 } } },
    } });
    await save({ ...line, cells: { exhibition: null, ga: null } });
    expect(Object.keys((await months() as { months: object }).months)).toEqual(['2027-02']);
    expect((await months(2))).toEqual({ ok: true, months: { '2027-01': { 'acc:900-S001': { ga: { amtSen: 7 } } } } });
    expect((await sql`SELECT DISTINCT updated_by FROM scm.acc_forecast_performance`).map((r) => r.updated_by)).toEqual(['Finance']);
  });

  test('a save the table refuses leaves the line as it was', async () => {
    const line = { month: '2027-01', line: 'fair:sales' };
    await save({ ...line, cells: { exhibition: { amtSen: 500 }, ga: { amtSen: 1 } } });
    await expect(save({ ...line, cells: { ga: null, exhibition: { bp: 100 } } })).rejects.toThrow(/income_is_amount/);
    expect(await months()).toEqual({ ok: true, months: { '2027-01': { 'fair:sales': { exhibition: { amtSen: 500 }, ga: { amtSen: 1 } } } } });
  });
});
