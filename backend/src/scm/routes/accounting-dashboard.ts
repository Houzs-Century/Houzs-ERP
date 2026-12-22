// ----------------------------------------------------------------------------
// accounting-dashboard — GET /accounting/dashboard (owner 2026-09-21: the
// Hookka Dashboard, trading edition — P&L, performance P&L, Cost structure
// by product group, cash flow; 两个都可以，做).
//
// One payload of PERIODS (months or quarters), each carrying what the cards
// draw: the P&L's totals as ACTUAL, the Forecast P&L's totals for the same
// months as FORECAST, the Performance P&L's groups, the cost structure by
// product group, the Cash Flow's in / out / net and tree, the balance
// sheet's summary and the six ratios.
//
// THE ONE RULE (the Porting Guide's): every actual figure is produced by the
// statements' OWN builders — buildPnl, buildBalanceSheet,
// buildReceiptsPayments, buildPerformance — the same functions the report
// routes answer with. This file never re-derives a figure from raw tables;
// a card that could disagree with its report is worse than no card.
//
// What it does for speed, and only that: each table is read ONCE for the
// whole window and handed to the builders as in-memory sources
// (ReportSources / RpSources / PerfSources) instead of each period replaying
// the tables; the payload is cached in the Worker for 60 s per company and
// query. The figures are the builders'. Since 2026-09-22 the window's sales
// orders, supplier vouchers and settings ride the same preload — the owner
// found the page slow while every period went back to the tables (~150 round
// trips a year). Since 2026-12-21 (owner 「一起改」: 20 seconds for Houzs) the
// ledger comes as totals per account and month plus the journals that touch
// money (acc/ledger-reads.ts), a read starts the moment what it needs is in,
// and the forecast balance sheet is worked out beside the actual months, off
// the same reads.
//
// A period not finished today is PARTIAL (the running month, a quarter not
// yet ended, a future one); a future period carries no actuals — null, so a
// chart's line breaks rather than drawing a zero.
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import type { ReleaseSource } from '../../acc/commission-estimate';
import { releaseSourceOf } from './acc-commission-estimate';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { chunkIn } from '../lib/paginate-all';
import { todayMyt } from '../lib/my-time';
import { cashLines, ledgerMonthSums, netByAccount, sumsOfWholeMonths, type CashLine, type LedgerMonthSum } from '../../acc/ledger-reads';
import { dayBefore } from '../../acc/books-opening';
import { monthsShownIn, type Estimate } from '../../acc/expense-estimates';
import { resolveRoles, type RoleCodes } from '../../acc/rules';
import { bucketByWarehouse, foldStockByBucket, foldStockByItem, loadOwnedMovementsUpTo, type OwnedMovement } from '../../acc/stock-close';
import { codesUnder, type LaidNode, type Layout, type ReportKey } from '../../acc/report-layout';
import { PERFORMANCE_GROUPS, type PerfLine, type PerformanceSettings } from '../../acc/performance-pnl';
import { monthFigures, sortedMonths, type ForecastAccount } from '../shared/forecast-pnl';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { allowedIds, resolveLayout } from './accounting-report-layouts';
import {
  buildBalanceSheet, buildPnl, dbSources, estimatesOn, LAST_DAY, loadTeamSums, monthSumsFor, sectionResolver,
  type AccountRow, type PnlReport, type ReportLine, type ReportSources, type SumRow,
} from './accounting-reports';
import type { CardPayoutFacts } from '../../acc/card-in-bank';
import type { OrderPaymentFacts } from '../../acc/order-payment-kind';
import { buildReceiptsPayments, clearingCodesOf, rpDbSources, supplierVouchersOf, type RpSources, type RpSplit, type RpTotals } from './accounting-rp';
import { buildPerformance, perfDbSources, type PerfSources, type PerformancePayload, type WindowOrder } from './accounting-performance';
import type { CommissionFacts } from '../../acc/performance-commission';
import { loadCountedForecast, type CountedForecast } from './accounting-forecast';
import { buildBalanceSheetForecast } from './accounting-cashflow-forecast';
import {
  COMPARE_GROUPS, COST_GROUPS, MONTH_RE, STAFF_COST_CATEGORY_ID, addFigures, compareAccountsOf, compareGroupOfPerformance, compareGroupOfPurchaseAccount, compareGroupOfSalesAccount,
  compareList, compareTotals, costGroupOfItemGroup, costGroupOfPerformance, costStructureList, emptyCompare, emptyCostStructure,
  monthsBetween, pct1, periodsFor, ratiosOf,
  type BalanceSummary, type CompareAccounts, type CompareGroup, type CompareHas, type CompareTotals, type CostGroupKey, type CostStructureGroup, type DashboardPeriod, type Figures,
  type Granularity, type GroupAccountBinding, type Ratios,
} from '../../acc/dashboard';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Sb = Parameters<typeof resolveRoles>[0];
const requirePerm = (c: Ctx): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const NO_PERM = { error: "You don't have permission to read the financial statements." };
type Fail = { ok: false; reason: string };
const failed = (e: unknown): string => String((e as { message?: string }).message ?? e);


export type DashboardQuery = { granularity: Granularity; periods: number; from: string | null; to: string | null };
const MAX_MONTHS = 36;
const MAX_QUARTERS = 16;

/** granularity=month|quarter (month), periods=N (12 months / 8 quarters),
    from & to = YYYY-MM together or not at all. Refusals are sentences. */
