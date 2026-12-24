import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const CO = 1;
const OTHER = 2;
type Obj = { [k: string]: unknown };

let sql: Sql;

async function applyMigration(s: Sql, suffix: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix} migration, found ${files.length}`);
  const stmts = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await s.begin(async (tx) => { for (const st of stmts) await tx.unsafe(st); });
}

const DROP_FIXTURE = `
  DROP TABLE IF EXISTS scm.venture_portal_commission_state, scm.venture_portal_commission_changes CASCADE;
  DROP FUNCTION IF EXISTS scm.vp_commission_mark_changed() CASCADE;
  DROP FUNCTION IF EXISTS scm.vp_commission_snapshot(bigint), scm.vp_commission_digest(bigint),
    scm.vp_build_commission(bigint) CASCADE;
  DROP TABLE IF EXISTS scm.ap_invoice_lines, scm.ap_invoices, scm.event_commission_closes,
    scm.event_commission_marks CASCADE;
`;

const build = async (company: number): Promise<Obj> =>
  (await sql`SELECT scm.vp_build_commission(${company}::bigint) AS b`)[0]!.b as Obj;
const digest = async (company: number): Promise<string> =>
  (await sql`SELECT scm.vp_commission_digest(${company}::bigint) AS d`)[0]!.d as string;
const marks = async (): Promise<string[]> =>
  (await sql`SELECT source FROM scm.venture_portal_commission_changes ORDER BY id`).map((r) => r.source as string);
const clear = async () => { await sql`DELETE FROM scm.venture_portal_commission_changes`; };

describePg('the Venture Portal commission push, built in SQL', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP_FIXTURE}`);
    await sql.unsafe(`
      CREATE TABLE scm.event_commission_closes (company_id bigint, month date, closed_at timestamptz, closed_by text,
        paid jsonb, carried jsonb, PRIMARY KEY (company_id, month));
      CREATE TABLE scm.event_commission_marks (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, company_id bigint,
        so_doc_no text, kind text, month date, reason text, created_by text);
      CREATE TABLE scm.ap_invoices (id bigint PRIMARY KEY, company_id bigint, invoice_number text, total_sen bigint,
        status text, notes text, supplier_ref text);
      CREATE TABLE scm.ap_invoice_lines (invoice_id bigint, line_no integer, description text);

      INSERT INTO scm.event_commission_closes VALUES
        (${CO}, '2026-10-01', '2026-11-13T13:30:23Z', 'someone',
         '{"so_date": {"SO-A": 10000, "SO-B": 500, "SO-ZERO": 0}, "fair_date": {"SO-FAIR": 777}}',
         '{"so_date": [{"docNo": "SO-B", "sen": -500}, {"docNo": "SO-C", "sen": 250},
                       {"docNo": "SO-LEFT", "sen": 999, "leftOutBy": "finance"}]}'),
        (${CO}, '2026-09-01', '2026-10-12T00:00:00Z', NULL, '{"so_date": {"SO-A": 1}}', NULL),
        (${OTHER}, '2026-10-01', '2026-11-13T00:00:00Z', NULL, '{"so_date": {"SO-OTHER": 42}}', NULL);
      INSERT INTO scm.event_commission_marks (company_id, so_doc_no, kind, month, reason, created_by) VALUES
        (${CO}, 'SO-LEFT', 'exclude', NULL, 'Old bill', 'someone'), (${CO}, 'SO-D', 'defer', '2026-11-01', NULL, 'someone');
      INSERT INTO scm.ap_invoices VALUES
        (1, ${CO}, 'API-1', 10250, 'PAID', 'REVENUE TEAM PAYROLL TO COLLECT BACK - OCT 2026', 'x'),
        (2, ${CO}, 'API-2', 1, 'POSTED', NULL, 'x'),
        (3, ${CO}, 'API-3', 5, 'CANCELLED', 'REVENUE TEAM PAYROLL TO COLLECT BACK SEP 2026', 'x'),
        (4, ${CO}, 'API-4', 5, 'PAID', 'office rent OCT 2026', 'x'),
        (5, ${OTHER}, 'API-5', 5, 'PAID', 'REVENUE TEAM PAYROLL TO COLLECT BACK OCT 2026', 'x');
      INSERT INTO scm.ap_invoice_lines VALUES (2, 1, 'Revenue team payroll to collect back'), (2, 2, 'September''26');
    `);
    await applyMigration(sql, '_scm_vp_commission.sql');
  });

  afterAll(async () => {
    await sql.unsafe(DROP_FIXTURE);
    await sql.end({ timeout: 5 });
  });

  test('every closed month, each order with what the close paid it by SO date', async () => {
    const b = await build(CO);
    const months = b.months as Array<{ month: string; orders: Obj[] }>;
    expect(months.map((m) => m.month)).toEqual(['2026-09', '2026-10']);
    expect(months[0]!.orders).toEqual([{ orderNo: 'SO-A', paidSen: 1 }]);
    expect(months[1]!.orders).toEqual([{ orderNo: 'SO-A', paidSen: 10000 }, { orderNo: 'SO-C', paidSen: 250 }]);
    expect(b).not.toHaveProperty('snapshotAt');
  });

  test('the marks with their reason, and only the commission invoices by the month they name', async () => {
    const b = await build(CO);
    expect(b.marks).toEqual([
      { orderNo: 'SO-D', kind: 'defer', month: '2026-11', reason: null },
      { orderNo: 'SO-LEFT', kind: 'exclude', month: null, reason: 'Old bill' },
    ]);
    expect(b.invoices).toEqual([
      { invoiceNo: 'API-1', month: '2026-10', amountSen: 10250, status: 'PAID' },
      { invoiceNo: 'API-2', month: '2026-09', amountSen: 1, status: 'POSTED' },
    ]);
  });

  test('another company is its own, and a company with nothing closed sends empty lists', async () => {
    const other = JSON.stringify(await build(OTHER));
    expect(other).toContain('SO-OTHER');
    expect(other).not.toContain('SO-A');
    expect(JSON.stringify(await build(CO))).not.toContain('SO-OTHER');
    expect(await build(99)).toEqual({ companyId: 99, months: [], marks: [], invoices: [] });
  });

  test('the digest is stable, is the snapshot`s own, and moves when a close changes', async () => {
    const d1 = await digest(CO);
    expect(await digest(CO)).toBe(d1);
    const snap = (await sql`SELECT scm.vp_commission_snapshot(${CO}::bigint) AS s`)[0]!.s as Obj;
    expect(snap.digest).toBe(d1);
    const { snapshotAt, ...rest } = snap.body as Obj;
    expect(Date.parse(String(snapshotAt))).not.toBeNaN();
    expect(rest).toEqual(await build(CO));

    await sql`UPDATE scm.event_commission_closes SET closed_by = 'else' WHERE company_id = ${CO}`;
    expect(await digest(CO)).toBe(d1);
    await sql`UPDATE scm.event_commission_closes SET paid = '{"so_date": {"SO-A": 2}}' WHERE company_id = ${CO} AND month = '2026-09-01'`;
    expect(await digest(CO)).not.toBe(d1);
  });

  test('nobody but the service role may call the functions', async () => {
    const rows = await sql`
      SELECT p.proname, COALESCE(p.proacl::text, '') AS acl
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'scm'
         AND p.proname IN ('vp_build_commission', 'vp_commission_digest', 'vp_commission_snapshot', 'vp_commission_mark_changed')`;
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(String(r.acl)).not.toBe('');
      expect(String(r.acl)).not.toMatch(/(^|[{,])=/);
    }
  });

  test('a close, a mark and an invoice each leave a change mark; an unrelated invoice column does not', async () => {
    await clear();
    await sql`DELETE FROM scm.event_commission_closes WHERE company_id = ${OTHER}`;
    await sql`INSERT INTO scm.event_commission_marks (company_id, so_doc_no, kind) VALUES (${CO}, 'SO-E', 'keep_paid')`;
    await sql`UPDATE scm.ap_invoices SET status = 'PAID' WHERE id = 2`;
    await sql`UPDATE scm.ap_invoices SET supplier_ref = 'y'`;
    expect(await marks()).toEqual(['event_commission_closes', 'event_commission_marks', 'ap_invoices']);
  });

  test('without the marks table, closing a month still goes through', async () => {
    await sql`ALTER TABLE scm.venture_portal_commission_changes RENAME TO venture_portal_commission_changes_away`;
    await sql`INSERT INTO scm.event_commission_closes (company_id, month) VALUES (${CO}, '2026-11-01')`;
    expect((await build(CO)).months).toHaveLength(3);
    await sql`ALTER TABLE scm.venture_portal_commission_changes_away RENAME TO venture_portal_commission_changes`;
  });

  test('an outcome outside the sender`s vocabulary is refused', async () => {
    await expect(sql`INSERT INTO scm.venture_portal_commission_state (company_id, last_outcome) VALUES (${CO}, 'delivered')`)
      .rejects.toThrow(/check constraint/i);
  });
});
