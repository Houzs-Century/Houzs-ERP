// ----------------------------------------------------------------------------
// acc-departments — the Department P&L (owner 2026-11-19: an Operation report =
// his "Operation PNL - Auto" sheet, a G&A report = admin, IT, legal and HQ, and
// 「我要可以看全部的，也要可以看单独部门的」; 2026-11-25: his three categories — Actual
// by sales invoice, Performance by sales order, Forecast — each Overall and by
// Department, the departments charging each other, scm/lib/department-charges.ts).
// Registered on the /acc-events router beside the Logistics cost report, behind the
// same Finance › Accounting guard. `dbasis` = actual | performance (absent: performance):
//
//   GET /departments/plan?dbasis=            the company's departments (its plan) and
//                                            Logistics' branch, Setup & dismantle; a company
//                                            selling in its showrooms has Exhibition too, and its
//                                            showrooms named (scm/lib/department-showrooms.ts;
//                                            owner 2026-12-16, Actual 2026-12-29)
//   GET /departments/all?dbasis=&from=&to=   the Overall P&L's rows with a column per
//                                            department and the Total (department-all.ts):
//                                            in Actual the Total is the Overall P&L
//   GET /departments/dept?d=&dbasis=&…       one column's own P&L month by month (any
//                                            department, setupDismantle): the same figures
//                                            All adds up for it; G&A with its HQ teams; the
//                                            Showroom told apart, each showroom's own beside it
//   GET /departments/operation?from=&to=     the Operation sheet month by month, by region (by DO)
//   GET /departments/lines?view=&keys=…      the lines behind one figure of a column (or of
//                                            All's Total), or of a G&A team; a product group's
//                                            sales or cost on orders opens its orders
//                                            (lib/department-orders.ts; owner 2026-12-30)
//   PUT /departments/rate                    { dept: 'ga' | 'operation' | 'merchandise', pct }, or
//                                            { dept: 'operating', pct, above: { sen, pct } | null }:
//                                            on orders, the operating and logistics of a company
//                                            with no Operation department, and the rate of a month
//                                            above an amount (scm/lib/department-opex.ts)
//   PUT /departments/rebates                 { rules } — the company's supplier rebate rules, the
//                                            selling department's estimate in Performance, with
//                                            the display discount on its POs
//                                            (scm/lib/supplier-rebates.ts; owner 2026-11-27: 「做设定框」)
//   PUT /departments/showroom-accounts       { accounts: [{ code, showroom }] }: the accounts kept
//                                            to one showroom (its rent), by Showroom project id
//   PUT /departments/old-orders              { docNo, old }: an order sold before the books start
//                                            and keyed in again after, out of Performance or back
//                                            in it (acc-old-orders.ts; owner 2026-12-30)
//
// For a company whose books start on a day, nothing before it is in Performance, as in the
// books: not its orders, their commission bills, the supplier rebates' estimates, or the
// in-house trips (owner 2026-12-30).
//
// Nothing is spread (owner 2026-12-03): every amount counts in the month it is booked, as
// the Overall P&L takes it; the Logistics cost report (GET /logistics/pnl) keeps its own
// spreads and gives the in-house setup and dismantle trips. In Performance a company selling
// at fairs reads its booth set up from Project Overview instead, each fair in the month it
// starts (owner 2026-12-16; scm/lib/department-booth-setup.ts), and one with no Operation
// department its operating and logistics at the month's rate (owner 2026-12-29). Every view
// shows the Overall P&L's estimates (owner 2026-12-02, PR #6196): a monthly cost not
// recorded yet at last month's amount, split by the lines of the month it copies. Every
// read is a financial statement: the statements' right (scm.payment_voucher.post), as the
// P&L. The PUT is Finance's money right too.
// Which department an amount belongs to: scm/lib/department-rows.ts; the
// arithmetic: scm/lib/department-pnl.ts, department-columns.ts, department-all.ts.
// ----------------------------------------------------------------------------

import { requireActiveCompanyId } from '../lib/companyScope';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { chunkIn } from '../lib/paginate-all';
import { todayMyt } from '../lib/my-time';
import { dateOrNull } from '../lib/date-coerce';
import { fmtMoneySen } from '../shared/format';
import { wholeRead } from '../../acc/ledger-reads';
import { withoutReversalPairs } from '../../acc/reversal-pairs';
import { commissionLabel, loadPerformanceSettings, monthWord, savePerformanceRates } from '../../acc/performance-pnl';
import { RELEASE_SOURCE, isRelease, loadPrepaidLines, type PrepaidLedgerLine } from '../../acc/commission-bills';
import { resolveJournalRefs, type JournalDocument, type JournalRefSource } from '../../acc/journal-refs';
import { countedBills } from '../../acc/performance-commission';
import { STOCK_BUCKET_ROLES, resolveRoles } from '../../acc/rules';
import type { LayoutItem } from '../../acc/report-layout';
import { buildPnl, dbSources, estimatesOn, estimateTeamOf, pnlStockLines, stockCodesOf, type PnlReport, type ReportSources } from './accounting-reports';
import { copiedMonthOf, estimateLines, estimatesByAccount, isEstimateLine, lastDayOf, monthsShownIn, type Estimate } from '../../acc/expense-estimates';
import { allowedIds } from './accounting-report-layouts';
import { releaseSourceOf } from './acc-commission-estimate';
import type { ReleaseSource } from '../../acc/commission-estimate';
import { PERFORMANCE_MONTHS_MAX, buildPerformanceMonths, buildPerformanceMonthsBy, perfDbSources, type PerformanceMonth } from './accounting-performance';
import { loadLogisticsPnl, type LogisticsPnlLoad } from './acc-logistics-pnl';
import { DEFAULT_DO_INCOME_BP, DEFAULT_FAIR_INCOME_BP, fail } from './acc-logistics';
import { monthsBetween, type Leg } from '../lib/logistics-pnl';
import {
  DEPARTMENT_LABEL, MANPOWER_LABEL, NONE_LABEL, OP_REGIONS, OP_ROW_LABEL, RECRUITMENT_LABEL, accountHome, isMixedAccount,
  parsePlan, payrollAccounts, resolveDept,
  type Department, type DepartmentPlan, type DeptAccount, type DeptKey, type GaTeam, type ManpowerRow, type OpRow,
} from '../lib/department-rows';
import {
  PNL_BLOCKS, addUpParts, bookedSalesExService, buildDeptView, buildOperationPnl, deptLines, gaTeamOf, gaTeams, operationRows, orderFigureId, orderGroupOf, splitEstimates,
  splitPnlLineParts, splitPnlLines, unassignedOf,
  type DeptLines, type DeptLinesInput, type DeptMerchandise, type DeptMonthSplit, type DeptOrders, type GaTeams, type LogisticsMonthIn,
  type OperationPnl, type Placer, type PnlBlock, type SplitPart, type SplitPnlLine,
} from '../lib/department-pnl';
import {
  OTHERS, addCharges, bookedPartOf, buildShowroomsView, parseShowroomAccounts, sellsInShowrooms, shareCharges, splitOfUnit, withExhibition,
} from '../lib/department-showrooms';
import { loadPlacer, loadShowroomsOf, type Showrooms } from '../lib/department-showrooms-load';
import { bookedPlaces, cutByPlace, stockByPlace, type BookedPlaces, type StockAccounts, type StockPart } from '../lib/department-booked';
import { readBookedOrders } from '../lib/department-booked-read';
import { readOrdersBehind, type OrderBehind } from '../lib/department-orders';
import { countedFrom } from '../lib/old-orders';
import { defaultSectionFor } from '../lib/account-sections';
import { STOCK_BUCKETS, type StockBucket } from '../lib/stock-bucket';
import { betweenRows, partColumn, planColumns, type BetweenRow, type DeptColumn } from '../lib/department-columns';
import { buildAllView, type RangeStock } from '../lib/department-all';
import {
  chargesOf, isDeptBasis, parseChargeAccounts, serviceAccountsOf,
  type ChargeAccounts, type ChargeRates, type DeptBasis, type MonthCharges, type Payees,
} from '../lib/department-charges';
import {
  REBATE_KINDS, displayPoLines, displayPoWorking, parseSupplierRebates, readSupplierRebateRules, rebateFigures, rebateMonths, rebateName, rebateWorking,
  type RebateFigure, type RebateMonth, type RebatePoLine, type SupplierRebateRule,
} from '../lib/supplier-rebates';
import { loadRebateCreditJes, loadRebateInputs } from '../lib/supplier-rebates-load';
import { blockOfSection, type ForecastPlaces } from '../shared/forecast-pnl';
import { isRebateKey, rebateKey } from '../shared/forecast-rebates';
import type { OpexRate } from '../shared/opex-rate';
import { senIn } from '../shared/report-laying';
import { FAIR_SOURCE, deptBoothSetup, type BoothSetupRead, type DeptBoothSetup } from '../lib/department-booth-setup';
import { deptOpexOf, opexRates, opexRuleOf, opexTermsOf, opexWorking, type DeptOpex, type OpexRule } from '../lib/department-opex';
import { boothSetups } from '../../services/fairForecastMonths';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the acc layer */
type Row = Record<string, any>;

const NO_PERM = { error: "You don't have permission to read the financial statements." };
const NO_RIGHT = "You don't have permission to change the Department P&L's rates.";
const canRead = (c: any): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const actorOf = (c: any): string | null => (c.get('houzsUser') as { name?: string } | undefined)?.name ?? null;