export function parseDashboardQuery(q: { granularity?: string | null; periods?: string | null; from?: string | null; to?: string | null }): { ok: true; query: DashboardQuery } | { ok: false; message: string } {
  const g = String(q.granularity ?? '').trim() || 'month';
  if (g !== 'month' && g !== 'quarter') return { ok: false, message: 'granularity must be month or quarter.' };
  const max = g === 'quarter' ? MAX_QUARTERS : MAX_MONTHS;
  const pRaw = String(q.periods ?? '').trim();
  const periods = pRaw === '' ? (g === 'quarter' ? 8 : 12) : Number(pRaw);
  if (!Number.isInteger(periods) || periods < 1 || periods > max) return { ok: false, message: `periods must be a whole number from 1 to ${max}.` };
  const from = String(q.from ?? '').trim() || null;
  const to = String(q.to ?? '').trim() || null;
  if ((from === null) !== (to === null)) return { ok: false, message: 'from and to go together (YYYY-MM).' };
  if (from && to) {
    if (!MONTH_RE.test(from) || !MONTH_RE.test(to) || from > to) return { ok: false, message: 'from and to must be YYYY-MM, from on or before to.' };
    if (monthsBetween(from, to) > MAX_MONTHS) return { ok: false, message: `a range spans at most ${MAX_MONTHS} months.` };
  }
  return { ok: true, query: { granularity: g, periods, from, to } };
}


export type DashboardPerformance = {
  groups: Array<{ key: string; label: string; salesSen: number; cogsSen: number; gpSen: number; gpPct: number | null }>;
  salesSen: number; cogsSen: number; gpSen: number;
  totalGpPct: number | null;
};
export type DashboardChartCashFlow = { inSen: number; outSen: number; netSen: number; openingSen: number; closingSen: number };
export type DashboardCashFlow = DashboardChartCashFlow & { tree: LaidNode[] };
/** Performance vs forecast per product group (owner 2026-09-22): three readings a group — the ledger's actual, the Performance P&L's, the forecast's — and their totals. */
export type DashboardCompare = { groups: CompareGroup[]; totals: CompareTotals };
export type DashboardPeriodPayload = DashboardPeriod & {
  actual: Figures | null;
  forecast: Figures | null;
  performance: DashboardPerformance | null;
  compare: DashboardCompare | null;
  costStructure: { groups: CostStructureGroup[] } | null;
  cashFlow: DashboardCashFlow | null;
  balanceSheet: BalanceSummary | null;
  ratios: Ratios;
  forecastBalanceSheet: BalanceSummary | null;
  forecastRatios: Ratios | null;
  stock: { closingProvisional: boolean };
};
export type DashboardPayload = {
  granularity: Granularity;
  today: string;
  window: { from: string; to: string };
  forecastMonths: string[];
  groups: { performance: Array<{ key: string; label: string }>; compare: Array<{ key: string; label: string }>; costStructure: Array<{ key: string; label: string }> };
  periods: DashboardPeriodPayload[];
};


type Loaded<T> = Extract<T, { ok: true }>;
type Counted = Loaded<CountedForecast>;
type Window = { from: string; to: string };
type Preload = {
  months: LedgerMonthSum[];
  accounts: AccountRow[];
  staffCodes: Set<string>;
  moves: OwnedMovement[];
  categoryOfItem: Map<string, string | null>;
  purchaseAccountsOf: Map<CostGroupKey, Set<string>>;
  compareAccounts: CompareAccounts;
  estimates: readonly Estimate[];
  perf: { settings: PerformanceSettings; orders: WindowOrder[]; lines: PerfLine[]; rateAccount: { code: string; name: string } | null; commission: CommissionFacts | null };
  rp: { cash: CashLine[]; roles: RoleCodes; moneyAccounts: Array<{ code: string; name: string }>; splits: Map<string, RpSplit[]>; acquirerTransits: string[]; cardPayouts: CardPayoutFacts; orderPayments: OrderPaymentFacts };
};

const staffCodesOf = (layout: Layout): Set<string> => new Set(codesUnder(layout.blocks.expenses ?? [], STAFF_COST_CATEGORY_ID));

const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
  let got: Promise<T> | null = null;
  return () => (got ??= read());
};
const oncePer = <K, T>(read: (key: K) => Promise<T>): ((key: K) => Promise<T>) => {
  const got = new Map<K, Promise<T>>();
  return (key) => {
    const hit = got.get(key) ?? read(key);
    got.set(key, hit);
    return hit;
  };
};

async function readClosings(sb: Sb, companyId: number): Promise<{ ok: true; months: Set<string> } | Fail> {
  const { data, error } = await sb.from('journal_entries').select('source_doc_no, reversed').eq('company_id', companyId).eq('source_type', 'STOCKADJ');
  if (error) return { ok: false, reason: `closing entries: ${failed(error)}` };
  const months = new Set<string>();
  for (const j of (data ?? []) as Array<{ source_doc_no: string | null; reversed: boolean | null }>) {
    const m = /^STOCKADJ-\d+-(\d{4}-\d{2})$/.exec(String(j.source_doc_no ?? ''));
    if (m && !j.reversed) months.add(m[1]!);
  }
  return { ok: true, months };
}

