import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { d1Compat } from '../src/db/d1-compat';
import { exactMoneyRow } from '../src/db/exact-money';
import { rawProjectCost } from '../src/routes/finance';
import { listLedgerLines, syncFinanceRollup } from '../src/services/projects';
import type { Env } from '../src/types';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_money_columns_exact.sql');
const env = () => ({ DB: d1Compat(() => sql) }) as unknown as Env;

const TARGETS: ReadonlyArray<readonly [string, string]> = [
  ['project_finance_lines', 'amount'],
  ['project_finance', 'total_sales'], ['project_finance', 'contractor_cost'], ['project_finance', 'license_fee'],
  ['project_finance', 'deposit_paid'], ['project_finance', 'deposit_refund'], ['project_finance', 'misc_cost'],
  ['sales_orders', 'local_total'],
  ['purchase_order_docs', 'local_ex_tax'],
];
const AWKWARD = [0, 0.1, 0.2, 0.01, 0.07, 1.05, 12.34, 19.99, 33.33, 1234.56, 99999.99, 314652.6, 603302, 589034.05, 0.1 + 0.2, 0.1 + 0.7, 1.1 * 3, 4.35 * 100 / 100];

const typeOf = async (table: string, column: string): Promise<string> => (await sql<{ kind: string }[]>`
  SELECT format_type(a.atttypid, a.atttypmod) AS kind FROM pg_attribute a
   WHERE a.attrelid = ${'public.' + table}::regclass AND a.attname = ${column}`)[0]!.kind;

const sen = async (table: string, column: string): Promise<{ each: string[]; sum: string; rows: number }> => {
  const rows = await sql.unsafe<{ id: number; sen: string }[]>(
    `SELECT id, round(${column}::numeric * 100)::text AS sen FROM public.${table} WHERE ${column} IS NOT NULL ORDER BY id`);
  return { each: rows.map((r) => `${r.id}:${r.sen}`), sum: String(rows.reduce((t, r) => t + BigInt(r.sen), 0n)), rows: rows.length };
};

