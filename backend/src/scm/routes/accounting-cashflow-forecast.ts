// ----------------------------------------------------------------------------
// accounting-cashflow-forecast — the Cash Flow's P&L forecast column (step 2
// of the Hookka forecast port, docs/forecast-port-spec.md part 1; owner
// 2026-11-24 「开始做第 2 步」).
//
//   GET /accounting/reports/cash-flow-forecast?from=YYYY-MM&to=YYYY-MM[&party=1]
//   GET /accounting/reports/cash-flow-forecast/inputs       the Capex & financing table (step 3)
//   PUT /accounting/reports/cash-flow-forecast/inputs { months }  the whole table, replaced
//   GET /accounting/reports/cash-flow-forecast/rates        the collection rates, measured and typed
//   PUT /accounting/reports/cash-flow-forecast/rates { months }   the next 12 months' typed rates, replaced
//
// Each month of the range — and, when the range reaches the current month,
// every later month the forecast's money reaches (a year at most) — as a Cash
// Flow report of its own: the Forecast P&L as cash (acc/cashflow-pnl-forecast)
// laid on the Cash Flow's own tree by the same layOutCashFlow the actual
// report uses, so a forecast figure sits on the line the actual money sits on
// (a purchase on its purchase account, an expense on its account, the
// customers' money under the debtor control's Deposit and Settlement). The
// column is the report's one money column, FORECAST; its entries say where
// each figure comes from. The page rolls Balance b/f and c/f through it from
// the actual reports it reads beside it. party=1 lays the same money by debtor /
// creditor (owner 2026-12-21; acc/cash-flow-parties), as the actual's party=1:
// an order on its customer's row, a bill and a supplier's part of a purchase on
// the supplier's, the rest on its account; every total is the same.
//
// The Capex & financing table (step 3, docs/forecast-port-spec.md part 2;
// acc/forecast-inputs): amounts Finance keys per account and month for the
// accounts the Cash Flow layout places under FUNDING IN / (OUT), trade finance
// aside — + money in, − money out — kept in scm.acc_forecast_inputs and shown
// in the forecast column on their own account in their own month, a past
// month beside its actual. Writing takes the vouchers' write key; a save
// replaces the company's whole table and refuses, by name, an account the
// layout no longer offers.
//
// The Orders & bills column (step 4, docs/forecast-port-spec.md part 1 `fc:`;
// acc/cashflow-docs-forecast): the money already in hand — an open order's
// unpaid balance in its delivery month, what the books say each supplier is
// owed on its newest bills when they fall due, the Forecast P&L's other lines,
// the Capex & financing table — for the current month as it stood on its 1st
// and the later months from today's orders and bills. Only when the range
// reaches the current month; `docs` is null otherwise. The bills of a supplier
// trade finance pays fall due by the supplier's payment term, not by the due
// date on them (owner 2026-12-29), in every forecast here, so that a draw and
// the bills it pays stay in one month.
//
// The running month as it stands (owner 2026-12-28 「做」; acc/cashflow-upcoming):
// `current` carries the bank now — the month's own Actual, by the report's own
// builder — and what is still to come in and go out before the month ends, on
// the same tree. The page adds the two into Month total, where both forecasts'
// next month opens. The books are read through the month's last day, as the page
// asks its Actual: a voucher dated a few days ahead is paid, not still to pay.
// That Actual is read beside the forecast's own reads, without the card payouts
// and AutoCount's receipts, which only name the parts of a row.
// The current month in `months` and `docs` stays as at its 1st (the Dashboard
// compares the month with it); a later month of `months` pays the bills owed
// now, and the current month's purchases less what it paid of them already.
//
// From the current month on (owner 2026-12-22; acc/cashflow-collection.ts, read
// by ./accounting-cashflow-rates): the month's new orders times the deposit rate
// and its Forecast P&L sales times the settlement rate, both measured from the
// actual Cash Flow over the 3 complete months before today or typed for the
// month; a company selling at fairs pays the fairs' costs from the Performance
// view, each on its own delay. Before it, the receipts mix below. A supplier's
// rebates in the Forecast P&L's other income are never received (owner
// 2026-12-28): the supplier is paid that much less for the month's purchases,
// here, in what trade finance draws for it and in the Forecast Balance Sheet.
//
// The timings are measured over the 3 complete months before today: the
// customers' receipts against their order month (imported and converted
// payments and mirror rows left out — owner 2026-11-24, D2), and what was
// bought from each supplier on each purchase account (the supplier bills, PI
// and AP), which a purchase line is shared out by. Every read
// carries the active company's predicate. The statements' read key. Nothing
// stored; the Worker keeps an answer 60 s per company and query, as the
// Dashboard does.
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { chunkIn, paginateAll } from '../lib/paginate-all';
import { todayMyt } from '../lib/my-time';
import { readTfDues } from '../lib/tf-due-reads';
import { resolveRoles } from '../../acc/rules';
import { depositCostAccruals } from '../../acc/deposit-cost';
import { legsByParty, type PartyControls } from '../../acc/cash-flow-parties';
import { customerPartyCode } from '../../acc/payments';
import { codesUnder, layOutBlock, layOutCashRows, type LaidNode, type LayoutItem, type SplitTo } from '../../acc/report-layout';
import { loadOrderPaymentFacts, paymentKinds } from '../../acc/order-payment-kind';
import { STAFF_COST_CATEGORY_ID } from '../../acc/dashboard';
import {
  FORECAST_MONTHS_AHEAD, addMonthsYm, buildPnlCashLegs, forecastMonths, isNonCashName, measuredWindow, monthsBetween, parseTermMonths, rebatesOff, receiptMixOf,
  type CashLeg, type ReceiptMix, type TermInfo,
} from '../../acc/cashflow-pnl-forecast';
import { billMonth, buildDocsLegs, lessBillsCounted, onSupplierTerm, owedBills, type DueBill, type OpenOrder, type OwedBill } from '../../acc/cashflow-docs-forecast';
import {
  instalmentLegs, isInstalmentAccount, monthlyInstalments, openingBillLegs, paidOutByAccount, payrollLegs, supersededByBooks, type BookLine,
} from '../../acc/cashflow-opening-forecast';
import { purchasesStillPlanned, upcomingLegs, type GeneralCosts, type MonthSoFar } from '../../acc/cashflow-upcoming';
import { loadPerformanceSettings } from '../../acc/performance-pnl';
import {
  DEFAULT_TENOR_DAYS, defaultRateBp, isFacilityAccount, lenderOf, openDraws, supplierDues, tfPlan,
  type Dues, type FacilityLine, type Off, type OpenDraw, type TfMonth,
} from '../../acc/trade-finance-forecast';
import { openTfDues } from '../../acc/tf-due';
import { ageEntries } from '../../acc/aging';
import { loadApAging } from '../../acc/aging-load';
import { wholeRead } from '../../acc/ledger-reads';
import { countsInTheBooks } from '../../acc/reversal-pairs';
import {
  KEYED_MONTHS, keyableAccounts, keyedInputLegs, keyedNotOffered, validateKeyedInputs, withInstalmentAccounts, type KeyableAccount, type KeyedInputs,
} from '../../acc/forecast-inputs';
import {
  OTHER_SUPPLIER, blockOfSection, boughtFrom, isPurchaseAccount, monthFigures, ownOf,
  type ForecastAccount, type ForecastGrid, type SupplierGrid, type SupplierPurchases,
} from '../shared/forecast-pnl';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { allowedIds, resolveLayout, type ResolvedLayout } from './accounting-report-layouts';
import { buildBalanceSheet, dbSources, type BalanceSheetReport, type ReportSources } from './accounting-reports';
import { FC_PROFIT, bsDeltas, capReceipts, cumulate, forecastSheet, type Accrual, type BsMove, type Side, type StartSheet } from '../../acc/forecast-balance-sheet';
import { buildReceiptsPayments, rpDbSources, type RpEntry, type RpRow } from './accounting-rp';
import { loadCountedForecast, loadSupplierMaster, type CountedForecast, type SupplierMasterRow } from './accounting-forecast';
import { RATES_TABLE, loadCollectionPlan, loadMeasured, loadTypedRates, type CollectionRead } from './accounting-cashflow-rates';
import { validateTypedRates, type CollectedMonth, type MeasuredCollection, type TypedRates } from '../../acc/cashflow-collection';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Sb = Parameters<typeof resolveRoles>[0];
type Fail = { ok: false; reason: string };
type Rebates = Extract<CountedForecast, { ok: true }>['rebates'];

const READ_PERM = 'scm.payment_voucher.post';
const WRITE_PERM = 'scm.payment_voucher.write';
const NO_PERM = { error: "You don't have permission to read the financial statements." };
const NO_WRITE = { error: "You don't have permission to change the forecast." };
const who = (c: Ctx): string => String((c.get('houzsUser') as { name?: string } | undefined)?.name ?? (c.get('user') as { id?: string } | undefined)?.id ?? '');
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** The forecast's one money column. */
export const FORECAST_COLUMN = 'FORECAST';
const PNL_COLUMN_NAME = 'P&L forecast';
const DOCS_COLUMN_NAME = 'Orders & bills';
const UPCOMING_COLUMN_NAME = 'Upcoming';
const SOURCE_TYPE: Record<CashLeg['source'], string> = { pnl: 'FORECAST', input: 'FORECAST_INPUT', order: 'FORECAST_ORDER', bill: 'FORECAST_BILL', tf: 'FORECAST_TF', books: 'FORECAST_BOOKS' };
const NOT_RECEIPTS = new Set(['imported', 'converted']);
const failed = (e: unknown): string => String((e as { message?: string }).message ?? e);
const blockOf = (blocks: Partial<Record<string, LayoutItem[]>>, key: string): LayoutItem[] => blocks[key] ?? [];

/** One month's forecast as the Cash Flow report's own shape — the page lays it beside the month's actual. */
export type ForecastMonthReport = {
  from: string; to: string; byParty: boolean;
  columns: Array<{ code: string; name: string }>;
  opening: Record<string, number>;
  receipts: RpRow[]; payments: RpRow[];
  layout: { stored: boolean; asOf: string; tree: LaidNode[]; inSen: number; outSen: number };
  totals: {
    receipts: Record<string, number>; payments: Record<string, number>; closing: Record<string, number>;
    openingTotalSen: number; receiptsTotalSen: number; paymentsTotalSen: number; closingTotalSen: number;
  };
  entries: RpEntry[];
  card: { takingsSen: number; transitSen: number; codes: string[] };
};

/** `current`: the running month — the bank as it stands on `asAt` and what is still to come before the month's end; `passed`: the
    open orders left out for a delivery date gone by. Null when the range ends before the month. `rebated`: the suppliers whose
    rebates, other income of the Forecast P&L, come off what they are paid. */
