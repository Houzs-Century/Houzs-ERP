// ----------------------------------------------------------------------------
// department-queries — the Department P&L (owner 2026-11-19: an Operation report =
// his "Operation PNL - Auto" sheet, a G&A report = admin, IT, legal and HQ; 2026-11-25:
// each department its own P&L on one basis — Actual, the sales invoices, or
// Performance, the sales orders — the selling department paying the others; owner 2026-12-03:
// All = the Overall P&L's accounts, a column per department, nothing spread; 2026-12-16:
// a company selling in its showrooms, showroom by showroom). Server:
// backend/src/scm/routes/acc-departments.ts; which department an amount belongs
// to: backend/src/scm/lib/department-rows.ts (the Chart of Accounts' Department
// column and the salary journal's team lines). Money in sen.
// ----------------------------------------------------------------------------

import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import type { OpexRate } from '../../shared/opex-rate';
import type { LaidNode, PnlBlock, PnlLaid } from '../../shared/report-laying';
import { authedFetch } from './authed-fetch';
import { FORECAST_SPLITS } from './forecast-queries';
import type { JournalDocument } from './journal-refs';
import { writeFailedAs } from './mutation-error';

/** A department a company can have, or — an expense account no department claims yet — none. */
export type Department = 'ga' | 'exhibition' | 'showroom' | 'operation' | 'logistics';
export type DeptKey = Department | 'none';

/** A department's page: its own P&L on the P&L's tree, with G&A's HQ teams, Operation's sheet
    beside, and Setup & dismantle (Logistics' branch) the fair transport. */
export type DeptViewKind = 'ga' | 'operation' | 'logistics' | 'setupDismantle' | 'dept';
/** Which sales the P&Ls stand on: the sales invoices (the books) or the sales orders by SO date. */
export type DeptBasis = 'actual' | 'performance';
/** A part of the Showroom (owner 2026-12-16): a Showroom project, by its id, or `others`, its money naming no showroom. */
export type ShowroomUnit = { key: string; label: string };
export const OTHERS = 'others';
/** The company's departments and the view each opens; Logistics' branch after it. `showrooms`: a
    company selling in its showrooms has them told apart, Others last; else null. */
export type DepartmentPlan = {
  departments: Array<{ key: Department; label: string; view: Exclude<DeptViewKind, 'setupDismantle'> }>;
  selling: Department;
  branches: Array<{ key: 'setupDismantle'; label: string; under: 'logistics' }>;
  showrooms: ShowroomUnit[] | null;
};
/** A department's column: a department, or Logistics' branch. */
export type DeptColumnKey = Department | 'setupDismantle';
/** What the selling department pays, each of its sales excluding service, in basis points. */
export type ChargeRates = { gaBp: number; operationBp: number; logisticsBp: number; setupDismantleBp: number; merchandiseBp: number };

/** A node of the P&L's own tree: each figure by column (All) or by month (a department's page). */
export type DeptNode = LaidNode;
export type DeptBlock = PnlBlock;
/** Per figure (an account, a team, a row) and month, the part that is an estimate, never posted: a monthly
    cost nothing is recorded for yet, at last month's amount (owner 2026-12-02), or the booth setup of a fair
    with no cost recorded yet (BoothSetup). */
export type Estimated = Partial<Record<string, Record<string, number>>>;
/** The commission estimated by its release instead (owner 2026-12-07): its account, and the months whose
    orders count at their Event Commission amounts, no commission bill keyed for them yet. */
export type ReleaseEstimate = { code: string; standIn: string[] };
/** On orders (owner 2026-12-08: 「commission还是空的」): the commission account and the months no commission bill
    is keyed for yet, their orders' Event Commission amounts standing in for the bill, an estimate. */
export type CommissionStandIn = { code: string; months: string[] };
/** On orders, in a company selling at fairs (owner 2026-12-16): the account that shows Project Overview's Setup of
    each fair in the month it starts, in place of the bills booked for those fairs; null where the booth setup is as booked. */
export type BoothSetup = { code: string };
/** On orders, in a company with no Operation department (owner 2026-12-29: 「应该是用percentage的16%， above 400k 14%」): the
    rates its operating and logistics are at, each place's on its own sales excluding service, and the accounts they stand in
    for, the first the one that shows them, each with the accounts under it. */