const monthStart = (ymd: string): string => `${ymd.slice(0, 7)}-01`;
const monthEnd = (ymd: string): string => {
  const d = new Date(`${ymd.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};

type Range = { from: string; to: string; months: string[] };
function rangeOf(c: any): ({ ok: true } & Range) | { ok: false; res: Response } {
  const today = todayMyt();
  const rawFrom = dateOrNull(c.req.query('from')) ?? monthStart(today);
  const rawTo = dateOrNull(c.req.query('to')) ?? monthEnd(today);
  if (rawFrom > rawTo) return { ok: false, res: c.json({ error: 'bad_range', message: 'The From date is after the To date.' }, 400) };
  const from = monthStart(rawFrom);
  const to = monthEnd(rawTo);
  const months = monthsBetween(from, to);
  if (months.length > PERFORMANCE_MONTHS_MAX) {
    return { ok: false, res: c.json({ error: 'bad_range', message: `At most ${PERFORMANCE_MONTHS_MAX} months.` }, 400) };
  }
  return { ok: true, from, to, months };
}

function basisOf(c: any): { ok: true; basis: DeptBasis } | { ok: false; res: Response } {
  const raw = c.req.query('dbasis');
  if (raw == null || raw === '') return { ok: true, basis: 'performance' };
  return isDeptBasis(raw) ? { ok: true, basis: raw } : { ok: false, res: c.json({ error: 'bad_basis', message: 'dbasis is actual or performance.' }, 400) };
}

export const DEFAULT_GA_SHARE_BP = 800;
export const DEFAULT_OPERATION_INCOME_BP = 700;

type Failed = { ok: false; what: string; reason: string };

async function loadSetup(sb: any, companyId: number): Promise<
  {
    ok: true; chart: DeptAccount[]; gaShareBp: number; operationIncomeBp: number; plan: DepartmentPlan;
    logisticsBp: number; setupDismantleBp: number; chargeAccounts: ChargeAccounts; service: ReadonlySet<string>;
    supplierRebates: SupplierRebateRule[]; showroomAccounts: ReadonlyMap<string, number>; operating: OpexRule | null; booksStart: string | null;
  } | Failed
> {
  const [chartRes, setRes, lgRes, groupRes, company] = await Promise.all([
    sb.from('accounts').select('account_code, account_name, account_type, section, is_active, parent_code, logistics_row, department_row, pms_row').eq('company_id', companyId),
    sb.from('acc_department_settings').select('*').eq('company_id', companyId).maybeSingle(),
    sb.from('acc_logistics_settings').select('*').eq('company_id', companyId).maybeSingle(),
    sb.from('acc_item_group_accounts').select('group_code, sales_account, sales_return_account').eq('company_id', companyId),
    loadPerformanceSettings(sb, companyId),
  ]);
  if (chartRes.error) return { ok: false, what: 'chart of accounts', reason: chartRes.error.message };
  if (setRes.error) return { ok: false, what: 'Department P&L settings', reason: setRes.error.message };
  if (lgRes.error) return { ok: false, what: 'Logistics cost settings', reason: lgRes.error.message };
  if (groupRes.error) return { ok: false, what: 'item groups', reason: groupRes.error.message };
  if (!company.ok) return { ok: false, what: 'operating and logistics rate', reason: company.reason };
  const set = setRes.data as { ga_share_bp?: number | null; operation_income_bp?: number | null; plan?: unknown; charges?: unknown; supplier_rebates?: unknown; showroom_accounts?: unknown } | null;
  const lg = lgRes.data as { do_income_bp?: number | null; fair_income_bp?: number | null } | null;
  const chart = (chartRes.data ?? []) as DeptAccount[];
  const plan = parsePlan(set?.plan);
  return {
    ok: true,
    chart,
    gaShareBp: set?.ga_share_bp == null ? DEFAULT_GA_SHARE_BP : Number(set.ga_share_bp),
    operationIncomeBp: set?.operation_income_bp == null ? DEFAULT_OPERATION_INCOME_BP : Number(set.operation_income_bp),
    plan,
    logisticsBp: lg?.do_income_bp == null ? DEFAULT_DO_INCOME_BP : Number(lg.do_income_bp),
    setupDismantleBp: lg?.fair_income_bp == null ? DEFAULT_FAIR_INCOME_BP : Number(lg.fair_income_bp),
    chargeAccounts: parseChargeAccounts(set?.charges),
    service: serviceAccountsOf((groupRes.data ?? []) as Row[]),
    supplierRebates: parseSupplierRebates(set?.supplier_rebates),
    showroomAccounts: parseShowroomAccounts(set?.showroom_accounts),
    operating: opexRuleOf(company.settings, plan, chart),
    booksStart: company.booksStart,
  };
}
type Setup = Extract<Awaited<ReturnType<typeof loadSetup>>, { ok: true }>;

type ViewKind = 'ga' | 'operation' | 'logistics' | 'dept';
const viewOf = (d: Department): ViewKind => (d === 'ga' || d === 'operation' || d === 'logistics' ? d : 'dept');
export const SETUP_DISMANTLE_LABEL = 'Setup & dismantle';
/** Setup & dismantle — a branch of Logistics (「logistics report 的再分支」): a company with a
    Logistics department and the fair transport accounts the branch carries. */
const hasSetupDismantle = (setup: Pick<Setup, 'plan' | 'chargeAccounts'>): boolean =>
  setup.plan.departments.includes('logistics') && setup.chargeAccounts.setupDismantle.length > 0;
const planOf = (setup: Setup, at: Showrooms | null): DepartmentPlan => (at ? withExhibition(setup.plan) : setup.plan);
const planBody = (setup: Setup, at: Showrooms | null) => ({
  departments: planOf(setup, at).departments.map((key) => ({ key, label: DEPARTMENT_LABEL[key], view: viewOf(key) })),
  selling: setup.plan.selling,
  branches: hasSetupDismantle(setup) ? [{ key: 'setupDismantle' as const, label: SETUP_DISMANTLE_LABEL, under: 'logistics' as const }] : [],
  showrooms: at ? at.units : null,
});

/** The company's showrooms told apart (owner 2026-12-16), or null: a company selling at fairs, one with no Showroom project. */
async function showroomsFor(c: any, companyId: number, setup: Setup): Promise<{ ok: true; at: Showrooms | null } | { ok: false; res: Response }> {
  if (!sellsInShowrooms(setup.plan)) return { ok: true, at: null };
  const r = await loadShowroomsOf(c.env, companyId);
  return r.ok ? r : { ok: false, res: fail(c, 'showrooms', r.reason) };
}

const ratesOf = (setup: Setup): ChargeRates => ({
  gaBp: setup.gaShareBp, operationBp: setup.operationIncomeBp, logisticsBp: setup.logisticsBp,
  setupDismantleBp: setup.setupDismantleBp, merchandiseBp: setup.chargeAccounts.merchandiseBp,
});
const payeesOf = (setup: Setup): Payees => {
  const has = (d: Department) => setup.plan.departments.includes(d);
  return { ga: has('ga'), operation: has('operation'), logistics: has('logistics'), setupDismantle: hasSetupDismantle(setup) };
};
const NO_OPEX: ReadonlyMap<string, number> = new Map();
const opexBpOf = (setup: Setup, basis: DeptBasis, companyBase: ReadonlyMap<string, number>): ReadonlyMap<string, number> =>
  (basis === 'performance' && setup.operating ? opexRates(setup.operating.settings, companyBase) : NO_OPEX);
const chargesFor = (
  setup: Setup, basis: DeptBasis, months: readonly string[], split: readonly DeptMonthSplit[] | null, perf: readonly PerformanceMonth[] | null, at: Showrooms | null,
): MonthCharges[] => {
  const sold = (l: SplitPnlLine): number => (l.cells[setup.plan.selling] ?? 0) + (at ? l.cells.exhibition ?? 0 : 0);
  const base = basis === 'performance'
    ? new Map((perf ?? []).map((m) => [m.month, m.salesExServiceSen] as const))
    : bookedSalesExService(split ?? [], setup.service, sold);
  return chargesOf({ months, rates: ratesOf(setup), payees: payeesOf(setup), basis, base, opexBp: opexBpOf(setup, basis, base) });
};
const ratedRows = (setup: Setup, basis: DeptBasis): BetweenRow[] => betweenRows({
  charges: chargesOf({ months: ['nominal'], base: new Map([['nominal', 10_000]]), rates: ratesOf(setup), payees: payeesOf(setup), basis, opexBp: NO_OPEX }),
  rates: ratesOf(setup), selling: setup.plan.selling, trips: null,
});
const baseMap = (charges: readonly MonthCharges[]): Map<string, number> => new Map(charges.map((m) => [m.month, m.baseSen] as const));
const movedOf = (setup: Setup): ReadonlySet<string> => new Set(hasSetupDismantle(setup) ? setup.chargeAccounts.setupDismantle : []);
/** In Performance, merchandise at its rate in place of the terminal charges (「merchant charge … 以percentage算」). */
const merchandiseOf = (setup: Setup, basis: DeptBasis, charges: readonly MonthCharges[]): DeptMerchandise | null => {
  const a = setup.chargeAccounts;
  return basis === 'performance' && a.merchandise.length > 0 && a.merchandiseBp > 0 ? { codes: new Set(a.merchandise), bp: a.merchandiseBp, months: charges } : null;
};
/** In Performance, a company with no Operation department: operating and logistics at the month's rate in place of their bills,
    which leave every column (owner 2026-12-29); the money stands where it sells. */
const opexOf = (setup: Setup, basis: DeptBasis, paid: readonly MonthCharges[]): DeptOpex | null =>
  (basis === 'performance' && setup.operating ? deptOpexOf(setup.operating, paid) : null);
const operatingBody = (setup: Setup, basis: DeptBasis): (OpexRate & { accounts: string[] }) | null => {
  if (basis !== 'performance' || !setup.operating) return null;
  const { rateBp, above, account, also } = setup.operating.settings;
  return { rateBp, above, accounts: [account, ...also] };
};
/** The day the orders Performance counts were sold from, null where it counts every one (lib/old-orders.ts). */
const ordersFromOf = (setup: Setup, basis: DeptBasis): string | null => (basis === 'performance' ? setup.booksStart : null);
const columnsOf = (setup: Setup, at: Showrooms | null): DeptColumn[] => planColumns(planOf(setup, at).departments, hasSetupDismantle(setup));
const columnLabel = (k: DeptColumn): string => (k === 'setupDismantle' ? SETUP_DISMANTLE_LABEL : k === 'none' ? NONE_LABEL : DEPARTMENT_LABEL[k]);

const chartOf = (chart: readonly DeptAccount[]) => {
  const byCode = new Map(chart.map((a) => [a.account_code, a] as const));
  const payroll = payrollAccounts(chart);
  const mixed = new Set(chart.filter((a) => isMixedAccount(a, payroll)).map((a) => a.account_code));
  return { byCode, payroll, mixed };
};

const deptOfAccount = (a: DeptAccount | undefined, plan: DepartmentPlan): DeptKey | null => {
  const home = accountHome(a).dept;
  return home === 'none' || home === 'hire' ? null : resolveDept(home, plan);
};

/** The Overall P&L's estimates over a Department P&L's months (owner 2026-12-02, PR #6196): `shown`, and
    `lines`, each estimate's copies of the lines of the month it copies (acc/expense-estimates.ts), the
    commission release's as one line a month, dated as the release is (acc/commission-estimate.ts).
    `release`: the commission account so estimated and the months its bills stand in for, else null.
    `standInBills`: the commission account and, for each month no bill is keyed for yet, the bill its orders'
    Event Commission stands in with (on orders, owner 2026-12-08), else null. */
type Est = { shown: Estimate[]; lines: Leg[]; release: ReleaseInfo | null; standInBills: StandInBills | null };
type ReleaseInfo = { code: string; standIn: string[] };
type StandInBills = { code: string; byMonth: ReadonlyMap<string, number> };
const NO_ESTIMATES: Est = { shown: [], lines: [], release: null, standInBills: null };

async function estimatesOf(sb: any, companyId: number, ids: number[], setup: Setup, r: Range, release: ReleaseSource | null): Promise<{ ok: true; est: Est } | Failed> {
  const today = todayMyt();
  const rel = release ? await release(today) : null;
  const standInBills: StandInBills | null = rel?.ok && rel.read && rel.read.standInSen.size > 0 ? { code: rel.read.code, byMonth: rel.read.standInSen } : null;
  const months = monthsShownIn(r.from, r.to, today);
  if (months.length === 0) return { ok: true, est: { ...NO_ESTIMATES, standInBills } };
  const accounts = setup.chart.map((a) => ({ account_code: a.account_code, account_name: a.account_name, account_type: String(a.account_type ?? ''), section: a.section ?? null }));
  const all = await estimatesOn(dbSources(sb, companyId, ids, release), accounts, today);
  if (!all.ok) return { ok: false, what: 'estimates', reason: all.reason };
  const shown = all.estimates.filter((e) => months.includes(e.ym));
  const released = shown.filter((e) => e.release !== null);
  const releaseLines: Leg[] = released.map((e) => ({
    lineId: `est:${e.ym}:release`, accountCode: e.code, accountName: setup.chart.find((a) => a.account_code === e.code)?.account_name ?? null,
    day: lastDayOf(e.ym), debitSen: Math.max(e.sen, 0), creditSen: Math.max(-e.sen, 0), notes: null, docNo: null, sourceType: RELEASE_SOURCE,
  }));
  const info: ReleaseInfo | null = released.length === 0 ? null
    : { code: released[0]!.code, standIn: [...new Set(released.flatMap((e) => e.release?.standIn ?? []))].sort() };
  const copying = shown.filter((e) => e.release === null);
  const copied = [...new Set(copying.map((e) => copiedMonthOf(all.estimates, e)))].sort();
  if (copied.length === 0) return { ok: true, est: { shown, lines: releaseLines, release: info, standInBills } };
  const read = await readLegs(sb, companyId, [...new Set(copying.map((e) => e.code))], `${copied[0]}-01`, lastDayOf(copied[copied.length - 1]!));
  if (!read.ok) return { ok: false, what: 'ledger', reason: read.reason };
  const copies = estimateLines({ estimates: copying, all: all.estimates, copied: read.legs, teamOf: estimateTeamOf(accounts) });
  return { ok: true, est: { shown, lines: [...copies, ...releaseLines], release: info, standInBills } };
}
const estimateLinesOn = (est: Est, codes: Iterable<string>): Leg[] => {
  const on = new Set(codes);
  return est.lines.filter((l) => on.has(l.accountCode));
};
const estimatesOff = (est: Est, codes: readonly string[]): Est =>
  (codes.length === 0 ? est : { ...est, shown: est.shown.filter((e) => !codes.includes(e.code)), lines: est.lines.filter((l) => !codes.includes(l.accountCode)) });

async function splitPeriod(
  sb: any, companyId: number, pnl: PnlReport, setup: { chart: DeptAccount[]; plan: DepartmentPlan }, legs: readonly Leg[] | null, estimates: readonly Estimate[],
  place: Placer<Leg> | null, trade: boolean,
) {
  const { byCode, payroll, mixed } = chartOf(setup.chart);
  const { tradingIncome, costOfSales, otherIncome, expenses, taxation }: Record<PnlBlock, PnlReport['expenses']> = place ? linesToPlace(pnl, byCode, legs ?? []) : pnl;
  const needed = new Set<string>([
    ...expenses.filter((l) => place !== null || mixed.has(l.code)).map((l) => l.code), ...otherIncome.map((l) => l.code),
    ...(place ? [...tradingIncome, ...costOfSales, ...taxation].map((l) => l.code) : []),
  ]);
  let read: readonly Leg[] = legs ?? [];
  if (!legs) {
    const r = await readLegs(sb, companyId, [...needed], pnl.from, pnl.to);
    if (!r.ok) return { ok: false as const, reason: r.reason };
    read = r.legs;
  }
  const legsOf = new Map<string, Leg[]>();
  const copiesOf = new Map<string, Leg[]>();
  for (const l of read) {
    if (!needed.has(l.accountCode)) continue;
    legsOf.set(l.accountCode, [...(legsOf.get(l.accountCode) ?? []), l]);
    if (isEstimateLine(l.lineId)) copiesOf.set(l.accountCode, [...(copiesOf.get(l.accountCode) ?? []), l]);
  }
  const blocks = splitPnlLines({
    lines: { tradingIncome, costOfSales, otherIncome, expenses, taxation },
    chart: byCode, payroll, mixed, legsOf, plan: setup.plan, place, trade,
  });
  const est = splitEstimates({ estimates: estimatesByAccount(estimates), chart: byCode, payroll, mixed, legsOf: copiesOf, plan: setup.plan, place });
  return {
    ok: true as const,
    blocks: {
      ...blocks,
      expenses: blocks.expenses.map((l) => {
        const e = est.get(l.code);
        return e ? { ...l, est: e.cells, ...(Object.keys(e.units).length > 0 ? { estUnits: e.units } : {}) } : l;
      }),
    },
  };
}

const otherIncomeCodes = (setup: Setup): Set<string> =>
  new Set(setup.chart.filter((a) => ['OTHER INCOMES', 'EXTRA-ORDINARY INCOME'].includes(String(a.section ?? '').toUpperCase())).map((a) => a.account_code));
const blockOfAccount = (a: DeptAccount): PnlBlock | null => blockOfSection(a.section ?? defaultSectionFor(String(a.account_type ?? ''), a.account_code));
const isTrade = (block: PnlBlock | null): boolean => block === 'tradingIncome' || block === 'costOfSales';
const placedCodes = (setup: Setup): string[] => setup.chart.filter((a) => blockOfAccount(a) !== null && !isTrade(blockOfAccount(a))).map((a) => a.account_code);

/** Actual, the showrooms told apart (owner 2026-12-29, department-booked.ts): the orders behind the sales, purchases and stock,
    by place, the accounts of the first two and the stock's own. */
type TradeByPlace = { places: BookedPlaces; codes: ReadonlySet<string>; stock: StockAccounts };
async function tradeByPlace(
  env: any, companyId: number, src: ReportSources, setup: Setup, r: Pick<Range, 'from' | 'to'>, at: Showrooms, withStock: boolean,
): Promise<{ ok: true; trade: TradeByPlace } | Failed> {
  const [read, roles] = await Promise.all([readBookedOrders(env, { companyId, from: r.from, to: r.to, stock: withStock }), src.roles()]);
  if (!read.ok) return { ok: false, what: "showrooms' sales and purchases", reason: read.reason };
  const stockCodes = stockCodesOf(roles);
  return {
    ok: true,
    trade: {
      places: bookedPlaces(read.booked, at.placeOf),
      codes: new Set(setup.chart.filter((a) => isTrade(blockOfAccount(a)) && !stockCodes.has(a.account_code)).map((a) => a.account_code)),
      stock: Object.fromEntries(STOCK_BUCKETS.map((b) => [b, { opening: roles[STOCK_BUCKET_ROLES[b].opening], closing: roles[STOCK_BUCKET_ROLES[b].closing] }])) as StockAccounts,
    },
  };
}

const addedUp = <T extends { code: string; amountSen: number }>(lines: readonly T[]): T[] => {
  const by = new Map<string, T>();
  for (const l of lines) by.set(l.code, { ...l, amountSen: (by.get(l.code)?.amountSen ?? 0) + l.amountSen });
  return [...by.values()];
};
function linesToPlace(pnl: PnlReport, byCode: ReadonlyMap<string, DeptAccount>, legs: readonly Leg[]) {
  const out = {
    tradingIncome: [...pnl.tradingIncome], costOfSales: addedUp(pnl.costOfSales), otherIncome: [...pnl.otherIncome], expenses: [...pnl.expenses], taxation: [...pnl.taxation],
  };
  for (const code of new Set(legs.map((l) => l.accountCode))) {
    const account = byCode.get(code);
    const block = account ? blockOfAccount(account) : null;
    if (!account || !block || out[block].some((l) => l.code === code)) continue;
    out[block].push({ code, name: account.account_name ?? code, section: account.section ?? '', amountSen: 0 });
  }
  return out;
}
const standsIn = (setup: Setup, jes: ReadonlySet<string>): ((l: Leg) => boolean) => {
  const income = otherIncomeCodes(setup);
  return (l) => jes.size > 0 && l.docNo != null && jes.has(l.docNo) && income.has(l.accountCode);
};
function reportLess(report: PnlReport, left: readonly Leg[]): PnlReport {
  if (left.length === 0) return report;
  const by = new Map<string, number>();
  for (const l of left) by.set(l.accountCode, (by.get(l.accountCode) ?? 0) + l.debitSen - l.creditSen);
  return {
    ...report,
    otherIncome: report.otherIncome.map((x) => ({ ...x, amountSen: x.amountSen + (by.get(x.code) ?? 0) })),
    expenses: report.expenses.map((x) => ({ ...x, amountSen: x.amountSen - (by.get(x.code) ?? 0) })),
  };
}

const boothAccounts = (setup: Setup, basis: DeptBasis): string[] => {
  if (basis !== 'performance' || setup.plan.selling !== 'exhibition') return [];
  const moved = movedOf(setup);
  return setup.chart.filter((a) => a.pms_row === 'setup' && blockOfAccount(a) === 'expenses' && !moved.has(a.account_code)).map((a) => a.account_code).sort();
};
async function boothOf(c: any, companyId: number, accounts: readonly string[], r: Range): Promise<{ ok: true; booth: BoothSetupRead | null } | Failed> {
  if (accounts.length === 0) return { ok: true, booth: null };
  const read = await boothSetups(c.env, companyId, r.months[0]!, r.months[r.months.length - 1]!, todayMyt());
  return read.ok ? { ok: true, booth: { accounts, fairs: read.fairs, counted: read.counted } } : { ok: false, what: "fairs' set up", reason: read.reason };
}
async function boothLines(sb: any, companyId: number, booth: BoothSetupRead | null, legs: readonly Leg[]): Promise<{ ok: true; ids: ReadonlySet<string> } | Failed> {
  const on = booth ? legs.filter((l) => booth.accounts.includes(l.accountCode)).map((l) => l.lineId) : [];
  const tags = await chunkIn<Row>(on, (b, lo, hi) => sb.from('journal_entry_lines').select('id, project_id')
    .eq('company_id', companyId).in('id', b).order('id').range(lo, hi));
  if (tags.error) return { ok: false, what: "set up bills' fairs", reason: tags.error.message };
  return { ok: true, ids: new Set(tags.data.filter((t) => booth?.counted.has(Number(t.project_id))).map((t) => String(t.id))) };
}

type SplitRead = { ok: true; split: DeptMonthSplit[]; legs: Leg[]; place: Placer<Leg> | null; booth: DeptBoothSetup | null; closingProvisional: boolean };
async function splitMonths(
  sb: any, companyId: number, src: ReportSources, setup: Setup, r: Range, est: Est, leaveOut: ReadonlySet<string>, booth: BoothSetupRead | null, at: Showrooms | null,
  trade: TradeByPlace | null,
): Promise<SplitRead | Failed> {
  const { byCode, mixed } = chartOf(setup.chart);
  const codes = [...new Set([...mixed, ...otherIncomeCodes(setup), ...(booth?.accounts ?? []), ...(at ? placedCodes(setup) : []), ...(trade?.codes ?? [])])];
  const legsRes = await readLegs(sb, companyId, codes, r.from, r.to);
  if (!legsRes.ok) return { ok: false, what: 'ledger', reason: legsRes.reason };
  const billed = await boothLines(sb, companyId, booth, legsRes.legs);
  if (!billed.ok) return billed;
  const rebated = standsIn(setup, leaveOut);
  const out = (l: Leg): boolean => rebated(l) || billed.ids.has(l.lineId);
  const read = [...(trade ? cutByPlace(legsRes.legs, trade.codes, trade.places) : legsRes.legs), ...estimateLinesOn(est, codes)];
  const left = read.filter(out);
  const legs = read.filter((l) => !out(l));
  const placer = at ? await loadPlacer(sb, companyId, at, setup.showroomAccounts, legs) : null;
  if (placer && !placer.ok) return { ok: false, what: "showrooms' costs", reason: placer.reason };
  const place = placer ? placer.place : null;
  const split: DeptMonthSplit[] = [];
  let closingProvisional = false;
  for (const m of r.months) {
    const from = `${m}-01`;
    const to = monthEnd(from);
    const inMonth = (l: Leg): boolean => l.day >= from && l.day <= to;
    const mine = est.shown.filter((e) => e.ym === m);
    const p = await buildPnl(src, companyId, from, to, mine);
    if (!p.ok) return { ok: false, what: 'P&L', reason: `${m}: ${p.reason}` };
    const stock = trade ? stockByPlace(trade.places, from, to, trade.stock) : [];
    const sp = await splitPeriod(sb, companyId, reportLess(p.report, left.filter(inMonth)), setup, [...legs.filter(inMonth), ...stock], mine, place, trade !== null);
    if (!sp.ok) return { ok: false, what: 'ledger', reason: sp.reason };
    split.push({ month: m, blocks: sp.blocks });
    closingProvisional = p.report.stock.closingProvisional;
  }
  const bookedSen = left.filter((l) => billed.ids.has(l.lineId)).reduce((x, l) => x + l.debitSen - l.creditSen, 0);
  const onto = booth?.accounts[0] ?? null;
  return {
    ok: true, split, legs, place, closingProvisional,
    booth: booth && onto ? deptBoothSetup(booth.fairs, { code: onto, name: byCode.get(onto)?.account_name ?? onto }, bookedSen) : null,
  };
}

const withoutStock = (src: ReportSources): ReportSources => ({
  ...src,
  stockByBucket: async () => ({ ok: true, buckets: Object.fromEntries(STOCK_BUCKETS.map((b) => [b, 0])) as Record<StockBucket, number>, totalSen: 0 }),
});
type PerformanceRead = { ok: true; months: PerformanceMonth[]; by: ReadonlyMap<string, PerformanceMonth[]> | null } | { ok: false; reason: string };
async function performanceOf(sb: any, companyId: number, ids: number[], books: ReportSources, r: Range, at: Showrooms | null): Promise<PerformanceRead> {
  const first = r.months[0]!;
  const last = r.months[r.months.length - 1]!;
  const db = { ...perfDbSources(sb, companyId, ids), sums: books.sums, accounts: books.accounts };
  if (at) {
    return buildPerformanceMonthsBy(companyId, first, last, db, ['exhibition', 'showroom', ...at.units.map((u) => u.key)], (o) => {
      const p = at.placeOf({ ...o, company_id: companyId });
      return p.unit === null ? [p.dept] : [p.dept, p.unit];
    });
  }
  const p = await buildPerformanceMonths(companyId, first, last, db);
  return p.ok ? { ...p, by: null } : p;
}

const baseOfMonths = (months: readonly PerformanceMonth[]): Map<string, number> => new Map(months.map((m) => [m.month, m.salesExServiceSen] as const));
const bookedBase = (setup: Setup, split: readonly DeptMonthSplit[]) => (key: string): Map<string, number> =>
  bookedSalesExService(split, setup.service, (l) => (key === 'exhibition' ? l.cells.exhibition : l.units?.[key]) ?? 0);
function chargesByPlace(
  setup: Setup, r: Range, at: Showrooms, basis: DeptBasis, baseOf: (key: string) => ReadonlyMap<string, number>, companyBase: ReadonlyMap<string, number>,
): Map<string, MonthCharges[]> {
  const keys = ['exhibition', ...at.units.map((u) => u.key)];
  const out = shareCharges({
    months: r.months, rates: ratesOf(setup), payees: payeesOf(setup), basis, opexBp: opexBpOf(setup, basis, companyBase),
    places: keys.map((key) => ({ key, base: baseOf(key) })),
  });
  out.set('showroom', addCharges(at.units.map((u) => out.get(u.key) ?? [])));
  return out;
}

/** The monthly release the estimates stand for, by account and month (owner 2026-12-02): on orders the
    month's commission bills replace it as they replace the real release. */
function estimatedReleases(est: Est): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const l of est.lines) {
    if (!isRelease(l.sourceType)) continue;
    const by = out.get(l.accountCode) ?? new Map<string, number>();
    const m = l.day.slice(0, 7);
    by.set(m, (by.get(m) ?? 0) + l.debitSen - l.creditSen);
    out.set(l.accountCode, by);
  }
  return out;
}

const standInOf = (est: Est, code: string | null, m: PerformanceMonth): number =>
  (code !== null && est.standInBills?.code === code && Math.round(m.commission?.billSen ?? 0) === 0 ? est.standInBills.byMonth.get(m.month) ?? 0 : 0);

function deptOrders(dept: DeptKey, months: readonly PerformanceMonth[], setup: Setup, est: Est): DeptOrders {
  const bills = months.flatMap((m) => (m.commission ? [m.commission] : []));
  const first = bills.at(0);
  const released = estimatedReleases(est);
  const code = first?.code ?? [...released.keys()].sort().at(0) ?? est.standInBills?.code ?? null;
  const account = code === null ? undefined : setup.chart.find((a) => a.account_code === code);
  const here = code !== null && deptOfAccount(account, setup.plan) === dept;
  const estimateOf = (m: string): number => (code === null ? 0 : released.get(code)?.get(m) ?? 0);
  return {
    months: months.map((m) => ({
      month: m.month, groups: m.groups, orders: { counted: m.orders.counted, notDelivered: m.orders.notDelivered },
      commission: here && (m.commission || estimateOf(m.month) !== 0 || standInOf(est, code, m) !== 0)
        ? { billSen: m.commission?.billSen ?? 0, releaseSen: m.commission?.releaseSen ?? 0, estimateSen: estimateOf(m.month), standInSen: standInOf(est, code, m) }
        : null,
    })),
    commission: here ? {
      code,
      name: account?.account_name ?? first?.name ?? code,
      label: commissionLabel({
        code, name: first?.name ?? account?.account_name ?? null, months: [...new Set(bills.flatMap((b) => b.months))].sort(),
        billSen: bills.reduce((s, b) => s + b.billSen, 0), releaseSen: bills.reduce((s, b) => s + b.releaseSen, 0),
      }),
    } : null,
  };
}

async function operationOf(sb: any, companyId: number, setup: Setup, r: Range, lg: Extract<LogisticsPnlLoad, { ok: true }>, est: Est): Promise<{ ok: true; p: OperationPnl } | Failed> {
  const payroll = payrollAccounts(setup.chart);
  const opCodes = setup.chart.filter((a) => {
    const h = accountHome(a).dept;
    return String(a.account_type ?? '').toUpperCase() === 'EXPENSE' && (h === 'operation' || h === 'hire');
  }).map((a) => a.account_code);
  const codes = [...new Set([...payroll, ...opCodes])];
  const legsRes = await readLegs(sb, companyId, codes, r.from, r.to);
  if (!legsRes.ok) return { ok: false, what: 'ledger', reason: legsRes.reason };
  const copies = estimateLinesOn(est, codes);

  const sen = (rows: ReadonlyArray<{ key: string; sen: Record<string, number | null> }>, key: string): Record<string, number> => {
    const row = rows.find((x) => x.key === key);
    return Object.fromEntries(Object.entries(row?.sen ?? {}).map(([k, v]) => [k, Number(v ?? 0)]));
  };
  const logistics = new Map<string, LogisticsMonthIn>(lg.body.perMonth.map((m) => [m.month, {
    doValue: sen(m.rows, 'do_value'),
    doCount: { PG: m.dos.PG, KL: m.dos.KL, EM: m.dos.EM, SG: m.dos.SG },
    transportIncome: sen(m.rows, 'do_income'),
    fairIncome: sen(m.rows, 'fair_income'),
    net: sen(m.rows, 'net'),
    fairs: m.fairs.map((f) => ({ id: f.id, code: f.code, name: f.name, venue: f.venue, region: f.region, incomeSen: f.incomeSen, costSen: f.chargeSen + f.dismantleSen + f.transportSen })),
  }] as const));
  return {
    ok: true,
    p: buildOperationPnl({
      months: r.months,
      incomeBp: setup.operationIncomeBp,
      logistics,
      bills: lg.billLines,
      legs: [...legsRes.legs, ...copies],
      chart: new Map(setup.chart.map((a) => [a.account_code, a] as const)),
      payroll,
    }),
  };
}


/** Each supplier rebate rule of the company, read and estimated month by month
    (owner 2026-11-27: only for the selling department in Performance). */
type RebateRead = { rule: SupplierRebateRule; months: RebateMonth[]; displayLines: RebatePoLine[] };
async function rebatesOf(sb: any, companyId: number, setup: Setup, r: Range): Promise<{ ok: true; reads: RebateRead[] } | Failed> {
  const reads: RebateRead[] = [];
  for (const rule of setup.supplierRebates) {
    const got = await loadRebateInputs(sb, companyId, rule, countedFrom(r.from, setup.booksStart), r.to, true);
    if (!got.ok) return { ok: false, what: `${rule.label} rebates`, reason: got.reason };
    reads.push({
      rule,
      months: rebateMonths(rule, r.months, got.inputs.lines, got.inputs.notes, got.inputs.poLines),
      displayLines: displayPoLines(rule, got.inputs.poLines),
    });
  }
  return { ok: true, reads };
}
const wantsRebates = (setup: Setup, dept: Department, basis: DeptBasis): boolean =>
  basis === 'performance' && dept === setup.plan.selling && setup.supplierRebates.length > 0;

type Trips = { months: Map<string, number> | null; problem: string | null };
async function tripsOf(c: any, companyId: number, setup: Setup, r: Range, since: string | null): Promise<{ ok: true; trips: Trips } | { ok: false; res: Response }> {
  if (!hasSetupDismantle(setup)) return { ok: true, trips: { months: null, problem: null } };
  const lg = await loadLogisticsPnl(c, companyId, r.from, r.to, false);
  if (!lg.ok) return lg;
  return {
    ok: true,
    trips: {
      months: new Map(lg.body.perMonth.filter((m) => since === null || m.month >= since.slice(0, 7))
        .map((m) => [m.month, Number(m.rows.find((x) => x.key === 'sd_income')?.totalSen ?? 0)] as const)),
      problem: lg.body.fairsProblem ?? lg.body.tripsProblem ?? null,
    },
  };
}

type Placed = {
  at: Showrooms; place: Placer<Leg>; perf: ReadonlyMap<string, PerformanceMonth[]>; trade: TradeByPlace | null; charges: ReadonlyMap<string, MonthCharges[]>;
};
type Ctx = {
  setup: Setup; basis: DeptBasis; r: Range; split: DeptMonthSplit[]; legs: readonly Leg[]; perf: readonly PerformanceMonth[] | null;
  charges: MonthCharges[]; between: BetweenRow[]; rebates: readonly RebateRead[] | null; booth: DeptBoothSetup | null; est: Est; placed: Placed | null;
};
type Read = { ctx: Ctx; trips: Trips; closingProvisional: boolean };
async function readColumns(
  c: any, companyId: number, ids: number[], src: ReportSources, setup: Setup, r: Range, basis: DeptBasis,
  want: { rebates: boolean; trips: boolean; booth: boolean; showrooms: Showrooms | null },
): Promise<{ ok: true; read: Read } | { ok: false; res: Response }> {
  const sb = c.get('supabase');
  const at = want.showrooms;
  const onFairs = want.booth ? boothAccounts(setup, basis) : [];
  const [estR, credits, fairs, booked] = await Promise.all([
    estimatesOf(sb, companyId, ids, setup, r, releaseSourceOf(c, companyId)),
    basis === 'performance' ? loadRebateCreditJes(sb, companyId, setup.supplierRebates, r.from, r.to) : Promise.resolve({ ok: true as const, jes: new Set<string>() }),
    boothOf(c, companyId, onFairs, r),
    at && basis === 'actual' ? tradeByPlace(c.env, companyId, src, setup, r, at, true) : Promise.resolve(null),
  ]);
  if (!estR.ok) return { ok: false, res: fail(c, estR.what, estR.reason) };
  if (!credits.ok) return { ok: false, res: fail(c, 'rebate credit notes', credits.reason) };
  if (!fairs.ok) return { ok: false, res: fail(c, fairs.what, fairs.reason) };
  if (booked && !booked.ok) return { ok: false, res: fail(c, booked.what, booked.reason) };
  const est = estimatesOff(estR.est, onFairs);
  const trade = booked?.ok ? booked.trade : null;
  const [split, perf, reb, tr] = await Promise.all([
    splitMonths(sb, companyId, src, setup, r, est, credits.jes, fairs.booth, at, trade),
    basis === 'performance' ? performanceOf(sb, companyId, ids, src, r, at) : Promise.resolve(null),
    want.rebates && wantsRebates(setup, setup.plan.selling, basis) ? rebatesOf(sb, companyId, setup, r) : Promise.resolve(null),
    want.trips ? tripsOf(c, companyId, setup, r, basis === 'performance' ? setup.booksStart : null) : Promise.resolve(null),
  ]);
  if (!split.ok) return { ok: false, res: fail(c, split.what, split.reason) };
  if (perf && !perf.ok) return { ok: false, res: fail(c, 'Performance P&L', perf.reason) };
  if (reb && !reb.ok) return { ok: false, res: fail(c, reb.what, reb.reason) };
  if (tr && !tr.ok) return tr;
  const perfMonths = perf?.ok ? perf.months : null;
  const charges = chargesFor(setup, basis, r.months, split.split, perfMonths, at);
  const trips: Trips = tr?.ok ? tr.trips : { months: null, problem: null };
  const between = betweenRows({ charges, rates: ratesOf(setup), selling: setup.plan.selling, trips: trips.months });
  const by = (perf?.ok ? perf.by : null) ?? new Map<string, PerformanceMonth[]>();
  const baseOf = basis === 'performance' ? (key: string) => baseOfMonths(by.get(key) ?? []) : bookedBase(setup, split.split);
  const placed: Placed | null = at && split.place ? { at, place: split.place, perf: by, trade, charges: chargesByPlace(setup, r, at, basis, baseOf, baseMap(charges)) } : null;
  return {
    ok: true,
    read: {
      ctx: { setup, basis, r, split: split.split, legs: split.legs, perf: perfMonths, charges, between, rebates: reb?.ok ? reb.reads : null, booth: split.booth, est, placed },
      trips, closingProvisional: split.closingProvisional,
    },
  };
}

const ordersOnly = (months: readonly PerformanceMonth[]): DeptOrders => ({
  months: months.map((m) => ({ month: m.month, groups: m.groups, orders: { counted: m.orders.counted, notDelivered: m.orders.notDelivered }, commission: null })),
  commission: null,
});

function linesInput(ctx: Ctx, dept: DeptColumn, teams: GaTeams | null, unit: string | null): DeptLinesInput {
  const { setup, basis, placed } = ctx;
  const selling = dept === setup.plan.selling;
  const own = placed?.charges.get(unit ?? dept) ?? null;
  const common = selling && (unit === null || unit === OTHERS);
  const perf = own ? (placed?.perf.get(unit ?? dept) ?? []).map((m, i) => ({ ...m, commission: ctx.perf?.[i]?.commission ?? null })) : ctx.perf;
  return {
    dept, months: ctx.r.months, split: unit === null ? ctx.split : splitOfUnit(ctx.split, unit), moved: movedOf(setup),
    orders: (selling || own) && basis === 'performance' && perf ? (common ? deptOrders(setup.plan.selling, perf, setup, ctx.est) : ordersOnly(perf)) : null,
    merchandise: selling || own ? merchandiseOf(setup, basis, own ?? ctx.charges) : null,
    booth: selling ? ctx.booth : null,
    opex: opexOf(setup, basis, own ?? (selling ? ctx.charges : [])),
    between: own
      ? betweenRows({ charges: own, rates: ratesOf(setup), selling: selling ? setup.plan.selling : 'exhibition', trips: null }).filter((x) => x.payer === dept)
      : ctx.between,
    rebates: common && wantsRebates(setup, setup.plan.selling, basis) && ctx.rebates ? ctx.rebates.flatMap((x): RebateFigure[] => rebateFigures(x.rule, x.months)) : null,
    teams,
  };
}
const hasLines = (dl: DeptLines): boolean => Object.values(dl.blocks).some((b) => b.lines.length > 0 || b.figures.length > 0);
const boothBody = (b: DeptBoothSetup | null): { code: string } | null => (b ? { code: b.code } : null);
type CommissionCounted = { commissionBills: boolean; commissionStandIn: { code: string; months: string[] } | null };
const AS_BOOKED: CommissionCounted = { commissionBills: false, commissionStandIn: null };
function commissionOf(ctx: Ctx): CommissionCounted {
  if (ctx.basis !== 'performance' || !ctx.perf) return AS_BOOKED;
  const o = deptOrders(ctx.setup.plan.selling, ctx.perf, ctx.setup, ctx.est);
  if (!o.commission) return AS_BOOKED;
  const months = o.months.filter((m) => (m.commission?.standInSen ?? 0) !== 0).map((m) => m.month);
  return { commissionBills: true, commissionStandIn: months.length > 0 ? { code: o.commission.code, months } : null };
}
export const departmentsPlanHandler = async (c: any): Promise<Response> => {
  if (!canRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const b = basisOf(c);
  if (!b.ok) return b.res;
  const setup = await loadSetup(c.get('supabase'), co.companyId);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  const show = await showroomsFor(c, co.companyId, setup);
  return show.ok ? c.json(planBody(setup, show.at)) : show.res;
};

async function readLegs(sb: any, companyId: number, codes: readonly string[], from: string, to: string): Promise<{ ok: true; legs: Leg[] } | { ok: false; reason: string }> {
  const res = await wholeRead(chunkIn<Row>([...codes], (b, lo, hi) => withoutReversalPairs(sb.from('v_gl_entries')
    .select('line_id, account_code, account_name, entry_date, debit_sen, credit_sen, notes, je_no, source_type, source_doc_no')
    .eq('company_id', companyId).in('account_code', b).gte('entry_date', from).lte('entry_date', to).eq('posted', true))
    .order('line_id').range(lo, hi)));
  if (res.error) return { ok: false, reason: res.error.message };
  return {
    ok: true,
    legs: res.data.map((l) => ({
      lineId: String(l.line_id), accountCode: String(l.account_code), accountName: l.account_name == null ? null : String(l.account_name),
      day: String(l.entry_date).slice(0, 10), debitSen: Number(l.debit_sen ?? 0), creditSen: Number(l.credit_sen ?? 0),
      notes: l.notes == null ? null : String(l.notes), docNo: l.je_no == null ? null : String(l.je_no),
      sourceType: l.source_type == null ? null : String(l.source_type), sourceDocNo: l.source_doc_no == null ? null : String(l.source_doc_no),
    })),
  };
}

type StockLine = Extract<Awaited<ReturnType<typeof pnlStockLines>>, { ok: true }>['lines'][number];
/** The stock engine's opening and closing lines split by department and by place (owner 2026-12-29): a line the company nets to nothing
    still shows its places'. */
function stockSplit(setup: Setup, lines: readonly StockLine[], byPlace: readonly StockPart[], place: Placer<Leg> | null, trade: boolean): Array<StockLine & { parts: Array<SplitPart<Leg>> }> {
  const { byCode, payroll, mixed } = chartOf(setup.chart);
  const on = (l: StockLine) => (p: StockPart): boolean => p.accountCode === l.code && p.stock === l.stock;
  const unseen = byPlace.filter((p, i) => !lines.some((l) => on(l)(p)) && byPlace.findIndex((q) => q.accountCode === p.accountCode && q.stock === p.stock) === i)
    .map((p): StockLine => ({ code: p.accountCode, name: byCode.get(p.accountCode)?.account_name ?? p.accountCode, section: 'COST OF GOODS SOLD', amountSen: 0, stock: p.stock }));
  return [...lines, ...unseen].map((l) => ({
    ...l,
    parts: splitPnlLineParts({ block: 'costOfSales', code: l.code, amountSen: l.amountSen, chart: byCode, payroll, mixed, legs: byPlace.filter(on(l)), plan: setup.plan, itemize: false, place, trade }),
  }));
}

/** All departments (owner 2026-12-03): the Overall P&L's rows — every account on its tree — with a
    column per department and the Total. Each column is that department's own P&L added up over the
    months; the charges between departments are rows of their own, even in the Total. In Actual over
    several months the opening and closing stock are the range's, so the Total is the Overall P&L. */
export const departmentsAllHandler = async (c: any): Promise<Response> => {
  if (!canRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = rangeOf(c);
  if (!r.ok) return r.res;
  const b = basisOf(c);
  if (!b.ok) return b.res;
  const basis = b.basis;
  const sb = c.get('supabase');
  const companyId = co.companyId;
  const ids = allowedIds(c);
  const src = dbSources(sb, companyId, ids, null);
  const [setup, laid] = await Promise.all([loadSetup(sb, companyId), src.layout('pnl')]);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  if (!laid.ok) return fail(c, 'P&L layout', laid.reason);
  const show = await showroomsFor(c, companyId, setup);
  if (!show.ok) return show.res;
  const read = await readColumns(c, companyId, ids, src, setup, r, basis, { rebates: true, trips: true, booth: true, showrooms: show.at });
  if (!read.ok) return read.res;
  const { ctx, trips } = read.read;

  const columns = columnsOf(setup, show.at);
  const lines = new Map<DeptColumn, DeptLines>(columns.map((k) => [k, deptLines(linesInput(ctx, k, null, null))] as const));
  const none = deptLines(linesInput(ctx, 'none', null, null));
  if (hasLines(none)) { columns.push('none'); lines.set('none', none); }
  let stock: RangeStock | null = null;
  let closingProvisional = read.read.closingProvisional;
  if (basis === 'actual' && r.months.length > 1) {
    const st = await pnlStockLines(src, r.from, r.to);
    if (!st.ok) return fail(c, 'stock', st.reason);
    const { placed } = ctx;
    const byPlace = placed?.trade ? stockByPlace(placed.trade.places, r.from, r.to, placed.trade.stock) : [];
    stock = {
      codes: st.codes,
      lines: stockSplit(setup, st.lines, byPlace, placed?.place ?? null, placed?.trade != null).map((l) => ({ code: l.code, name: l.name, cells: addUpParts(l.parts, setup.plan).cells })),
    };
    closingProvisional = st.closingProvisional;
  }
  const figures = [...new Set((ctx.perf ?? []).flatMap((m) => m.groups.map((g) => orderFigureId(g.key))))];
  const atRate = opexOf(setup, basis, [])?.codes;
  const view = buildAllView({ columns, figures, lines, between: ctx.between, stock, moved: movedOf(setup), layout: laid.layout.blocks, companyId });
  return c.json({
    from: r.from, to: r.to, basis,
    ...planBody(setup, show.at),
    rates: ratesOf(setup),
    months: r.months,
    columns: columns.map((key) => ({ key, label: columnLabel(key) })),
    ...view,
    layoutAsOf: laid.asOf,
    base: Object.fromEntries(ctx.charges.map((m) => [m.month, m.baseSen] as const)),
    betweenRows: ctx.between,
    unassigned: { label: NONE_LABEL, lines: unassignedOf(ctx.split).filter((l) => !atRate?.has(l.code)) },
    logisticsProblem: trips.problem,
    stock: { closingProvisional },
    releaseEstimate: ctx.est.release,
    ...commissionOf(ctx),
    boothSetup: boothBody(ctx.booth),
    operating: operatingBody(setup, basis),
    ordersFrom: ordersFromOf(setup, basis),
  });
};

/** The Department P&L's Performance over whole months as All reads it, for the Forecast P&L's
    3-month averages (owner 2026-12-11, forecast-averages.ts): every column's own lines in All's
    order ('none' when it has lines), in each the codes its commission bills and merchandise sit
    on (the fairs' lines stand in for them) and the line each is on; the charges between departments
    as read and at a nominal base (so every rated row is there); the selling column, whether Setup &
    dismantle is one, each account's own column and the columns' labels. */
export type PerformanceColumns = {
  months: string[];
  selling: DeptKey;
  setupDismantle: boolean;
  columns: Array<{ key: DeptColumn; label: string; lines: DeptLines; skip: Set<string>; commission: string | null; merchandise: string | null }>;
  between: BetweenRow[];
  rated: BetweenRow[];
  homeOf: (code: string) => DeptColumn;
  labels: Array<{ key: DeptColumn; label: string }>;
  teams: GaTeams['parts'];
  rebates: Array<Pick<RebateRead, 'rule' | 'months'>>;
};
const gaTeamsOf = (ctx: Ctx, layout: LayoutItem[]): GaTeams => {
  const { byCode, payroll } = chartOf(ctx.setup.chart);
  const { placed } = ctx;
  const legs = placed ? ctx.legs.filter((l) => placed.place(l.accountCode, l, 'ga').dept === 'ga') : ctx.legs;
  return gaTeams({ months: ctx.r.months, legs, chart: byCode, payroll, plan: ctx.setup.plan, layout });
};
const teamPartsOf = (ctx: Ctx): GaTeams['parts'] => gaTeamsOf(ctx, []).parts;
export async function performanceColumnsOver(c: any, companyId: number, from: string, to: string): Promise<{ ok: true; read: PerformanceColumns } | { ok: false; res: Response }> {
  const sb = c.get('supabase');
  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return { ok: false, res: fail(c, setup.what, setup.reason) };
  const r: Range = { from, to, months: monthsBetween(from, to) };
  const ids = allowedIds(c);
  const read = await readColumns(c, companyId, ids, dbSources(sb, companyId, ids, null), setup, r, 'performance', { rebates: true, trips: true, booth: false, showrooms: null });
  if (!read.ok) return read;
  const { ctx } = read.read;
  const keys = columnsOf(setup, null);
  const columns = keys.map((key): PerformanceColumns['columns'][number] => {
    const input = linesInput(ctx, key, null, null);
    const commission = input.orders?.commission?.code ?? null;
    const merchandise = [...(input.merchandise?.codes ?? [])].sort();
    const skip = new Set<string>([...(commission ? [commission] : []), ...merchandise]);
    return { key, label: columnLabel(key), lines: deptLines(input), skip, commission, merchandise: merchandise[0] ?? null };
  });
  const none = deptLines(linesInput(ctx, 'none', null, null));
  if (hasLines(none)) columns.push({ key: 'none', label: columnLabel('none'), lines: none, skip: new Set(), commission: null, merchandise: null });
  const { byCode } = chartOf(setup.chart);
  const moved = movedOf(setup);
  return {
    ok: true,
    read: {
      months: r.months, selling: setup.plan.selling, setupDismantle: hasSetupDismantle(setup), columns, between: ctx.between,
      rated: ratedRows(setup, 'performance'),
      homeOf: (code) => (moved.has(code) ? 'setupDismantle' : deptOfAccount(byCode.get(code), setup.plan) ?? 'none'),
      labels: [...keys, 'none' as const].map((key) => ({ key, label: columnLabel(key) })),
      teams: teamPartsOf(ctx),
      rebates: (ctx.rebates ?? []).map(({ rule, months }) => ({ rule, months })),
    },
  };
}

/** The same for a company that sells in its showrooms and at fairs (owner 2026-12-28, forecast-place-averages.ts): the
    selling department told apart into Exhibition, each Showroom project and what names none, each place's orders its sales
    and cost; `sell`, those that sell, and the rates as that one department pays them; `opex`, the account and rates of the
    operating and logistics (department-opex.ts), null while as booked. Null with no Showroom project. */
export type PlaceColumns = {
  months: string[];
  columns: Array<{ key: string; label: string; lines: DeptLines }>;
  sell: string[];
  selling: DeptKey;
  rated: BetweenRow[];
  homeOf: (code: string) => string;
  service: string[];
  opex: ForecastPlaces['opex'];
  teams: GaTeams['parts'];
};
const keptShowroom = (setup: Setup, at: Showrooms, code: string): string | null => {
  const project = setup.showroomAccounts.get(code);
  return project === undefined ? null : at.unitOf.get(project) ?? OTHERS;
};
const placeKeysOf = (setup: Setup, at: Showrooms) => ({
  columns: [...columnsOf(setup, at), 'none' as const].flatMap((dept): Array<{ dept: DeptColumn; unit: string | null; key: string; label: string }> => (dept === setup.plan.selling
    ? at.units.map((u) => ({ dept, unit: u.key, ...u }))
    : [{ dept, unit: null, key: dept, label: columnLabel(dept) }])),
  sell: ['exhibition', ...at.units.map((u) => u.key).filter((key) => key !== OTHERS)],
});
export async function placeColumnsOver(c: any, companyId: number, from: string, to: string): Promise<{ ok: true; read: PlaceColumns | null } | { ok: false; res: Response }> {
  const sb = c.get('supabase');
  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return { ok: false, res: fail(c, setup.what, setup.reason) };
  const show = await showroomsFor(c, companyId, setup);
  if (!show.ok) return show;
  const { at } = show;
  if (!at) return { ok: true, read: null };
  const r: Range = { from, to, months: monthsBetween(from, to) };
  const ids = allowedIds(c);
  const src = withoutStock(dbSources(sb, companyId, ids, null));
  const read = await readColumns(c, companyId, ids, src, setup, r, 'performance', { rebates: false, trips: false, booth: false, showrooms: at });
  if (!read.ok) return read;
  const { ctx } = read.read;
  const { byCode } = chartOf(setup.chart);
  const moved = movedOf(setup);
  const homeOf = (code: string): string => {
    const keptTo = keptShowroom(setup, at, code);
    if (keptTo !== null) return keptTo;
    const home = moved.has(code) ? 'setupDismantle' : deptOfAccount(byCode.get(code), setup.plan) ?? 'none';
    return home === setup.plan.selling ? OTHERS : home;
  };
  const { columns, sell } = placeKeysOf(setup, at);
  return {
    ok: true,
    read: {
      months: r.months, columns: columns.map(({ dept, unit, key, label }) => ({ key, label, lines: deptLines(linesInput(ctx, dept, null, unit)) })), sell,
      selling: setup.plan.selling, rated: ratedRows(setup, 'performance'), homeOf, service: [...setup.service].sort(),
      opex: setup.operating && opexTermsOf(setup.operating), teams: teamPartsOf(ctx),
    },
  };
}
/** What a forecast by place may be typed for: its columns, and those among them that sell. Null for a company not told apart by
    place. */
export async function placeKeys(c: any, companyId: number): Promise<{ ok: true; places: { keys: string[]; sell: string[] } | null } | { ok: false; reason: string }> {
  const setup = await loadSetup(c.get('supabase'), companyId);
  if (!setup.ok) return { ok: false, reason: `${setup.what}: ${setup.reason}` };
  if (!sellsInShowrooms(setup.plan)) return { ok: true, places: null };
  const show = await loadShowroomsOf(c.env, companyId);
  if (!show.ok) return { ok: false, reason: `showrooms: ${show.reason}` };
  if (!show.at) return { ok: true, places: null };
  const { columns, sell } = placeKeysOf(setup, show.at);
  return { ok: true, places: { keys: columns.map((x) => x.key), sell } };
}

/** The Department P&L's Actual over whole months as All reads it, for the Forecast P&L's Actual by department (owner
    2026-12-21, scm/shared/forecast-departments.ts): every column's own lines in All's order ('none' among them), the
    rates of the charges between departments at a nominal base, each account's own column, the departments' labels and the
    service's sales accounts. The stock counts read as nothing: they are the selling department's whole, and each is a
    replay of every movement. `places`: where a company that sells in its showrooms sells (owner 2026-12-29), the selling
    department's columns told apart into them, those that sell and the showroom an account is kept to; null for any other,
    and with no `env` to read the showrooms through. */
export type ActualColumns = {
  months: string[];
  selling: DeptKey;
  columns: Array<{ key: string; lines: DeptLines }>;
  rated: BetweenRow[];
  homeOf: (code: string, block: PnlBlock) => DeptColumn;
  labels: Array<{ key: DeptColumn; label: string }>;
  service: string[];
  teams: GaTeams['parts'];
  places: { columns: Array<{ key: string; label: string }>; sell: string[]; keptTo: (code: string) => string | null } | null;
};
export async function actualColumnsOver(env: any, sb: any, companyId: number, from: string, to: string): Promise<{ ok: true; read: ActualColumns } | { ok: false; reason: string }> {
  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return { ok: false, reason: `${setup.what}: ${setup.reason}` };
  const show = env && sellsInShowrooms(setup.plan) ? await loadShowroomsOf(env, companyId) : { ok: true as const, at: null };
  if (!show.ok) return { ok: false, reason: `showrooms: ${show.reason}` };
  const { at } = show;
  const r: Range = { from, to, months: monthsBetween(from, to) };
  const src = withoutStock(dbSources(sb, companyId, [companyId], null));
  const [est, booked] = await Promise.all([
    estimatesOf(sb, companyId, [companyId], setup, r, null),
    at ? tradeByPlace(env, companyId, src, setup, r, at, false) : null,
  ]);
  if (!est.ok) return { ok: false, reason: `${est.what}: ${est.reason}` };
  if (booked && !booked.ok) return { ok: false, reason: `${booked.what}: ${booked.reason}` };
  const split = await splitMonths(sb, companyId, src, setup, r, est.est, new Set(), null, at, booked?.trade ?? null);
  if (!split.ok) return { ok: false, reason: `${split.what}: ${split.reason}` };
  const ctx: Ctx = {
    setup, basis: 'actual', r, split: split.split, legs: split.legs, perf: null, charges: [], between: [], rebates: null, booth: null, est: est.est, placed: null,
  };
  const keys: DeptColumn[] = [...columnsOf(setup, null), 'none'];
  const { byCode } = chartOf(setup.chart);
  const moved = movedOf(setup);
  const told = at ? placeKeysOf(setup, at) : null;
  const inside = told?.columns.filter((x) => x.dept === 'exhibition' || x.dept === setup.plan.selling);
  return {
    ok: true,
    read: {
      months: r.months, selling: setup.plan.selling,
      columns: (told?.columns ?? keys.map((dept) => ({ dept, unit: null, key: dept }))).map(({ dept, unit, key }) => ({ key, lines: deptLines(linesInput(ctx, dept, null, unit)) })),
      rated: ratedRows(setup, 'actual'),
      homeOf: (code, block) => (at && keptShowroom(setup, at, code) !== null ? setup.plan.selling : block === 'expenses' && moved.has(code) ? 'setupDismantle'
        : deptOfAccount(byCode.get(code), setup.plan) ?? resolveDept(PNL_BLOCKS.find((b) => b.block === block)!.fallback, setup.plan)),
      labels: keys.map((key) => ({ key, label: columnLabel(key) })),
      service: [...setup.service].sort(),
      teams: teamPartsOf(ctx),
      places: at && told && inside ? { columns: inside.map(({ key, label }) => ({ key, label })), sell: told.sell, keptTo: (code) => keptShowroom(setup, at, code) } : null,
    },
  };
}

/** The in-house setup and dismantle trips Setup & dismantle pays Logistics for, month by month: the one charge between
    departments with no rate. */
export async function tripChargesOver(c: any, companyId: number, from: string, to: string): Promise<{ ok: true; rows: BetweenRow[] } | { ok: false; res: Response }> {
  const setup = await loadSetup(c.get('supabase'), companyId);
  if (!setup.ok) return { ok: false, res: fail(c, setup.what, setup.reason) };
  const read = await tripsOf(c, companyId, setup, { from, to, months: monthsBetween(from, to) }, null);
  return read.ok ? { ok: true, rows: betweenRows({ charges: [], rates: ratesOf(setup), selling: setup.plan.selling, trips: read.trips.months }) } : read;
}

/** What the Forecast's Performance view may be typed for: the columns, the selling one, the one the
    fairs' setup & dismantle transport goes to (null: the selling one), and the estimates that are no account's. */
export async function forecastColumns(sb: any, companyId: number): Promise<
  { ok: true; keys: string[]; selling: string; setupDismantle: string | null; figures: string[] } | { ok: false; reason: string }
> {
  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return { ok: false, reason: `${setup.what}: ${setup.reason}` };
  return {
    ok: true,
    keys: [...columnsOf(setup, null), 'none'],
    selling: setup.plan.selling,
    setupDismantle: hasSetupDismantle(setup) ? 'setupDismantle' : null,
    figures: setup.supplierRebates.flatMap((r) => REBATE_KINDS.map((kind) => rebateKey(r.supplierCode, kind))),
  };
}

/** One column's own P&L month by month — any department, Setup & dismantle — the figures All adds
    up for it: its part of the books, on orders the selling department's sales and cost, what the
    other departments pay it and what it pays them. G&A shows its HQ teams under the payroll account.
    The Showroom told apart also has each showroom's own (`showrooms`: one tree, its figures by
    showroom and month), and the accounts Finance keeps to one showroom. */
export const departmentViewHandler = async (c: any): Promise<Response> => {
  if (!canRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = rangeOf(c);
  if (!r.ok) return r.res;
  const b = basisOf(c);
  if (!b.ok) return b.res;
  const sb = c.get('supabase');
  const companyId = co.companyId;
  const ids = allowedIds(c);
  const src = dbSources(sb, companyId, ids, null);
  const [setup, laid] = await Promise.all([loadSetup(sb, companyId), src.layout('pnl')]);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  if (!laid.ok) return fail(c, 'P&L layout', laid.reason);
  const d = String(c.req.query('d') ?? '');
  const show = await showroomsFor(c, companyId, setup);
  if (!show.ok) return show.res;
  const dept = columnsOf(setup, show.at).find((x) => x === d);
  if (!dept) return c.json({ error: 'bad_department', message: `${d || '(none)'} is not one of this company's departments.` }, 400);

  const selling = dept === setup.plan.selling;
  const read = await readColumns(c, companyId, ids, src, setup, r, b.basis, { rebates: selling, trips: dept === 'logistics' || dept === 'setupDismantle', booth: true, showrooms: show.at });
  if (!read.ok) return read.res;
  const { ctx, trips } = read.read;
  const { placed } = ctx;
  const ga = dept === 'ga' ? gaTeamsOf(ctx, Object.values(laid.layout.blocks).flat()) : null;
  const input = linesInput(ctx, dept, ga, null);
  const onOwnSales = placed?.charges.get(dept) ?? null;
  const layout = laid.layout.blocks;
  const view = buildDeptView({ ...input, basis: b.basis, layout, companyId, base: baseMap(onOwnSales ?? ctx.charges) });
  const showrooms = placed && selling ? buildShowroomsView({
    units: placed.at.units, lines: new Map(placed.at.units.map((u) => [u.key, deptLines(linesInput(ctx, dept, null, u.key))] as const)), whole: deptLines(input),
    months: r.months, bases: new Map(placed.at.units.map((u) => [u.key, baseMap(placed.charges.get(u.key) ?? [])] as const)), layout, companyId,
  }) : null;
  return c.json({
    from: r.from, to: r.to, label: columnLabel(dept), rates: ratesOf(setup), selling: onOwnSales ? dept : setup.plan.selling, ...view,
    layoutAsOf: laid.asOf,
    betweenRows: input.between.filter((x) => x.payer === dept || x.payee === dept),
    merchandiseAccounts: selling || onOwnSales ? setup.chargeAccounts.merchandise : [],
    rebateRules: selling ? setup.supplierRebates : null,
    teams: ga ? ga.teams : null,
    logisticsProblem: trips.problem,
    releaseEstimate: ctx.est.release,
    ...(selling ? commissionOf(ctx) : AS_BOOKED),
    boothSetup: boothBody(input.booth),
    operating: selling || onOwnSales ? operatingBody(setup, b.basis) : null,
    ordersFrom: ordersFromOf(setup, b.basis),
    showrooms: showrooms ? { ...showrooms, accounts: showroomAccountsOf(setup, placed!.at) } : null,
  });
};

const showroomAccountsOf = (setup: Setup, at: Showrooms): Array<{ code: string; name: string; showroom: string }> =>
  [...setup.showroomAccounts].map(([code, id]) => ({ code, name: setup.chart.find((a) => a.account_code === code)?.account_name ?? code, showroom: at.unitOf.get(id) ?? OTHERS }))
    .sort((a, b) => a.code.localeCompare(b.code));

export const departmentsOperationHandler = async (c: any): Promise<Response> => {
  if (!canRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = rangeOf(c);
  if (!r.ok) return r.res;
  const sb = c.get('supabase');
  const companyId = co.companyId;

  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  if (!setup.plan.departments.includes('operation')) {
    return c.json({ error: 'bad_department', message: "This company has no Operation department — its operation costs count in another." }, 400);
  }
  const est = await estimatesOf(sb, companyId, allowedIds(c), setup, r, null);
  if (!est.ok) return fail(c, est.what, est.reason);
  const lg = await loadLogisticsPnl(c, companyId, r.from, r.to, false);
  if (!lg.ok) return lg.res;
  const op = await operationOf(sb, companyId, setup, r, lg, est.est);
  if (!op.ok) return fail(c, op.what, op.reason);
  const labels: Record<string, string> = { ...MANPOWER_LABEL, ...OP_ROW_LABEL, recruitment: RECRUITMENT_LABEL };
  return c.json({
    from: r.from, to: r.to,
    ...op.p,
    rows: operationRows(setup.operationIncomeBp).map((x) => ({ ...x, label: x.label || labels[x.key as ManpowerRow | OpRow] || x.key })),
    regions: OP_REGIONS,
    logisticsIncomeBp: lg.body.doIncomeBp,
    logisticsProblem: lg.body.fairsProblem ?? lg.body.tripsProblem ?? null,
  });
};


/** The most accounts one read names (a block's every account). */
export const LINES_KEYS_MAX = 2000;
/** The most accounts a company keeps to one showroom. */
export const SHOWROOM_ACCOUNTS_MAX = 200;

/** One line behind a figure: a ledger line, the stock engine's opening or closing stock
    (the P&L's own, not a journal line), the commission on orders — a commission bill on
    the prepayment, in the month it pays for — a month's merchandise at its rate, an
    estimate of a monthly cost not recorded yet, one per account (team) and month (owner
    2026-12-02), a fair's booth set up on the day it starts (its own figure, its typed
    Forecast or the last same fair's), or on orders a sales order on the day it is dated, on no
    account. `sen` in the figure's sign; `wholeSen` the whole ledger line's, there when only part
    of it was bought for the orders this figure is of. `ref`: the journal it is in; `doc`: the
    document it is filed under, by its number or its words, and `document` the page that opens
    (acc/journal-refs.ts, owner 2026-12-29). */
export type DeptEntry = {
  id: string; month: string; day: string | null;
  accountCode: string; accountName: string | null;
  ref: string | null; doc: string | null; document: JournalDocument | null; text: string | null;
  dept: DeptColumn; team: GaTeam | null;
  sen: number; wholeSen?: number;
  source: 'ledger' | 'stock_opening' | 'stock_closing' | 'rest' | 'bill' | 'rate' | 'estimate' | 'stand_in' | 'order' | (typeof FAIR_SOURCE)[keyof typeof FAIR_SOURCE];
};
type LineRead = Omit<DeptEntry, 'document'>;
const foldEstimates = (lines: LineRead[]): LineRead[] => {
  const out: LineRead[] = [];
  const at = new Map<string, LineRead>();
  for (const l of lines) {
    if (l.source !== 'estimate') { out.push(l); continue; }
    const id = `est:${l.month}:${l.accountCode}:${l.team ?? ''}`;
    const cur = at.get(id);
    if (cur) { cur.sen += l.sen; continue; }
    const one: LineRead = { ...l, id, day: null, ref: null, text: null };
    at.set(id, one);
    out.push(one);
  }
  return out.filter((l) => l.source !== 'estimate' || l.sen !== 0);
};
const foldBooked = (lines: readonly LineRead[], wholeOf: ReadonlyMap<string, number>): LineRead[] => {
  const by = new Map<string, LineRead>();
  for (const l of lines) {
    const line = bookedPartOf(l.id)?.line;
    const id = line === undefined ? l.id : `${line}@${l.dept}`;
    const cur = by.get(id);
    by.set(id, cur ? { ...cur, sen: cur.sen + l.sen } : { ...l, id, ...(line === undefined ? {} : { wholeSen: wholeOf.get(line) }) });
  }
  return [...by.values()].map(({ wholeSen, ...l }) => (wholeSen === undefined || wholeSen === l.sen ? l : { ...l, wholeSen }));
};
type LinesBody = { lines: DeptEntry[]; totalSen: number };
const bodyOf = (lines: readonly LineRead[], refs: ReadonlyMap<string, Pick<DeptEntry, 'doc' | 'document'>>): LinesBody => {
  const at = (l: LineRead): string => l.day ?? (l.source === 'estimate' || l.source === 'stand_in' ? `${l.month}-32` : '');
  return {
    lines: [...lines].sort((a, b) => at(a).localeCompare(at(b)) || a.accountCode.localeCompare(b.accountCode) || a.id.localeCompare(b.id)).map((l) => {
      const f = l.ref ? refs.get(l.ref) : undefined;
      const order: JournalDocument | null = l.source === 'order' && l.doc ? { kind: 'SO', id: l.doc, number: l.doc } : null;
      return { ...l, doc: l.doc ?? f?.doc ?? null, document: order ?? f?.document ?? null };
    }),
    totalSen: lines.reduce((x, l) => x + l.sen, 0),
  };
};
const linesBody = async (sb: any, companyId: number, raw: LineRead[], journals: readonly JournalRefSource[]): Promise<{ ok: true; body: LinesBody } | { ok: false; reason: string }> => {
  const lines = foldEstimates(raw);
  const named = new Set(lines.flatMap((l) => l.ref ?? []));
  const filed = await resolveJournalRefs(sb, companyId, [...new Map(journals.filter((j) => named.has(j.jeNo)).map((j) => [j.jeNo, j])).values()]);
  return filed.ok ? { ok: true, body: bodyOf(lines, filed.refs) } : filed;
};
const legJournals = (legs: readonly Leg[]): JournalRefSource[] => legs.flatMap((l) => (l.docNo
  ? { jeNo: l.docNo, sourceType: l.sourceType ?? null, sourceDocNo: l.sourceDocNo ?? null, notes: l.notes } : []));
const orderLine = (o: OrderBehind): LineRead => ({
  id: `order:${o.doc}`, month: o.day.slice(0, 7), day: o.day, accountCode: '', accountName: null,
  ref: null, doc: o.doc, text: o.customer, dept: o.dept, team: null, sen: o.sen, source: 'order',
});
const entrySource = (lineId: string): 'ledger' | 'estimate' => (isEstimateLine(lineId) ? 'estimate' : 'ledger');

type LinesAsk = {
  companyId: number; setup: Setup; r: Range; basis: DeptBasis; est: Est; onFairs: string[]; show: Showrooms | null;
  view: 'dept' | 'ga' | 'all'; dept: DeptColumn | 'all'; units: readonly string[] | null;
};
async function linesOfBlock(
  c: any, ask: LinesAsk, { block, sign }: (typeof PNL_BLOCKS)[number], keys: readonly string[],
): Promise<Response | { lines: LineRead[]; journals: JournalRefSource[]; old: LineRead[] | null }> {
  const { companyId, setup, r, basis, est, onFairs, show, view, dept, units } = ask;
  const sb = c.get('supabase');
  const { byCode, payroll, mixed } = chartOf(setup.chart);
  const nameOf = (code: string): string | null => byCode.get(code)?.account_name ?? null;
  const moved = movedOf(setup);
  if (dept === 'setupDismantle' && block !== 'otherIncome') {
    const codes = block === 'expenses' ? keys.filter((k) => moved.has(k)) : [];
    if (codes.length === 0) return c.json({ error: 'bad_keys', message: "Name Setup & dismantle's fair transport accounts, or its other income." }, 400);
    const legs = await readLegs(sb, companyId, codes, r.from, r.to);
    if (!legs.ok) return fail(c, 'ledger', legs.reason);
    const booked = [...legs.legs, ...estimateLinesOn(est, codes)].filter((l) => l.debitSen !== l.creditSen).map((l): LineRead => ({
      id: l.lineId, month: l.day.slice(0, 7), day: l.day, accountCode: l.accountCode, accountName: l.accountName ?? nameOf(l.accountCode),
      ref: l.docNo, doc: null, text: l.notes, dept: 'setupDismantle', team: null, sen: l.debitSen - l.creditSen, source: entrySource(l.lineId),
    }));
    return { lines: booked, journals: legJournals(legs.legs), old: null };
  }
  const { selling } = setup.plan;
  const sells = (column: DeptColumn): boolean => basis === 'performance' && (column === selling || (show !== null && column === 'exhibition'));
  const onOrders = dept === 'all' ? basis === 'performance' : sells(dept);
  const common = (dept === 'all' || dept === selling) && (units === null || units.includes(OTHERS));
  const merch = onOrders && block === 'expenses' ? [...(merchandiseOf(setup, basis, [])?.codes ?? [])].sort() : [];
  const opex = block === 'expenses' ? opexOf(setup, basis, []) : null;
  const teamsApart = view === 'ga' && block === 'expenses';
  const teamKeys = new Set(teamsApart ? keys.filter((k) => k.startsWith('team:')) : []);
  const groups = new Set(keys.flatMap((k) => orderGroupOf(k) ?? []));
  const leftOut = (k: string): boolean => (isTrade(block)
    ? onOrders && (dept !== 'all' || sells(deptOfAccount(byCode.get(k), setup.plan) ?? selling))
    : dept !== 'all' && ((block === 'expenses' && moved.has(k)) || merch.includes(k)));
  const accountKeys = keys.filter((k) => !k.startsWith('team:') && !isRebateKey(k) && orderGroupOf(k) === null && !opex?.codes.has(k) && !leftOut(k));
  const asked = [...new Set([...accountKeys, ...(teamKeys.size > 0 ? [...payroll] : [])])];
  const rateLines: LineRead[] = [];
  let old: LineRead[] | null = null;
  if (onOrders && isTrade(block) && groups.size > 0) {
    const sold = await readOrdersBehind(sb, companyId, {
      from: r.from, to: r.to, groups, side: block === 'tradingIncome' ? 'salesSen' : 'cogsSen',
      placeOf: (o) => (show ? show.placeOf({ ...o, company_id: companyId }) : { dept: selling, unit: null }),
      here: (at) => (dept === 'all' || at.dept === dept) && (units === null || (at.unit !== null && units.includes(at.unit))),
    });
    if (!sold.ok) return fail(c, 'sales orders', sold.reason);
    rateLines.push(...sold.orders.map(orderLine));
    if (setup.booksStart !== null) old = sold.old.map(orderLine);
  }
  if (onOrders && common && block === 'otherIncome' && wantsRebates(setup, selling, basis) && keys.some(isRebateKey)) {
    const reb = await rebatesOf(sb, companyId, setup, r);
    if (!reb.ok) return fail(c, reb.what, reb.reason);
    for (const { rule, months, displayLines } of reb.reads) {
      for (const kind of ['sponsor', 'sales'] as const) {
        const key = rebateKey(rule.supplierCode, kind);
        if (!keys.includes(key)) continue;
        for (const m of months) {
          const sen = kind === 'sponsor' ? m.sponsorSen : m.salesSen;
          if (sen === 0) continue;
          rateLines.push({
            id: `${key}:${m.month}`, month: m.month, day: null, accountCode: rule.supplierCode, accountName: rebateName(rule, kind),
            ref: null, doc: null, text: rebateWorking(rule, m, kind), dept: selling, team: null, sen, source: 'rate',
          });
        }
      }
      const displayKey = rebateKey(rule.supplierCode, 'display');
      if (!keys.includes(displayKey)) continue;
      for (const l of displayLines) {
        rateLines.push({
          id: `${displayKey}:${l.id}`, month: l.month, day: l.day, accountCode: rule.supplierCode, accountName: rebateName(rule, 'display'),
          ref: null, doc: l.poNo, text: displayPoWorking(rule, l), dept: selling, team: null, sen: l.discountSen, source: 'rate',
        });
      }
    }
  }
  const merchAsked = merch.length > 0 && keys.includes(merch[0]!);
  const opexAsked = onOrders && opex !== null && keys.includes(opex.code);
  if (merchAsked || opexAsked) {
    const perf = await performanceOf(sb, companyId, allowedIds(c), dbSources(sb, companyId, allowedIds(c), null), r, show);
    if (!perf.ok) return fail(c, 'Performance P&L', perf.reason);
    const rate = (setup.chargeAccounts.merchandiseBp / 100).toFixed(2).replace(/\.?0+$/, '');
    const { by } = perf;
    const company = baseOfMonths(perf.months);
    const byPlace = show && by ? chargesByPlace(setup, r, show, basis, (key) => baseOfMonths(by.get(key) ?? []), company) : null;
    const paying: DeptColumn[] = dept !== 'all' ? [dept] : byPlace ? ['exhibition', selling] : [selling];
    for (const at of paying) {
      const charges = byPlace ? addCharges((units ?? [at]).map((k) => byPlace.get(k) ?? [])) : chargesFor(setup, basis, r.months, null, perf.months, show);
      const atRate = (code: string, name: string, m: MonthCharges, sen: number, text: string): LineRead => ({
        id: `rate:${code}:${m.month}${paying.length > 1 ? `:${at}` : ''}`, month: m.month, day: null, accountCode: code, accountName: name, ref: null, doc: null, text, dept: at, team: null, sen, source: 'rate',
      });
      for (const m of charges) {
        if (merchAsked && m.merchandise !== 0) rateLines.push(atRate(merch[0]!, 'Merchandise', m, m.merchandise, `${rate}% of the month's sales excluding service (${fmtMoneySen(m.baseSen)})`));
        if (opexAsked && m.opex !== 0) rateLines.push(atRate(opex.code, opex.name, m, m.opex, opexWorking(setup.operating!.settings, m.baseSen, company.get(m.month) ?? 0)));
      }
    }
  }
  if (asked.length === 0) return { lines: rateLines, journals: [], old };

  const fairs = await boothOf(c, companyId, block === 'expenses' && onFairs.some((k) => accountKeys.includes(k)) ? onFairs : [], r);
  if (!fairs.ok) return fail(c, fairs.what, fairs.reason);
  const { booth } = fairs;
  if (booth && (dept === 'all' || dept === selling) && accountKeys.includes(booth.accounts[0])) {
    for (const f of booth.fairs) {
      rateLines.push({
        id: `fair:${f.id}`, month: f.month, day: f.start, accountCode: booth.accounts[0], accountName: nameOf(booth.accounts[0]),
        ref: null, doc: null, text: f.name, dept: selling, team: null, sen: f.sen, source: FAIR_SOURCE[f.source],
      });
    }
  }

  let commission: { code: string; prepaid: string; bills: PrepaidLedgerLine[] } | null = null;
  if (onOrders && common && block === 'expenses') {
    const roles = await resolveRoles(sb, companyId);
    const code = roles.COMMISSION_EXPENSE;
    if (keys.includes(code) && deptOfAccount(byCode.get(code), setup.plan) === selling) {
      const pre = await loadPrepaidLines(sb, companyId, roles.COMMISSION_PREPAID);
      if (!pre.ok) return fail(c, 'commission bills', pre.reason);
      commission = { code, prepaid: roles.COMMISSION_PREPAID, bills: countedBills(pre.lines, setup.booksStart) };
    }
  }

  const periods = view === 'all' && basis === 'actual' && r.months.length > 1
    ? [{ from: r.from, to: r.to }]
    : r.months.map((m) => ({ from: `${m}-01`, to: monthEnd(`${m}-01`) }));
  const stock: Array<Awaited<ReturnType<typeof pnlStockLines>> & { ok: true }> = [];
  const src = dbSources(sb, companyId, allowedIds(c), null);
  const booked = show && basis === 'actual' && isTrade(block) ? await tradeByPlace(c.env, companyId, src, setup, r, show, true) : null;
  if (booked && !booked.ok) return fail(c, booked.what, booked.reason);
  const trade = booked?.ok ? booked.trade : null;
  if (block === 'costOfSales') {
    for (const p of periods) {
      const s = await pnlStockLines(src, p.from, p.to);
      if (!s.ok) return fail(c, 'stock', s.reason);
      stock.push(s);
    }
  }
  const stockCodes = new Set(stock.flatMap((s) => [...s.codes]));
  const ledgerCodes = asked.filter((k) => !stockCodes.has(k));
  const legsRes = await readLegs(sb, companyId, ledgerCodes, r.from, r.to);
  if (!legsRes.ok) return fail(c, 'ledger', legsRes.reason);
  const credits = basis === 'performance' && block === 'otherIncome'
    ? await loadRebateCreditJes(sb, companyId, setup.supplierRebates, r.from, r.to) : { ok: true as const, jes: new Set<string>() };
  if (!credits.ok) return fail(c, 'rebate credit notes', credits.reason);
  const ofFairs = await boothLines(sb, companyId, booth, legsRes.legs);
  if (!ofFairs.ok) return fail(c, ofFairs.what, ofFairs.reason);
  const rebated = standsIn(setup, credits.jes);
  const read = [...(trade ? cutByPlace(legsRes.legs, trade.codes, trade.places) : legsRes.legs), ...estimateLinesOn(est, ledgerCodes)]
    .filter((l) => !rebated(l) && !ofFairs.ids.has(l.lineId));
  const placer = show ? await loadPlacer(sb, companyId, show, setup.showroomAccounts, read) : null;
  if (placer && !placer.ok) return fail(c, "showrooms' costs", placer.reason);

  const lines: LineRead[] = [...rateLines];
  const counts = (part: SplitPart<Leg>, code: string): DeptColumn | null => {
    const column = block === 'expenses' && moved.has(code) ? 'setupDismantle' : partColumn(part, moved);
    if (dept === 'all' ? merch.includes(code) && sells(column) : column !== dept) return null;
    return units && (part.unit === null || !units.includes(part.unit)) ? null : column;
  };
  periods.forEach((p, i) => {
    const onStock = stockSplit(setup, (stock[i]?.lines ?? []).filter((x) => asked.includes(x.code)), trade ? stockByPlace(trade.places, p.from, p.to, trade.stock).filter((x) => asked.includes(x.accountCode)) : [], placer ? placer.place : null, trade !== null);
    for (const e of onStock) {
      const opening = e.stock === 'opening';
      const by = new Map<DeptColumn, number>();
      for (const part of e.parts) { const column = counts(part, e.code); if (column) by.set(column, (by.get(column) ?? 0) + part.sen); }
      for (const [column, sen] of by) {
        if (sen === 0) continue;
        lines.push({
          id: `stock:${p.from}:${e.code}:${e.stock}${by.size > 1 ? `:${column}` : ''}`, month: (opening ? p.from : p.to).slice(0, 7), day: opening ? p.from : p.to,
          accountCode: e.code, accountName: e.name, ref: null, doc: null,
          text: opening ? 'Opening stock (the stock engine)' : `Closing stock (the stock engine)${stock[i]!.closingProvisional ? ' — provisional until the month is closed' : ''}`,
          dept: column, team: null, sen, source: opening ? 'stock_opening' : 'stock_closing',
        });
      }
    }
    const legsOf = new Map<string, typeof read>();
    for (const l of read) if (l.day >= p.from && l.day <= p.to) legsOf.set(l.accountCode, [...(legsOf.get(l.accountCode) ?? []), l]);
    for (const code of ledgerCodes) {
      const billed = commission != null && code === commission.code;
      const legs = (legsOf.get(code) ?? []).filter((l) => !billed || !isRelease(l.sourceType));
      const amountSen = legs.reduce((x, l) => x + sign * (l.debitSen - l.creditSen), 0);
      const opened = placer ? legs.length > 0 : amountSen !== 0;
      const parts = opened ? splitPnlLineParts({ block, code, amountSen, chart: byCode, payroll, mixed, legs, plan: setup.plan, itemize: true, place: placer ? placer.place : null, trade: trade !== null }) : [];
      for (const part of parts) {
        const column = counts(part, code);
        if (!column) continue;
        const team = teamsApart && part.leg && payroll.has(code) ? gaTeamOf(byCode.get(code), part.leg.notes, setup.plan) : null;
        if (teamsApart && (team ? !teamKeys.has(`team:${team}`) : !accountKeys.includes(code))) continue;
        if (part.leg) {
          lines.push({
            id: part.leg.lineId, month: part.leg.day.slice(0, 7), day: part.leg.day, accountCode: code, accountName: part.leg.accountName ?? nameOf(code),
            ref: part.leg.docNo, doc: null, text: part.leg.notes, dept: column, team, sen: part.sen, source: entrySource(part.leg.lineId),
          });
        } else {
          lines.push({
            id: `rest:${p.from}:${code}`, month: p.to.slice(0, 7), day: null, accountCode: code, accountName: nameOf(code), ref: null, doc: null,
            text: 'Not on a ledger line', dept: column, team: null, sen: part.sen, source: 'rest',
          });
        }
      }
      if (billed) {
        const month = p.from.slice(0, 7);
        const bills = commission!.bills.filter((b) => b.month === month);
        bills.forEach((b, k) => lines.push({
          id: `bill:${month}:${b.jeNo}:${k}`, month, day: b.entryDate, accountCode: commission!.prepaid, accountName: nameOf(commission!.prepaid),
          ref: b.jeNo, doc: null, text: b.notes, dept: selling, team: null, sen: b.amountSen, source: 'bill',
        }));
        const standIn = est.standInBills?.code === code && Math.round(bills.reduce((t, b) => t + b.amountSen, 0)) === 0 ? est.standInBills.byMonth.get(month) ?? 0 : 0;
        if (standIn !== 0) {
          lines.push({
            id: `standin:${month}`, month, day: null, accountCode: code, accountName: nameOf(code), ref: null, doc: null,
            text: `Estimate, not posted: no commission bill is keyed for ${monthWord(month)} yet, so its orders' Event Commission amounts stand in`,
            dept: selling, team: null, sen: standIn, source: 'stand_in',
          });
        }
      }
    }
  });
  const billJournals = (commission?.bills ?? []).map((b): JournalRefSource => (
    { jeNo: b.jeNo, sourceType: b.sourceType, sourceDocNo: b.docNo === b.jeNo ? null : b.docNo, notes: b.notes }));
  const wholeOf = new Map(legsRes.legs.map((l) => [l.lineId, sign * (l.debitSen - l.creditSen)] as const));
  return { lines: trade ? foldBooked(lines, wholeOf) : lines, journals: [...legJournals(legsRes.legs), ...billJournals], old };
}

const ownBlockOf = (key: string, byCode: ReadonlyMap<string, DeptAccount>): PnlBlock | null => {
  if (key.startsWith('team:')) return 'expenses';
  if (isRebateKey(key)) return 'otherIncome';
  const account = byCode.get(key);
  return account ? blockOfAccount(account) : null;
};

/**
 * GET /departments/lines?view=dept|ga|all&dbasis=&from=&to=&block=&keys=…[&d=][&showrooms=]
 * The lines behind one figure — read and split by the rules that made the figure, so
 * they add up to it. `block`: the P&L block the figure is printed in; `keys`: the accounts
 * under the figure's row (one account, a category's, a block's). An account the layout has in
 * another block than its own (its chart section's) is read by its own block's rules, its
 * lines signed as the printed block reads.
 *   view=dept  a department's own page: the column `d` (a department, setupDismantle), each
 *              month read as the page reads it (its own opening and closing stock). In
 *              Performance the selling department's sales and cost of sales are its orders'
 *              (key order:<group>, one line an order; an account opens nothing there), its
 *              commission account's are its bills, not the release, its merchandise and its
 *              operating and logistics are each month's at their rate, and its booth set up
 *              each fair's in the month it starts, beside what is booked for no such fair;
 *              the fair transport accounts are Setup & dismantle's alone, as booked;
 *   view=ga    G&A's own page (d is G&A): as view=dept, but in its expenses a payroll line
 *              naming an HQ team is that team's (key team:<TEAM>), not its account's;
 *   view=all   a figure of All: as view=dept, `d` also none or all (the Total: every
 *              department's part); in Actual over several months the range's opening and
 *              closing stock, as All shows them.
 * `showrooms`: the Showroom told apart, only these of its units (a Showroom project's id,
 * others); left out, every one.
 * `oldOrders` in the reply: on a figure of orders, what the ones Finance marked as old, sold before
 * the day the books start (`soldBefore`), would have put in it, apart from its lines
 * (lib/old-orders.ts); null on any other figure, and for a company whose books have no start day.
 */
export const departmentLinesHandler = async (c: any): Promise<Response> => {
  if (!canRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = rangeOf(c);
  if (!r.ok) return r.res;
  const b = basisOf(c);
  if (!b.ok) return b.res;
  const view = String(c.req.query('view') ?? '');
  if (view !== 'dept' && view !== 'ga' && view !== 'all') return c.json({ error: 'bad_view', message: 'view is dept, ga or all.' }, 400);
  const keys = [...new Set(String(c.req.query('keys') ?? '').split(',').map((k) => k.trim()).filter(Boolean))];
  if (keys.length === 0 || keys.length > LINES_KEYS_MAX) return c.json({ error: 'bad_keys', message: `Name from 1 to ${LINES_KEYS_MAX} accounts.` }, 400);
  const sb = c.get('supabase');
  const companyId = co.companyId;
  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  const estR = keys.every((k) => orderGroupOf(k) !== null)
    ? { ok: true as const, est: NO_ESTIMATES } : await estimatesOf(sb, companyId, allowedIds(c), setup, r, releaseSourceOf(c, companyId));
  if (!estR.ok) return fail(c, estR.what, estR.reason);
  const onFairs = boothAccounts(setup, b.basis);
  const est = estimatesOff(estR.est, onFairs);

  const blockArg = String(c.req.query('block') ?? '');
  const block = PNL_BLOCKS.find((b) => b.block === blockArg)?.block;
  if (!block) return c.json({ error: 'bad_block', message: `block is one of ${PNL_BLOCKS.map((b) => b.block).join(', ')}.` }, 400);
  const d = view === 'ga' ? 'ga' : String(c.req.query('d') ?? '');
  const show = await showroomsFor(c, companyId, setup);
  if (!show.ok) return show.res;
  const dept: DeptColumn | 'all' | null = view === 'all' && (d === 'all' || d === 'none') ? d : columnsOf(setup, show.at).find((x) => x === d) ?? null;
  if (!dept) return c.json({ error: 'bad_department', message: `${d || '(none)'} is not one of this company's departments.` }, 400);
  const askedUnits = String(c.req.query('showrooms') ?? '').split(',').map((k) => k.trim()).filter(Boolean);
  const unknownUnit = askedUnits.find((k) => !show.at?.units.some((u) => u.key === k));
  if (unknownUnit !== undefined) return c.json({ error: 'bad_showroom', message: `${unknownUnit} is not one of this company's showrooms.` }, 400);
  const units = dept === setup.plan.selling && askedUnits.length > 0 ? askedUnits : null;

  const { byCode } = chartOf(setup.chart);
  const own = new Map(PNL_BLOCKS.map((x) => [x.block, [] as string[]] as const));
  for (const k of keys) own.get(ownBlockOf(k, byCode) ?? block)!.push(k);
  const ask: LinesAsk = { companyId, setup, r, basis: b.basis, est, onFairs, show: show.at, view, dept, units };
  const lines: LineRead[] = [];
  const journals: JournalRefSource[] = [];
  let old: LineRead[] | null = null;
  for (const def of PNL_BLOCKS) {
    const on = own.get(def.block)!;
    if (on.length === 0) continue;
    const got = await linesOfBlock(c, ask, def, on);
    if (got instanceof Response) return got;
    lines.push(...got.lines.map((l) => ({
      ...l, sen: senIn(l.sen, def.block, block), ...(l.wholeSen === undefined ? {} : { wholeSen: senIn(l.wholeSen, def.block, block) }),
    })));
    journals.push(...got.journals);
    old = got.old ?? old;
  }
  const out = await linesBody(sb, companyId, lines, journals);
  if (!out.ok) return fail(c, 'documents', out.reason);
  const oldOrders = old && setup.booksStart !== null ? { soldBefore: setup.booksStart, ...bodyOf(old, new Map()) } : null;
  return c.json({ ...out.body, releaseEstimate: est.release, oldOrders });
};

const bpOfPct = (pct: unknown): number | null => {
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  const bp = Math.round(pct * 100);
  return Math.abs(bp - pct * 100) < 1e-6 ? bp : null;
};
async function saveOperatingRates(c: any, companyId: number, rateBp: number, second: unknown): Promise<Response> {
  const asked = second as { sen?: unknown; pct?: unknown } | null | undefined;
  const sen = asked?.sen;
  const bp = bpOfPct(asked?.pct);
  if (asked !== null && (typeof sen !== 'number' || !Number.isSafeInteger(sen) || sen <= 0 || bp === null)) {
    return c.json({ error: 'bad_above', message: 'The second rate is an amount above 0 and a percentage from 0 to 100, two decimals at most; send above as null for one rate.' }, 400);
  }
  const above = asked === null ? null : { sen: sen as number, bp: bp! };
  const sb = c.get('supabase');
  const setup = await loadSetup(sb, companyId);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  if (!setup.operating) return c.json({ error: 'bad_dept', message: "This company has an Operation department: its rate is Operation's (operation)." }, 400);
  const saved = await savePerformanceRates(sb, companyId, { rateBp, above }, actorOf(c));
  if (!saved.ok) return c.json({ error: 'save_failed', message: 'The rate could not be saved — try again.', reason: saved.reason }, 500);
  return c.json({ ok: true, dept: 'operating', bp: rateBp, above });
}

export const saveDepartmentRateHandler = async (c: any): Promise<Response> => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) return c.json({ error: NO_RIGHT }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const dept = String(body?.dept ?? '');
  if (dept !== 'ga' && dept !== 'operation' && dept !== 'merchandise' && dept !== 'operating') {
    return c.json({ error: 'bad_dept', message: "The rate is G&A's (ga), Operation's (operation), merchandise's (merchandise) or, with no Operation department, operating and logistics' (operating)." }, 400);
  }
  const bp = bpOfPct(body?.pct);
  if (bp === null) return c.json({ error: 'bad_pct', message: 'The rate is a percentage from 0 to 100, two decimals at most.' }, 400);
  if (dept === 'operating') return saveOperatingRates(c, co.companyId, bp, body?.above);
  const sb = c.get('supabase');
  let change: Record<string, unknown>;
  if (dept === 'merchandise') {
    const cur = await sb.from('acc_department_settings').select('charges').eq('company_id', co.companyId).maybeSingle();
    if (cur.error) return c.json({ error: 'save_failed', message: 'The rate could not be saved — try again.', reason: cur.error.message }, 500);
    const raw = (cur.data as { charges?: unknown } | null)?.charges;
    change = { charges: { ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}), merchandiseBp: bp } };
  } else {
    change = { [dept === 'ga' ? 'ga_share_bp' : 'operation_income_bp']: bp };
  }
  const { error } = await sb.from('acc_department_settings').upsert(
    { company_id: co.companyId, ...change, updated_at: new Date().toISOString(), updated_by: actorOf(c) },
    { onConflict: 'company_id' },
  );
  if (error) return c.json({ error: 'save_failed', message: 'The rate could not be saved — try again.', reason: error.message }, 500);
  return c.json({ ok: true, dept, bp });
};