export type CashFlowForecastPayload = {
  from: string; to: string; currentMonth: string;
  months: Array<{ month: string; future: boolean; report: ForecastMonthReport }>;
  measured: { from: string; to: string };
  receiptMix: Array<{ kind: 'DEP' | 'BAL'; months: number; pct: number }>;
  collection: { from: string; measured: MeasuredCollection | null; months: CollectedMonth[]; fairs: boolean; reason: string | null };
  flagged: Array<{ id: string; code: string; name: string }>;
  nonCash: Array<{ code: string; name: string }>;
  rebated: string[];
  docs: {
    months: Array<{ month: string; future: boolean; report: ForecastMonthReport }>;
    asAt: string;
    undated: Array<{ year: string; orders: number; sen: number }>;
    beyond: { orders: number; orderSen: number; bills: number; billSen: number };
    flagged: string[];
  } | null;
  tf: {
    facilities: Array<{ code: string; lender: string; tenorDays: number; rateBp: number; owedNowSen: number; suppliers: string[] }>;
    interestLeftOut: Array<{ code: string; name: string }>;
  } | null;
  books: {
    asAt: string; bills: number; billSen: number;
    payrollMonth: string; payrollSen: number;
    instalments: number; instalmentSen: number;
  } | null;
  current: { month: string; asAt: string; balanceSen: number; upcoming: ForecastMonthReport; passed: { orders: number; sen: number } } | null;
};

const monthEnd = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** One month's legs as the report's rows, entries, tree and totals. `parties`: the control accounts to lay the money
    under by debtor / creditor; null lays it by account. */
export function forecastMonthReport(month: string, legs: readonly CashLeg[], laid: ResolvedLayout, companyId: number, columnName: string, parties: PartyControls | null): ForecastMonthReport {
  const receipts = new Map<string, RpRow>();
  const payments = new Map<string, RpRow>();
  const entries: RpEntry[] = [];
  for (const l of parties === null ? legs : legsByParty(legs, parties)) {
    const book = l.flow === 'in' ? receipts : payments;
    const splitTo: SplitTo | undefined = l.group ? (l.group.id === 'DEP' ? 'deposit' : 'settlement') : undefined;
    const row: RpRow = book.get(l.key) ?? { key: l.key, code: l.code, name: l.name, cells: {}, totalSen: 0, ...(l.group ? { group: { id: l.group.id, label: l.group.label } } : {}), ...(splitTo ? { splitTo } : {}) };
    row.cells[FORECAST_COLUMN] = (row.cells[FORECAST_COLUMN] ?? 0) + l.sen;
    row.totalSen += l.sen;
    book.set(l.key, row);
    entries.push({
      jeNo: '', entryDate: `${month}-01`, sourceType: SOURCE_TYPE[l.source], sourceDocNo: l.ref ?? l.fromYm, orderNo: l.source === 'order' ? l.ref : null, narration: l.note,
      party: l.party, side: l.flow === 'in' ? 'R' : 'P', rowKey: l.key, column: FORECAST_COLUMN, sen: l.sen,
    });
  }
  const rank = (r: RpRow): number => (r.group?.id === 'DEP' ? 0 : r.group?.id === 'BAL' ? 1 : 2);
  const byKey = (m: Map<string, RpRow>): RpRow[] => [...m.values()].filter((r) => r.totalSen !== 0)
    .sort((a, b) => String(a.code ?? '').localeCompare(String(b.code ?? '')) || rank(a) - rank(b) || (parties === null ? 0 : a.name.localeCompare(b.name)) || a.key.localeCompare(b.key));
  const receiptRows = byKey(receipts);
  const paymentRows = byKey(payments);
  const columns = [{ code: FORECAST_COLUMN, name: columnName }];
  const cf = layOutCashRows(blockOf(laid.layout.blocks, 'accounts'), { columns, receipts: receiptRows, payments: paymentRows }, companyId);
  const inSen = receiptRows.reduce((s, r) => s + r.totalSen, 0);
  const outSen = paymentRows.reduce((s, r) => s + r.totalSen, 0);
  return {
    from: `${month}-01`, to: monthEnd(month), byParty: parties !== null,
    columns,
    opening: { [FORECAST_COLUMN]: 0 },
    receipts: receiptRows, payments: paymentRows,
    layout: { stored: laid.stored, asOf: laid.asOf, tree: cf.nodes, inSen: cf.inSen, outSen: cf.outSen },
    totals: {
      receipts: { [FORECAST_COLUMN]: inSen }, payments: { [FORECAST_COLUMN]: outSen }, closing: { [FORECAST_COLUMN]: inSen - outSen },
      openingTotalSen: 0, receiptsTotalSen: inSen, paymentsTotalSen: outSen, closingTotalSen: inSen - outSen,
    },
    entries,
    card: { takingsSen: 0, transitSen: 0, codes: [] },
  };
}

type PaymentRow = { id: string; so_doc_no: string; amount_sen: number | null; paid_at: string | null; method: string | null; mirror_of_payment_id: string | null };

async function loadReceiptMix(sb: Sb, companyId: number, win: { from: string; to: string }): Promise<{ ok: true; mix: ReceiptMix } | Fail> {
  const paid = await paginateAll<PaymentRow>((f: number, t: number) => sb.from('mfg_sales_order_payments')
    .select('id, so_doc_no, amount_sen, paid_at, method, mirror_of_payment_id')
    .eq('company_id', companyId).gte('paid_at', win.from).lte('paid_at', win.to).order('id').range(f, t));
  if (paid.error) return { ok: false, reason: `order payments: ${failed(paid.error)}` };
  const kept = (paid.data ?? []).filter((p) => !NOT_RECEIPTS.has(String(p.method ?? '').toLowerCase()) && p.mirror_of_payment_id == null && Number(p.amount_sen ?? 0) > 0 && p.paid_at);
  if (kept.length === 0) return { ok: true, mix: receiptMixOf([]) };
  const docs = [...new Set(kept.map((p) => String(p.so_doc_no)))];
  const [orders, facts] = await Promise.all([
    chunkIn<{ doc_no: string; so_date: string | null }>(docs, (batch, f, t) =>
      sb.from('mfg_sales_orders').select('doc_no, so_date').eq('company_id', companyId).in('doc_no', batch).order('doc_no').range(f, t)),
    loadOrderPaymentFacts(sb, companyId, kept.map((p) => String(p.id))),
  ]);
  if (orders.error) return { ok: false, reason: `orders: ${failed(orders.error)}` };
  if (!facts.ok) return { ok: false, reason: facts.reason };
  const orderMonth = new Map(orders.data.map((o) => [String(o.doc_no), String(o.so_date ?? '').slice(0, 7)]));
  const kinds = paymentKinds(facts.facts);
  const rows = kept.flatMap((p) => {
    const om = orderMonth.get(String(p.so_doc_no));
    if (!om || !MONTH.test(om)) return [];
    return [{ kind: kinds.get(String(p.id)) ?? 'DEP' as const, months: monthsBetween(om, String(p.paid_at).slice(0, 7)), sen: Number(p.amount_sen) }];
  });
  return { ok: true, mix: receiptMixOf(rows) };
}

type Chart = {
  names: Map<string, string>; money: Set<string>; facilities: Array<{ code: string; name: string; lender: string }>;
  kinds: Map<string, { name: string; type: string; section: string | null }>;
};
async function loadChartLeaves(sb: Sb, companyId: number): Promise<({ ok: true } & Chart) | Fail> {
  const { data, error } = await sb.from('accounts').select('account_code, account_name, account_type, section, parent_code, is_active, acc_money').eq('company_id', companyId);
  if (error) return { ok: false, reason: `chart: ${failed(error)}` };
  const rows = (data ?? []) as Array<{ account_code: string; account_name: string | null; account_type: string | null; section: string | null; parent_code: string | null; is_active: boolean | null; acc_money: boolean | null }>;
  const parents = new Set(rows.map((r) => r.parent_code).filter((p): p is string => p != null && p !== ''));
  const leaves = rows.filter((r) => r.is_active !== false && !parents.has(r.account_code));
  return {
    ok: true,
    names: new Map(leaves.map((r) => [r.account_code, r.account_name ?? r.account_code])),
    money: new Set(rows.filter((r) => r.acc_money === true).map((r) => r.account_code)),
    facilities: leaves.filter((r) => isFacilityAccount({ name: r.account_name ?? '', type: r.account_type, money: r.acc_money === true }))
      .map((r) => ({ code: r.account_code, name: r.account_name ?? r.account_code, lender: lenderOf(r.account_name ?? r.account_code) })),
    kinds: new Map(rows.map((r) => [r.account_code, { name: r.account_name ?? r.account_code, type: String(r.account_type ?? '').toUpperCase(), section: r.section }])),
  };
}

async function loadForecastInputs(sb: Sb, companyId: number): Promise<{ ok: true; months: KeyedInputs } | Fail> {
  const { data, error } = await sb.from('acc_forecast_inputs').select('month, account_code, amount_sen').eq('company_id', companyId);
  if (error) return { ok: false, reason: `capex and financing: ${failed(error)}` };
  const months: KeyedInputs = {};
  for (const r of (data ?? []) as Array<{ month: string; account_code: string; amount_sen: number | string }>) {
    const sen = Number(r.amount_sen);
    if (Number.isSafeInteger(sen)) (months[String(r.month)] ??= {})[String(r.account_code)] = sen;
  }
  return { ok: true, months };
}

type BookRow = BookLine & { posted: boolean | null; reversed: boolean | null; reversed_by_je: string | null };
const BOOK_COLS = 'je_no, source_type, account_code, debit_sen, credit_sen, posted, reversed, reversed_by_je';

async function loadPayroll(sb: Sb, companyId: number, a: {
  salaryCodes: ReadonlySet<string>; currentYm: string; chart: Chart; controls: string[];
}): Promise<{ ok: true; legs: CashLeg[] } | Fail> {
  if (a.salaryCodes.size === 0) return { ok: true, legs: [] };
  const lastYm = addMonthsYm(a.currentYm, -1);
  const hit = await wholeRead(paginateAll<BookRow>((f: number, t: number) => sb.from('v_gl_entries').select(BOOK_COLS)
    .eq('company_id', companyId).in('account_code', [...a.salaryCodes]).gte('entry_date', `${lastYm}-01`).lte('entry_date', monthEnd(lastYm))
    .order('line_id').range(f, t)));
  if (hit.error) return { ok: false, reason: `payroll: ${failed(hit.error)}` };
  const jes = [...new Set((hit.data ?? []).filter((l) => countsInTheBooks(l)).map((l) => String(l.je_no)))];
  if (jes.length === 0) return { ok: true, legs: [] };
  const whole = await wholeRead(chunkIn<BookRow>(jes, (batch, f, t) => sb.from('v_gl_entries').select(BOOK_COLS)
    .eq('company_id', companyId).in('je_no', batch).order('line_id').range(f, t)));
  if (whole.error) return { ok: false, reason: `payroll journals: ${failed(whole.error)}` };
  const liabilities = new Set([...a.chart.kinds].filter(([, k]) => k.type === 'LIABILITY').map(([code]) => code));
  return {
    ok: true,
    legs: payrollLegs({
      lines: whole.data.filter((l) => countsInTheBooks(l)), salaryCodes: a.salaryCodes, money: a.chart.money, liabilities,
      controls: new Set(a.controls), lastYm, currentYm: a.currentYm, nameOf: (code) => a.chart.names.get(code) ?? code,
    }),
  };
}