export type OperatingRate = OpexRate & { accounts: string[] };
/** On orders, in a company whose books start on a day (owner 2026-12-30): that day. The orders sold before it are not
    counted, nor the old ones keyed in again after it that Finance marked (OldOrders). Null: every order counts. */
export type OrdersFrom = string | null;

/** A charge between departments month by month (owner 2026-12-03): who pays it, who is paid, its
    rate of the month's sales excluding service (null: the in-house trips, priced trip by trip). */
export type BetweenRow = { id: string; label: string; payer: DeptColumnKey; payee: DeptColumnKey; bp: number | null; months: Record<string, number> };

/** A column of All: a department, Logistics' branch, or what no department claims yet. */
export type AllColumnKey = DeptColumnKey | 'none';
/** A column's P&L in a few figures; net = gross + other income - expenses + between - taxation. */
export type AllTotals = {
  tradingIncomeSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number; expensesSen: number;
  betweenSen: number; profitBeforeTaxSen: number; taxationSen: number; netProfitSen: number;
};
/** All departments (owner 2026-12-03: 「all department 就和overall 一样…就是每个account的 detail」): the
    Overall P&L's rows, a column per department, then the Total (`total`), each node's figures in
    `cells` by column; the charges between departments are rows of their own that come out even.
    In Actual the Total is the Overall P&L line by line. `commissionBills`: the commission counts at its
    bills in place of the release; false: as booked. */
export type DepartmentsAll = DepartmentPlan & {
  from: string; to: string; basis: DeptBasis; months: string[];
  layoutAsOf?: string;
  rates: ChargeRates;
  columns: Array<{ key: AllColumnKey; label: string }>;
  blocks: PnlLaid;
  between: DeptNode[];
  totals: Partial<Record<string, AllTotals>>;
  estimated: Partial<Record<string, Estimated>>;
  base: Record<string, number>;
  betweenRows: BetweenRow[];
  unassigned: { label: string; lines: Array<{ code: string; name: string; amountSen: number }> };
  logisticsProblem: string | null;
  stock: { closingProvisional: boolean };
  releaseEstimate: ReleaseEstimate | null;
  commissionBills: boolean;
  commissionStandIn: CommissionStandIn | null;
  boothSetup: BoothSetup | null;
  operating: OperatingRate | null;
  ordersFrom: OrdersFrom;
};

export type GaTeam = 'DIRECTOR OFFICE' | 'FINANCE' | 'HR' | 'IT' | 'MANAGEMENT' | 'OTHER';
/** G&A's HQ teams and the salary-journal lines each counts. */
export type GaTeams = Array<{ team: GaTeam; label: string; lines: Array<{ lineId: string; day: string; accountCode: string; notes: string | null; amountSen: number }> }>;

export type OpRegion = 'PG' | 'KL' | 'EM';
export type OpCells = Record<OpRegion, number>;
export type OpRowKind = 'line' | 'strong' | 'final';

/** How an amount behind an Operation figure was arrived at, where it is not simply its line's. */
export type OpHow =
  | { kind: 'shared'; wholeSen: number }
  | { kind: 'dos'; count: number }
  | { kind: 'rate'; baseSen: number; bp: number }
  | { kind: 'transport'; baseSen: number }
  | { kind: 'logistics'; netSen: number; fairIncomeSen: number }
  | { kind: 'fair'; incomeSen: number; costSen: number };
/** One amount behind an Operation figure — a ledger line, an Other Debtor bill line, a fair or
    a figure of the Logistics cost report — and what it put in which region of which month.
    Every row but the results is its lines added up (the server folds them so). */