/** The company's supplier rebate rules, replaced whole (owner 2026-11-27: 「做设定框」 —
    Finance types the supplier's terms once; they live in the settings, never in the code).
    Finance's money right, like the rates; each rule's supplier is one of the company's. */
export const saveSupplierRebatesHandler = async (c: any): Promise<Response> => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) return c.json({ error: NO_RIGHT }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const read = readSupplierRebateRules(body?.rules);
  if (!read.ok) return c.json({ error: 'bad_rules', message: read.message }, 400);
  const sb = c.get('supabase');
  const codes = read.rules.map((r) => r.supplierCode);
  if (codes.length > 0) {
    const found = await sb.from('suppliers').select('code').eq('company_id', co.companyId).in('code', codes);
    if (found.error) return c.json({ error: 'save_failed', message: 'The rules could not be checked — try again.', reason: found.error.message }, 500);
    const known = new Set(((found.data ?? []) as Row[]).map((x) => String(x.code ?? '').trim().toUpperCase()));
    const missing = codes.filter((k) => !known.has(k));
    if (missing.length > 0) return c.json({ error: 'unknown_supplier', message: `${missing.join(', ')} is not a supplier of this company.` }, 400);
  }
  const { error } = await sb.from('acc_department_settings').upsert(
    { company_id: co.companyId, supplier_rebates: read.rules.length > 0 ? read.rules : null, updated_at: new Date().toISOString(), updated_by: actorOf(c) },
    { onConflict: 'company_id' },
  );
  if (error) return c.json({ error: 'save_failed', message: 'The rules could not be saved — try again.', reason: error.message }, 500);
  return c.json({ ok: true, rules: read.rules });
};