async function readBindings(sb: Sb, companyId: number): Promise<{ ok: true; purchaseAccountsOf: Map<CostGroupKey, Set<string>>; compareAccounts: CompareAccounts } | Fail> {
  const { data, error } = await sb.from('acc_item_group_accounts').select('group_code, sales_account, sales_return_account, purchase_account').eq('company_id', companyId);
  if (error) return { ok: false, reason: `item groups: ${failed(error)}` };
  const rows = (data ?? []) as GroupAccountBinding[];
  const purchaseAccountsOf = new Map<CostGroupKey, Set<string>>();
  const taken = new Set<string>();
  for (const b of rows) {
    const key = costGroupOfItemGroup(b.group_code);
    const code = String(b.purchase_account ?? '').trim();
    if (!key || !code || taken.has(code)) continue;
    taken.add(code);
    const set = purchaseAccountsOf.get(key) ?? new Set<string>();
    set.add(code);
    purchaseAccountsOf.set(key, set);
  }
  return { ok: true, purchaseAccountsOf, compareAccounts: compareAccountsOf(rows) };
}

type Reads = {
  report: ReportSources; months: () => ReturnType<typeof ledgerMonthSums>; moves: () => ReturnType<typeof loadOwnedMovementsUpTo>;
  startRest: () => Promise<unknown>;
};
function onceReads(sb: Sb, companyId: number, layoutIds: number[], release: ReleaseSource | null): Reads {
  const db = dbSources(sb, companyId, layoutIds, release);
  const months = once(() => ledgerMonthSums(sb, companyId, null, null));
  const moves = once(() => loadOwnedMovementsUpTo(sb, companyId, LAST_DAY, true));
  const warehouses = once(() => bucketByWarehouse(sb, companyId));
  const closings = once(() => readClosings(sb, companyId));
  const teams = new Map<string, ReturnType<typeof loadTeamSums>>();
  const report: ReportSources = {
    accounts: once(db.accounts), roles: once(db.roles), booksOpening: once(db.booksOpening), layout: oncePer(db.layout), release: db.release,
    sums: async (from, to) => {
      const m = await months();
      return m.ok ? sumsOfWholeMonths(m.sums, from, to) : { ok: false, reason: `ledger: ${m.reason}` };
    },
    monthSums: async (from, to, codes, teamOf) => {
      const key = [from, to, ...codes].join('|');
      const read = teams.get(key) ?? loadTeamSums(sb, companyId, from, to, codes, teamOf);
      teams.set(key, read);
      const [m, t] = await Promise.all([months(), read]);
      if (!m.ok) return { ok: false, reason: `ledger: ${m.reason}` };
      return t.ok ? { ok: true, sums: monthSumsFor(m.sums, codes, from, to), teams: t.teams, bills: t.bills } : t;
    },
    stockByBucket: async (date) => {
      const [m, wh] = await Promise.all([moves(), warehouses()]);
      if (!m.ok) return { ok: false, reason: `stock: ${m.reason}` };
      return wh.ok ? { ok: true, ...foldStockByBucket(m.rows, wh.of, date) } : { ok: false, reason: `warehouses: ${wh.reason}` };
    },
    closingBooked: async (monthEnd) => {
      const r = await closings();
      return r.ok ? { ok: true, booked: r.months.has(monthEnd.slice(0, 7)) } : r;
    },
  };
  const startRest = () => Promise.all([warehouses(), closings(), report.booksOpening(), report.layout('balance_sheet'), report.layout('rp'), report.layout('performance')]);
  return { report, months, moves, startRest };
}

/** A company's first month with sales: the default window starts no earlier (owner 2026-09-22). */
function firstSalesMonth(months: readonly LedgerMonthSum[], secOf: (r: SumRow) => string, last: string): string | null {
  for (const r of months) {
    if (r.ym > last) return null;
    if (r.crSen > 0 && ['SALES', 'SALES ADJUSTMENTS'].includes(secOf(r))) return r.ym;
  }
  return null;
}

async function estimatesIn(report: ReportSources, accounts: AccountRow[], window: Window | null, today: string): Promise<{ ok: true; estimates: readonly Estimate[] } | Fail> {
  if (window === null || monthsShownIn(window.from, window.to, today).length === 0) return { ok: true, estimates: [] };
  const r = await estimatesOn(report, accounts, today);
  return r.ok ? r : { ok: false, reason: `P&L: ${r.reason}` };
}

type Money = Omit<Preload['rp'], 'cardPayouts'>;
async function loadMoney(sb: Sb, companyId: number, rpDb: ReturnType<typeof rpDbSources>, report: ReportSources, window: Promise<{ ok: true; window: Window | null } | Fail>): Promise<({ ok: true } & Money) | Fail> {
  const [at, accounts, roles, acquirers] = await Promise.all([window, rpDb.moneyAccounts(), report.roles(), rpDb.acquirerTransits()]);
  if (!at.ok) return at;
  if (!accounts.ok) return { ok: false as const, reason: `money accounts: ${accounts.reason}` };
  if (!acquirers.ok) return { ok: false as const, reason: `acquirers: ${acquirers.reason}` };
  const codes = [...accounts.accounts.map((a) => a.code), ...clearingCodesOf(roles, acquirers.codes)];
  const cash = at.window ? await cashLines(sb, companyId, codes, at.window.from, at.window.to) : { ok: true as const, lines: [] };
  if (!cash.ok) return { ok: false as const, reason: `ledger: ${cash.reason}` };
  const controlCodes = new Set([roles.AR, roles.AP, roles.AP_OTHER, roles.AR_OTHER].filter(Boolean) as string[]);
  const apControls = new Set([roles.AP, roles.AP_OTHER].filter(Boolean) as string[]);
  const customerPayments = [...new Set(cash.lines.flatMap((l) => (String(l.source_type ?? '').replace(/_REVERSAL$/, '') === 'SOPAY' && l.source_doc_no ? [l.source_doc_no] : [])))];
  const [splits, orderPayments] = await Promise.all([
    rpDb.splits(supplierVouchersOf(cash.lines, new Set(accounts.accounts.map((a) => a.code)), apControls), controlCodes),
    rpDb.orderPayments(customerPayments),
  ]);
  if (!splits.ok) return { ok: false as const, reason: `supplier payments: ${splits.reason}` };
  if (!orderPayments.ok) return { ok: false as const, reason: `customer payments: ${orderPayments.reason}` };
  return { ok: true as const, cash: cash.lines, roles, moneyAccounts: accounts.accounts, acquirerTransits: acquirers.codes, splits: splits.byPv, orderPayments: orderPayments.facts };
}