async function loadInstalments(sb: Sb, companyId: number, chart: Chart, win: { from: string; to: string }): Promise<{ ok: true; perMonth: Map<string, number> } | Fail> {
  const facilities = new Set(chart.facilities.map((x) => x.code));
  const codes = [...chart.names.keys()].filter((code) => {
    const k = chart.kinds.get(code);
    return k !== undefined && isInstalmentAccount({ name: k.name, type: k.type, facility: facilities.has(code) || chart.money.has(code) });
  }).sort();
  if (codes.length === 0) return { ok: true, perMonth: new Map() };
  const own = await wholeRead(paginateAll<BookRow>((f: number, t: number) => sb.from('v_gl_entries').select(BOOK_COLS)
    .eq('company_id', companyId).in('account_code', codes).gte('entry_date', win.from).lte('entry_date', win.to).order('line_id').range(f, t)));
  if (own.error) return { ok: false, reason: `instalments: ${failed(own.error)}` };
  const lines = (own.data ?? []).filter((l) => countsInTheBooks(l));
  const jes = [...new Set(lines.map((l) => String(l.je_no)))];
  if (jes.length === 0) return { ok: true, perMonth: new Map() };
  const whole = await wholeRead(chunkIn<BookRow>(jes, (batch, f, t) => sb.from('v_gl_entries').select(BOOK_COLS)
    .eq('company_id', companyId).in('je_no', batch).order('line_id').range(f, t)));
  if (whole.error) return { ok: false, reason: `instalment journals: ${failed(whole.error)}` };
  const moneyJes = new Set(whole.data.filter((l) => countsInTheBooks(l) && chart.money.has(l.account_code)).map((l) => String(l.je_no)));
  return { ok: true, perMonth: monthlyInstalments(paidOutByAccount(lines, moneyJes)) };
}


type OrderRow = {
  doc_no: string; so_date: string | null; debtor_name: string | null; debtor_code: string | null; customer_id: string | null; balance_sen_live: number | string | null; status: string | null;
  amended_delivery_date: string | null; customer_delivery_date: string | null;
};
const ORDER_COLS = 'doc_no, so_date, debtor_name, debtor_code, customer_id, balance_sen_live, status, amended_delivery_date, customer_delivery_date';
/** The Sales Orders list's own relation: an order's balance there is its total less every payment row on it
    (scm/shared/so-outstanding), never the stale header column (owner 2026-12-18 「两个都修」). */
export const ORDERS_WITH_PAID = 'mfg_sales_orders_with_payment_totals';
const NOT_OPEN: ReadonlySet<string> = new Set([...SO_NOT_AN_ORDER, 'CLOSED']);

async function loadOpenOrders(sb: Sb, companyId: number, first: string): Promise<{ ok: true; live: OpenOrder[]; baseline: OpenOrder[] } | Fail> {
  const [open, paid] = await Promise.all([
    paginateAll<OrderRow>((f: number, t: number) => sb.from(ORDERS_WITH_PAID).select(ORDER_COLS)
      .eq('company_id', companyId).gt('balance_sen_live', 0).order('doc_no').range(f, t)),
    paginateAll<{ id: string; so_doc_no: string; amount_sen: number | string | null }>((f: number, t: number) => sb.from('mfg_sales_order_payments')
      .select('id, so_doc_no, amount_sen').eq('company_id', companyId).gte('paid_at', first).order('id').range(f, t)),
  ]);
  if (open.error) return { ok: false, reason: `open orders: ${failed(open.error)}` };
  if (paid.error) return { ok: false, reason: `order payments: ${failed(paid.error)}` };
  const since = new Map<string, number>();
  for (const p of paid.data ?? []) since.set(String(p.so_doc_no), (since.get(String(p.so_doc_no)) ?? 0) + Number(p.amount_sen ?? 0));
  const rows = new Map((open.data ?? []).map((o) => [String(o.doc_no), o]));
  const more = [...since.keys()].filter((d) => !rows.has(d));
  if (more.length > 0) {
    const got = await chunkIn<OrderRow>(more, (batch, f, t) => sb.from(ORDERS_WITH_PAID).select(ORDER_COLS)
      .eq('company_id', companyId).in('doc_no', batch).order('doc_no').range(f, t));
    if (got.error) return { ok: false, reason: `orders: ${failed(got.error)}` };
    for (const o of got.data) rows.set(String(o.doc_no), o);
  }
  const live: OpenOrder[] = [];
  const baseline: OpenOrder[] = [];
  for (const o of rows.values()) {
    if (NOT_OPEN.has(String(o.status ?? '').toUpperCase())) continue;
    const base = {
      docNo: String(o.doc_no), soDate: String(o.so_date ?? ''), customer: String(o.debtor_name ?? o.doc_no), customerCode: customerPartyCode(o.debtor_code, o.customer_id),
      deliveryDate: o.amended_delivery_date ?? o.customer_delivery_date ?? null,
    };
    const now = Number(o.balance_sen_live ?? 0);
    if (now > 0) live.push({ ...base, balanceSen: now });
    const then = now + (since.get(base.docNo) ?? 0);
    if (base.soDate !== '' && base.soDate < first && then > 0) baseline.push({ ...base, balanceSen: then });
  }
  return { ok: true, live, baseline };
}

async function loadOwedBills(sb: Sb, companyId: number, codes: string[], asOf: string): Promise<{ ok: true; bills: OwedBill[] } | Fail> {
  const loaded = await loadApAging(sb, companyId, codes, asOf);
  if (!loaded.ok) return { ok: false, reason: `supplier aging: ${loaded.reason}` };
  return { ok: true, bills: owedBills(ageEntries(loaded.entries, { asOf, basis: 'invoice', buckets: 'month' })) };
}

type GlRow = { source_doc_no: string | null; account_code: string; account_name: string | null; debit_sen: number | string | null; posted: boolean | null; reversed: boolean | null; reversed_by_je: string | null };

async function billFacts(
  sb: Sb, companyId: number, owed: readonly OwedBill[], controls: ReadonlySet<string>,
  nameOf: (code: string) => string, termOf: (supplierCode: string | null) => TermInfo,
): Promise<{ ok: true; due: (b: OwedBill) => DueBill } | Fail> {
  const piNos = [...new Set(owed.filter((b) => b.kind === 'PI').map((b) => b.docNo))];
  const apiNos = [...new Set(owed.filter((b) => b.kind === 'API').map((b) => b.docNo))];
  const [pis, apis, piLines] = await Promise.all([
    chunkIn<{ id: string; invoice_number: string }>(piNos, (batch, f, t) => sb.from('purchase_invoices').select('id, invoice_number')
      .eq('company_id', companyId).in('invoice_number', batch).order('id').range(f, t)),
    chunkIn<{ id: string; invoice_number: string }>(apiNos, (batch, f, t) => sb.from('ap_invoices').select('id, invoice_number')
      .eq('company_id', companyId).in('invoice_number', batch).order('id').range(f, t)),
    wholeRead(chunkIn<GlRow>(piNos, (batch, f, t) => sb.from('v_gl_entries').select('source_doc_no, account_code, account_name, debit_sen, posted, reversed, reversed_by_je')
      .eq('company_id', companyId).eq('source_type', 'PI').in('source_doc_no', batch).order('line_id').range(f, t))),
  ]);
  if (pis.error) return { ok: false, reason: `purchase invoices: ${failed(pis.error)}` };
  if (apis.error) return { ok: false, reason: `AP invoices: ${failed(apis.error)}` };
  if (piLines.error) return { ok: false, reason: `purchase invoice journals: ${failed(piLines.error)}` };
  const piId = new Map(pis.data.map((p) => [String(p.invoice_number), String(p.id)]));
  const apiId = new Map(apis.data.map((a) => [String(a.invoice_number), String(a.id)]));
  const [plans, apiLines] = await Promise.all([
    chunkIn<{ bill_kind: string; bill_id: string; planned_on: string | null }>([...piId.values(), ...apiId.values()], (batch, f, t) => sb.from('acc_bill_plans')
      .select('bill_kind, bill_id, planned_on').eq('company_id', companyId).in('bill_id', batch).order('bill_id').order('bill_kind').range(f, t)),
    chunkIn<{ invoice_id: string; debit_account_code: string; amount_sen: number | string | null }>([...apiId.values()], (batch, f, t) => sb.from('ap_invoice_lines')
      .select('invoice_id, debit_account_code, amount_sen').eq('company_id', companyId).in('invoice_id', batch).order('invoice_id').order('id').range(f, t)),
  ]);
  if (plans.error) return { ok: false, reason: `bill plans: ${failed(plans.error)}` };
  if (apiLines.error) return { ok: false, reason: `AP invoice lines: ${failed(apiLines.error)}` };
  const planOf = new Map(plans.data.map((p) => [`${p.bill_kind}:${p.bill_id}`, p.planned_on]));
  const parts = new Map<string, Array<{ code: string; name: string; sen: number }>>();
  const add = (bill: string, code: string, name: string, sen: number): void => {
    if (!(sen > 0)) return;
    const list = parts.get(bill) ?? [];
    list.push({ code, name, sen });
    parts.set(bill, list);
  };
  for (const l of piLines.data) {
    if (!countsInTheBooks(l) || controls.has(l.account_code)) continue;
    add(`PI:${String(l.source_doc_no)}`, l.account_code, l.account_name ?? nameOf(l.account_code), Number(l.debit_sen ?? 0));
  }
  const apiNoById = new Map([...apiId].map(([no, id]) => [id, no]));
  for (const l of apiLines.data) add(`API:${apiNoById.get(String(l.invoice_id)) ?? ''}`, l.debit_account_code, nameOf(l.debit_account_code), Number(l.amount_sen ?? 0));
  return {
    ok: true,
    due: (b) => {
      const id = b.kind === 'PI' ? piId.get(b.docNo) : b.kind === 'API' ? apiId.get(b.docNo) : undefined;
      return { ...b, plannedOn: id ? (planOf.get(`${b.kind}:${id}`) ?? null) : null, term: termOf(b.supplierCode), parts: parts.get(`${b.kind}:${b.docNo}`) ?? [] };
    },
  };
}

