import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix} migration, found ${files.length}: ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}
const MIGRATION = '_acc_ledger_totals_and_cash_lines.sql';
const VIEW_AS_LIVE = '_acc_books_start_opening.sql';

let admin: Sql;

async function resetToPreState(sql: Sql): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
  await sql.unsafe(`
    DROP FUNCTION IF EXISTS scm.acc_gl_sums(bigint, boolean, date, date);
    DROP FUNCTION IF EXISTS scm.acc_gl_cash_lines(bigint, text[], date, date);
    DROP VIEW IF EXISTS scm.v_gl_entries;
    DROP VIEW IF EXISTS scm.v_account_balances;
    DROP TABLE IF EXISTS scm.journal_entry_lines;
    DROP TABLE IF EXISTS scm.journal_entries;
    DROP TABLE IF EXISTS scm.accounts;
    DROP TABLE IF EXISTS scm.acc_company_settings;
    DROP TABLE IF EXISTS scm.ap_invoices;
    DROP TABLE IF EXISTS scm.acc_credit_notes;
    DROP TABLE IF EXISTS scm.acc_debtor_bills;
    DROP TABLE IF EXISTS scm.acc_debtor_receipts;
    CREATE SCHEMA IF NOT EXISTS scm;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plain_reader') THEN CREATE ROLE plain_reader NOLOGIN; END IF; END $$;
    CREATE TABLE scm.accounts (company_id integer NOT NULL, account_code text NOT NULL, account_name text NOT NULL, account_type text NOT NULL, PRIMARY KEY (company_id, account_code));
    CREATE TABLE scm.journal_entries (id uuid PRIMARY KEY, je_no text NOT NULL, entry_date date NOT NULL, source_type text, source_doc_no text,
      posted boolean NOT NULL DEFAULT false, posted_at timestamptz, reversed boolean NOT NULL DEFAULT false, reversed_by_je uuid, company_id integer NOT NULL);
    CREATE TABLE scm.journal_entry_lines (id uuid PRIMARY KEY, journal_entry_id uuid NOT NULL REFERENCES scm.journal_entries(id), line_no integer NOT NULL,
      account_code text NOT NULL, company_id integer NOT NULL, debit_sen bigint NOT NULL DEFAULT 0, credit_sen bigint NOT NULL DEFAULT 0,
      party_type text, party_code text, party_name text, notes text);
    CREATE TABLE scm.acc_company_settings (company_id bigint PRIMARY KEY, deposit_invoice_enabled boolean NOT NULL DEFAULT false, deposit_invoice_from date,
      updated_at timestamptz NOT NULL DEFAULT now(), updated_by text);
    CREATE TABLE scm.ap_invoices (id uuid PRIMARY KEY, company_id bigint NOT NULL);
    CREATE TABLE scm.acc_credit_notes (id uuid PRIMARY KEY, company_id bigint NOT NULL);
    CREATE TABLE scm.acc_debtor_bills (id uuid PRIMARY KEY, company_id bigint NOT NULL);
    CREATE TABLE scm.acc_debtor_receipts (id uuid PRIMARY KEY, company_id bigint NOT NULL);
  `);
  await sql.unsafe(await migrationSql(VIEW_AS_LIVE));
}

const id = (n: number) => `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, '0')}`;
type Leg = [code: string, dr: number, cr: number];
const entry = (n: number, company: number, date: string, legs: Leg[], over: { source?: string; doc?: string; posted?: boolean; reversed?: boolean; by?: number; opening?: boolean } = {}) => `
  INSERT INTO scm.journal_entries (id, je_no, entry_date, source_type, source_doc_no, posted, reversed, reversed_by_je, opening, company_id)
    VALUES ('${id(n)}', 'JE-${n}', DATE '${date}', '${over.source ?? 'PV'}', '${over.doc ?? `D-${n}`}', ${over.posted ?? true}, ${over.reversed ?? false}, ${over.by ? `'${id(over.by)}'` : 'NULL'}, ${over.opening ?? false}, ${company});
  INSERT INTO scm.journal_entry_lines (id, journal_entry_id, line_no, account_code, company_id, debit_sen, credit_sen) VALUES
    ${legs.map(([code, dr, cr], i) => `('${id(n * 100 + i)}', '${id(n)}', ${i + 1}, '${code}', ${company}, ${dr}, ${cr})`).join(',\n    ')};`;