/* Owner 2026-09-22 (loading 很慢) and 2026-12-21 (「一起改」): every read starts the moment what it
   needs is in — the money lines, the orders and what hangs on each run beside one another and
   beside the stock replay, none waiting for another's turn. */
async function preload(sb: Sb, companyId: number, layoutIds: number[], today: string, reads: Reads, windowFrom: (earliest: string | null) => Window | null): Promise<{ ok: true; pre: Preload } | Fail> {
  const perfDb = perfDbSources(sb, companyId, layoutIds);
  const rpDb = rpDbSources(sb, companyId, layoutIds);
  const { report } = reads;
  const chart = (async () => {
    const [m, accs, laid] = await Promise.all([reads.months(), report.accounts(), report.layout('pnl')]);
    if (!m.ok) return { ok: false as const, reason: `ledger: ${m.reason}` };
    if (!accs.ok) return accs;
    if (!laid.ok) return laid;
    return {
      ok: true as const, months: m.sums, accounts: accs.accounts, staffCodes: staffCodesOf(laid.layout),
      window: windowFrom(firstSalesMonth(m.sums, sectionResolver(accs.accounts), today.slice(0, 7))),
    };
  })();
  const estimates = chart.then((at) => (at.ok ? estimatesIn(report, at.accounts, at.window, today) : at));
  const sales = (async () => {
    const at = await chart;
    if (!at.ok) return at;
    const orders = at.window ? await perfDb.orders(at.window.from, at.window.to) : { ok: true as const, orders: [] };
    if (!orders.ok) return { ok: false as const, reason: `orders: ${orders.reason}` };
    const lines = await perfDb.lines(orders.orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => o.doc_no));
    if (!lines.ok) return { ok: false as const, reason: `order lines: ${lines.reason}` };
    return { ok: true as const, orders: orders.orders, lines: lines.lines };
  })();
  const money = loadMoney(sb, companyId, rpDb, report, chart);
  const stock = (async () => {
    const moves = await reads.moves();
    if (!moves.ok) return { ok: false as const, reason: `stock: ${moves.reason}` };
    const itemCodes = [...new Set(moves.rows.map((r) => String(r.item_code ?? '')).filter(Boolean))];
    const prods = await chunkIn<{ code: string; category: string | null }>(itemCodes, (batch, f, t) =>
      sb.from('mfg_products').select('code, category').eq('company_id', companyId).in('code', batch).range(f, t));
    if (prods.error) return { ok: false as const, reason: `products: ${prods.error.message}` };
    return { ok: true as const, moves: moves.rows, categoryOfItem: new Map(prods.data.map((p) => [String(p.code), p.category == null ? null : String(p.category)])) };
  })();
  const performance = (async () => {
    const [settings, commission] = await Promise.all([perfDb.settings(), perfDb.commission()]);
    if (!settings.ok) return { ok: false as const, reason: `performance settings: ${settings.reason}` };
    if (!commission.ok) return commission;
    const rate = await perfDb.rateAccount(settings.settings.account);
    if (!rate.ok) return { ok: false as const, reason: `rate account: ${rate.reason}` };
    return { ok: true as const, settings: settings.settings, commission: commission.facts, rateAccount: rate.account };
  })();

  const [at, est, so, cf, st, pf, bindings, cardPayouts] = await Promise.all([
    chart, estimates, sales, money, stock, performance, readBindings(sb, companyId), rpDb.cardPayouts(), reads.startRest(),
  ]);
  if (!at.ok) return at;
  if (!est.ok) return est;
  if (!so.ok) return so;
  if (!cf.ok) return cf;
  if (!st.ok) return st;
  if (!pf.ok) return pf;
  if (!bindings.ok) return bindings;
  if (!cardPayouts.ok) return cardPayouts;
  return {
    ok: true,
    pre: {
      months: at.months, accounts: at.accounts, staffCodes: at.staffCodes, moves: st.moves, categoryOfItem: st.categoryOfItem,
      purchaseAccountsOf: bindings.purchaseAccountsOf, compareAccounts: bindings.compareAccounts, estimates: est.estimates,
      perf: { settings: pf.settings, orders: so.orders, lines: so.lines, rateAccount: pf.rateAccount, commission: pf.commission },
      rp: { cash: cf.cash, roles: cf.roles, moneyAccounts: cf.moneyAccounts, splits: cf.splits, acquirerTransits: cf.acquirerTransits, cardPayouts: cardPayouts.facts, orderPayments: cf.orderPayments },
    },
  };
}

