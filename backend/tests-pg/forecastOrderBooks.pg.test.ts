import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { orderBooksBy, readAutoHistory, type HistoryAsk } from '../src/scm/lib/forecast-auto-read';
import type { Env } from '../src/types';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* What a company's orders are in the books, by where each was sold (owner 2026-12-29: 「Actual forecast 没有each showroom」): what this
 * month booked of the earlier ones, what the open ones owe and when. Every place added up is what the company's own sales are worked
 * out from (readAutoHistory, given the test's own client: the app's insists on TLS, which the test server has none of). Made-up documents.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const CO = 2;
const TABLES: Record<string, string> = {
  mfg_sales_orders: `doc_no text PRIMARY KEY, company_id bigint, project_id bigint, venue text, so_date date, status text, local_total_sen integer, customer_delivery_date date,
    amended_delivery_date date`,
  mfg_sales_order_payments: 'id uuid PRIMARY KEY, company_id bigint, so_doc_no text, paid_at date, amount_sen integer, method text, mirror_of_payment_id uuid',
  journal_entries: 'id uuid PRIMARY KEY, je_no text, company_id bigint, entry_date date, posted boolean, reversed boolean, reversed_by_je uuid, source_type text, source_doc_no text',
  journal_entry_lines: 'id uuid PRIMARY KEY, journal_entry_id uuid, company_id bigint, account_code text, debit_sen integer, credit_sen integer',
  acc_deposit_invoices: 'id uuid PRIMARY KEY, company_id bigint, je_no text, so_doc_no text, invoice_date date, amount_sen integer, status text',
  sales_invoices: 'id uuid PRIMARY KEY, company_id bigint, invoice_number text, so_doc_no text, invoice_date date, status text',
  acc_credit_notes: 'id uuid PRIMARY KEY, company_id bigint, je_no text, so_doc_no text, sales_invoice_id uuid',
};
const DROP = `DROP TABLE IF EXISTS ${Object.keys(TABLES).map((t) => `scm.${t}`).join(', ')} CASCADE;`;

type Row = Record<string, unknown>;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const so = (doc_no: string, venue: string, so_date: string, local_total_sen: number, over: Row = {}): Row => ({
  doc_no, company_id: CO, project_id: null, venue, so_date, status: 'CONFIRMED', local_total_sen, customer_delivery_date: null, amended_delivery_date: null, ...over,
});
const paid = (n: number, so_doc_no: string, paid_at: string, amount_sen: number, over: Row = {}): Row =>
  ({ id: id(n), company_id: CO, so_doc_no, paid_at, amount_sen, method: 'cash', mirror_of_payment_id: null, ...over });
const deposit = (n: number, so_doc_no: string, invoice_date: string, amount_sen: number, je_no: string | null, over: Row = {}): Row =>
  ({ id: id(n), company_id: CO, je_no, so_doc_no, invoice_date, amount_sen, status: 'ISSUED', ...over });
const booked = (n: number, je_no: string, entry_date: string, source_type: string, source_doc_no: string | null, over: Row = {}): Row =>
  ({ id: id(n), je_no, company_id: CO, entry_date, posted: true, reversed: false, reversed_by_je: null, source_type, source_doc_no, ...over });
const line = (n: number, journal: number, credit_sen: number, over: Row = {}): Row =>
  ({ id: id(n), journal_entry_id: id(journal), company_id: CO, account_code: '500-0001', debit_sen: 0, credit_sen, ...over });