async function loadNowBills(sb: Sb, companyId: number, a: { today: string; controls: string[]; nameOf: (code: string) => string; termOf: (supplierCode: string | null) => TermInfo }): Promise<{ ok: true; bills: DueBill[] } | Fail> {
  const now = await loadOwedBills(sb, companyId, a.controls, a.today);
  if (!now.ok) return now;
  const facts = await billFacts(sb, companyId, now.bills, new Set(a.controls), a.nameOf, a.termOf);
  if (!facts.ok) return facts;
  return { ok: true, bills: now.bills.map(facts.due) };
}

type DocsFacts = { orders: { live: OpenOrder[]; baseline: OpenOrder[] }; then: DueBill[]; now: DueBill[] };

async function loadDocsFacts(sb: Sb, companyId: number, a: {
  owedAsOf: string; currentMonth: string; controls: string[]; nameOf: (code: string) => string; termOf: (supplierCode: string | null) => TermInfo;
  tfPays: ReadonlySet<string>;
}): Promise<({ ok: true } & DocsFacts) | Fail> {
  const first = `${a.currentMonth}-01`;
  const [orders, then, now] = await Promise.all([
    loadOpenOrders(sb, companyId, first),
    loadOwedBills(sb, companyId, a.controls, monthEnd(addMonthsYm(a.currentMonth, -1))),
    loadOwedBills(sb, companyId, a.controls, a.owedAsOf),
  ]);
  if (!orders.ok) return orders;
  if (!then.ok) return then;
  if (!now.ok) return now;
  const facts = await billFacts(sb, companyId, [...then.bills, ...now.bills], new Set(a.controls), a.nameOf, a.termOf);
  if (!facts.ok) return facts;
  const due = (b: OwedBill): DueBill => (b.supplierCode !== null && a.tfPays.has(b.supplierCode) ? onSupplierTerm(facts.due(b)) : facts.due(b));
  return { ok: true, orders, then: then.bills.map(due), now: now.bills.map(due) };
}

function docsColumn(companyId: number, facts: DocsFacts, a: {
  currentMonth: string; ar: string; ap: string; nameOf: (code: string) => string; laid: ResolvedLayout; costs: CashLeg[]; inputs: CashLeg[];
  parties: PartyControls | null;
}): NonNullable<CashFlowForecastPayload['docs']> {
  const built = buildDocsLegs({
    currentYm: a.currentMonth, lastYm: addMonthsYm(a.currentMonth, FORECAST_MONTHS_AHEAD),
    arCode: a.ar, ap: { code: a.ap, name: a.nameOf(a.ap) },
    baseline: { orders: facts.orders.baseline, bills: facts.then },
    live: { orders: facts.orders.live, bills: facts.now },
    costs: a.costs, inputs: a.inputs,
  });
  return {
    months: built.months.map((month) => ({
      month, future: month > a.currentMonth,
      report: forecastMonthReport(month, built.legs.filter((l) => l.ym === month), a.laid, companyId, DOCS_COLUMN_NAME, a.parties),
    })),
    asAt: `${a.currentMonth}-01`, undated: built.undated, beyond: built.beyond, flagged: built.flagged,
  };
}


/** One facility as the Trade finance table shows it and the forecasts use it. */
export type TfFacilityPayload = {
  code: string; name: string; lender: string;
  tenorSet: number | null; rateSet: number | null;
  tenorDays: number; rateBp: number;
  defaultRateBp: number;
  interest: { code: string; name: string } | null;
  owedNowSen: number;
  open: OpenDraw[];
  suppliers: string[];
  off: Off;
  dues: Dues;
  schedule: TfMonth[];
};

type GlMoveRow = { je_no: string; entry_date: string; account_code: string; debit_sen: number | string | null; credit_sen: number | string | null; posted: boolean | null; reversed: boolean | null; reversed_by_je: string | null };
const GL_MOVE_COLS = 'je_no, entry_date, account_code, debit_sen, credit_sen, posted, reversed, reversed_by_je';
const ids = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))] : []);
const offOf = (raw: unknown): Off => {
  const out: Off = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [ym, list] of Object.entries(raw as Record<string, unknown>)) {
      const clean = ids(list);
      if (MONTH.test(ym) && clean.length > 0) out[ym] = clean;
    }
  }
  return out;
};

async function loadFacilityBooks(sb: Sb, companyId: number, codes: string[], money: ReadonlySet<string>, today: string): Promise<{
  ok: true; lines: Map<string, FacilityLine[]>; repayments: Map<string, Array<{ date: string; principalSen: number; interestSen: number }>>; interestCode: Map<string, string>;
} | Fail> {
  const got = await wholeRead(paginateAll<GlMoveRow>((f: number, t: number) => sb.from('v_gl_entries').select(GL_MOVE_COLS)
    .eq('company_id', companyId).in('account_code', codes).lte('entry_date', today).order('line_id').range(f, t)));
  if (got.error) return { ok: false, reason: `trade finance: ${failed(got.error)}` };
  const own = (got.data ?? []).filter((l) => countsInTheBooks(l));
  const lines = new Map<string, FacilityLine[]>();
  const repaidIn = new Map<string, string>();
  for (const l of own) {
    const list = lines.get(l.account_code) ?? [];
    list.push({ date: String(l.entry_date).slice(0, 10), debitSen: Number(l.debit_sen ?? 0), creditSen: Number(l.credit_sen ?? 0) });
    lines.set(l.account_code, list);
    if (Number(l.debit_sen ?? 0) > 0) repaidIn.set(l.je_no, l.account_code);
  }
  const repayments = new Map<string, Array<{ date: string; principalSen: number; interestSen: number }>>();
  const interestCode = new Map<string, string>();
  if (repaidIn.size === 0) return { ok: true, lines, repayments, interestCode };
  const jes = await wholeRead(chunkIn<GlMoveRow>([...repaidIn.keys()], (batch, f, t) => sb.from('v_gl_entries').select(GL_MOVE_COLS)
    .eq('company_id', companyId).in('je_no', batch).order('line_id').range(f, t)));
  if (jes.error) return { ok: false, reason: `trade finance repayments: ${failed(jes.error)}` };
  const byJe = new Map<string, GlMoveRow[]>();
  for (const l of jes.data.filter((x) => countsInTheBooks(x))) byJe.set(l.je_no, [...(byJe.get(l.je_no) ?? []), l]);
  const counts = new Map<string, Map<string, number>>();
  for (const [je, code] of repaidIn) {
    const ls = byJe.get(je) ?? [];
    let principalSen = 0;
    let interestSen = 0;
    for (const l of ls) {
      const dr = Number(l.debit_sen ?? 0);
      if (dr <= 0) continue;
      if (l.account_code === code) { principalSen += dr; continue; }
      if (money.has(l.account_code) || codes.includes(l.account_code)) continue;
      interestSen += dr;
      const c = counts.get(code) ?? new Map<string, number>();
      c.set(l.account_code, (c.get(l.account_code) ?? 0) + 1);
      counts.set(code, c);
    }
    const list = repayments.get(code) ?? [];
    list.push({ date: String(ls[0]?.entry_date ?? '').slice(0, 10), principalSen, interestSen });
    repayments.set(code, list);
  }
  for (const [code, c] of counts) {
    const top = [...c].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).at(0);
    if (top) interestCode.set(code, top[0]);
  }
  return { ok: true, lines, repayments, interestCode };
}

type TfPlanRow = { account_code: string; tenor_days: number | null; rate_bp: number | null; suppliers: unknown; off: unknown };
type TfPlans = ReadonlyMap<string, TfPlanRow>;

async function loadTfPlans(sb: Sb, companyId: number, chart: Chart): Promise<{ ok: true; plans: TfPlans } | Fail> {
  if (chart.facilities.length === 0) return { ok: true, plans: new Map() };
  const { data, error } = await sb.from('acc_tf_plans').select('account_code, tenor_days, rate_bp, suppliers, off').eq('company_id', companyId);
  if (error) return { ok: false, reason: `trade finance plans: ${failed(error)}` };
  return { ok: true, plans: new Map(((data ?? []) as TfPlanRow[]).map((p) => [p.account_code, p])) };
}