export type OpLine = {
  id: string; row: string; month: string; cells: OpCells;
  src: 'ledger' | 'bill' | 'fair' | 'figure' | 'estimate';
  day: string | null; ref: string | null; accountCode: string | null; accountName: string | null;
  text: string | null; party: string | null; how: OpHow | null;
};
export type DepartmentsOperation = {
  from: string; to: string; months: string[]; incomeBp: number; logisticsIncomeBp: number;
  regions: Array<{ code: OpRegion; name: string }>;
  rows: Array<{ key: string; label: string; kind: OpRowKind; group: 'head' | 'gross' | 'expense' | 'expense_total' | 'result'; optional?: boolean }>;
  perMonth: Array<{ month: string; rows: Partial<Record<string, OpCells>>; dos: OpCells }>;
  lines: OpLine[];
  income: Array<{ lineId: string; billNo: string; billDate: string; debtorName: string; description: string | null; accountCode: string; accountName: string | null; amountSen: number; month: string; key: string; region: OpRegion }>;
  manpower: Array<{ lineId: string; day: string; accountCode: string; accountName: string | null; notes: string | null; amountSen: number; row: string; region: OpRegion | null; cells: OpCells }>;
  logisticsProblem: string | null;
};

/** A month of a P&L in a few figures. */
export type DeptMonth = {
  month: string; salesSen: number; costOfSalesSen: number; grossSen: number; otherIncomeSen: number; expensesSen: number; taxationSen: number;
  betweenSen: number; baseSen: number | null; netSen: number;
};
type OrdersCounted = { counted: number; notDelivered: number };

/** A figure's key on the showrooms' one tree: whose, and in which month. */
export const unitMonth = (unit: string, month: string): string => `${unit}|${month}`;
/** An account Finance keeps to one showroom, by that showroom's key. */
export type ShowroomAccount = { code: string; name: string; showroom: string };
/** The Showroom showroom by showroom (owner 2026-12-16: 「showroom PNL 我要可以单看一个showroom，或多个showroom」):
    one tree, every figure keyed `unitMonth`, so a page adds up the showrooms it is asked for. */
export type ShowroomsView = {
  units: ShowroomUnit[];
  tree: PnlLaid;
  between: DeptNode[];
  perMonth: Array<DeptMonth & { unit: string }>;
  orders: Partial<Record<string, OrdersCounted>>;
  estimated: Estimated;
  accounts: ShowroomAccount[];
};

/** One column's own P&L month by month — any department, Setup & dismantle — the same figures All
    adds up for its column: its part of the books (on orders, the selling department's sales and
    cost), the charges between departments signed (+ paid to it, - paid by it), its profit.
    `showrooms`: the Showroom, showroom by showroom; null on any other page. */
export type DepartmentView = {
  from: string; to: string; dept: DeptColumnKey; label: string; months: string[];
  layoutAsOf?: string;
  basis: DeptBasis;
  rates: ChargeRates;
  selling: Department;
  orders: OrdersCounted | null;
  perMonth: DeptMonth[];
  tree: PnlLaid;
  between: DeptNode[];
  betweenRows: BetweenRow[];
  merchandiseAccounts: string[];
  /** The selling department's supplier rebate rules (owner 2026-11-27); null on any other department. */
  rebateRules: SupplierRebateRule[] | null;
  teams: GaTeams | null;
  /** Keyed by account code, or team:<TEAM> on G&A (owner 2026-12-02). */
  estimated: Estimated;
  logisticsProblem: string | null;
  releaseEstimate: ReleaseEstimate | null;
  commissionBills: boolean;
  commissionStandIn: CommissionStandIn | null;
  boothSetup: BoothSetup | null;
  operating: OperatingRate | null;
  ordersFrom: OrdersFrom;
  showrooms: ShowroomsView | null;
};

/** A supplier rebate tier: from this month's base (in sen), this rate (in basis points). */
export type RebateTier = { fromSen: number; bp: number };
/** A supplier's rebate terms as Finance typed them on the Department P&L (server:
    backend/src/scm/lib/supplier-rebates.ts) — the sponsor rebate on purchases less the named
    products and accessories, the sales rebate by tier on purchases less the display sets. */
export type SupplierRebateRule = {
  supplierCode: string; label: string; sponsorBp: number; namedWords: string[]; accessoryWords: string[];
  salesTiers: RebateTier[]; displayDiscountBp: number;
};

/** One line behind a figure: a ledger line, the stock engine's opening / closing stock, a
    commission bill (the selling department's commission on orders, in the month the bill pays
    for), a month's merchandise at its rate, a supplier rebate's working, an estimate, a fair's
    booth setup on the day it starts (its own figure, its typed Forecast, the last same fair's), or
    a sales order's own sales or cost, under its customer's name.
    `sen` in the figure's sign; `wholeSen` the whole ledger line's, there when only part of it is
    this figure's. `ref`: the journal it is in; `doc`: the document it is filed under, by its
    number or its words, and `document` the page that opens. */
