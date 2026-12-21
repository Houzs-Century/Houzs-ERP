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
// What it does for speed, and only that: the ledger and the stock replay
// are read ONCE for the whole window and handed to the builders as
// in-memory sources (ReportSources / RpSources / PerfSources) instead of
// each period replaying the tables; the payload is cached in the Worker
// for 60 s per company and query. The figures are the builders'. Since
// 2026-09-22 the window's sales orders, supplier vouchers and settings ride
// the same preload, read in two parallel waves — the owner found the page
// slow while every period went back to the tables (~150 round trips a year).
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
import { chunkIn, paginateAll } from '../lib/paginate-all';
import { todayMyt } from '../lib/my-time';
import type { StockBucket } from '../lib/stock-bucket';
import { countsInTheBooks, withoutReversalPairs } from '../../acc/reversal-pairs';
import { resolveRoles, type AccountRole } from '../../acc/rules';
import { bucketByWarehouse, foldStockByBucket, foldStockByItem, loadOwnedMovementsUpTo, type OwnedMovement } from '../../acc/stock-close';
import { loadBooksOpening, type BooksOpening } from '../../acc/books-opening';
import { codesUnder, type LaidNode, type ReportKey } from '../../acc/report-layout';
import { PERFORMANCE_GROUPS, type PerfLine, type PerformanceSettings } from '../../acc/performance-pnl';
import { monthFigures, sortedMonths, type ForecastAccount } from '../shared/forecast-pnl';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { allowedIds, resolveLayout, type ResolvedLayout } from './accounting-report-layouts';
import { buildBalanceSheet, buildPnl, loadAccounts, sectionResolver, sumGlRows, type AccountRow, type PnlReport, type ReportLine, type ReportSources, type SumRow } from './accounting-reports';
import type { CardPayoutFacts } from '../../acc/card-in-bank';
import type { OrderPaymentFacts } from '../../acc/order-payment-kind';
import { buildReceiptsPayments, rpDbSources, supplierVouchersOf, type RpGlLine, type RpSources, type RpSplit, type RpTotals } from './accounting-rp';
import { buildPerformance, perfDbSources, type PerfSources, type PerformancePayload, type WindowOrder } from './accounting-performance';
import type { CommissionFacts } from '../../acc/performance-commission';
import { loadCountedForecast, loadForecastAccounts, type CountedForecast } from './accounting-forecast';
import { buildBalanceSheetForecast } from './accounting-cashflow-forecast';
import { monthSumsOf, teamBillsOf, teamSumsOf } from '../../acc/expense-estimates';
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
export type DashboardCashFlow = { inSen: number; outSen: number; netSen: number; openingSen: number; closingSen: number; tree: LaidNode[] };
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


type GlRow = RpGlLine & { account_type?: string | null };
export const GL_COLS = 'je_no, entry_date, source_type, source_doc_no, account_code, account_name, account_type, debit_sen, credit_sen, party_code, party_name, notes, posted';

export const readGl = (sb: Sb, companyId: number, windowEnd: string) =>
  paginateAll<GlRow>((f, t) => withoutReversalPairs(sb.from('v_gl_entries').select(GL_COLS).eq('company_id', companyId).lte('entry_date', windowEnd)).order('line_id').range(f, t));

type Counted = Pick<Extract<CountedForecast, { ok: true }>, 'grid' | 'suppliers' | 'purchases'>;
type Preload = {
  gl: GlRow[];
  moves: OwnedMovement[];
  bucketOf: (warehouseId: unknown) => StockBucket;
  accounts: AccountRow[];
  roles: Record<AccountRole, string>;
  closingBooked: Map<string, boolean>;
  booksOpening: BooksOpening | null;
  layouts: Partial<Record<ReportKey, { ok: true } & ResolvedLayout>>;
  forecast: Counted & { accounts: ForecastAccount[] };
  purchaseAccountsOf: Map<CostGroupKey, Set<string>>;
  categoryOfItem: Map<string, string | null>;
  compareAccounts: CompareAccounts;
  perf: { settings: PerformanceSettings; orders: WindowOrder[]; lines: PerfLine[]; rateAccount: { code: string; name: string } | null; commission: CommissionFacts | null };
  rp: { moneyAccounts: Array<{ code: string; name: string }>; splits: Map<string, RpSplit[]>; acquirerTransits: string[]; cardPayouts: CardPayoutFacts; orderPayments: OrderPaymentFacts };
};