describePg('ringgit columns become exact without moving a sen', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP VIEW IF EXISTS public.finance_line_view;
      DROP TABLE IF EXISTS public.project_finance_lines, public.project_finance, public.sales_orders, public.purchase_order_docs,
        public.projects, public.users, public.project_sales_reports, public.sales_entries CASCADE;
      CREATE TABLE public.projects (id serial PRIMARY KEY, code text, name text, company_id int, archived_at text);
      CREATE TABLE public.users (id serial PRIMARY KEY, name text);
      CREATE TABLE public.project_sales_reports (id serial PRIMARY KEY, project_id int, sales_amount double precision, archived_at text);
      CREATE TABLE public.sales_entries (id serial PRIMARY KEY, project_id int, amount double precision NOT NULL, status text, archived_at text);
      CREATE TABLE public.project_finance_lines (id serial PRIMARY KEY, project_id int NOT NULL, kind text NOT NULL, category text,
        description text, amount double precision NOT NULL, occurred_at text, created_at text, created_by int, archived_at text,
        auto_source text, company_id int);
      CREATE TABLE public.project_finance (id serial PRIMARY KEY, project_id int UNIQUE, rental double precision, total_sales double precision,
        contractor_cost double precision, license_fee double precision, deposit_paid double precision, deposit_refund double precision,
        misc_cost double precision, updated_at text);
      CREATE TABLE public.sales_orders (id serial PRIMARY KEY, doc_no text, doc_date text, company_id int, local_total double precision, balance double precision);
      CREATE INDEX idx_so_balance ON public.sales_orders (balance);
      CREATE TABLE public.purchase_order_docs (id serial PRIMARY KEY, doc_no text, doc_date text, cancelled int, company_id int,
        local_ex_tax double precision, local_tax double precision, local_net_total double precision, final_total double precision);
      INSERT INTO public.projects (code, name, company_id) VALUES ('P1', 'Fair one', 1);
    `);
    for (const v of AWKWARD) {
      await sql`INSERT INTO public.project_finance_lines (project_id, kind, category, amount, created_at) VALUES (1, 'cost', 'misc', ${v}, '2027-01-01')`;
      await sql`INSERT INTO public.project_finance (total_sales, contractor_cost, license_fee, deposit_paid, deposit_refund, misc_cost, rental)
                VALUES (${v}, ${v}, ${v}, ${v}, ${v}, ${v}, 1800.00005)`;
      await sql`INSERT INTO public.sales_orders (doc_no, doc_date, company_id, local_total, balance) VALUES ('SO', '2027-01-01', 1, ${v}, ${v})`;
      await sql`INSERT INTO public.purchase_order_docs (doc_no, doc_date, cancelled, company_id, local_ex_tax, final_total) VALUES ('PO', '2027-01-01', 0, 1, ${v}, ${v})`;
    }
    await sql`INSERT INTO public.project_finance (project_id) VALUES (1)`;
    await sql`INSERT INTO public.sales_orders (doc_no) VALUES ('no total')`;
    await sql`INSERT INTO public.purchase_order_docs (doc_no) VALUES ('no price')`;
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe(`
      DROP VIEW IF EXISTS public.finance_line_view;
      DROP TABLE IF EXISTS public.project_finance_lines, public.project_finance, public.sales_orders, public.purchase_order_docs,
        public.projects, public.users, public.project_sales_reports, public.sales_entries CASCADE;
    `);
    await sql.end();
  });

  test('every value and every column total is the same number of sen afterwards, and the file runs twice', async () => {
    const before = new Map<string, Awaited<ReturnType<typeof sen>>>();
    for (const [t, c] of TARGETS) {
      expect(await typeOf(t, c)).toBe('double precision');
      before.set(`${t}.${c}`, await sen(t, c));
    }
    await apply();
    for (const [t, c] of TARGETS) {
      expect(await typeOf(t, c)).toBe('numeric(14,2)');
      const after = await sen(t, c);
      expect(after.rows).toBe(AWKWARD.length);
      expect(after).toEqual(before.get(`${t}.${c}`));
    }
    const exact = await sql<{ total: string; artefact: string }[]>`
      SELECT sum(amount)::text AS total, (SELECT amount::text FROM public.project_finance_lines WHERE id = 15) AS artefact
        FROM public.project_finance_lines`;
    expect(exact[0]).toEqual({ total: '1608299.04', artefact: '0.30' });
    await apply();
    expect(await typeOf('project_finance_lines', 'amount')).toBe('numeric(14,2)');
  });

  test('columns the file does not name keep their type and their values', async () => {
    const rental = await sql`SELECT id, rental FROM public.project_finance ORDER BY id`;
    await apply();
    expect(await typeOf('project_finance', 'rental')).toBe('double precision');
    expect(await typeOf('sales_orders', 'balance')).toBe('double precision');
    expect(await typeOf('purchase_order_docs', 'final_total')).toBe('double precision');
    expect(await sql`SELECT id, rental FROM public.project_finance ORDER BY id`).toEqual(rental);
    expect((await sql`SELECT indexname FROM pg_indexes WHERE tablename = 'sales_orders' ORDER BY 1`).map((r) => r.indexname))
      .toEqual(['idx_so_balance', 'sales_orders_pkey']);
    await expect(sql`INSERT INTO public.project_finance_lines (project_id, kind) VALUES (1, 'cost')`).rejects.toThrow('null value in column "amount"');
  });

  test('a value with more than two decimals stops the file and no column changes', async () => {
    await sql`UPDATE public.project_finance SET misc_cost = 12.345 WHERE id = 3`;
    await sql`UPDATE public.sales_orders SET local_total = 'NaN' WHERE id = 2`;
    await expect(apply()).rejects.toThrow(
      'Nothing was changed. public.project_finance.misc_cost has 1 value(s) that are not a whole number of sen; '
      + 'public.sales_orders.local_total has 1 value(s) that are not a whole number of sen.');
    for (const [t, c] of TARGETS) expect(await typeOf(t, c)).toBe('double precision');
    expect((await sql`SELECT misc_cost FROM public.project_finance WHERE id = 3`)[0]!.misc_cost).toBe(12.345);
  });

  test('a view that reads one of the columns stops the file and is named', async () => {
    await sql.unsafe('CREATE VIEW public.finance_line_view AS SELECT id, amount FROM public.project_finance_lines');
    await expect(apply()).rejects.toThrow('Nothing was changed. public.project_finance_lines.amount is read by view finance_line_view.');
    for (const [t, c] of TARGETS) expect(await typeOf(t, c)).toBe('double precision');
  });

  test('a column of another type stops the file', async () => {
    await sql.unsafe('ALTER TABLE public.purchase_order_docs ALTER COLUMN local_ex_tax TYPE integer USING 0');
    await expect(apply()).rejects.toThrow('Nothing was changed. public.purchase_order_docs.local_ex_tax is integer, not double precision.');
    expect(await typeOf('project_finance_lines', 'amount')).toBe('double precision');
  });

  test('the driver hands an exact column over as text, and the reads the backend makes as the same numbers as before', async () => {
    const floats = {
      cost: await rawProjectCost(env(), '2000-01-01', '2100-01-01', 1),
      lines: await listLedgerLines(env(), 1),
    };
    await sql`INSERT INTO public.project_finance_lines (project_id, kind, category, amount) VALUES (1, 'income', 'deposit_refund', 0.1), (1, 'income', 'deposit_refund', 0.2)`;
    await apply();
    const raw = await sql`SELECT amount FROM public.project_finance_lines WHERE id = 7`;
    expect(raw[0]!.amount).toBe('12.34');
    expect(exactMoneyRow({ ...raw[0] }, ['amount']).amount).toBe(12.34);

    const toSen = (rows: Array<{ a: number }>) => rows.map((r) => Math.round(r.a * 100)).sort((x, y) => x - y);
    const cost = await rawProjectCost(env(), '2000-01-01', '2100-01-01', 1);
    expect(cost.every((r) => typeof r.a === 'number')).toBe(true);
    expect(toSen(cost)).toEqual(toSen(floats.cost));
    expect(cost.reduce((t, r) => t + r.a, 0)).toBeCloseTo(1608299.04, 6);

    const lines = (await listLedgerLines(env(), 1)) as Array<{ id: number; amount: unknown }>;
    expect(lines.filter((l) => l.id <= AWKWARD.length)).toEqual(
      (floats.lines as Array<{ id: number; amount: number }>).map((l) => ({ ...l, amount: Math.round(l.amount * 100) / 100 })));
    expect(lines.every((l) => typeof l.amount === 'number')).toBe(true);

    await syncFinanceRollup(env(), 1);
    const rolled = await sql`SELECT misc_cost::text AS misc_cost, deposit_refund::text AS deposit_refund, total_sales::text AS total_sales
                               FROM public.project_finance WHERE project_id = 1`;
    expect(rolled[0]).toEqual({ misc_cost: '1608299.04', deposit_refund: '0.30', total_sales: null });
  });
});