function rpSourcesOf(months: LedgerMonthSum[], money: Preload['rp'], report: ReportSources): RpSources {
  return {
    lines: async (codes, from, to) => {
      const before = sumsOfWholeMonths(months, null, dayBefore(from));
      if (!before.ok) return before;
      return { ok: true as const, before: netByAccount(before.sums, new Set(codes)), period: money.cash.filter((l) => l.entry_date >= from && l.entry_date <= to) };
    },
    acquirerTransits: async () => ({ ok: true as const, codes: money.acquirerTransits }),
    layout: () => report.layout('rp'),
    cardPayouts: async () => ({ ok: true as const, facts: money.cardPayouts }),
    orderPayments: async () => ({ ok: true as const, facts: money.orderPayments }),
    moneyAccounts: async () => ({ ok: true as const, accounts: money.moneyAccounts }),
    roles: async () => money.roles,
    splits: async (pvNumbers) => {
      const byPv = new Map<string, RpSplit[]>();
      for (const n of pvNumbers) {
        const s = money.splits.get(n);
        if (s) byPv.set(n, s);
      }
      return { ok: true as const, byPv };
    },
  };
}

function sourcesOf(pre: Preload, report: ReportSources): { rp: RpSources; perf: PerfSources } {
  const rp = rpSourcesOf(pre.months, pre.rp, report);
  const perf: PerfSources = {
    sums: report.sums, accounts: report.accounts, layout: () => report.layout('performance'),
    settings: async () => ({ ok: true as const, settings: pre.perf.settings }),
    orders: async (from, to) => ({ ok: true as const, orders: pre.perf.orders.filter((o) => o.so_date >= from && o.so_date <= to) }),
    lines: async (docNos) => {
      const want = new Set(docNos);
      return { ok: true as const, lines: pre.perf.lines.filter((l) => want.has(l.doc_no)) };
    },
    rateAccount: async () => ({ ok: true as const, account: pre.perf.rateAccount }),
    commission: async () => ({ ok: true as const, facts: pre.perf.commission }),
  };
  return { rp, perf };
}


const nodeAmount = (nodes: LaidNode[], id: string): number | null => {
  for (const n of nodes) {
    if (n.id === id) return n.amountSen;
    const inner = nodeAmount(n.children, id);
    if (inner != null) return inner;
  }
  return null;
};

const figuresOf = (t: PnlReport['totals'], staffCostSen: number): Figures => ({
  salesSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, grossProfitSen: t.grossProfitSen, otherIncomeSen: t.otherIncomeSen,
  expensesSen: t.expensesSen, staffCostSen, otherExpensesSen: t.expensesSen - staffCostSen,
  profitBeforeTaxSen: t.profitBeforeTaxSen, taxationSen: t.taxationSen, netProfitSen: t.netProfitSen,
});

type RpReport = Loaded<Awaited<ReturnType<typeof buildReceiptsPayments>>>['report'];
const cashTotalsOf = (r: RpReport): DashboardChartCashFlow => {
  const t = r.totals as Partial<RpTotals>;
  const inSen = r.layout?.inSen ?? 0;
  const outSen = r.layout?.outSen ?? 0;
  return { inSen, outSen, netSen: inSen - outSen, openingSen: t.openingTotalSen ?? 0, closingSen: t.closingTotalSen ?? 0 };
};

const actualOf = (r: PnlReport): Figures => figuresOf(r.totals, nodeAmount(r.layout.expenses, STAFF_COST_CATEGORY_ID) ?? 0);

const forecastMonth = (counted: Counted, month: string): ReturnType<typeof monthFigures> =>
  monthFigures(counted.grid[month] ?? {}, counted.suppliers[month] ?? {}, counted.accounts, counted.purchases);
const monthsForecast = (counted: Counted, months: string[]): string[] => months.filter((m) => Object.prototype.hasOwnProperty.call(counted.grid, m));

const forecastFigures = (counted: Counted, staffCodes: ReadonlySet<string>, month: string): Figures => {
  const f = forecastMonth(counted, month);
  return figuresOf(f.totals, f.lines.filter((l) => staffCodes.has(l.code)).reduce((s, l) => s + l.amountSen, 0));
};

function forecastOf(counted: Counted, staffCodes: ReadonlySet<string>, months: string[]): Figures | null {
  const have = monthsForecast(counted, months);
  return have.length === 0 ? null : addFigures(have.map((m) => forecastFigures(counted, staffCodes, m)));
}

async function costStructureOf(pre: Preload, src: ReportSources, perf: PerformancePayload, p: DashboardPeriod): Promise<{ ok: true; groups: CostStructureGroup[] } | Fail> {
  const by = emptyCostStructure();
  for (const g of perf.groups) {
    const key = costGroupOfPerformance(g.key);
    if (key) by[key].spendSen += g.cogsSen;
  }
  const sums = await src.sums(p.from, p.to);
  if (!sums.ok) return { ok: false, reason: sums.reason };
  const debitOf = new Map(sums.sums.map((s) => [s.code, s.drSen - s.crSen]));
  for (const [key, codes] of pre.purchaseAccountsOf) for (const code of codes) by[key].purchaseSen += debitOf.get(code) ?? 0;
  for (const [code, at] of foldStockByItem(pre.moves, p.to)) {
    const key = costGroupOfItemGroup(pre.categoryOfItem.get(code) ?? null);
    if (key) by[key].closingStockSen += at.valueSen;
  }
  return { ok: true, groups: costStructureList(by) };
}