async function buildTf(sb: Sb, companyId: number, a: {
  booksTo: string; currentMonth: string; chart: Chart; master: SupplierMasterRow[]; nowBills: DueBill[]; plans: TfPlans;
  openAsOf: string;
  grid: ForecastGrid; suppliers: SupplierGrid; accounts: ForecastAccount[]; purchases: SupplierPurchases; soFar: SupplierPurchases; rebates: Rebates;
}): Promise<{ ok: true; facilities: TfFacilityPayload[]; legs: CashLeg[]; interestCodes: Set<string> } | Fail> {
  if (a.chart.facilities.length === 0) return { ok: true, facilities: [], legs: [], interestCodes: new Set() };
  const codes = a.chart.facilities.map((f) => f.code);
  const [books, typed] = await Promise.all([
    loadFacilityBooks(sb, companyId, codes, a.chart.money, a.booksTo),
    readTfDues(sb, companyId, a.booksTo),
  ]);
  if (!books.ok) return books;
  if (!typed.ok) return { ok: false, reason: `trade finance due dates: ${typed.reason}` };
  const byId = new Map(a.master.map((s) => [String(s.id), s]));
  const byCode = new Map(a.master.map((s) => [String(s.code), s]));
  const termMonths = (id: string): number => parseTermMonths(byId.get(id)?.payment_terms ?? null).months;
  const shown = shownMonths(a.currentMonth);
  const lastYm = shown[shown.length - 1] ?? a.currentMonth;
  const billDues = a.nowBills.flatMap((b) => {
    const s = b.supplierCode == null ? undefined : byCode.get(b.supplierCode);
    return s ? [{ supplierId: String(s.id), ym: billMonth(onSupplierTerm(b)).ym, sen: b.sen }] : [];
  });
  const billedAlready = (S: string, code: string, id: string): number => (S === a.currentMonth ? ownOf(boughtFrom(a.soFar, code), id) ?? 0 : 0);
  const forecastDues = Object.keys(a.grid).filter((S) => S >= a.currentMonth).flatMap((S) => {
    const { lines } = monthFigures(a.grid[S] ?? {}, a.suppliers[S] ?? {}, a.accounts, a.purchases);
    const due = (supplierId: string, sen: number) => ({ supplierId, ym: addMonthsYm(S, termMonths(supplierId)), sen });
    return [
      ...lines.flatMap((l) => l.bySupplier.filter((x) => x.supplierId !== OTHER_SUPPLIER)
        .map((x) => due(x.supplierId, Math.max(0, x.amountSen - billedAlready(S, l.code, x.supplierId))))),
      ...rebatesOff(lines, a.rebates[S] ?? []).map((r) => due(r.supplierId, -r.sen)),
    ];
  });
  const everyone = new Set([...billDues, ...forecastDues].map((d) => d.supplierId));
  const allDues = supplierDues({ currentYm: a.currentMonth, lastYm, chosen: everyone, bills: billDues, forecast: forecastDues });
  const linesOf = (code: string): FacilityLine[] => (books.lines.get(code) ?? []).filter((l) => l.date <= a.openAsOf);
  const owed = openTfDues(typed.dues, codes.flatMap(linesOf).map((l) => ({ date: l.date, amountSen: l.debitSen, ref: '' })), a.booksTo);
  const facilities: TfFacilityPayload[] = [];
  const legs: CashLeg[] = [];
  const interestCodes = new Set<string>();
  for (const f of a.chart.facilities) {
    const plan = a.plans.get(f.code);
    const tenorSet = plan?.tenor_days ?? null;
    const rateSet = plan?.rate_bp ?? null;
    const defaultRate = defaultRateBp(books.repayments.get(f.code) ?? []);
    const tenorDays = tenorSet ?? DEFAULT_TENOR_DAYS;
    const rateBp = rateSet ?? defaultRate;
    const ic = books.interestCode.get(f.code);
    const interest = ic ? { code: ic, name: a.chart.names.get(ic) ?? ic } : null;
    if (interest) interestCodes.add(interest.code);
    const open = openDraws(linesOf(f.code), owed, tenorDays);
    const chosen = ids(plan?.suppliers).filter((id) => byId.has(id));
    const off = offOf(plan?.off);
    const dues: Dues = Object.fromEntries(chosen.flatMap((id) => { const found = (allDues as Partial<Dues>)[id]; return found ? [[id, found]] : []; }));
    const built = tfPlan({ currentYm: a.currentMonth, facility: f, interest, tenorDays, rateBp, open, dues, off, supplierName: (id) => String(byId.get(id)?.name ?? id) }, shown);
    legs.push(...built.legs);
    facilities.push({
      ...f, tenorSet, rateSet, tenorDays, rateBp, defaultRateBp: defaultRate, interest,
      owedNowSen: open.reduce((s, d) => s + d.sen, 0), open, suppliers: chosen, off, dues: allDues, schedule: built.schedule,
    });
  }
  return { ok: true, facilities, legs, interestCodes };
}

type Resolved = Extract<Awaited<ReturnType<typeof resolveLayout>>, { ok: true }>;
type Basis = {
  win: { from: string; to: string }; accounts: ForecastAccount[]; grid: ForecastGrid; suppliers: SupplierGrid; purchases: SupplierPurchases; soFar: SupplierPurchases; rebates: Rebates;
  rpLayout: Resolved; pnlLayout: Resolved; roles: Awaited<ReturnType<typeof resolveRoles>>; master: SupplierMasterRow[];
  receiptMix: ReceiptMix; chart: Chart; byId: Map<string, SupplierMasterRow>; byCode: Map<string, SupplierMasterRow>;
  flaggedIds: Set<string>; salaryCodes: Set<string>; costAccrual: ReadonlyMap<string, string>; built: ReturnType<typeof buildPnlCashLegs>; nameOf: (code: string) => string;
  inputLegs: CashLeg[]; currentMonth: string; controls: string[]; supplierTermOf: (code: string | null) => TermInfo; purchaseCodes: Set<string>;
  instalmentLegs: CashLeg[]; instalmentsPerMonth: Map<string, number>; collection: CollectionRead;
  tfPlans: TfPlans; tfPays: ReadonlySet<string>;
  workedOutUnread: string | null; typedOnly: boolean;
};

/** What a caller holds already: the counted forecast as it stood on `today`, parts and all, and the
    statements' reads (null = make them here). The Dashboard's two halves ask for the same (owner 2026-12-21). */
export type SharedReads = { counted: ReturnType<typeof loadCountedForecast>; report: ReportSources | null };

async function forecastBasis(env: Env | null, sb: Sb, companyId: number, src: ReportSources, today: string, counted: SharedReads['counted'] | null, layoutIds: number[]): Promise<({ ok: true } & Basis) | Fail> {
  const win = measuredWindow(today);
  const [grid, rpLayout, pnlLayout, roles, master, receipts, chart, inputs] = await Promise.all([
    counted ?? loadCountedForecast(env, sb, companyId, todayMyt(), { at: today, need: 'parts' }),
    src.layout('rp'),
    src.layout('pnl'),
    src.roles(),
    loadSupplierMaster(sb, companyId),
    loadReceiptMix(sb, companyId, win),
    loadChartLeaves(sb, companyId),
    loadForecastInputs(sb, companyId),
  ]);
  if (!grid.ok) return { ok: false, reason: grid.reason };
  const accs = { accounts: grid.accounts };
  if (!rpLayout.ok) return { ok: false, reason: rpLayout.reason };
  if (!pnlLayout.ok) return { ok: false, reason: pnlLayout.reason };
  if (!master.ok) return { ok: false, reason: master.reason };
  if (!receipts.ok) return { ok: false, reason: receipts.reason };
  if (!chart.ok) return { ok: false, reason: chart.reason };
  if (!inputs.ok) return { ok: false, reason: inputs.reason };
  const [instalments, collection, tf] = await Promise.all([
    loadInstalments(sb, companyId, chart, win),
    loadCollectionPlan(env, sb, companyId, { today, layoutIds, counted: grid, nameOf: (code) => chart.names.get(code) ?? code }),
    loadTfPlans(sb, companyId, chart),
  ]);
  if (!instalments.ok) return instalments;
  if (!collection.ok) return collection;
  if (!tf.ok) return tf;

  const byId = new Map(master.rows.map((s) => [String(s.id), s]));
  const byCode = new Map(master.rows.map((s) => [String(s.code), s]));
  const termOf = (s: SupplierMasterRow | undefined): TermInfo => parseTermMonths(s?.payment_terms ?? null);
  const salaryCodes = new Set(codesUnder(Object.values(pnlLayout.layout.blocks).flat(), STAFF_COST_CATEGORY_ID));
  const costAccrual = depositCostAccruals(roles);
  const built = buildPnlCashLegs({
    grid: grid.grid, suppliers: grid.suppliers, purchases: grid.purchases, timedSales: grid.timedSales, rebates: grid.rebates, accounts: accs.accounts, arCode: roles.AR,
    receiptMix: receipts.mix,
    supplierTerm: (id) => termOf(byId.get(id)),
    supplierName: (id) => String(byId.get(id)?.name ?? `Unknown supplier (${id})`),
    supplierCode: (id) => byId.get(id)?.code ?? null,
    salaryCodes,
    neverPaidCodes: new Set(costAccrual.keys()),
    collection: collection.plan,
  });
  const nameOf = (code: string): string => chart.names.get(code) ?? code;
  const inputLegs = keyedInputLegs(inputs.months, nameOf);
  const currentMonth = today.slice(0, 7);
  const controls = [roles.AP, roles.AP_OTHER].filter((c) => c !== '');
  const supplierTermOf = (code: string | null): TermInfo => termOf(code == null ? undefined : byCode.get(code));
  const tfSuppliers = new Set(chart.facilities.flatMap((f) => ids(tf.plans.get(f.code)?.suppliers)));
  return {
    ok: true, win, accounts: accs.accounts, grid: grid.grid, suppliers: grid.suppliers, purchases: grid.purchases, soFar: grid.soFar, rebates: grid.rebates,
    rpLayout, pnlLayout, roles, master: master.rows,
    receiptMix: receipts.mix, chart, byId, byCode, flaggedIds: new Set(built.flagged), salaryCodes, costAccrual, built, nameOf, inputLegs, currentMonth, controls, supplierTermOf,
    purchaseCodes: new Set(accs.accounts.filter(isPurchaseAccount).map((a) => a.code)),
    instalmentsPerMonth: instalments.perMonth, collection,
    tfPlans: tf.plans, tfPays: new Set(master.rows.filter((s) => tfSuppliers.has(String(s.id))).map((s) => String(s.code))),
    typedOnly: grid.stored.autoFill[currentMonth] === false,
    workedOutUnread: env && !grid.auto.ok ? `the Forecast P&L's worked-out figures were not read (${grid.auto.reason})` : null,
    instalmentLegs: instalmentLegs({ months: shownMonths(currentMonth), perMonth: instalments.perMonth, keyed: inputs.months, nameOf, measured: win }),
  };
}

type ActualMonth = MonthSoFar & { closingSen: number };

async function loadActualMonth(sb: Sb, companyId: number, layoutIds: number[], from: string, to: string): Promise<({ ok: true } & ActualMonth) | Fail> {
  const r = await buildReceiptsPayments(companyId, { from, to, byParty: false, wanted: [] }, {
    ...rpDbSources(sb, companyId, layoutIds),
    cardPayouts: () => Promise.resolve({ ok: true, facts: { matches: [], rows: [], batches: [], receipts: [] } }),
    autoCountReceipts: () => Promise.resolve({ ok: true, payments: [] }),
  });
  if (!r.ok) return { ok: false, reason: `the Cash Flow from ${from} to ${to}: ${r.reason}` };
  return { ok: true, receipts: r.report.receipts, payments: r.report.payments, closingSen: r.report.totals.closingTotalSen };
}