/* Two waves of parallel reads (2026-09-22, the owner's "loading 很慢": the
   preload read its tables one after another, and the Performance and Cash
   Flow builders went back to the database for every period — a dozen round
   trips a month, some 150 for a year, on a ledger the database answers in
   milliseconds). Wave 1 needs only the window; wave 2 needs what wave 1
   named. The figures are the builders' own either way. */
async function preload(sb: Sb, companyId: number, layoutIds: number[], windowStart: string, windowEnd: string, counted: Counted): Promise<{ ok: true; pre: Preload } | Fail> {
  const perfDb = perfDbSources(sb, companyId, layoutIds);
  const rpDb = rpDbSources(sb, companyId, layoutIds);
  const readClosings = async (): Promise<{ ok: true; closingBooked: Map<string, boolean> } | Fail> => {
    const { data: adj, error: adjErr } = await sb.from('journal_entries').select('source_doc_no, reversed').eq('company_id', companyId).eq('source_type', 'STOCKADJ');
    if (adjErr) return { ok: false, reason: `closing entries: ${failed(adjErr)}` };
    const closingBooked = new Map<string, boolean>();
    for (const j of (adj ?? []) as Array<{ source_doc_no: string | null; reversed: boolean | null }>) {
      const m = /^STOCKADJ-\d+-(\d{4}-\d{2})$/.exec(String(j.source_doc_no ?? ''));
      if (m && !j.reversed) closingBooked.set(m[1]!, true);
    }
    return { ok: true, closingBooked };
  };
  const readBindings = async (): Promise<{ ok: true; purchaseAccountsOf: Map<CostGroupKey, Set<string>>; compareAccounts: CompareAccounts } | Fail> => {
    const { data: bindings, error: bErr } = await sb.from('acc_item_group_accounts').select('group_code, sales_account, sales_return_account, purchase_account').eq('company_id', companyId);
    if (bErr) return { ok: false, reason: `item groups: ${failed(bErr)}` };
    const rows = (bindings ?? []) as GroupAccountBinding[];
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
  };

  const [gl, moves, wh, accs, roles, closings, laidPnl, laidBs, laidPerf, laidRp, fAccounts, bindings, settings, orders, money, acquirers, books, cardPayouts, commission] = await Promise.all([
    readGl(sb, companyId, windowEnd),
    loadOwnedMovementsUpTo(sb, companyId, windowEnd, true),
    bucketByWarehouse(sb, companyId),
    loadAccounts(sb, companyId),
    resolveRoles(sb, companyId),
    readClosings(),
    resolveLayout(sb, layoutIds, 'pnl'),
    resolveLayout(sb, layoutIds, 'balance_sheet'),
    resolveLayout(sb, layoutIds, 'performance'),
    resolveLayout(sb, layoutIds, 'rp'),
    loadForecastAccounts(sb, companyId),
    readBindings(),
    perfDb.settings(),
    perfDb.orders(windowStart, windowEnd),
    rpDb.moneyAccounts(),
    rpDb.acquirerTransits(),
    loadBooksOpening(sb, companyId),
    rpDb.cardPayouts(),
    perfDb.commission(),
  ]);
  if (gl.error) return { ok: false, reason: `ledger: ${failed(gl.error)}` };
  if (!moves.ok) return { ok: false, reason: `stock: ${moves.reason}` };
  if (!wh.ok) return { ok: false, reason: `warehouses: ${wh.reason}` };
  if (!accs.ok) return { ok: false, reason: accs.reason };
  if (!closings.ok) return closings;
  if (!laidPnl.ok) return { ok: false, reason: laidPnl.reason };
  if (!laidBs.ok) return { ok: false, reason: laidBs.reason };
  if (!laidPerf.ok) return { ok: false, reason: laidPerf.reason };
  if (!laidRp.ok) return { ok: false, reason: laidRp.reason };
  if (!fAccounts.ok) return { ok: false, reason: `forecast accounts: ${fAccounts.reason}` };
  if (!bindings.ok) return bindings;
  if (!settings.ok) return { ok: false, reason: `performance settings: ${settings.reason}` };
  if (!orders.ok) return { ok: false, reason: `orders: ${orders.reason}` };
  if (!money.ok) return { ok: false, reason: `money accounts: ${money.reason}` };
  if (!acquirers.ok) return { ok: false, reason: `acquirers: ${acquirers.reason}` };
  if (!books.ok) return { ok: false, reason: books.reason };
  if (!cardPayouts.ok) return { ok: false, reason: cardPayouts.reason };
  if (!commission.ok) return { ok: false, reason: commission.reason };
  const layouts: Preload['layouts'] = { pnl: laidPnl, balance_sheet: laidBs, performance: laidPerf, rp: laidRp };
  const glRows = (gl.data ?? []).filter((r) => countsInTheBooks(r));

  const liveDocs = orders.orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => o.doc_no);
  const itemCodes = [...new Set(moves.rows.map((r) => String(r.item_code ?? '')).filter(Boolean))];
  const controlCodes = new Set([roles.AR, roles.AP, roles.AP_OTHER, roles.AR_OTHER].filter(Boolean) as string[]);
  const apControls = new Set([roles.AP, roles.AP_OTHER].filter(Boolean) as string[]);
  const moneySet = new Set(money.accounts.map((a) => a.code));
  const vouchers = supplierVouchersOf(glRows.filter((r) => r.entry_date >= windowStart && r.entry_date <= windowEnd), moneySet, apControls);
  const customerPayments = [...new Set(glRows.filter((r) => r.entry_date >= windowStart && r.entry_date <= windowEnd && String(r.source_type ?? '').replace(/_REVERSAL$/, '') === 'SOPAY' && r.source_doc_no).map((r) => String(r.source_doc_no)))];
  const [lines, prods, rateAccount, splits, orderPayments] = await Promise.all([
    perfDb.lines(liveDocs),
    chunkIn<{ code: string; category: string | null }>(itemCodes, (batch, f, t) =>
      sb.from('mfg_products').select('code, category').eq('company_id', companyId).in('code', batch).range(f, t)),
    perfDb.rateAccount(settings.settings.account),
    rpDb.splits(vouchers, controlCodes),
    rpDb.orderPayments(customerPayments),
  ]);
  if (!lines.ok) return { ok: false, reason: `order lines: ${lines.reason}` };
  if (prods.error) return { ok: false, reason: `products: ${prods.error.message}` };
  if (!rateAccount.ok) return { ok: false, reason: `rate account: ${rateAccount.reason}` };
  if (!splits.ok) return { ok: false, reason: `supplier payments: ${splits.reason}` };
  if (!orderPayments.ok) return { ok: false, reason: `customer payments: ${orderPayments.reason}` };
  const categoryOfItem = new Map<string, string | null>();
  for (const p of prods.data) categoryOfItem.set(String(p.code), p.category == null ? null : String(p.category));
  return {
    ok: true,
    pre: {
      gl: glRows,
      moves: moves.rows, bucketOf: wh.of, accounts: accs.accounts, roles, closingBooked: closings.closingBooked, booksOpening: books.opening, layouts,
      forecast: { ...counted, accounts: fAccounts.accounts }, purchaseAccountsOf: bindings.purchaseAccountsOf, categoryOfItem, compareAccounts: bindings.compareAccounts,
      perf: { settings: settings.settings, orders: orders.orders, lines: lines.lines, rateAccount: rateAccount.account, commission: commission.facts },
      rp: { moneyAccounts: money.accounts, splits: splits.byPv, acquirerTransits: acquirers.codes, cardPayouts: cardPayouts.facts, orderPayments: orderPayments.facts },
    },
  };
}