function compareOf(pre: Preload, counted: Counted, secOf: (r: SumRow) => string, sums: SumRow[], perf: PerformancePayload | null, months: string[]): DashboardCompare {
  const by = emptyCompare();
  for (const r of sums) {
    const section = secOf(r);
    if (section !== 'SALES' && section !== 'SALES ADJUSTMENTS') continue;
    by[compareGroupOfSalesAccount(r.code, pre.compareAccounts)].actualSalesSen += r.crSen - r.drSen;
  }
  for (const g of perf?.groups ?? []) {
    const key = compareGroupOfPerformance(g.key);
    by[key].performanceSalesSen += g.salesSen;
    by[key].performanceCostSen += g.cogsSen;
  }
  const have = monthsForecast(counted, months);
  for (const m of have) {
    for (const l of forecastMonth(counted, m).lines) {
      if (l.block === 'tradingIncome') by[compareGroupOfSalesAccount(l.code, pre.compareAccounts)].forecastSalesSen += l.amountSen;
      else if (l.block === 'costOfSales') by[compareGroupOfPurchaseAccount(l.code, pre.compareAccounts)].forecastCostSen += l.amountSen;
    }
  }
  const has: CompareHas = { actual: perf != null, forecast: have.length > 0 };
  return { groups: compareList(by, has), totals: compareTotals(by, has) };
}

const sumSection = (ls: ReportLine[], section: string): number => ls.filter((l) => l.section === section).reduce((s, l) => s + l.amountSen, 0);

/** The balance sheet's summary the cards read — the actual's and the forecast's alike. */
export function balanceSummaryOf(
  report: { assets: ReportLine[]; liabilities: ReportLine[]; totals: { assetsSen: number; liabilitiesSen: number; equitySen: number; earningsSen: number; checkSen: number } },
  stockTotalSen: number,
): BalanceSummary {
  const bt = report.totals;
  return {
    assetsSen: bt.assetsSen, liabilitiesSen: bt.liabilitiesSen, equitySen: bt.equitySen, earningsSen: bt.earningsSen,
    currentAssetsSen: sumSection(report.assets, 'CURRENT ASSETS'), currentLiabilitiesSen: sumSection(report.liabilities, 'CURRENT LIABILITIES'),
    inventorySen: stockTotalSen, debtToAssetPct: pct1(bt.liabilitiesSen, bt.assetsSen), checkSen: bt.checkSen,
  };
}


export async function buildDashboard(sb: Sb, companyId: number, layoutIds: number[], q: DashboardQuery, today: string, release: ReleaseSource | null, env: Env | null): Promise<{ ok: true; payload: DashboardPayload } | Fail> {
  const periodsOf = (forecastMonths: string[], earliest: string | null): DashboardPeriod[] =>
    periodsFor({ granularity: q.granularity, periods: q.periods, from: q.from, to: q.to, today, forecastMonths, earliest });
  const actualWindow = (earliest: string | null): Window | null => {
    const actual = periodsOf([], earliest).filter((p) => p.from <= today);
    return actual.length === 0 ? null : { from: actual[0]!.from, to: actual[actual.length - 1]!.to };
  };
  const reaches = (periodsOf([], null).at(-1)?.months.at(-1) ?? '') >= today.slice(0, 7);
  const reads = onceReads(sb, companyId, layoutIds, release);
  const forecastRead = loadCountedForecast(env, sb, companyId, today, { at: today, need: 'parts' });
  const [counted, loaded, fbs] = await Promise.all([
    forecastRead,
    preload(sb, companyId, layoutIds, today, reads, actualWindow),
    reaches ? buildBalanceSheetForecast(env, sb, companyId, layoutIds, today, { counted: forecastRead, report: reads.report }) : null,
  ]);
  if (!counted.ok) return { ok: false, reason: counted.reason };
  if (!loaded.ok) return loaded;
  const { pre } = loaded;
  const src = { report: reads.report, ...sourcesOf(pre, reads.report) };
  const forecastMonths = sortedMonths(counted.grid);
  const secOf = sectionResolver(pre.accounts);
  /* The default window starts no earlier than the company's first month with
     sales (owner 2026-09-22: 可以从 06/2026 开始吗 — the books' empty months
     stay out); a named range is exactly what was asked. */
  const wide = periodsOf(forecastMonths, null);
  const windowEnd = wide[wide.length - 1]!.to;
  const periods = q.from && q.to ? wide : periodsOf(forecastMonths, firstSalesMonth(pre.months, secOf, windowEnd.slice(0, 7)));

  const out: DashboardPeriodPayload[] = [];
  for (const p of periods) {
    const forecast = forecastOf(counted, pre.staffCodes, p.months);
    if (p.from > today) {
      out.push({ ...p, actual: null, forecast, performance: null, compare: compareOf(pre, counted, secOf, [], null, p.months), costStructure: null, cashFlow: null, balanceSheet: null, ratios: ratiosOf(null, null), forecastBalanceSheet: null, forecastRatios: null, stock: { closingProvisional: true } });
      continue;
    }
    const shown = monthsShownIn(p.from, p.to, today);
    const pnl = await buildPnl(src.report, companyId, p.from, p.to, pre.estimates.filter((e) => shown.includes(e.ym)));
    if (!pnl.ok) return { ok: false, reason: `P&L ${p.key}: ${pnl.reason}` };
    const actual = actualOf(pnl.report);

    const perf = await buildPerformance(companyId, p.from, p.to, src.perf);
    if (!perf.ok) return { ok: false, reason: `Performance ${p.key}: ${perf.reason}` };
    const performance: DashboardPerformance = {
      groups: perf.report.groups.map((g) => ({ key: g.key, label: g.label, salesSen: g.salesSen, cogsSen: g.cogsSen, gpSen: g.gpSen, gpPct: g.gpPct })),
      salesSen: perf.report.totals.salesSen, cogsSen: perf.report.totals.cogsSen, gpSen: perf.report.totals.gpSen, totalGpPct: perf.report.totals.gpPct,
    };
    const cost = await costStructureOf(pre, src.report, perf.report, p);
    if (!cost.ok) return { ok: false, reason: `Cost structure ${p.key}: ${cost.reason}` };
    const periodSums = await src.report.sums(p.from, p.to);
    if (!periodSums.ok) return { ok: false, reason: `Compare ${p.key}: ${periodSums.reason}` };
    const compare = compareOf(pre, counted, secOf, periodSums.sums, perf.report, p.months);

    const cf = await buildReceiptsPayments(companyId, { from: p.from, to: p.to, byParty: false, wanted: [] }, src.rp);
    if (!cf.ok) return { ok: false, reason: `Cash Flow ${p.key}: ${cf.reason}` };
    const cashFlow: DashboardCashFlow = { ...cashTotalsOf(cf.report), tree: cf.report.layout?.tree ?? [] };

    const bs = await buildBalanceSheet(src.report, companyId, p.to);
    if (!bs.ok) return { ok: false, reason: `Balance sheet ${p.key}: ${bs.reason}` };
    const balanceSheet = balanceSummaryOf(bs.report, bs.stockTotalSen);

    out.push({
      ...p, actual, forecast, performance, compare, costStructure: { groups: cost.groups }, cashFlow, balanceSheet,
      ratios: ratiosOf(actual, balanceSheet), forecastBalanceSheet: null, forecastRatios: null, stock: { closingProvisional: pnl.report.stock.closingProvisional },
    });
  }
  const sheetOf = new Map(fbs?.ok ? fbs.payload.months.map((m) => [m.month, balanceSummaryOf(m.report, fbs.payload.stockTotalSen)]) : []);
  for (const p of out) {
    p.forecastBalanceSheet = sheetOf.get(p.months.at(-1) ?? '') ?? null;
    p.forecastRatios = p.forecast ? ratiosOf(p.forecast, p.forecastBalanceSheet) : null;
  }
  return {
    ok: true,
    payload: {
      granularity: q.granularity, today,
      window: { from: periods[0]!.from, to: windowEnd },
      forecastMonths,
      groups: {
        performance: PERFORMANCE_GROUPS.map((g) => ({ key: g.key, label: g.label })),
        compare: COMPARE_GROUPS.map((g) => ({ key: g.key, label: g.label })),
        costStructure: COST_GROUPS.map((g) => ({ key: g.key, label: g.label })),
      },
      periods: out,
    },
  };
}