export async function buildCashFlowForecast(env: Env | null, sb: Sb, companyId: number, layoutIds: number[], from: string, to: string, today: string, byParty: boolean): Promise<{ ok: true; payload: CashFlowForecastPayload } | Fail> {
  const thisMonth = today.slice(0, 7);
  const booksTo = monthEnd(thisMonth);
  const counted = loadCountedForecast(env, sb, companyId, today, { at: booksTo, need: 'parts' });
  const [b, actual] = await Promise.all([
    forecastBasis(env, sb, companyId, dbSources(sb, companyId, layoutIds, null), today, counted, layoutIds),
    to >= thisMonth ? loadActualMonth(sb, companyId, layoutIds, `${thisMonth}-01`, booksTo) : null,
  ]);
  if (!b.ok) return b;
  if (b.workedOutUnread) return { ok: false, reason: b.workedOutUnread };
  if (actual && !actual.ok) return actual;
  const { win, roles, master, chart, byId, flaggedIds, built, nameOf, inputLegs, currentMonth, controls, supplierTermOf, rpLayout, purchaseCodes } = b;
  const accs = { accounts: b.accounts };
  const grid = { grid: b.grid, suppliers: b.suppliers, purchases: b.purchases, soFar: b.soFar, rebates: b.rebates };
  const receipts = { mix: b.receiptMix };
  const control = (code: string): { code: string; name: string } => ({ code, name: nameOf(code) });
  const parties: PartyControls | null = byParty ? { ar: control(roles.AR), ap: control(roles.AP), apOther: control(roles.AP_OTHER) } : null;

  let facts: DocsFacts | null = null;
  let general: GeneralCosts | null = null;
  let tf: { facilities: TfFacilityPayload[]; legs: CashLeg[]; interestCodes: Set<string> } = { facilities: [], legs: [], interestCodes: new Set() };
  let books: { legs: CashLeg[]; payroll: CashLeg[]; summary: NonNullable<CashFlowForecastPayload['books']> } | null = null;
  if (to >= currentMonth) {
    const [got, payroll, opex] = await Promise.all([
      loadDocsFacts(sb, companyId, { owedAsOf: booksTo, currentMonth, controls, nameOf, termOf: supplierTermOf, tfPays: b.tfPays }),
      loadPayroll(sb, companyId, { salaryCodes: b.salaryCodes, currentYm: currentMonth, chart, controls }),
      b.typedOnly ? loadPerformanceSettings(sb, companyId) : null,
    ]);
    if (!got.ok) return got;
    if (!payroll.ok) return payroll;
    if (opex && !opex.ok) return { ok: false, reason: `the operating expense setting: ${opex.reason}` };
    facts = got;
    const t = await buildTf(sb, companyId, { booksTo, openAsOf: booksTo, currentMonth, chart, master, nowBills: got.now, plans: b.tfPlans, ...grid, accounts: accs.accounts });
    if (!t.ok) return t;
    tf = t;
    if (opex) {
      const isOtherCost = (x: ForecastAccount): boolean => blockOfSection(x.section) === 'expenses' && !b.salaryCodes.has(x.code) && !t.interestCodes.has(x.code);
      general = { code: opex.settings.account, covers: new Set(b.accounts.filter(isOtherCost).map((x) => x.code)) };
    }
    const opening = openingBillLegs({ currentYm: currentMonth, lastYm: addMonthsYm(currentMonth, FORECAST_MONTHS_AHEAD), ap: control(roles.AP), then: got.then, now: got.now });
    for (const code of opening.flaggedSuppliers) {
      const s = b.byCode.get(code);
      if (s) flaggedIds.add(String(s.id));
    }
    const sum = (ls: readonly CashLeg[]): number => ls.reduce((n, l) => n + l.sen, 0);
    books = {
      legs: [...opening.legs, ...payroll.legs], payroll: payroll.legs,
      summary: {
        asAt: `${currentMonth}-01`, bills: new Set(opening.legs.map((l) => l.ref)).size, billSen: sum(opening.legs),
        payrollMonth: addMonthsYm(currentMonth, -1), payrollSen: sum(payroll.legs),
        instalments: b.instalmentsPerMonth.size, instalmentSen: [...b.instalmentsPerMonth.values()].reduce((n, v) => n + v, 0),
      },
    };
  }
  const pnlLegs = built.legs.filter((l) => !tf.interestCodes.has(l.code) && !supersededByBooks(l, currentMonth));
  const interestLeftOut = [...new Set(built.legs.filter((l) => tf.interestCodes.has(l.code)).map((l) => l.code))].map((code) => ({ code, name: nameOf(code) }));
  const isCost = (l: CashLeg): boolean => l.group == null && !purchaseCodes.has(l.code);
  const fromBooks = books?.legs ?? [];
  const stillPlanned = facts === null ? pnlLegs : purchasesStillPlanned(pnlLegs, {
    currentYm: currentMonth, purchaseCodes, now: facts.now,
    billed: (code, supplierCode) => ownOf(boughtFrom(b.soFar, code), String(b.byCode.get(supplierCode)?.id ?? '')) ?? 0,
  });
  const planned = [...pnlLegs.filter((l) => l.ym <= currentMonth), ...stillPlanned.filter((l) => l.ym > currentMonth)];
  const legs = [...planned.filter((l) => !isCost(l)), ...lessBillsCounted(pnlLegs.filter(isCost), fromBooks), ...fromBooks, ...inputLegs, ...tf.legs];
  const shown = forecastMonths(from, to, currentMonth, legs);
  const inShown = new Set(shown.map((m) => m.month));
  const placed = [...legs, ...b.instalmentLegs.filter((l) => inShown.has(l.ym))];
  const months = shown.map(({ month, future }) => ({
    month, future, report: forecastMonthReport(month, placed.filter((l) => l.ym === month), rpLayout, companyId, PNL_COLUMN_NAME, parties),
  }));
  const docs = facts == null ? null : docsColumn(companyId, facts, {
    currentMonth, ar: roles.AR, ap: roles.AP, nameOf, laid: rpLayout,
    costs: [...pnlLegs.filter(isCost), ...(books?.payroll ?? []), ...b.instalmentLegs],
    inputs: [...inputLegs, ...tf.legs], parties,
  });
  const upcoming = facts === null || actual === null ? null : upcomingLegs({
    currentYm: currentMonth, today, arCode: roles.AR, otherDebtorCode: roles.AR_OTHER, ap: control(roles.AP), purchaseCodes,
    then: facts.then, now: facts.now, orders: facts.orders.live, soFar: actual,
    pnl: stillPlanned, payroll: books?.payroll ?? [], typed: [...inputLegs, ...b.instalmentLegs], tf: tf.legs, general,
  });
  const mixTotal = receipts.mix.reduce((s, m) => s + m.weight, 0);
  return {
    ok: true,
    payload: {
      from, to, currentMonth, months,
      measured: win,
      receiptMix: receipts.mix.map((m) => ({ kind: m.kind, months: m.months, pct: mixTotal > 0 ? Math.round((m.weight / mixTotal) * 1000) / 10 : 0 })),
      collection: { from: currentMonth, measured: b.collection.measured, months: built.collected, fairs: b.collection.fairs, reason: b.collection.reason },
      flagged: [...flaggedIds].map((id) => byId.get(id)).filter((s): s is SupplierMasterRow => s !== undefined)
        .map((s) => ({ id: String(s.id), code: String(s.code), name: String(s.name ?? s.code) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
      nonCash: built.nonCash,
      rebated: [...new Set(Object.values(b.rebates).flat().flatMap((r) => (r.on !== null && r.sponsorSen + r.salesSen !== 0 ? [r.label] : [])))].sort(),
      docs,
      tf: tf.facilities.length === 0 ? null : {
        facilities: tf.facilities.map((f) => ({
          code: f.code, lender: f.lender, tenorDays: f.tenorDays, rateBp: f.rateBp, owedNowSen: f.owedNowSen,
          suppliers: f.suppliers.map((id) => String(byId.get(id)?.name ?? id)),
        })),
        interestLeftOut,
      },
      books: books?.summary ?? null,
      current: upcoming === null || actual === null ? null : {
        month: currentMonth, asAt: today, balanceSen: actual.closingSen, passed: upcoming.passed,
        upcoming: forecastMonthReport(currentMonth, upcoming.legs, rpLayout, companyId, UPCOMING_COLUMN_NAME, parties),
      },
    },
  };
}


const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 64;
const cache = new Map<string, { at: number; payload: CashFlowForecastPayload }>();
const bsCache = new Map<string, { at: number; payload: BsForecastPayload }>();
/** For the tests. */
export const clearCashFlowForecastCache = (): void => { cache.clear(); bsCache.clear(); };
const forgetCompany = (companyId: number): void => {
  for (const m of [cache, bsCache] as Array<Map<string, unknown>>) for (const key of [...m.keys()]) if (key.startsWith(`${companyId}|`)) m.delete(key);
};

export const cashFlowForecastHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!MONTH.test(from) || !MONTH.test(to) || from > to || monthsBetween(from, to) > 35) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM, from on or before to, at most 36 months.' }, 400);
  }
  const byParty = String(c.req.query('party') ?? '') === '1';
  const ids = allowedIds(c);
  const today = todayMyt();
  const key = [co.companyId, ids.join('.'), from, to, today, byParty ? 'party' : 'account'].join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return c.json({ ...hit.payload, cached: true });
  const r = await buildCashFlowForecast(c.env, c.get('supabase'), co.companyId, ids, from, to, today, byParty);
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), payload: r.payload });
  return c.json(r.payload);
};



export type ForecastInputsPayload = {
  currentMonth: string;
  shown: string[];
  months: KeyedInputs;
  accounts: KeyableAccount[];
  notOffered: Array<{ code: string; name: string }>;
  defaults: Record<string, number>;
  measured: { from: string; to: string };
};

const shownMonths = (current: string): string[] => {
  const out: string[] = [];
  let [y, m] = current.split('-').map(Number) as [number, number];
  for (let i = 0; i < KEYED_MONTHS; i += 1) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
};

async function loadOffered(sb: Sb, companyId: number, layoutIds: number[]): Promise<{
  ok: true; accounts: KeyableAccount[]; names: Map<string, string>; instalments: Map<string, number>; measured: { from: string; to: string };
} | Fail> {
  const [laid, chart] = await Promise.all([resolveLayout(sb, layoutIds, 'rp'), loadChartLeaves(sb, companyId)]);
  if (!laid.ok) return { ok: false, reason: laid.reason };
  if (!chart.ok) return { ok: false, reason: chart.reason };
  const measured = measuredWindow(todayMyt());
  const instalments = await loadInstalments(sb, companyId, chart, measured);
  if (!instalments.ok) return instalments;
  const funding = keyableAccounts(blockOf(laid.layout.blocks, 'accounts'), chart.names);
  return { ok: true, accounts: withInstalmentAccounts(funding, instalments.perMonth.keys(), chart.names), names: chart.names, instalments: instalments.perMonth, measured };
}

export const forecastInputsGetHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const [offered, stored] = await Promise.all([loadOffered(sb, co.companyId, allowedIds(c)), loadForecastInputs(sb, co.companyId)]);
  if (!offered.ok) return c.json({ error: 'load_failed', reason: offered.reason }, 500);
  if (!stored.ok) return c.json({ error: 'load_failed', reason: stored.reason }, 500);
  const currentMonth = todayMyt().slice(0, 7);
  const payload: ForecastInputsPayload = {
    currentMonth, shown: shownMonths(currentMonth), months: stored.months, accounts: offered.accounts,
    notOffered: keyedNotOffered(stored.months, new Set(offered.accounts.map((a) => a.code))).map((code) => ({ code, name: offered.names.get(code) ?? code })),
    defaults: Object.fromEntries([...offered.instalments].map(([code, sen]) => [code, -sen])), measured: offered.measured,
  };
  return c.json(payload);
};