export type DeptEntry = {
  id: string; month: string; day: string | null; accountCode: string; accountName: string | null;
  ref: string | null; doc: string | null; document: JournalDocument | null; text: string | null; dept: AllColumnKey | 'all'; team: GaTeam | null;
  sen: number; wholeSen?: number;
  source: 'ledger' | 'stock_opening' | 'stock_closing' | 'rest' | 'bill' | 'rate' | 'estimate' | 'stand_in' | 'fair' | 'fair_forecast' | 'fair_last_event' | 'order';
};
/** What the orders Finance marked as old — sold before the day the books start, keyed in again after — would have put in a
    figure of orders: not in its lines, nor in its total. */
export type OldOrders = { soldBefore: string; lines: DeptEntry[]; totalSen: number };
/** `oldOrders`: null on a figure of no orders, and in a company whose books have no start day. */
export type DeptLines = { lines: DeptEntry[]; totalSen: number; releaseEstimate: ReleaseEstimate | null; oldOrders: OldOrders | null };
/** Which figure: the view (a department's page, G&A's page with its HQ teams, or All), the column
    (`all`: All's Total), the block, the months and the keys under the row (an account's code,
    team:<TEAM> on G&A, a rebate's figure, order:<group> of the orders' own). `showrooms`: only these parts of the
    Showroom; null: the whole column. */
export type DeptLinesAsk = {
  view: 'dept' | 'ga' | 'all'; basis: DeptBasis; d: AllColumnKey | 'all'; block: DeptBlock; from: string; to: string; keys: string[];
  showrooms: string[] | null;
};

const KEY = ['acc-events', 'departments'] as const;
export { KEY as DEPARTMENT_READS };

export const deptLinesQuery = (ask: DeptLinesAsk): string => {
  const q = new URLSearchParams({ view: ask.view, dbasis: ask.basis, from: ask.from, to: ask.to, block: ask.block });
  if (ask.view !== 'ga') q.set('d', ask.d);
  if (ask.showrooms) q.set('showrooms', ask.showrooms.join(','));
  q.set('keys', ask.keys.join(','));
  return q.toString();
};
/** The lines behind one figure, read when it is opened. */
export function useDepartmentLines(ask: DeptLinesAsk) {
  const qs = deptLinesQuery(ask);
  return useQuery({
    queryKey: [...KEY, 'lines', qs],
    queryFn: () => authedFetch<DeptLines>(`/acc-events/departments/lines?${qs}`),
    staleTime: 30_000,
  });
}

/** The departments a basis shows; the other basis' stay on screen while this one's are read. */
export function useDepartmentPlan(basis: DeptBasis) {
  return useQuery({
    queryKey: [...KEY, 'plan', basis],
    queryFn: () => authedFetch<DepartmentPlan>(`/acc-events/departments/plan?dbasis=${basis}`),
    staleTime: 60_000, placeholderData: keepPreviousData,
  });
}
export function useDepartmentView(dept: string, basis: DeptBasis, from: string, to: string, enabled: boolean) {
  return useQuery({
    queryKey: [...KEY, 'dept', dept, basis, from, to],
    queryFn: () => authedFetch<DepartmentView>(`/acc-events/departments/dept?d=${encodeURIComponent(dept)}&dbasis=${basis}&from=${from}&to=${to}`),
    staleTime: 30_000, enabled,
  });
}

const allPath = (basis: DeptBasis, from: string, to: string): string => `/acc-events/departments/all?dbasis=${basis}&from=${from}&to=${to}`;
export function useDepartmentsAll(basis: DeptBasis, from: string, to: string, enabled: boolean) {
  return useQuery({
    queryKey: [...KEY, 'all', basis, from, to],
    queryFn: () => authedFetch<DepartmentsAll>(allPath(basis, from, to)),
    staleTime: 30_000, enabled,
  });
}
const combineAll = (results: ReadonlyArray<{ data?: DepartmentsAll; isError: boolean; error: unknown }>) => {
  const data = results.map((r) => r.data);
  return { data, complete: data.length > 0 && data.every((d) => d !== undefined), error: results.find((r) => r.isError)?.error ?? null };
};
/** All departments for each period, a read each (the side-by-side table by month); `data` in the
    periods' order, complete once every read is in. */