export type ChartSeries = 'pnl' | 'cash';
export type DashboardChartPeriod = { key: string; actual: Figures | null; cashFlow: DashboardChartCashFlow | null };
export type DashboardChartPayload = { today: string; periods: DashboardChartPeriod[] };

/** The report charts' months: one series of the dashboard's actuals over a named
    range of months, by the statements' own builders, reading only what that
    series stands on. A month not begun by `today` is left out. */
export async function buildDashboardChart(sb: Sb, companyId: number, layoutIds: number[], range: { from: string; to: string }, today: string, release: ReleaseSource | null, series: ChartSeries): Promise<{ ok: true; payload: DashboardChartPayload } | Fail> {
  const months = periodsFor({ granularity: 'month', periods: 12, from: range.from, to: range.to, today, forecastMonths: [], earliest: null }).filter((p) => p.from <= today);
  const periods: DashboardChartPeriod[] = [];
  if (months.length === 0) return { ok: true, payload: { today, periods } };
  const window: Window = { from: months[0]!.from, to: months[months.length - 1]!.to };
  const reads = onceReads(sb, companyId, layoutIds, release);

  if (series === 'pnl') {
    const accs = await reads.report.accounts();
    if (!accs.ok) return accs;
    const est = await estimatesIn(reads.report, accs.accounts, window, today);
    if (!est.ok) return est;
    for (const p of months) {
      const shown = monthsShownIn(p.from, p.to, today);
      const pnl = await buildPnl(reads.report, companyId, p.from, p.to, est.estimates.filter((e) => shown.includes(e.ym)));
      if (!pnl.ok) return { ok: false, reason: `P&L ${p.key}: ${pnl.reason}` };
      periods.push({ key: p.key, actual: actualOf(pnl.report), cashFlow: null });
    }
    return { ok: true, payload: { today, periods } };
  }

  const rpDb = rpDbSources(sb, companyId, layoutIds);
  const [ledger, money, cardPayouts] = await Promise.all([
    reads.months(), loadMoney(sb, companyId, rpDb, reads.report, Promise.resolve({ ok: true, window })), rpDb.cardPayouts(),
  ]);
  if (!ledger.ok) return { ok: false, reason: `ledger: ${ledger.reason}` };
  if (!money.ok) return money;
  if (!cardPayouts.ok) return cardPayouts;
  const rp = rpSourcesOf(ledger.sums, { ...money, cardPayouts: cardPayouts.facts }, reads.report);
  for (const p of months) {
    const cf = await buildReceiptsPayments(companyId, { from: p.from, to: p.to, byParty: false, wanted: [] }, rp);
    if (!cf.ok) return { ok: false, reason: `Cash Flow ${p.key}: ${cf.reason}` };
    periods.push({ key: p.key, actual: null, cashFlow: cashTotalsOf(cf.report) });
  }
  return { ok: true, payload: { today, periods } };
}