/** The accounts kept to one showroom, replaced whole (owner 2026-12-16: a showroom's rent in its own P&L): every line of such
    an account counts in that showroom unless it names another project. Finance's money right, like the rates; each account
    is an expense, other income or taxation account of the company, each showroom one of its Showroom projects. */
export const saveShowroomAccountsHandler = async (c: any): Promise<Response> => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) return c.json({ error: NO_RIGHT }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const raw = body?.accounts;
  if (!Array.isArray(raw) || raw.length > SHOWROOM_ACCOUNTS_MAX) return c.json({ error: 'bad_accounts', message: `Send the accounts as a list of at most ${SHOWROOM_ACCOUNTS_MAX}.` }, 400);
  const asked = (raw as Array<Row | null>).map((x) => ({ code: String(x?.code ?? '').trim().toUpperCase(), showroom: String(x?.showroom ?? '').trim() }));
  const twice = asked.find((x, i) => asked.findIndex((y) => y.code === x.code) !== i);
  if (twice) return c.json({ error: 'bad_accounts', message: `${twice.code || '(blank)'} is named twice: an account is kept to one showroom.` }, 400);
  const sb = c.get('supabase');
  const setup = await loadSetup(sb, co.companyId);
  if (!setup.ok) return fail(c, setup.what, setup.reason);
  const show = await showroomsFor(c, co.companyId, setup);
  if (!show.ok) return show.res;
  const showrooms = new Set((show.at?.units ?? []).map((u) => u.key).filter((k) => k !== OTHERS));
  const codes = new Set(placedCodes(setup));
  const badCode = asked.find((x) => !codes.has(x.code));
  if (badCode) return c.json({ error: 'unknown_account', message: `${badCode.code || '(blank)'} is not an expense or other income account of this company.` }, 400);
  const badRoom = asked.find((x) => !showrooms.has(x.showroom));
  if (badRoom) return c.json({ error: 'unknown_showroom', message: `Pick a showroom for ${badRoom.code}.` }, 400);
  const { error } = await sb.from('acc_department_settings').upsert(
    {
      company_id: co.companyId, showroom_accounts: asked.length > 0 ? Object.fromEntries(asked.map((x) => [x.code, Number(x.showroom)])) : null,
      updated_at: new Date().toISOString(), updated_by: actorOf(c),
    },
    { onConflict: 'company_id' },
  );
  if (error) return c.json({ error: 'save_failed', message: 'The accounts could not be saved — try again.', reason: error.message }, 500);
  return c.json({ ok: true, accounts: asked });
};