function sourcesOf(pre: Preload, release: ReleaseSource | null): { report: ReportSources; rp: RpSources; perf: PerfSources } {
  const sums = async (from: string | null, to: string | null) => ({
    ok: true as const,
    sums: sumGlRows(pre.gl.filter((r) => (!from || r.entry_date >= from) && (!to || r.entry_date <= to)) as unknown as Array<Record<string, unknown>>),
  });
  const accounts = async () => ({ ok: true as const, accounts: pre.accounts });
  const layout = async (report: ReportKey) => pre.layouts[report] ?? { ok: false as const, reason: `${report}: no layout` };
  const report: ReportSources = {
    sums, accounts, layout,
    monthSums: async (from, to, codes, teamOf) => {
      const wanted = new Set(codes);
      const rows = pre.gl.filter((r) => wanted.has(r.account_code) && r.entry_date >= from && r.entry_date <= to) as unknown as Array<Record<string, unknown>>;
      return { ok: true as const, sums: monthSumsOf(rows), teams: teamSumsOf(rows, teamOf), bills: teamBillsOf(rows, teamOf) };
    },
    roles: async () => pre.roles,
    stockByBucket: async (date) => ({ ok: true as const, ...foldStockByBucket(pre.moves, pre.bucketOf, date) }),
    closingBooked: async (monthEnd) => ({ ok: true as const, booked: pre.closingBooked.get(monthEnd.slice(0, 7)) === true }),
    booksOpening: async () => ({ ok: true as const, opening: pre.booksOpening }),
    release: release ?? (async () => ({ ok: true as const, read: null })),
  };
  const rp: RpSources = {
    lines: async (moneyCodes, clearingCodes, from, to) => {
      const money = new Set(moneyCodes);
      const clearing = new Set(clearingCodes);
      return {
        ok: true as const,
        money: pre.gl.filter((r) => money.has(r.account_code) && r.entry_date <= to),
        period: pre.gl.filter((r) => r.entry_date >= from && r.entry_date <= to),
        clearing: pre.gl.filter((r) => clearing.has(r.account_code) && r.entry_date <= to),
      };
    },
    acquirerTransits: async () => ({ ok: true as const, codes: pre.rp.acquirerTransits }),
    layout: () => layout('rp'),
    cardPayouts: async () => ({ ok: true as const, facts: pre.rp.cardPayouts }),
    orderPayments: async () => ({ ok: true as const, facts: pre.rp.orderPayments }),
    moneyAccounts: async () => ({ ok: true as const, accounts: pre.rp.moneyAccounts }),
    roles: async () => pre.roles,
    splits: async (pvNumbers) => {
      const byPv = new Map<string, RpSplit[]>();
      for (const n of pvNumbers) {
        const s = pre.rp.splits.get(n);
        if (s) byPv.set(n, s);
      }
      return { ok: true as const, byPv };
    },
  };
  const perf: PerfSources = {
    sums, accounts, layout: () => layout('performance'),
    settings: async () => ({ ok: true as const, settings: pre.perf.settings }),
    orders: async (from, to) => ({ ok: true as const, orders: pre.perf.orders.filter((o) => o.so_date >= from && o.so_date <= to) }),
    lines: async (docNos) => {
      const want = new Set(docNos);
      return { ok: true as const, lines: pre.perf.lines.filter((l) => want.has(l.doc_no)) };
    },
    rateAccount: async () => ({ ok: true as const, account: pre.perf.rateAccount }),
    commission: async () => ({ ok: true as const, facts: pre.perf.commission }),
  };
  return { report, rp, perf };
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

const actualOf = (r: PnlReport): Figures => figuresOf(r.totals, nodeAmount(r.layout.expenses, STAFF_COST_CATEGORY_ID) ?? 0);

function forecastOf(pre: Preload, staffCodes: Set<string>, months: string[]): Figures | null {
  const have = months.filter((m) => Object.prototype.hasOwnProperty.call(pre.forecast.grid, m));
  if (have.length === 0) return null;
  return addFigures(have.map((m) => {
    const f = monthFigures(pre.forecast.grid[m] ?? {}, pre.forecast.suppliers[m] ?? {}, pre.forecast.accounts, pre.forecast.purchases);
    const staff = f.lines.filter((l) => staffCodes.has(l.code)).reduce((s, l) => s + l.amountSen, 0);
    return figuresOf(f.totals, staff);
  }));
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

function compareOf(pre: Preload, secOf: (r: SumRow) => string, sums: SumRow[], perf: PerformancePayload | null, months: string[]): DashboardCompare {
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
  const have = months.filter((m) => Object.prototype.hasOwnProperty.call(pre.forecast.grid, m));
  for (const m of have) {
    for (const l of monthFigures(pre.forecast.grid[m] ?? {}, pre.forecast.suppliers[m] ?? {}, pre.forecast.accounts, pre.forecast.purchases).lines) {
      if (l.block === 'tradingIncome') by[compareGroupOfSalesAccount(l.code, pre.compareAccounts)].forecastSalesSen += l.amountSen;
      else if (l.block === 'costOfSales') by[compareGroupOfPurchaseAccount(l.code, pre.compareAccounts)].forecastCostSen += l.amountSen;
    }
  }
  const has: CompareHas = { actual: perf != null, forecast: have.length > 0 };
  return { groups: compareList(by, has), totals: compareTotals(by, has) };
}

function firstSalesMonth(rows: GlRow[], secOf: (r: SumRow) => string): string | null {
  let first: string | null = null;
  for (const r of rows) {
    if (r.credit_sen <= 0) continue;
    const section = secOf({ code: r.account_code, name: '', type: String(r.account_type ?? ''), drSen: 0, crSen: 0 });
    if (section !== 'SALES' && section !== 'SALES ADJUSTMENTS') continue;
    const m = String(r.entry_date).slice(0, 7);
    if (first === null || m < first) first = m;
  }
  return first;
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
  const grid = await loadCountedForecast(env, sb, companyId, today, { at: today, need: 'totals' });
  if (!grid.ok) return { ok: false, reason: grid.reason };
  const forecastMonths = sortedMonths(grid.grid);
  const wide = periodsFor({ granularity: q.granularity, periods: q.periods, from: q.from, to: q.to, today, forecastMonths });
  const windowStart = wide[0]!.from;
  const windowEnd = wide[wide.length - 1]!.to;
  const loaded = await preload(sb, companyId, layoutIds, windowStart, windowEnd, { grid: grid.grid, suppliers: grid.suppliers, purchases: grid.purchases });
  if (!loaded.ok) return loaded;
  const pre = loaded.pre;
  const src = sourcesOf(pre, release);
  const staffCodes = new Set(codesUnder(pre.layouts.pnl?.layout.blocks.expenses ?? [], STAFF_COST_CATEGORY_ID));
  const secOf = sectionResolver(pre.accounts);
  /* The default window starts no earlier than the company's first month with
     sales (owner 2026-09-22: 可以从 06/2026 开始吗 — the books' empty months
     stay out); a named range is exactly what was asked. */
  const periods = q.from && q.to ? wide : periodsFor({ granularity: q.granularity, periods: q.periods, from: null, to: null, today, forecastMonths, earliest: firstSalesMonth(pre.gl, secOf) });

  const out: DashboardPeriodPayload[] = [];
  for (const p of periods) {
    const forecast = forecastOf(pre, staffCodes, p.months);
    if (p.from > today) {
      out.push({ ...p, actual: null, forecast, performance: null, compare: compareOf(pre, secOf, [], null, p.months), costStructure: null, cashFlow: null, balanceSheet: null, ratios: ratiosOf(null, null), forecastBalanceSheet: null, forecastRatios: null, stock: { closingProvisional: true } });
      continue;
    }
    const pnl = await buildPnl(src.report, companyId, p.from, p.to, today);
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
    const compare = compareOf(pre, secOf, periodSums.sums, perf.report, p.months);

    const cf = await buildReceiptsPayments(companyId, { from: p.from, to: p.to, byParty: false, wanted: [] }, src.rp);
    if (!cf.ok) return { ok: false, reason: `Cash Flow ${p.key}: ${cf.reason}` };
    const t = cf.report.totals as Partial<RpTotals>;
    const inSen = cf.report.layout?.inSen ?? 0;
    const outSen = cf.report.layout?.outSen ?? 0;
    const cashFlow: DashboardCashFlow = { inSen, outSen, netSen: inSen - outSen, openingSen: t.openingTotalSen ?? 0, closingSen: t.closingTotalSen ?? 0, tree: cf.report.layout?.tree ?? [] };

    const bs = await buildBalanceSheet(src.report, companyId, p.to);
    if (!bs.ok) return { ok: false, reason: `Balance sheet ${p.key}: ${bs.reason}` };
    const balanceSheet = balanceSummaryOf(bs.report, bs.stockTotalSen);

    out.push({
      ...p, actual, forecast, performance, compare, costStructure: { groups: cost.groups }, cashFlow, balanceSheet,
      ratios: ratiosOf(actual, balanceSheet), forecastBalanceSheet: null, forecastRatios: null, stock: { closingProvisional: pnl.report.stock.closingProvisional },
    });
  }
  const currentMonth = today.slice(0, 7);
  const reaches = out.some((p) => (p.months.at(-1) ?? '') >= currentMonth);
  const fbs = reaches ? await buildBalanceSheetForecast(env, sb, companyId, layoutIds, today) : null;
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


const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 64;
const cache = new Map<string, { at: number; payload: DashboardPayload }>();
/** For the tests. */
export const clearDashboardCache = (): void => { cache.clear(); monthCache.clear(); };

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
  const [grid, pnl] = await Promise.all([loadCountedForecast(env, sb, companyId, today, { at: `${month}-01`, need: 'totals' }), resolveLayout(sb, layoutIds, 'pnl')]);
  if (!grid.ok) return { ok: false, reason: grid.reason };
  const accs = { accounts: grid.accounts };
  if (!pnl.ok) return { ok: false, reason: pnl.reason };
  if (!Object.prototype.hasOwnProperty.call(grid.grid, month)) return { ok: true, payload: { month, balanceSheet: null, ratios: null } };
  const staffCodes = new Set(codesUnder(pnl.layout.blocks.expenses ?? [], STAFF_COST_CATEGORY_ID));
  const f = monthFigures(grid.grid[month] ?? {}, grid.suppliers[month] ?? {}, accs.accounts, grid.purchases);
  const figures = figuresOf(f.totals, f.lines.filter((l) => staffCodes.has(l.code)).reduce((s, l) => s + l.amountSen, 0));
  const fbs = await buildBalanceSheetForecast(env, sb, companyId, layoutIds, `${month}-01`);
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