const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 64;
const cache = new Map<string, { at: number; payload: DashboardPayload }>();
const chartCache = new Map<string, { at: number; payload: DashboardChartPayload }>();
/** For the tests. */
export const clearDashboardCache = (): void => { cache.clear(); monthCache.clear(); chartCache.clear(); };

/** GET /accounting/dashboard/chart?series=pnl|cash&from=YYYY-MM&to=YYYY-MM — the statements' read key; an answer kept 60 s. */
export const dashboardChartHandler = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const series = c.req.query('series');
  if (series !== 'pnl' && series !== 'cash') return c.json({ error: 'bad_query', message: 'series must be pnl or cash.' }, 400);
  const parsed = parseDashboardQuery({ granularity: 'month', periods: null, from: c.req.query('from'), to: c.req.query('to') });
  if (!parsed.ok) return c.json({ error: 'bad_query', message: parsed.message }, 400);
  const { from, to } = parsed.query;
  if (from === null || to === null) return c.json({ error: 'bad_query', message: 'from and to are required (YYYY-MM).' }, 400);
  const ids = allowedIds(c);
  const today = todayMyt();
  const key = [co.companyId, ids.join('.'), series, from, to, today].join('|');
  const hit = chartCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return c.json({ ...hit.payload, cached: true });
  const r = await buildDashboardChart(c.get('supabase'), co.companyId, ids, { from, to }, today, releaseSourceOf(c, co.companyId), series);
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  if (chartCache.size >= CACHE_MAX) chartCache.delete(chartCache.keys().next().value as string);
  chartCache.set(key, { at: Date.now(), payload: r.payload });
  return c.json(r.payload);
};

export const dashboardHandler = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const parsed = parseDashboardQuery({ granularity: c.req.query('granularity'), periods: c.req.query('periods'), from: c.req.query('from'), to: c.req.query('to') });
  if (!parsed.ok) return c.json({ error: 'bad_query', message: parsed.message }, 400);
  const ids = allowedIds(c);
  const today = todayMyt();
  const key = [co.companyId, ids.join('.'), parsed.query.granularity, parsed.query.periods, parsed.query.from ?? '', parsed.query.to ?? '', today].join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return c.json({ ...hit.payload, cached: true });
  const r = await buildDashboard(c.get('supabase'), co.companyId, ids, parsed.query, today, releaseSourceOf(c, co.companyId), c.env);
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), payload: r.payload });
  return c.json(r.payload);
};


export type DashboardForecastMonth = { month: string; balanceSheet: BalanceSummary | null; ratios: Ratios | null };

/** A month's forecast as it would have been worked out then: the Forecast
    Balance Sheet run with "today" its 1st — the month-end before it as the
    start, the papers open at its 1st, the timings measured over the three
    months before it, its own Forecast P&L — and the six ratios off it and that
    month's Forecast P&L, by the same functions as the actual ones. A month
    with no Forecast P&L row has none: only its bills would move the sheet. */
export async function buildForecastMonth(env: Env | null, sb: Sb, companyId: number, layoutIds: number[], month: string, today: string): Promise<{ ok: true; payload: DashboardForecastMonth } | Fail> {
  const forecastRead = loadCountedForecast(env, sb, companyId, today, { at: `${month}-01`, need: 'parts' });
  const [counted, pnl] = await Promise.all([forecastRead, resolveLayout(sb, layoutIds, 'pnl')]);
  if (!counted.ok) return { ok: false, reason: counted.reason };
  if (!pnl.ok) return { ok: false, reason: pnl.reason };
  if (monthsForecast(counted, [month]).length === 0) return { ok: true, payload: { month, balanceSheet: null, ratios: null } };
  const figures = forecastFigures(counted, staffCodesOf(pnl.layout), month);
  const fbs = await buildBalanceSheetForecast(env, sb, companyId, layoutIds, `${month}-01`, { counted: forecastRead, report: null });
  if (!fbs.ok) return { ok: false, reason: `forecast balance sheet: ${fbs.reason}` };
  const sheet = fbs.payload.months.find((m) => m.month === month);
  const balanceSheet = sheet ? balanceSummaryOf(sheet.report, fbs.payload.stockTotalSen) : null;
  return { ok: true, payload: { month, balanceSheet, ratios: ratiosOf(figures, balanceSheet) } };
}

const monthCache = new Map<string, { at: number; payload: DashboardForecastMonth }>();

/** GET /accounting/dashboard/forecast-month?month=YYYY-MM — the statements' read key; an answer kept 60 s. */
export const dashboardForecastMonthHandler = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const month = String(c.req.query('month') ?? '').trim();
  if (!MONTH_RE.test(month)) return c.json({ error: 'bad_month', message: 'month must be YYYY-MM.' }, 400);
  const ids = allowedIds(c);
  const key = [co.companyId, ids.join('.'), month, todayMyt()].join('|');
  const hit = monthCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return c.json({ ...hit.payload, cached: true });
  const r = await buildForecastMonth(c.env, c.get('supabase'), co.companyId, ids, month, todayMyt());
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  if (monthCache.size >= CACHE_MAX) monthCache.delete(monthCache.keys().next().value as string);
  monthCache.set(key, { at: Date.now(), payload: r.payload });
  return c.json(r.payload);
};