const DOCUMENTS: Record<string, Row[]> = {
  mfg_sales_orders: [
    so('E-NOV', 'Store East', '2026-11-10', 100_000, { project_id: 10, customer_delivery_date: '2026-11-28' }),
    so('E-DEC', 'Store East', '2026-12-05', 50_000, { customer_delivery_date: '2027-01-04', amended_delivery_date: '2027-02-10' }),
    so('W-OCT', 'Store West', '2026-10-03', 80_000), so('W-SEP', 'Store West', '2026-09-01', 40_000), so('W-AUG', 'Store West', '2026-08-01', 9_000, { customer_delivery_date: '2027-02-01' }),
    so('DRAFT', 'Store West', '2026-11-01', 7_000, { status: 'DRAFT' }), so('CLOSED', 'Store West', '2026-11-01', 7_000, { status: 'CLOSED' }), so('OTHER-CO', 'Store East', '2026-11-01', 7_000, { company_id: 1 }),
  ],
  mfg_sales_order_payments: [
    paid(1, 'E-NOV', '2026-11-10', 20_000), paid(2, 'W-SEP', '2026-12-02', 6_000), paid(3, 'W-SEP', '2026-12-03', 4_000, { method: 'imported' }), paid(4, 'W-SEP', '2026-12-02', 6_000, { mirror_of_payment_id: id(2) }),
    paid(5, 'W-AUG', '2026-12-04', 3_000), paid(6, 'E-DEC', '2026-12-05', 20_000), paid(7, 'W-SEP', '2026-12-02', 1_000, { company_id: 1 }),
  ],
  acc_deposit_invoices: [
    deposit(11, 'E-NOV', '2026-11-10', 34_000, 'JE-DI-NOV'), deposit(12, 'E-DEC', '2026-12-05', 17_000, 'JE-DI-DEC'), deposit(13, 'W-AUG', '2026-12-04', 1_000, 'JE-DI-AUG'),
    deposit(14, 'W-SEP', '2026-12-02', 40_000, 'JE-VOID', { status: 'CANCELLED' }),
  ],
  sales_invoices: [
    { id: id(21), company_id: CO, invoice_number: 'SI-1', so_doc_no: 'W-OCT', invoice_date: '2026-12-08', status: 'SENT' },
    { id: id(22), company_id: CO, invoice_number: 'SI-2', so_doc_no: 'W-SEP', invoice_date: '2026-12-08', status: 'CANCELLED' },
  ],
  acc_credit_notes: [{ id: id(31), company_id: CO, je_no: 'JE-CN', so_doc_no: null, sales_invoice_id: id(21) }],
  journal_entries: [
    booked(41, 'JE-DI-NOV', '2026-11-10', 'DI', 'DI-1'), booked(42, 'JE-DI-DEC', '2026-12-05', 'DI', 'DI-2'), booked(43, 'JE-DI-AUG', '2026-12-04', 'DI', 'DI-3'), booked(44, 'JE-SI', '2026-12-08', 'SI', 'SI-1'),
    booked(45, 'JE-CN', '2026-12-09', 'CN', 'CN-1'), booked(46, 'JE-MANUAL', '2026-12-10', 'MANUAL', null), booked(47, 'JE-DRAFT', '2026-12-10', 'SI', 'SI-1', { posted: false }),
    booked(48, 'JE-BACK', '2026-12-10', 'SI', 'SI-1', { reversed: true }), booked(49, 'JE-BACKED', '2026-12-10', 'SI', 'SI-1', { reversed_by_je: id(48) }), booked(50, 'JE-AHEAD', '2026-12-21', 'SI', 'SI-1'),
    booked(51, 'JE-CO1', '2026-12-10', 'SI', 'SI-1', { company_id: 1 }),
  ],
  journal_entry_lines: [
    line(61, 41, 34_000), line(62, 42, 17_000), line(63, 43, 1_000), line(64, 44, 80_000), line(65, 44, 0, { debit_sen: 80_000, account_code: '300-0000' }), line(66, 44, 1_200, { account_code: '503-0000' }),
    line(67, 45, 0, { debit_sen: 500 }), line(68, 46, 900), ...[47, 48, 49, 50].map((journal, i) => line(69 + i, journal, 5_555)), line(73, 51, 5_555, { company_id: 1 }),
  ],
};

const ASK: HistoryAsk = { companyId: CO, salesCodes: ['500-0001', '503-0000'], window: ['2026-09', '2026-10', '2026-11'], current: '2026-12', today: '2026-12-20', asAt: null };
const venue = (o: { venue: unknown } | null): string => (o === null ? 'no order' : String(o.venue));

let admin: Sql;
vi.mock('../src/db/pg', async (original) => ({ ...(await original<typeof import('../src/db/pg')>()), getSql: () => admin }));

describePg("a company's orders in the books, by where each was sold", () => {
  beforeAll(() => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
  });
  afterAll(async () => {
    await admin.unsafe(DROP);
    await admin.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await admin.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP} ${Object.entries(TABLES).map(([t, cols]) => `CREATE TABLE scm.${t} (${cols});`).join('\n')}`);
    for (const [table, rows] of Object.entries(DOCUMENTS)) for (const row of rows) await admin`INSERT INTO ${admin(`scm.${table}`)} ${admin(row)}`;
  });

  test("what this month booked of the earlier orders, and what the open ones owe: now, by their delivery month, or with no date", async () => {
    expect(await orderBooksBy(drizzle(admin), ASK, venue)).toEqual({
      /* E-NOV is due already; E-DEC is this month's, so what is booked of it is no earlier order's. */
      'Store East': { bookedSen: 0, openBook: { datedSen: { '2026-12': 66_000, '2027-02': 30_000 }, undatedSen: 0, receivedNotBookedSen: 0 } },
      /* W-OCT is invoiced; of W-SEP's money only what was not imported is still to be booked, of W-AUG's what its deposit invoice leaves. */
      'Store West': { bookedSen: 1_000 + 81_200 - 500, openBook: { datedSen: { '2027-02': 6_000 }, undatedSen: 30_000, receivedNotBookedSen: 6_000 + 2_000 } },
      'no order': { bookedSen: 900, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 } },
    });
  });

  test("the places added up are what the company's own sales are worked out from, now and as at the 1st", async () => {
    for (const ask of [ASK, { ...ASK, today: '2026-12-01', asAt: '2026-12-01' }]) {
      const read = await readAutoHistory({ DATABASE_URL: url } as unknown as Env, { ...ask, plCodes: ['500-0001'], windowTo: '2026-11-30' });
      if (!read.ok) throw new Error(read.reason);
      const earlier = read.history.revenueByOrderMonth.filter((r) => r.month === ASK.current && r.orderMonth !== ASK.current).reduce((s, r) => s + r.sen, 0);
      const all = await orderBooksBy(drizzle(admin), ask, () => 'all');
      expect(all.all, String(ask.asAt)).toEqual({ bookedSen: earlier, openBook: read.history.openBook });
      expect(Object.values(await orderBooksBy(drizzle(admin), ask, venue)).reduce((s, b) => s + b.openBook.undatedSen, 0)).toBe(read.history.openBook.undatedSen);
    }
  });
});