/** Company 1 opened its books on 01/09. Company 2 has no start date and the same account codes. */
async function seed(sql: Sql): Promise<void> {
  await sql.unsafe(`
    INSERT INTO scm.accounts
      SELECT co, code, name, type FROM (VALUES (1), (2)) c(co),
        (VALUES ('310-0010', 'BANK', 'ASSET'), ('326-0000', 'CARD CLEARING', 'ASSET'), ('300-0000', 'DEBTORS', 'ASSET'), ('190-0000', 'OPENING', 'EQUITY'),
                ('500-0001', 'SALES', 'INCOME'), ('900-R001', 'RENT', 'EXPENSE')) a(code, name, type);
    INSERT INTO scm.acc_company_settings (company_id, books_start_date) VALUES (1, DATE '2026-09-01');
    ${entry(1, 1, '2026-08-31', [['310-0010', 100_000, 0], ['190-0000', 0, 100_000]], { source: 'OPENING', opening: true })}
    ${entry(2, 1, '2026-08-20', [['310-0010', 7_777, 0], ['300-0000', 0, 7_777]])}
    ${entry(3, 1, '2026-09-30', [['300-0000', 5_000, 0], ['500-0001', 0, 5_000]])}
    ${entry(4, 1, '2026-10-01', [['900-R001', 600, 0], ['900-R001', 200, 0], ['310-0010', 0, 800]])}
    ${entry(5, 1, '2026-10-31', [['326-0000', 5_000, 0], ['300-0000', 0, 5_000]])}
    ${entry(6, 1, '2026-10-15', [['310-0010', 40_000, 0], ['500-0001', 0, 40_000]], { reversed: true, by: 7 })}
    ${entry(7, 1, '2026-11-02', [['500-0001', 40_000, 0], ['310-0010', 0, 40_000]], { by: 6 })}
    ${entry(8, 1, '2026-10-16', [['310-0010', 9_000, 0], ['500-0001', 0, 9_000]], { posted: false })}
    ${entry(9, 2, '2026-10-16', [['310-0010', 3_000, 0], ['500-0001', 0, 3_000]])}
  `);
}