export function useDepartmentsAllFor(basis: DeptBasis, periods: ReadonlyArray<{ from: string; to: string }>, enabled: boolean) {
  return useQueries({
    queries: periods.map((p) => ({
      queryKey: [...KEY, 'all', basis, p.from, p.to],
      queryFn: () => authedFetch<DepartmentsAll>(allPath(basis, p.from, p.to)),
      staleTime: 30_000, enabled, retry: retryUnlessClientError,
    })),
    combine: combineAll,
  });
}
export function useDepartmentsOperation(from: string, to: string, enabled: boolean) {
  return useQuery({
    queryKey: [...KEY, 'operation', from, to],
    queryFn: () => authedFetch<DepartmentsOperation>(`/acc-events/departments/operation?from=${from}&to=${to}`),
    staleTime: 30_000, enabled,
  });
}

const useReadAgain = (reads: ReadonlyArray<readonly string[]>) => {
  const qc = useQueryClient();
  return async (): Promise<void> => { await Promise.all(reads.map((queryKey) => qc.invalidateQueries({ queryKey }))); };
};
const SETTING_READS = [KEY, ...FORECAST_SPLITS] as const;
const useSettingSaved = () => useReadAgain(SETTING_READS);

/** G&A's share, Operation's rate or merchandise's, each of the sales excluding service, in percent. */
export type RateKey = 'ga' | 'operation' | 'merchandise';
export function useSaveDepartmentRate() {
  return useMutation({
    mutationFn: (body: { dept: RateKey; pct: number }) => authedFetch<{ ok: true }>('/acc-events/departments/rate', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: useSettingSaved(),
    onError: writeFailedAs('Rate not saved'),
  });
}

/** Operating and logistics' rate, and the one of a month above an amount in sen (null: one rate whatever the month sells). */
export function useSaveOperatingRate() {
  return useMutation({
    mutationFn: (rate: { pct: number; above: { sen: number; pct: number } | null }) =>
      authedFetch<{ ok: true }>('/acc-events/departments/rate', { method: 'PUT', body: JSON.stringify({ dept: 'operating', ...rate }) }),
    onSuccess: useSettingSaved(),
    onError: writeFailedAs('Rate not saved'),
  });
}

/** The company's supplier rebate rules, replaced whole (owner 2026-11-27: 「做设定框」). */
export function useSaveSupplierRebates() {
  return useMutation({
    mutationFn: (rules: SupplierRebateRule[]) =>
      authedFetch<{ ok: true; rules: SupplierRebateRule[] }>('/acc-events/departments/rebates', { method: 'PUT', body: JSON.stringify({ rules }) }),
    onSuccess: useSettingSaved(),
    onError: writeFailedAs('Supplier rebates not saved'),
  });
}

/** The accounts kept to one showroom, its rent say, replaced whole (owner 2026-12-16). */
export function useSaveShowroomAccounts() {
  return useMutation({
    mutationFn: (accounts: Array<Pick<ShowroomAccount, 'code' | 'showroom'>>) =>
      authedFetch<{ ok: true }>('/acc-events/departments/showroom-accounts', { method: 'PUT', body: JSON.stringify({ accounts }) }),
    onSuccess: useSettingSaved(),
    onError: writeFailedAs('Showroom accounts not saved'),
  });
}

const PERFORMANCE_READS = [...SETTING_READS, ['report-pnl-views'], ['finance-dashboard']] as const;
/** An order marked as old, so Performance leaves it out, or its mark taken away, so it counts again (owner 2026-12-30). */
export function useSaveOldOrder() {
  return useMutation({
    mutationFn: (mark: { docNo: string; old: boolean }) => authedFetch<{ ok: true }>('/acc-events/departments/old-orders', { method: 'PUT', body: JSON.stringify(mark) }),
    onSuccess: useReadAgain(PERFORMANCE_READS),
    onError: writeFailedAs('Order not changed'),
  });
}
