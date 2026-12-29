import { sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/client';
import type { Env } from '../../types';
import { LAG_KEYS, addMonths, type AutoHistory, type LagKey } from '../shared/forecast-auto';
import type { PlaceBook } from '../shared/forecast-place-sold';
import type { OrderAt } from './department-showrooms';
import { ORDER_AT, joinJournalOrder, journalOrderParts, orderAt } from './journal-orders-sql';

type Db = Pick<ReturnType<typeof getDb>, 'execute'>;
type Row = Record<string, unknown>;

/** What the worked-out forecast reads the books for: the company, its sales lines, the window (3 finished months), the current month and today.
    `asAt`: a day the books are read as they stood on, nothing dated on it or later counted (a month's forecast rebuilt as at
    its 1st); null for the books as they are. */
export type HistoryAsk = { companyId: number; salesCodes: readonly string[]; window: readonly string[]; current: string; today: string; asAt: string | null };

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const monthOrNull = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const listOf = (values: readonly string[]): SQL => sql.join(values.map((v) => sql`${v}`), sql`, `);
const LAGS: ReadonlySet<string> = new Set<string>(LAG_KEYS);
const upTo = (column: SQL, a: HistoryAsk): SQL => (a.asAt === null ? sql`${column} <= ${a.today}::date` : sql`${column} < ${a.asAt}::date`);
const before = (column: SQL, a: HistoryAsk): SQL => (a.asAt === null ? sql`TRUE` : sql`${column} < ${a.asAt}::date`);

const salesSince = (a: HistoryAsk, month: string): SQL => sql`je AS (
      SELECT e.je_no, e.source_type, e.source_doc_no, to_char(e.entry_date, 'YYYY-MM') AS m, SUM(l.credit_sen - l.debit_sen) AS cr
      FROM scm.journal_entries e
      JOIN scm.journal_entry_lines l ON l.journal_entry_id = e.id
      WHERE e.company_id = ${a.companyId} AND l.company_id = ${a.companyId}
        AND e.posted IS TRUE AND e.reversed IS NOT TRUE AND e.reversed_by_je IS NULL
        AND e.entry_date >= ${`${month}-01`}::date AND ${upTo(sql`e.entry_date`, a)}
        AND l.account_code IN (${listOf(a.salesCodes)})
      GROUP BY 1, 2, 3, 4
    ), ${journalOrderParts(a.companyId)}`;

async function revenueByOrderMonth(db: Db, a: HistoryAsk): Promise<AutoHistory['revenueByOrderMonth']> {
  if (a.salesCodes.length === 0) return [];
  const co = a.companyId;
  const rows = await db.execute<Row>(sql`
    WITH ${salesSince(a, a.window[0]!)}
    SELECT je.m AS month, to_char(o.so_date, 'YYYY-MM') AS order_month, SUM(je.cr)::bigint AS sen
    FROM je${joinJournalOrder(co)}
    GROUP BY 1, 2`);
  return rows.map((r) => ({ month: String(r.month), orderMonth: monthOrNull(r.order_month), sen: num(r.sen) }));
}

const bookedThisMonth = (db: Db, a: HistoryAsk) => db.execute<Row>(sql`
    WITH ${salesSince(a, a.current)}
    SELECT o.doc_no IS NOT NULL AS named, SUM(je.cr)::bigint AS sen, ${ORDER_AT}
    FROM je${joinJournalOrder(a.companyId)}
    WHERE o.so_date IS NULL OR to_char(o.so_date, 'YYYY-MM') <> ${a.current}
    GROUP BY 1, 3, 4, 5`);

async function ordersAndLags(db: Db, a: HistoryAsk): Promise<Pick<AutoHistory, 'ordersByMonth' | 'lagSen'>> {
  const co = a.companyId;
  const rows = await db.execute<Row>(sql`
    SELECT to_char(o.so_date, 'YYYY-MM') AS order_month,
      CASE WHEN d.due IS NULL THEN 'none'
        ELSE LEAST(GREATEST((EXTRACT(YEAR FROM d.due)::int * 12 + EXTRACT(MONTH FROM d.due)::int)
          - (EXTRACT(YEAR FROM o.so_date)::int * 12 + EXTRACT(MONTH FROM o.so_date)::int), 0), 4)::text END AS lag,
      SUM(o.local_total_sen)::bigint AS sen
    FROM scm.mfg_sales_orders o
    CROSS JOIN LATERAL (SELECT COALESCE(o.amended_delivery_date, o.customer_delivery_date) AS due) d
    WHERE o.company_id = ${co} AND o.status::text NOT IN ('DRAFT', 'CANCELLED')
      AND o.so_date >= ${`${a.window[0]}-01`}::date AND ${upTo(sql`o.so_date`, a)}
    GROUP BY 1, 2`);
  const ordersByMonth: Record<string, number> = {};
  const lagSen: Partial<Record<LagKey, number>> = {};
  const window = new Set(a.window);
  for (const r of rows) {
    const month = String(r.order_month);
    const sen = num(r.sen);
    ordersByMonth[month] = (ordersByMonth[month] ?? 0) + sen;
    const lag = String(r.lag);
    if (window.has(month) && LAGS.has(lag)) lagSen[lag as LagKey] = (lagSen[lag as LagKey] ?? 0) + sen;
  }
  return { ordersByMonth, lagSen };
}

async function poolOwedAtStart(db: Db, a: HistoryAsk): Promise<Record<string, number>> {
  const co = a.companyId;
  const starts = sql.join(a.window.map((m) => sql`(${`${m}-01`}::date)`), sql`, `);
  const rows = await db.execute<Row>(sql`
    WITH starts(s) AS (VALUES ${starts}),
    o AS (
      SELECT st.s, o.doc_no, o.local_total_sen
      FROM starts st
      JOIN scm.mfg_sales_orders o ON o.company_id = ${co} AND o.so_date < st.s - interval '3 months'
      WHERE o.status::text NOT IN ('DRAFT', 'CANCELLED', 'CLOSED')
        AND NOT EXISTS (SELECT 1 FROM scm.sales_invoices si WHERE si.company_id = ${co} AND si.so_doc_no = o.doc_no
          AND si.status::text <> 'CANCELLED' AND si.invoice_date < st.s)
    ), paid AS (
      SELECT st.s, p.so_doc_no, SUM(p.amount_sen) AS sen
      FROM starts st JOIN scm.mfg_sales_order_payments p ON p.company_id = ${co} AND p.paid_at < st.s AND p.mirror_of_payment_id IS NULL
      GROUP BY 1, 2
    ), dis AS (
      SELECT st.s, d.so_doc_no, SUM(d.amount_sen) AS sen
      FROM starts st JOIN scm.acc_deposit_invoices d ON d.company_id = ${co} AND d.invoice_date < st.s AND COALESCE(d.status, '') <> 'CANCELLED'
      GROUP BY 1, 2
    )
    SELECT to_char(o.s, 'YYYY-MM') AS month, SUM(GREATEST(o.local_total_sen - GREATEST(COALESCE(p.sen, 0), COALESCE(d.sen, 0)), 0))::bigint AS owed
    FROM o
    LEFT JOIN paid p ON p.s = o.s AND p.so_doc_no = o.doc_no
    LEFT JOIN dis d ON d.s = o.s AND d.so_doc_no = o.doc_no
    GROUP BY 1`);
  return Object.fromEntries(rows.map((r) => [String(r.month), num(r.owed)]));
}

function openOrders(db: Db, a: HistoryAsk, byOrder: boolean) {
  const co = a.companyId;
  const first = `${a.current}-01`;
  const next = `${addMonths(a.current, 1)}-01`;
  return db.execute<Row>(sql`
    WITH o AS (
      SELECT o.doc_no, o.so_date, o.project_id, o.venue, o.local_total_sen, COALESCE(o.amended_delivery_date, o.customer_delivery_date) AS due
      FROM scm.mfg_sales_orders o
      WHERE o.company_id = ${co} AND o.status::text NOT IN ('DRAFT', 'CANCELLED', 'CLOSED') AND ${before(sql`o.so_date`, a)}
        AND NOT EXISTS (SELECT 1 FROM scm.sales_invoices si WHERE si.company_id = ${co} AND si.so_doc_no = o.doc_no AND si.status::text <> 'CANCELLED'
          AND ${before(sql`si.invoice_date`, a)})
    ), paid AS (
      SELECT p.so_doc_no, SUM(p.amount_sen) AS sen,
        SUM(p.amount_sen) FILTER (WHERE p.paid_at >= ${first}::date AND p.method <> 'imported') AS cur
      FROM scm.mfg_sales_order_payments p
      WHERE p.company_id = ${co} AND p.mirror_of_payment_id IS NULL AND ${before(sql`p.paid_at`, a)}
      GROUP BY 1
    ), dis AS (
      SELECT d.so_doc_no, SUM(d.amount_sen) AS sen, SUM(d.amount_sen) FILTER (WHERE d.invoice_date >= ${first}::date) AS cur
      FROM scm.acc_deposit_invoices d
      WHERE d.company_id = ${co} AND COALESCE(d.status, '') <> 'CANCELLED' AND ${before(sql`d.invoice_date`, a)}
      GROUP BY 1
    )
    SELECT CASE WHEN o.due IS NULL THEN 'none' WHEN o.due < ${next}::date THEN ${a.current}::text ELSE to_char(o.due, 'YYYY-MM') END AS bucket,
      SUM(GREATEST(o.local_total_sen - GREATEST(COALESCE(p.sen, 0), COALESCE(d.sen, 0)), 0))::bigint AS owed,
      SUM(CASE WHEN o.so_date < ${first}::date THEN GREATEST(COALESCE(p.cur, 0) - COALESCE(d.cur, 0), 0) ELSE 0 END)::bigint AS pending${byOrder ? sql`, ${ORDER_AT}` : sql``}
    FROM o
    LEFT JOIN paid p ON p.so_doc_no = o.doc_no
    LEFT JOIN dis d ON d.so_doc_no = o.doc_no
    GROUP BY 1${byOrder ? sql`, 4, 5, 6` : sql``}`);
}

type OpenBook = AutoHistory['openBook'];
const noneOpen = (): OpenBook => ({ datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 });
function addOpen(to: OpenBook, r: Row): void {
  const bucket = String(r.bucket);
  if (bucket === 'none') to.undatedSen += num(r.owed);
  else to.datedSen[bucket] = (to.datedSen[bucket] ?? 0) + num(r.owed);
  to.receivedNotBookedSen += num(r.pending);
}
async function openBook(db: Db, a: HistoryAsk): Promise<OpenBook> {
  const all = noneOpen();
  for (const r of await openOrders(db, a, false)) addOpen(all, r);
  return all;
}

/** What the company's orders are in the books, added up by where `at` puts each (null: a sale that names none): what the current
    month booked of those taken before it, and what the open ones owe. All together they are readAutoHistory's own. */
export async function orderBooksBy(db: Db, a: HistoryAsk, at: (o: OrderAt | null) => string): Promise<Record<string, PlaceBook>> {
  const [booked, open] = await Promise.all([a.salesCodes.length === 0 ? [] : bookedThisMonth(db, a), openOrders(db, a, true)]);
  const out: Record<string, PlaceBook> = {};
  const bookOf = (o: OrderAt | null): PlaceBook => (out[at(o)] ??= { bookedSen: 0, openBook: noneOpen() });
  for (const r of booked) bookOf(r.named === true ? orderAt(r, a.companyId) : null).bookedSen += num(r.sen);
  for (const r of open) addOpen(bookOf(orderAt(r, a.companyId)).openBook, r);
  return out;
}

async function ledgerByAccount(db: Db, companyId: number, codes: readonly string[], from: string, to: string): Promise<Record<string, number>> {
  if (codes.length === 0) return {};
  const rows = await db.execute<Row>(sql`
    SELECT l.account_code, SUM(l.debit_sen - l.credit_sen)::bigint AS dr
    FROM scm.journal_entries e
    JOIN scm.journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.company_id = ${companyId} AND l.company_id = ${companyId}
      AND e.posted IS TRUE AND e.reversed IS NOT TRUE AND e.reversed_by_je IS NULL
      AND e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date
      AND l.account_code IN (${listOf(codes)})
    GROUP BY 1`);
  return Object.fromEntries(rows.map((r) => [String(r.account_code), num(r.dr)]));
}

/** The history and the window's books for the worked-out forecast; a failed read says why. */
export async function readAutoHistory(
  env: Env, a: HistoryAsk & { plCodes: readonly string[]; windowTo: string },
): Promise<{ ok: true; history: AutoHistory; drByAccount: Record<string, number> } | { ok: false; reason: string }> {
  try {
    const db = getDb(env);
    const [revenue, orders, pool, book, ledger] = await Promise.all([
      revenueByOrderMonth(db, a), ordersAndLags(db, a), poolOwedAtStart(db, a), openBook(db, a),
      ledgerByAccount(db, a.companyId, a.plCodes, `${a.window[0]}-01`, a.windowTo),
    ]);
    return {
      ok: true,
      history: { revenueByOrderMonth: revenue, ordersByMonth: orders.ordersByMonth, poolOwedAtStart: pool, lagSen: orders.lagSen, openBook: book },
      drByAccount: ledger,
    };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