async function shape(sql: Sql): Promise<string[]> {
  const rows = await sql.unsafe(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'scm' AND table_name = 'v_gl_entries' ORDER BY ordinal_position`);
  return rows.map((r: Record<string, unknown>) => `${r.column_name}:${r.data_type}`);
}
type SumRow = { ym: string | null; code: string; name: string; type: string; debit_sen: number; credit_sen: number };
type CashRow = { line_id: string; je_no: string; entry_date: string; account_code: string; debit_sen: number; credit_sen: number };
const sums = async (sql: Sql, args: string): Promise<SumRow[]> => (await sql.unsafe(`SELECT scm.acc_gl_sums(${args}) AS v`))[0]!.v as SumRow[];
const cash = async (sql: Sql, args: string): Promise<CashRow[]> => (await sql.unsafe(`SELECT scm.acc_gl_cash_lines(${args}) AS v`))[0]!.v as CashRow[];
const net = (rows: SumRow[]) => Object.fromEntries(rows.map((r) => [r.ym ? `${r.ym} ${r.code}` : r.code, r.debit_sen - r.credit_sen]));

describePg('the ledger added up by the database — mig *_acc_ledger_totals_and_cash_lines', () => {
  beforeAll(() => { admin = postgres(url, { max: 2, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end({ timeout: 5 }); });
  beforeEach(async () => { await resetToPreState(admin); });

  test('the view keeps its columns, its lines and its grants; only its own ORDER BY goes; the file can run twice', async () => {
    await seed(admin);
    await admin.unsafe('GRANT SELECT ON scm.v_gl_entries TO service_role');
    const before = await shape(admin);
    const linesBefore = await admin.unsafe('SELECT * FROM scm.v_gl_entries ORDER BY line_id');
    const sql = await migrationSql(MIGRATION);
    await admin.unsafe(sql);
    await admin.unsafe(sql);
    expect(before).toHaveLength(21);
    expect(await shape(admin)).toEqual(before);
    expect([...await admin.unsafe('SELECT * FROM scm.v_gl_entries ORDER BY line_id')]).toEqual([...linesBefore]);
    const [view] = await admin.unsafe(`SELECT pg_get_viewdef('scm.v_gl_entries'::regclass) AS def, has_table_privilege('service_role', 'scm.v_gl_entries', 'SELECT') AS granted`);
    expect(String(view!.def)).not.toMatch(/ORDER BY/i);
    expect(view!.granted).toBe(true);
  });

  test('the totals count what the statements count: no pair, no draft, nothing before the books start but the opening, one company', async () => {
    await admin.unsafe(await migrationSql(MIGRATION));
    await seed(admin);
    const all = await sums(admin, '1, false');
    expect(net(all)).toEqual({ '190-0000': -100_000, '300-0000': 0, '310-0010': 99_200, '326-0000': 5_000, '500-0001': -5_000, '900-R001': 800 });
    expect(all.find((r) => r.code === '300-0000')).toEqual({ ym: null, code: '300-0000', name: 'DEBTORS', type: 'ASSET', debit_sen: 5_000, credit_sen: 5_000 });
    const byLine = await admin.unsafe(`SELECT account_code AS code, sum(debit_sen - credit_sen)::int AS sen FROM scm.v_gl_entries
      WHERE company_id = 1 AND reversed IS NOT TRUE AND reversed_by_je IS NULL GROUP BY 1`);
    expect(net(all)).toEqual(Object.fromEntries(byLine.map((r: Record<string, unknown>) => [String(r.code), Number(r.sen)])));
    expect(net(await sums(admin, '2, false'))).toEqual({ '310-0010': 3_000, '500-0001': -3_000 });
    expect(await sums(admin, '3, false')).toEqual([]);
  });

  test('a range takes in both its days, either end may be open, and by month it is the same money', async () => {
    await admin.unsafe(await migrationSql(MIGRATION));
    await seed(admin);
    expect(net(await sums(admin, `1, false, DATE '2026-10-01', DATE '2026-10-31'`))).toEqual({ '300-0000': -5_000, '310-0010': -800, '326-0000': 5_000, '900-R001': 800 });
    expect(net(await sums(admin, `1, false, NULL, DATE '2026-09-30'`))).toEqual({ '190-0000': -100_000, '300-0000': 5_000, '310-0010': 100_000, '500-0001': -5_000 });
    expect(net(await sums(admin, `p_company_id => 1, p_by_month => false, p_from => DATE '2026-10-31'`))).toEqual({ '300-0000': -5_000, '326-0000': 5_000 });
    expect(net(await sums(admin, '1, true'))).toEqual({
      '2026-08 190-0000': -100_000, '2026-08 310-0010': 100_000,
      '2026-09 300-0000': 5_000, '2026-09 500-0001': -5_000,
      '2026-10 300-0000': -5_000, '2026-10 310-0010': -800, '2026-10 326-0000': 5_000, '2026-10 900-R001': 800,
    });
  });

  test('the cash lines are the whole journals of the range that touch one of the accounts, in line order', async () => {
    await admin.unsafe(await migrationSql(MIGRATION));
    await seed(admin);
    const october = await cash(admin, `1, ARRAY['310-0010', '326-0000'], DATE '2026-10-01', DATE '2026-10-31'`);
    expect(october.map((l) => [l.line_id, l.je_no, l.entry_date, l.account_code, l.debit_sen, l.credit_sen])).toEqual([
      [id(400), 'JE-4', '2026-10-01', '900-R001', 600, 0], [id(401), 'JE-4', '2026-10-01', '900-R001', 200, 0], [id(402), 'JE-4', '2026-10-01', '310-0010', 0, 800],
      [id(500), 'JE-5', '2026-10-31', '326-0000', 5_000, 0], [id(501), 'JE-5', '2026-10-31', '300-0000', 0, 5_000],
    ]);
    expect((await cash(admin, `1, '{"326-0000"}', DATE '2026-10-01', DATE '2026-10-31'`)).map((l) => l.je_no)).toEqual(['JE-5', 'JE-5']);
    expect(await cash(admin, `1, '{"300-0000"}', DATE '2026-11-01', DATE '2026-11-30'`)).toEqual([]);
    expect((await cash(admin, `2, '{"310-0010"}', DATE '2026-01-01', DATE '2026-12-31'`)).map((l) => l.je_no)).toEqual(['JE-9', 'JE-9']);
  });

  test('only the server may call them', async () => {
    await admin.unsafe(await migrationSql(MIGRATION));
    for (const fn of ['scm.acc_gl_sums(bigint, boolean, date, date)', 'scm.acc_gl_cash_lines(bigint, text[], date, date)']) {
      const [may] = await admin.unsafe(`SELECT has_function_privilege('service_role', '${fn}', 'EXECUTE') AS server, has_function_privilege('plain_reader', '${fn}', 'EXECUTE') AS anyone`);
      expect(may, fn).toEqual({ server: true, anyone: false });
    }
  });
});