export const forecastInputsPutHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, WRITE_PERM)) return c.json(NO_WRITE, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const body = (raw !== null && typeof raw === 'object' ? raw : {}) as { months?: unknown };
  const sb = c.get('supabase');
  const [offered, stored] = await Promise.all([loadOffered(sb, co.companyId, allowedIds(c)), loadForecastInputs(sb, co.companyId)]);
  if (!offered.ok) return c.json({ error: 'load_failed', reason: offered.reason }, 500);
  if (!stored.ok) return c.json({ error: 'load_failed', reason: stored.reason }, 500);
  const checked = validateKeyedInputs(body.months, new Set(offered.accounts.map((a) => a.code)), new Set(offered.instalments.keys()));
  if (!checked.ok) return c.json({ error: 'bad_cell', cell: checked.cell, message: `${checked.cell}: ${checked.reason}` }, 400);
  const at = new Date().toISOString();
  const rows = Object.entries(checked.months).flatMap(([month, cells]) => Object.entries(cells).map(([code, sen]) => ({
    company_id: co.companyId, month, account_code: code, amount_sen: sen, updated_at: at, updated_by: who(c),
  })));
  if (rows.length > 0) {
    const { error } = await sb.from('acc_forecast_inputs').upsert(rows, { onConflict: 'company_id,month,account_code' });
    if (error) return c.json({ error: 'save_failed', reason: failed(error) }, 500);
  }
  const kept: Partial<Record<string, Partial<Record<string, number>>>> = checked.months;
  for (const [month, cells] of Object.entries(stored.months)) {
    const gone = Object.keys(cells).filter((code) => kept[month]?.[code] === undefined);
    if (gone.length === 0) continue;
    const { error } = await sb.from('acc_forecast_inputs').delete().eq('company_id', co.companyId).eq('month', month).in('account_code', gone);
    if (error) return c.json({ error: 'save_failed', reason: failed(error) }, 500);
  }
  forgetCompany(co.companyId);
  return c.json({ ok: true, months: checked.months });
};

export type CollectionRatesPayload = {
  currentMonth: string; shown: string[]; months: TypedRates; measured: MeasuredCollection | null; reason: string | null;
};

/** GET: the rates measured over the 3 complete months before today and what is typed for the 12 months the PUT takes
    (owner 2026-12-22: a month's typed rate wins). A month gone by is left out, so what is read can be sent back as it is. */
export const collectionRatesGetHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const today = todayMyt();
  const [counted, typed] = await Promise.all([loadCountedForecast(c.env, sb, co.companyId, today, { at: today, need: 'totals' }), loadTypedRates(sb, co.companyId)]);
  if (!counted.ok) return c.json({ error: 'load_failed', reason: counted.reason }, 500);
  if (!typed.ok) return c.json({ error: 'load_failed', reason: typed.reason }, 500);
  const got = await loadMeasured(sb, co.companyId, { today, layoutIds: allowedIds(c), counted });
  if (!got.ok) return c.json({ error: 'load_failed', reason: got.reason }, 500);
  const currentMonth = today.slice(0, 7);
  const shown = shownMonths(currentMonth);
  const months = Object.fromEntries(Object.entries(typed.months).filter(([m]) => shown.includes(m)));
  const payload: CollectionRatesPayload = { currentMonth, shown, months, measured: got.measured, reason: got.reason };
  return c.json(payload);
};

/** PUT { months }: the next 12 months' typed rates, replaced; a month left out goes back to the measured rates. */
export const collectionRatesPutHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, WRITE_PERM)) return c.json(NO_WRITE, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const body = (raw !== null && typeof raw === 'object' ? raw : {}) as { months?: unknown };
  const shown = shownMonths(todayMyt().slice(0, 7));
  const checked = validateTypedRates(body.months, new Set(shown));
  if (!checked.ok) return c.json({ error: 'bad_cell', cell: checked.cell, message: `${checked.cell}: ${checked.reason}` }, 400);
  const sb = c.get('supabase');
  const at = new Date().toISOString();
  const rows = Object.entries(checked.months).map(([month, r]) => ({
    company_id: co.companyId, month, deposit_bp: r.depositBp, settlement_bp: r.settlementBp, updated_at: at, updated_by: who(c),
  }));
  if (rows.length > 0) {
    const { error } = await sb.from(RATES_TABLE).upsert(rows, { onConflict: 'company_id,month' });
    if (error) return c.json({ error: 'save_failed', reason: failed(error) }, 500);
  }
  const gone = shown.filter((m) => !Object.prototype.hasOwnProperty.call(checked.months, m));
  if (gone.length > 0) {
    const { error } = await sb.from(RATES_TABLE).delete().eq('company_id', co.companyId).in('month', gone);
    if (error) return c.json({ error: 'save_failed', reason: failed(error) }, 500);
  }
  forgetCompany(co.companyId);
  return c.json({ ok: true, months: checked.months });
};


export type TfPayload = {
  currentMonth: string;
  shown: string[];
  facilities: TfFacilityPayload[];
  suppliers: Array<{ id: string; code: string; name: string; term: string | null }>;
};

const MAX_SUPPLIERS = 200;

/** GET: each facility's plan and what its chosen suppliers are due. */
export const tfGetHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const today = todayMyt();
  const currentMonth = today.slice(0, 7);
  const [chart, master, grid, roles] = await Promise.all([
    loadChartLeaves(sb, co.companyId), loadSupplierMaster(sb, co.companyId), loadCountedForecast(c.env, sb, co.companyId, today, { at: today, need: 'parts' }), resolveRoles(sb, co.companyId),
  ]);
  if (!chart.ok) return c.json({ error: 'load_failed', reason: chart.reason }, 500);
  if (!master.ok) return c.json({ error: 'load_failed', reason: master.reason }, 500);
  if (!grid.ok) return c.json({ error: 'load_failed', reason: grid.reason }, 500);
  const accs = { accounts: grid.accounts };
  const byCode = new Map(master.rows.map((s) => [String(s.code), s]));
  const nameOf = (code: string): string => chart.names.get(code) ?? code;
  let nowBills: DueBill[] = [];
  let plans: TfPlans = new Map();
  if (chart.facilities.length > 0) {
    const [got, kept] = await Promise.all([
      loadNowBills(sb, co.companyId, {
        today, controls: [roles.AP, roles.AP_OTHER].filter((x) => x !== ''), nameOf,
        termOf: (code) => parseTermMonths(code == null ? null : (byCode.get(code)?.payment_terms ?? null)),
      }),
      loadTfPlans(sb, co.companyId, chart),
    ]);
    if (!got.ok) return c.json({ error: 'load_failed', reason: got.reason }, 500);
    if (!kept.ok) return c.json({ error: 'load_failed', reason: kept.reason }, 500);
    nowBills = got.bills;
    plans = kept.plans;
  }
  const t = await buildTf(sb, co.companyId, { booksTo: today, openAsOf: today, currentMonth, chart, master: master.rows, nowBills, plans, grid: grid.grid, suppliers: grid.suppliers, purchases: grid.purchases, soFar: grid.soFar, rebates: grid.rebates, accounts: accs.accounts });
  if (!t.ok) return c.json({ error: 'load_failed', reason: t.reason }, 500);
  const payload: TfPayload = {
    currentMonth, shown: shownMonths(currentMonth), facilities: t.facilities,
    suppliers: master.rows.filter((s) => String(s.status ?? 'ACTIVE').toUpperCase() !== 'INACTIVE')
      .map((s) => ({ id: String(s.id), code: String(s.code), name: String(s.name ?? s.code), term: s.payment_terms ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
  };
  return c.json(payload);
};

type TfBody = Record<string, { tenorDays: number | null; rateBp: number | null; suppliers: string[]; off: Off }>;

/** Each facility's plan as sent, or the first thing wrong with it. */
export function validateTfPlans(raw: unknown, facilities: ReadonlySet<string>, supplierIds: ReadonlySet<string>): { ok: true; plans: TfBody } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'facilities must be a map of account code to plan.' };
  const plans: TfBody = {};
  for (const [code, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!facilities.has(code)) return { ok: false, message: `${code}: not a trade-finance account of this company.` };
    const o = (v ?? {}) as { tenorDays?: unknown; rateBp?: unknown; suppliers?: unknown; off?: unknown };
    const whole = (x: unknown, lo: number, hi: number): number | null | undefined =>
      (x == null ? null : Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi ? (x as number) : undefined);
    const tenorDays = whole(o.tenorDays, 1, 400);
    if (tenorDays === undefined) return { ok: false, message: `${code}: the tenor is a whole number of days, 1 to 400.` };
    const rateBp = whole(o.rateBp, 0, 10_000);
    if (rateBp === undefined) return { ok: false, message: `${code}: the interest per draw is 0% to 100%.` };
    if (!Array.isArray(o.suppliers)) return { ok: false, message: `${code}: suppliers must be a list.` };
    const chosen = ids(o.suppliers);
    if (chosen.length > MAX_SUPPLIERS) return { ok: false, message: `${code}: at most ${MAX_SUPPLIERS} suppliers.` };
    const stranger = chosen.find((id) => !supplierIds.has(id));
    if (stranger) return { ok: false, message: `${code}: supplier ${stranger} is not one of this company's.` };
    const off = offOf(o.off);
    for (const [ym, list] of Object.entries(off)) off[ym] = list.filter((id) => chosen.includes(id));
    plans[code] = { tenorDays, rateBp, suppliers: chosen, off: Object.fromEntries(Object.entries(off).filter(([, list]) => list.length > 0)) };
  }
  return { ok: true, plans };
}

