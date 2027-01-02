import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { exactMoneyRow } from '../src/db/exact-money';
import { applyOneMigration } from './lib/apply-one-migration';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const sql: Sql = url ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as Sql);
const apply = () => applyOneMigration(sql, '_sales_entry_money_exact.sql');

const COLUMNS = ['amount', 'deposit_amount'] as const;
const AWKWARD = [0, 0.1, 0.2, 0.01, 0.07, 1.05, 12.34, 19.99, 33.33, 1234.56, 15888, 21500, 0.1 + 0.2, 0.1 + 0.7, 1.1 * 3];

const typeOf = async (column: string): Promise<string> => (await sql<{ kind: string }[]>`
  SELECT format_type(a.atttypid, a.atttypmod) AS kind FROM pg_attribute a
   WHERE a.attrelid = 'public.sales_entries'::regclass AND a.attname = ${column}`)[0]!.kind;

const sen = async (column: string): Promise<string[]> => (await sql.unsafe<{ id: number; sen: string | null }[]>(
  `SELECT id, round(${column}::numeric * 100)::text AS sen FROM public.sales_entries ORDER BY id`)).map((r) => `${r.id}:${r.sen}`);

describePg('the sales entry amount and deposit become exact without moving a sen', () => {
  beforeEach(async () => {
    assertDisposableTestDatabase(url);
    await sql.unsafe(`
      DROP VIEW IF EXISTS public.sales_entry_view;
      DROP TABLE IF EXISTS public.sales_entries CASCADE;
      CREATE TABLE public.sales_entries (id serial PRIMARY KEY, project_id int, customer_name text, amount double precision NOT NULL,
        deposit_amount double precision, discount double precision, status text, archived_at text);
      CREATE INDEX idx_sales_entries_status ON public.sales_entries (status);
    `);
    for (const v of AWKWARD) {
      await sql`INSERT INTO public.sales_entries (customer_name, amount, deposit_amount, discount) VALUES ('ZZTEST', ${v}, ${v}, 0.125)`;
    }
    await sql`INSERT INTO public.sales_entries (customer_name, amount) VALUES ('ZZTEST no deposit', 100)`;
  });
  afterAll(async () => {
    if (!url) return;
    await sql.unsafe('DROP VIEW IF EXISTS public.sales_entry_view; DROP TABLE IF EXISTS public.sales_entries CASCADE;');
    await sql.end();
  });

  test('every value is the same number of sen afterwards, an empty deposit stays empty, and the file runs twice', async () => {
    const before = new Map<string, string[]>();
    for (const c of COLUMNS) {
      expect(await typeOf(c)).toBe('double precision');
      before.set(c, await sen(c));
    }
    await apply();
    for (const c of COLUMNS) {
      expect(await typeOf(c)).toBe('numeric(14,2)');
      expect(await sen(c)).toEqual(before.get(c));
    }
    const row = (await sql`SELECT amount, deposit_amount FROM public.sales_entries WHERE id = 13`)[0]!;
    expect(row).toEqual({ amount: '0.30', deposit_amount: '0.30' });
    expect(exactMoneyRow({ ...row }, COLUMNS)).toEqual({ amount: 0.3, deposit_amount: 0.3 });
    expect((await sql`SELECT deposit_amount FROM public.sales_entries WHERE id = 16`)[0]!.deposit_amount).toBeNull();
    await apply();
    expect(await typeOf('amount')).toBe('numeric(14,2)');
  });

  test('a column the file does not name, the index and the not-null rule are kept', async () => {
    await apply();
    expect(await typeOf('discount')).toBe('double precision');
    expect((await sql`SELECT indexname FROM pg_indexes WHERE tablename = 'sales_entries' ORDER BY 1`).map((r) => r.indexname))
      .toEqual(['idx_sales_entries_status', 'sales_entries_pkey']);
    await expect(sql`INSERT INTO public.sales_entries (customer_name) VALUES ('ZZTEST')`).rejects.toThrow('null value in column "amount"');
  });

  test('a value with more than two decimals stops the file and neither column changes', async () => {
    await sql`UPDATE public.sales_entries SET deposit_amount = 12.345 WHERE id = 3`;
    await expect(apply()).rejects.toThrow(
      'Nothing was changed. public.sales_entries.deposit_amount has 1 value(s) that are not a whole number of sen.');
    for (const c of COLUMNS) expect(await typeOf(c)).toBe('double precision');
    expect((await sql`SELECT deposit_amount FROM public.sales_entries WHERE id = 3`)[0]!.deposit_amount).toBe(12.345);
  });

  test('a view that reads one of the columns stops the file and is named', async () => {
    await sql.unsafe('CREATE VIEW public.sales_entry_view AS SELECT id, amount FROM public.sales_entries');
    await expect(apply()).rejects.toThrow('Nothing was changed. public.sales_entries.amount is read by view sales_entry_view.');
    for (const c of COLUMNS) expect(await typeOf(c)).toBe('double precision');
  });
});