/** PUT { facilities }: each facility sent is kept as sent. */
export const tfPutHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, WRITE_PERM)) return c.json(NO_WRITE, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  let body: { facilities?: unknown } | null = null;
  try { body = (await c.req.json()) as { facilities?: unknown } | null; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const [chart, master] = await Promise.all([loadChartLeaves(sb, co.companyId), loadSupplierMaster(sb, co.companyId)]);
  if (!chart.ok) return c.json({ error: 'load_failed', reason: chart.reason }, 500);
  if (!master.ok) return c.json({ error: 'load_failed', reason: master.reason }, 500);
  const checked = validateTfPlans(body?.facilities, new Set(chart.facilities.map((f) => f.code)), new Set(master.rows.map((s) => String(s.id))));
  if (!checked.ok) return c.json({ error: 'bad_plan', message: checked.message }, 400);
  const rows = Object.entries(checked.plans).map(([code, p]) => ({
    company_id: co.companyId, account_code: code, tenor_days: p.tenorDays, rate_bp: p.rateBp, suppliers: p.suppliers, off: p.off,
    updated_at: new Date().toISOString(), updated_by: who(c),
  }));
  if (rows.length > 0) {
    const { error } = await sb.from('acc_tf_plans').upsert(rows, { onConflict: 'company_id,account_code' });
    if (error) return c.json({ error: 'save_failed', reason: failed(error) }, 500);
  }
  forgetCompany(co.companyId);
  return c.json({ ok: true });
};


export type BsForecastPayload = {
  start: string;
  currentMonth: string;
  months: Array<{ month: string; report: BalanceSheetReport }>;
  accrual: { code: string; name: string } | null;
  depositCostAccrual: { code: string; name: string } | null;
  receipts: { orders: number; sen: number; capSen: number; countedSen: number };
  stockTotalSen: number;
};

const SALARY_ACCRUAL = /ACCRU\w*\W*SALAR/i;
const STOCK_LINE = /\bSTOCKS?\b/i;
const ACCUMULATED = /ACCUM/i;

/** The Forecast Balance Sheet from `today`'s month on. `shared`: what the caller read already, null = nothing — and a
    forecast without its worked-out figures is then refused; the Dashboard, which shares its reads, keeps its page. */
export async function buildBalanceSheetForecast(env: Env | null, sb: Sb, companyId: number, layoutIds: number[], today: string, shared: SharedReads | null): Promise<{ ok: true; payload: BsForecastPayload } | Fail> {
  const src = shared?.report ?? dbSources(sb, companyId, layoutIds, null);
  const start = monthEnd(addMonthsYm(today.slice(0, 7), -1));
  const [b, sheet, laid] = await Promise.all([
    forecastBasis(env, sb, companyId, src, today, shared?.counted ?? null, layoutIds), buildBalanceSheet(src, companyId, start), src.layout('balance_sheet'),
  ]);
  if (!b.ok) return b;
  if (b.workedOutUnread && shared === null) return { ok: false, reason: b.workedOutUnread };
  if (!sheet.ok) return { ok: false, reason: `balance sheet: ${sheet.reason}` };
  if (!laid.ok) return { ok: false, reason: laid.reason };
  const { currentMonth, chart, roles } = b;
  const facts = await loadDocsFacts(sb, companyId, { owedAsOf: today, currentMonth, controls: b.controls, nameOf: b.nameOf, termOf: b.supplierTermOf, tfPays: b.tfPays });
  if (!facts.ok) return facts;
  const tf = await buildTf(sb, companyId, { booksTo: today, openAsOf: start, currentMonth, chart, master: b.master, nowBills: facts.now, plans: b.tfPlans, grid: b.grid, suppliers: b.suppliers, purchases: b.purchases, soFar: b.soFar, rebates: b.rebates, accounts: b.accounts });
  if (!tf.ok) return tf;

  const lastFigure = Object.keys(b.grid).sort().at(-1) ?? '';
  const cap = addMonthsYm(currentMonth, KEYED_MONTHS - 1);
  const months: string[] = [];
  for (let ym = currentMonth; ym <= lastFigure && ym <= cap; ym = addMonthsYm(ym, 1)) months.push(ym);

  const accrualLine = sheet.report.liabilities.find((l) => SALARY_ACCRUAL.test(l.name));
  const accrualCode = accrualLine?.code ?? [...chart.kinds].find(([, k]) => k.type === 'LIABILITY' && SALARY_ACCRUAL.test(k.name))?.[0] ?? null;
  const byCodeAcc = new Map(b.accounts.map((a) => [a.code, a]));
  const isPurchase = (code: string): boolean => b.purchaseCodes.has(code) && blockOfSection(byCodeAcc.get(code)?.section ?? '') === 'costOfSales';
  const accruals: Record<string, Accrual> = {};
  for (const ym of months) {
    const f = monthFigures(b.grid[ym] ?? {}, b.suppliers[ym] ?? {}, b.accounts, b.purchases);
    const neverPaid: Array<{ on: string; sen: number }> = [];
    const a: Accrual = { salesSen: f.salesSen, purchasesSen: 0, salariesSen: 0, depnSen: 0, neverPaid };
    for (const l of f.lines) {
      if (l.block === 'tradingIncome' || l.amountSen === 0 || tf.interestCodes.has(l.code)) continue;
      const accrual = b.costAccrual.get(l.code);
      if (accrual) neverPaid.push({ on: accrual, sen: l.amountSen });
      else if (isPurchase(l.code)) a.purchasesSen += l.amountSen;
      else if (accrualCode && l.block === 'expenses' && b.salaryCodes.has(l.code)) a.salariesSen += l.amountSen;
      else if (isNonCashName(l.name) && !STOCK_LINE.test(l.name)) a.depnSen += l.amountSen;
    }
    for (const r of rebatesOff(f.lines, b.rebates[ym] ?? [])) a.purchasesSen -= r.sen;
    accruals[ym] = a;
  }
  const depositCostOn = Object.values(accruals).flatMap((a) => a.neverPaid)[0]?.on;
  const moves: BsMove[] = [];
  const facilities = new Set(chart.facilities.map((x) => x.code));
  for (const l of b.built.legs) {
    if (l.fromYm < currentMonth || tf.interestCodes.has(l.code)) continue;
    if (l.group) { moves.push({ ym: l.ym, sen: l.sen, against: roles.AR, flow: 'in' }); continue; }
    if (isPurchase(l.code)) { moves.push({ ym: l.ym, sen: l.sen, against: roles.AP, flow: 'out' }); continue; }
    if (accrualCode && b.salaryCodes.has(l.code)) continue;
    moves.push({ ym: l.ym, sen: l.sen, against: FC_PROFIT, flow: l.flow });
  }
  for (const l of [...b.inputLegs, ...b.instalmentLegs]) moves.push({ ym: l.ym, sen: l.sen, against: l.code, flow: l.flow });
  for (const l of tf.legs) moves.push({ ym: l.ym, sen: l.sen, against: facilities.has(l.code) ? l.code : FC_PROFIT, flow: l.flow });

  const arOnSheet = sheet.report.assets.filter((l) => l.code === roles.AR).reduce((s, l) => s + l.amountSen, 0);
  const due = facts.orders.baseline.flatMap((o) => (o.deliveryDate ? [{ ym: o.deliveryDate.slice(0, 7), sen: o.balanceSen }] : []));
  const openingReceipts = capReceipts(due, arOnSheet);
  const deltas = bsDeltas({
    months, accounts: { ar: roles.AR, ap: roles.AP, accrual: accrualCode },
    accruals, moves,
    openingBills: facts.then.map((x) => ({ ym: billMonth(x).ym, sen: x.sen })),
    openingReceipts,
    openingSalarySen: accrualLine ? Math.max(0, accrualLine.amountSen) : 0,
  });
  const running = cumulate(months, deltas);

  const lineOf = (side: StartSheet['assets']) => side.map((l) => ({ ...l }));
  const startSheet: StartSheet = {
    assets: lineOf(sheet.report.assets), liabilities: lineOf(sheet.report.liabilities), equity: lineOf(sheet.report.equity), earningsSen: sheet.report.totals.earningsSen,
  };
  const anchorFrom = (ls: StartSheet['assets'], pick: (l: StartSheet['assets'][number]) => boolean) => {
    const l = ls.filter(pick).sort((x, y) => x.code.localeCompare(y.code)).at(0);
    return l ? { code: l.code, section: l.section } : null;
  };
  const anchors = {
    cash: anchorFrom(startSheet.assets, (l) => chart.money.has(l.code)),
    depn: anchorFrom(startSheet.assets, (l) => ACCUMULATED.test(l.name)) ?? anchorFrom(startSheet.assets, (l) => /FIXED/i.test(l.section)),
  };
  const chartOf = (code: string): { name: string; side: Side; section: string } | null => {
    const k = chart.kinds.get(code);
    if (!k) return null;
    const side: Side = k.type === 'LIABILITY' ? 'liabilities' : k.type === 'EQUITY' ? 'equity' : 'assets';
    return { name: k.name, side, section: k.section ?? (side === 'assets' ? 'CURRENT ASSETS' : side === 'liabilities' ? 'CURRENT LIABILITIES' : 'CAPITAL') };
  };
  const report = (ym: string): BalanceSheetReport => {
    const f = forecastSheet(startSheet, running[ym] ?? {}, chartOf, anchors);
    const sum = (ls: StartSheet['assets']): number => ls.reduce((s, l) => s + l.amountSen, 0);
    const assetsSen = sum(f.assets);
    const liabilitiesSen = sum(f.liabilities);
    const equitySen = sum(f.equity);
    const baseSen = assetsSen !== 0 ? assetsSen : null;
    const onTree = (block: string, ls: StartSheet['assets']): LaidNode[] => layOutBlock(blockOf(laid.layout.blocks, block), ls, companyId, baseSen);
    return {
      asOf: monthEnd(ym), assets: f.assets, liabilities: f.liabilities, equity: f.equity,
      stock: sheet.report.stock,
      layout: { stored: laid.stored, asOf: laid.asOf, baseSen, assets: onTree('assets', f.assets), liabilities: onTree('liabilities', f.liabilities), equity: onTree('equity', f.equity) },
      totals: { assetsSen, liabilitiesSen, equitySen, earningsSen: f.earningsSen, checkSen: assetsSen - liabilitiesSen - equitySen - f.earningsSen },
    };
  };
  return {
    ok: true,
    payload: {
      start, currentMonth,
      months: months.map((month) => ({ month, report: report(month) })),
      accrual: accrualCode ? { code: accrualCode, name: b.nameOf(accrualCode) } : null,
      depositCostAccrual: depositCostOn ? { code: depositCostOn, name: b.nameOf(depositCostOn) } : null,
      receipts: {
        orders: due.length, sen: due.reduce((s, d) => s + d.sen, 0), capSen: Math.max(0, arOnSheet),
        countedSen: openingReceipts.reduce((s, r) => s + r.sen, 0),
      },
      stockTotalSen: sheet.stockTotalSen,
    },
  };
}

/** GET /accounting/reports/balance-sheet-forecast — the statements' read key; the Worker keeps an answer 60 s. */
export const balanceSheetForecastHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const ids = allowedIds(c);
  const today = todayMyt();
  const key = [co.companyId, 'bs', ids.join('.'), today].join('|');
  const hit = bsCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return c.json({ ...hit.payload, cached: true });
  const r = await buildBalanceSheetForecast(c.env, c.get('supabase'), co.companyId, ids, today, null);
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  if (bsCache.size >= CACHE_MAX) bsCache.delete(bsCache.keys().next().value as string);
  bsCache.set(key, { at: Date.now(), payload: r.payload });
  return c.json(r.payload);
};
