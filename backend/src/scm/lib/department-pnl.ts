// ----------------------------------------------------------------------------
// department-pnl — the Department P&L's arithmetic (owner 2026-11-19). Each
// department by its own method, nothing typed (「不要我填」):
//
//   THE SPLIT — every P&L line split across the company's departments as booked
//     (splitLine): what a department's own P&L reads its books from.
//
//   A DEPARTMENT (deptLines, buildDeptView) — its column of the split month by
//     month on the P&L's own tree, and the charges between departments as rows of
//     their own, + what it is paid, - what it pays (department-columns.ts). The
//     selling department on orders (Performance): sales and cost of sales are the
//     Performance P&L's own by product group, its commission the month's commission
//     bills in place of the release (owner 2026-11-25), merchandise at its rate in
//     place of the terminal charges, its fairs' booth set up in the month each starts
//     (department-booth-setup.ts), operating and logistics at the month's rate where the
//     company has no Operation (department-opex.ts), the supplier rebates under other
//     income. The fair transport goes whole to Setup & dismantle; G&A shows its HQ teams.
//
//   ALL (department-all.ts) — every department's column side by side on the
//     Overall P&L's rows (owner 2026-12-03: 「就和overall 一样…就是每个account的
//     detail」); in Actual its Total is the Overall P&L line by line.
//
//   OPERATION — the owner's "Operation PNL - Auto" sheet (Sept26 - Logistic &
//     Operation Cost.xlsx), by region PG | KL (Singapore goes out of KL) | SBH & SWK:
//       Delivery Order; 7% Income from Delivery Order (Finance's rate); Income:
//       Warehouse income ("WAREHOUSE CHARGES - <month>" bills, the warehouse billed back:
//       its rent, helpers and storekeeper), 2990 income
//       ("OPERATION CHARGES - <month>" bills to 2990), each in the month it names;
//       (-) Logistic Expense = the Logistics P&L's own Transport Income (3% of DO),
//       so the two reports agree; Gross Profit; Warehouse expenses — manpower by
//       the salary journal's team lines (a line naming a region is that region's,
//       else shared by the month's DO value), each Operation row of the Chart of
//       Accounts' Department column in its region, upkeep and insurance in the
//       month booked, as the books take them (owner 2026-12-03); Net Profit; Profit From Logistics = the Logistics P&L's net less its fair
//       income; Profit From Setup/Dismantle = each fair's transport income less its
//       in-house charge and outsourced transport; the net after both. Every amount
//       is booked by journal date; a recharge goes by the month it names.
//       The sheet's TOTAL Gross Profit left out the warehouse and 2990 income; here
//       a Total is always its regions added up.
//
//   G&A — admin, IT, legal and HQ (the owner's requirements, §3 Department P&L):
//     what G&A booked — the payroll lines of the HQ teams and every account the
//     Department column gives G&A — against its share of the sales (a charge).
// ----------------------------------------------------------------------------

import type { RegionCode } from './logistics-cost';
import { incomeRowOf, monthNamed, type BillLine, type IncomeRow, type Leg } from './logistics-pnl';
import { laidSum, layOutPnl, type LaidLine, type LaidNode, type LayoutBlocks, type LayoutItem, type PnlBlock, type PnlLaid } from '../../acc/report-layout';
import type { DeptBasis, MonthCharges } from './department-charges';
import { betweenCells, columnPart, type BetweenRow, type DeptColumn } from './department-columns';
import { fmtMoneySen } from '../shared/format';
import { boothSetupLabel, type DeptBoothSetup } from './department-booth-setup';
import type { DeptOpex } from './department-opex';
import type { RebateFigure } from './supplier-rebates';
import { isEstimateLine } from '../../acc/expense-estimates';
import {
  GA_TEAMS, GA_TEAM_LABEL, MANPOWER_ROWS, OP_REGION_CODES, OP_ROWS, accountHome, isSetupDismantleRecharge, lineHome, resolveDept,
  type DepartmentPlan, type DeptAccount, type DeptKey, type GaTeam, type LineHome, type ManpowerRow, type Nature, type OpRegion, type OpRow,
} from './department-rows';

const monthOf = (day: string): string => day.slice(0, 7);


/** A P&L line's figure per department of the company (and `none`), keyed by DeptKey. */
export type DeptCells = Partial<Record<DeptKey, number>>;

/** Per figure (an account, a team, a row) and month, the part of it that is an estimate, never
    posted: a monthly cost nothing is recorded for yet, at last month's amount (owner 2026-12-02,
    acc/expense-estimates.ts), or the booth set up of a fair with no figure of its own yet
    (department-booth-setup.ts). Only figures holding one are named. */
export type Estimated = Record<string, Record<string, number>>;
const addEstimate = (into: Estimated, key: string, month: string, sen: number): void => {
  if (sen === 0) return;
  const row = into[key] ?? (into[key] = {});
  row[month] = (row[month] ?? 0) + sen;
};
const keptEstimates = (e: Estimated, shown: (key: string, month: string) => boolean): Estimated => Object.fromEntries(
  Object.entries(e)
    .map(([key, byMonth]) => [key, Object.fromEntries(Object.entries(byMonth).filter(([m, v]) => v !== 0 && shown(key, m)))] as const)
    .filter(([, byMonth]) => Object.keys(byMonth).length > 0),
);
/** Everything estimated in a figure set, added up. */
export const estimatedSum = (e: Estimated): number =>
  Object.values(e).reduce((s, byMonth) => s + Object.values(byMonth).reduce((a, b) => a + b, 0), 0);
export const zeroDeptCells = (plan: DepartmentPlan): DeptCells =>
  Object.fromEntries([...plan.departments, 'none'].map((k) => [k, 0])) as DeptCells;

export type SplitLeg = { accountCode: string; notes: string | null; debitSen: number; creditSen: number };

/** The P&L's blocks, how each reads (debit- or credit-positive) and the nature of a
    line nothing else places: sales and cost of sales are the selling department's,
    other income and taxation G&A's; an expense nothing places is in no department yet. */
export type { PnlBlock };
export const PNL_BLOCKS: ReadonlyArray<{ block: PnlBlock; sign: 1 | -1; recharge: boolean; fallback: Nature | 'none' }> = [
  { block: 'tradingIncome', sign: -1, recharge: false, fallback: 'sales' },
  { block: 'costOfSales', sign: 1, recharge: false, fallback: 'sales' },
  { block: 'otherIncome', sign: -1, recharge: true, fallback: 'ga' },
  { block: 'expenses', sign: 1, recharge: false, fallback: 'none' },
  { block: 'taxation', sign: 1, recharge: false, fallback: 'ga' },
];

/** One part of a P&L line: the department it counts in and the leg it is — null for
    what the legs do not explain (a stock line, a line read whole). `setup`: a leg of an
    income line worded as a setup and dismantle charge, which Setup & dismantle carries
    where the company has the branch (department-columns.ts partColumn). */
export type SplitPart<L extends SplitLeg = SplitLeg> = { dept: DeptKey; unit: string | null; sen: number; leg: L | null; setup: boolean };

/** Where an amount counts: its department and, where the company's showrooms are told apart
    (owner 2026-12-16, department-showrooms.ts), which of the Showroom's (`unit`), else null. */
export type Place = { dept: DeptKey; unit: string | null };
/** Moves a line from the department its account and words give it to the place it is for: its account,
    the leg (null: what no leg explains), that department. */
export type Placer<L> = (code: string, leg: L | null, natural: DeptKey) => Place;

/**
 * What each department took of one P&L line, part by part. `sign` +1 reads a line
 * debit-positive (cost of sales, expenses, taxation), -1 credit-positive (income). A
 * line whose account mixes departments (a payroll or recruitment account, an income
 * account Other Debtor recharges land on) is split leg by leg; any other goes whole
 * to its account's department. A nature the company has no department for counts
 * where its plan folds it. Whatever the legs do not explain goes to the account's own
 * department, so the parts always add up to the line. `itemize`: hand back each leg of
 * a line that goes whole too (the lines a figure opens) — the departments' sums are
 * the same either way. `place`: moves each part on from that department, leg by leg.
 */
export function splitLineParts<L extends SplitLeg>(input: {
  amountSen: number; sign: 1 | -1; account: DeptAccount | undefined;
  legs: readonly L[] | undefined; payroll: boolean; recharge: boolean; mixed: boolean;
  fallback: Nature | 'none'; plan: DepartmentPlan; itemize: boolean;
  place: ((leg: L | null, natural: DeptKey) => Place) | null;
}): SplitPart<L>[] {
  const home = accountHome(input.account).dept;
  const own = resolveDept(home === 'none' || home === 'hire' ? input.fallback : home, input.plan);
  const byLeg = input.mixed || input.recharge;
  const at = (leg: L | null, natural: DeptKey): Place => (input.place ? input.place(leg, natural) : { dept: natural, unit: null });
  const parts: SplitPart<L>[] = [];
  let placed = 0;
  if (input.legs && (byLeg || input.itemize || input.place)) {
    for (const l of input.legs) {
      const sen = input.sign * (l.debitSen - l.creditSen);
      if (sen === 0) continue;
      let dept = own;
      if (byLeg) {
        const lh = lineHome(input.account, l.notes, { payroll: input.payroll, recharge: input.recharge }).dept;
        dept = resolveDept(lh === 'none' ? input.fallback : lh, input.plan);
      }
      parts.push({ ...at(l, dept), sen, leg: l, setup: input.recharge && isSetupDismantleRecharge(l.notes) });
      placed += sen;
    }
  }
  if (input.amountSen !== placed) parts.push({ ...at(null, own), sen: input.amountSen - placed, leg: null, setup: false });
  return parts;
}

/** What each department took of one P&L line: its parts added up by department. */
export function splitLine(input: Omit<Parameters<typeof splitLineParts>[0], 'itemize' | 'place'>): DeptCells {
  return addUpParts(splitLineParts({ ...input, itemize: false, place: null }), input.plan).cells;
}

/** One P&L line of a block as the Department P&L splits it, part by part. `trade`: whether sales and cost of sales are placed
    too, as on Actual (department-booked.ts); on orders each place's are its orders' own. */
export function splitPnlLineParts<L extends SplitLeg>(input: {
  block: PnlBlock; code: string; amountSen: number;
  chart: ReadonlyMap<string, DeptAccount>; payroll: ReadonlySet<string>; mixed: ReadonlySet<string>;
  legs: readonly L[] | undefined; plan: DepartmentPlan; itemize: boolean; place: Placer<L> | null; trade: boolean;
}): SplitPart<L>[] {
  const b = PNL_BLOCKS.find((x) => x.block === input.block)!;
  const place = b.fallback === 'sales' && !input.trade ? null : input.place;
  return splitLineParts({
    amountSen: input.amountSen, sign: b.sign, account: input.chart.get(input.code), legs: input.legs,
    payroll: input.block === 'expenses' && input.payroll.has(input.code), recharge: b.recharge,
    mixed: input.block === 'expenses' && input.mixed.has(input.code), fallback: b.fallback, plan: input.plan, itemize: input.itemize,
    place: place ? (leg, natural) => place(input.code, leg, natural) : null,
  });
}

/** A line's parts added up: by department, and the Showroom's by showroom (`units`; none where the
    company's showrooms are not told apart). */
export type SplitCells = { cells: DeptCells; units: Record<string, number> };
export function addUpParts(parts: ReadonlyArray<{ dept: DeptKey; unit: string | null; sen: number }>, plan: DepartmentPlan): SplitCells {
  const cells = zeroDeptCells(plan);
  const units: Record<string, number> = {};
  for (const p of parts) {
    cells[p.dept] = (cells[p.dept] ?? 0) + p.sen;
    if (p.unit !== null) units[p.unit] = (units[p.unit] ?? 0) + p.sen;
  }
  return { cells, units };
}

/** What each department took of each estimate of a month (owner 2026-12-02): split as its account's
    line is, by the lines the estimate copies (`legsOf`, those copies only). */
export function splitEstimates<L extends SplitLeg>(input: {
  estimates: ReadonlyArray<{ code: string; sen: number }>;
  chart: ReadonlyMap<string, DeptAccount>; payroll: ReadonlySet<string>; mixed: ReadonlySet<string>;
  legsOf: ReadonlyMap<string, readonly L[]>; plan: DepartmentPlan; place: Placer<L> | null;
}): Map<string, SplitCells> {
  return new Map(input.estimates.map((e) => [e.code, addUpParts(splitPnlLineParts({
    block: 'expenses', code: e.code, amountSen: e.sen, chart: input.chart, payroll: input.payroll, mixed: input.mixed,
    legs: input.legsOf.get(e.code), plan: input.plan, itemize: false, place: input.place, trade: false,
  }), input.plan)] as const));
}

/** Each P&L line of each block, split: the lines the P&L printed, their account, legs. A line's
    `setup` is the part of its cells worded as a setup and dismantle charge, its `units` the
    Showroom's part by showroom, each absent when none is; `trade` as for one line. */
export function splitPnlLines<L extends SplitLeg>(input: {
  lines: Record<PnlBlock, ReadonlyArray<{ code: string; name: string; amountSen: number }>>;
  chart: ReadonlyMap<string, DeptAccount>; payroll: ReadonlySet<string>; mixed: ReadonlySet<string>;
  legsOf: ReadonlyMap<string, readonly L[]>; plan: DepartmentPlan; place: Placer<L> | null; trade: boolean;
}): Record<PnlBlock, Array<SplitPnlLine & { amountSen: number }>> {
  const out = {} as Record<PnlBlock, Array<SplitPnlLine & { amountSen: number }>>;
  for (const { block } of PNL_BLOCKS) {
    out[block] = input.lines[block].map((l) => {
      const parts = splitPnlLineParts({
        block, code: l.code, amountSen: l.amountSen, chart: input.chart, payroll: input.payroll, mixed: input.mixed,
        legs: input.legsOf.get(l.code), plan: input.plan, itemize: false, place: input.place, trade: input.trade,
      });
      const { cells, units } = addUpParts(parts, input.plan);
      const setup: DeptCells = {};
      for (const p of parts) if (p.setup) setup[p.dept] = (setup[p.dept] ?? 0) + p.sen;
      return {
        code: l.code, name: l.name, amountSen: l.amountSen, cells,
        ...(Object.keys(units).length > 0 ? { units } : {}), ...(Object.keys(setup).length > 0 ? { setup } : {}),
      };
    });
  }
  return out;
}


export type OpCells = Record<OpRegion, number>;
const zeroOp = (): OpCells => ({ PG: 0, KL: 0, EM: 0 });
const opTotal = (c: OpCells): number => c.PG + c.KL + c.EM;
/** A Logistics region in the Operation sheet's columns: Singapore goes out of KL. */
export const opRegionOf = (r: RegionCode): OpRegion => (r === 'SG' ? 'KL' : r);
const fold = (by: Partial<Record<RegionCode, number>>): OpCells => {
  const out = zeroOp();
  for (const [r, v] of Object.entries(by) as Array<[RegionCode, number | null | undefined]>) out[opRegionOf(r)] += Number(v ?? 0);
  return out;
};

export type OpRowKey =
  | 'do_value' | 'do_income' | 'income_warehouse' | 'income_2990' | 'income_other' | 'logistic_expense' | 'gross'
  | ManpowerRow | 'recruitment' | OpRow | 'total_expense' | 'net' | 'logistics_net' | 'sd_net' | 'net_after';

/** The sheet's rows, in its order. `kind`: what the screen draws it as. */
export type OpRowGroup = 'head' | 'gross' | 'expense' | 'expense_total' | 'result';
/** The sheet's rows, in its order: `kind` = how the screen draws it, `group` = which
    rows add up into Gross Profit ('gross'), the warehouse block ('expense', its total
    'expense_total'), and the rows that stand alone. `optional`: drawn only when not nil. */
export function operationRows(incomeBp: number): Array<{ key: OpRowKey; label: string; kind: 'line' | 'strong' | 'final'; group: OpRowGroup; optional?: boolean }> {
  const pct = (bp: number) => (bp / 100).toFixed(2).replace(/\.?0+$/, '');
  return [
    { key: 'do_value', label: 'Delivery Order', kind: 'strong', group: 'head' },
    { key: 'do_income', label: `${pct(incomeBp)}% Income from Delivery Order`, kind: 'line', group: 'gross' },
    { key: 'income_warehouse', label: 'Income:- Warehouse income', kind: 'line', group: 'gross' },
    { key: 'income_2990', label: 'Income:- 2990 income', kind: 'line', group: 'gross' },
    { key: 'income_other', label: 'Income:- Other operation charges', kind: 'line', group: 'gross', optional: true },
    { key: 'logistic_expense', label: '(-) Logistic Expense', kind: 'line', group: 'gross' },
    { key: 'gross', label: 'Gross Profit / (Loss)', kind: 'strong', group: 'result' },
    ...MANPOWER_ROWS.map((key) => ({ key, label: '', kind: 'line' as const, group: 'expense' as const })),
    { key: 'recruitment', label: '', kind: 'line', group: 'expense', optional: true },
    ...OP_ROWS.map((key) => ({ key, label: '', kind: 'line' as const, group: 'expense' as const })),
    { key: 'total_expense', label: 'Total Warehouse Expenses', kind: 'strong', group: 'expense_total' },
    { key: 'net', label: 'Net Profit / (Loss)', kind: 'strong', group: 'result' },
    { key: 'logistics_net', label: 'Profit / (Loss) From Logistics', kind: 'line', group: 'result' },
    { key: 'sd_net', label: 'Profit / (Loss) From Setup/Dismantle', kind: 'line', group: 'result' },
    { key: 'net_after', label: 'Net Profit / (Loss) After Logistics & Setup/Dismantle', kind: 'final', group: 'result' },
  ];
}
const ROWS_OF = (group: OpRowGroup): OpRowKey[] => operationRows(0).filter((r) => r.group === group).map((r) => r.key);

/** One month of the Logistics P&L as the Operation sheet reads it. */
export type LogisticsMonthIn = {
  doValue: Partial<Record<RegionCode, number>>;
  doCount: Partial<Record<RegionCode, number>>;
  transportIncome: Partial<Record<RegionCode, number>>;
  fairIncome: Partial<Record<RegionCode, number>>;
  net: Partial<Record<RegionCode, number>>;
  fairs: ReadonlyArray<{ id: number; code: string | null; name: string; venue: string | null; region: RegionCode; incomeSen: number; costSen: number }>;
};

const CHARGES_ROW: Record<IncomeRow, 'income_2990' | 'income_other'> = { '2990': 'income_2990', houzs: 'income_other', conts: 'income_other', hookka: 'income_other' };

export type OpIncomeLine = BillLine & { month: string; key: 'income_warehouse' | 'income_2990' | 'income_other'; region: OpRegion };
export type OpManpowerLine = {
  lineId: string; day: string; accountCode: string; accountName: string | null; notes: string | null; amountSen: number;
  row: ManpowerRow; region: OpRegion | null; cells: OpCells;
};

/** How an amount behind an Operation figure was arrived at, where it is not simply its line's. */
export type OpHow =
  | { kind: 'shared'; wholeSen: number }
  | { kind: 'dos'; count: number }
  | { kind: 'rate'; baseSen: number; bp: number }
  | { kind: 'transport'; baseSen: number }
  | { kind: 'logistics'; netSen: number; fairIncomeSen: number }
  | { kind: 'fair'; incomeSen: number; costSen: number };

/** One amount behind a figure of the Operation sheet — a ledger line, an Other Debtor
    bill line, a fair or a figure of the Logistics cost report — and what it put in
    which region of which month. Every row but the results (Gross, Total Warehouse
    Expenses, Net, Net after) IS its lines added up. */
export type OpLine = {
  id: string; row: OpRowKey; month: string; cells: OpCells;
  src: 'ledger' | 'bill' | 'fair' | 'figure' | 'estimate';
  day: string | null;
  ref: string | null;
  accountCode: string | null; accountName: string | null;
  text: string | null;
  party: string | null;
  how: OpHow | null;
};

export type OperationInput = {
  months: readonly string[];
  incomeBp: number;
  logistics: ReadonlyMap<string, LogisticsMonthIn>;
  bills: readonly BillLine[];
  legs: readonly Leg[];
  chart: ReadonlyMap<string, DeptAccount>;
  payroll: ReadonlySet<string>;
};
export type OperationMonth = { month: string; rows: Record<OpRowKey, OpCells>; dos: OpCells };
export type OperationPnl = {
  months: string[];
  incomeBp: number;
  perMonth: OperationMonth[];
  lines: OpLine[];
  income: OpIncomeLine[];
  manpower: OpManpowerLine[];
};

/** A month's amount shared by the DOs' value in each region, in whole sen, the
    remainder to the largest shares; a month with no DO keeps it in KL. */
export function shareByValue(amountSen: number, weights: OpCells): OpCells {
  const w = OP_REGION_CODES.map((r) => Math.max(0, weights[r]));
  const sum = w.reduce((a, b) => a + b, 0);
  if (sum <= 0) return { ...zeroOp(), KL: amountSen };
  const raw = w.map((x) => (amountSen * x) / sum);
  const out = raw.map((x) => Math.trunc(x));
  let rest = amountSen - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => ({ i, frac: Math.abs(x - out[i]!) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (rest === 0) break;
    const step = Math.sign(rest);
    out[i]! += step;
    rest -= step;
  }
  return { PG: out[0]!, KL: out[1]!, EM: out[2]! };
}

const emptyRows = (): Record<OpRowKey, OpCells> =>
  Object.fromEntries(operationRows(0).map((r) => [r.key, zeroOp()])) as Record<OpRowKey, OpCells>;
const addInto = (into: OpCells, x: OpCells, sign = 1): void => { into.PG += sign * x.PG; into.KL += sign * x.KL; into.EM += sign * x.EM; };

export function buildOperationPnl(input: OperationInput): OperationPnl {
  const months = [...input.months];
  const inRange = new Set(months);
  const doValue = new Map(months.map((m) => [m, fold(input.logistics.get(m)?.doValue ?? {})] as const));
  const only = (region: OpRegion, sen: number): OpCells => ({ ...zeroOp(), [region]: sen });
  const lines: OpLine[] = [];
  const ledger = (l: Leg, row: OpRowKey, month: string, cells: OpCells, how: OpHow | null, id = `gl:${l.lineId}`): OpLine => ({
    id, row, month, cells, src: isEstimateLine(l.lineId) ? 'estimate' : 'ledger', day: l.day, ref: l.docNo, accountCode: l.accountCode, accountName: l.accountName, text: l.notes, party: null, how,
  });

  const income: OpIncomeLine[] = [];
  for (const b of input.bills) {
    const home = lineHome(undefined, b.description, { payroll: false, recharge: true });
    if (home.dept !== 'operation' || !home.income) continue;
    const month = monthNamed(b.description) ?? monthOf(b.billDate);
    if (!inRange.has(month)) continue;
    const key = home.income === 'warehouse' ? 'income_warehouse' : CHARGES_ROW[incomeRowOf(b.debtorName)];
    const region = home.region ?? 'KL';
    lines.push({
      id: `bill:${b.lineId}`, row: key, month, cells: only(region, b.amountSen), src: 'bill', day: b.billDate, ref: b.billNo,
      accountCode: b.accountCode || null, accountName: b.accountName, text: b.description, party: b.debtorName || null, how: null,
    });
    income.push({ ...b, month, key, region });
  }

  const manpower: OpManpowerLine[] = [];
  for (const l of input.legs) {
    const net = l.debitSen - l.creditSen;
    if (net === 0) continue;
    const account = input.chart.get(l.accountCode);
    const home: LineHome = lineHome(account, l.notes, { payroll: input.payroll.has(l.accountCode), recharge: false });
    if (home.dept !== 'operation' || home.row == null) continue;
    const month = monthOf(l.day);
    if ((MANPOWER_ROWS as readonly string[]).includes(home.row)) {
      if (!inRange.has(month)) continue;
      const row = home.row as ManpowerRow;
      const cells = home.region ? only(home.region, net) : shareByValue(net, doValue.get(month)!);
      lines.push(ledger(l, row, month, cells, home.region ? null : { kind: 'shared', wholeSen: net }));
      if (!isEstimateLine(l.lineId)) manpower.push({ lineId: l.lineId, day: l.day, accountCode: l.accountCode, accountName: l.accountName, notes: l.notes, amountSen: net, row, region: home.region, cells });
      continue;
    }
    const row = home.row as OpRow | 'recruitment';
    const region = home.region ?? 'KL';
    if (!inRange.has(month)) continue;
    lines.push(ledger(l, row, month, only(region, net), null));
  }

  for (const m of months) {
    const lg = input.logistics.get(m);
    const dv = doValue.get(m)!;
    const count = fold(lg?.doCount ?? {});
    const ti = fold(lg?.transportIncome ?? {});
    const lNet = fold(lg?.net ?? {});
    const lFair = fold(lg?.fairIncome ?? {});
    for (const r of OP_REGION_CODES) {
      const figure = (row: OpRowKey, sen: number, how: OpHow) => {
        if (sen === 0) return;
        lines.push({ id: `${row}:${m}:${r}`, row, month: m, cells: only(r, sen), src: 'figure', day: null, ref: null, accountCode: null, accountName: null, text: null, party: null, how });
      };
      figure('do_value', dv[r], { kind: 'dos', count: count[r] });
      figure('do_income', Math.round((dv[r] * input.incomeBp) / 10_000), { kind: 'rate', baseSen: dv[r], bp: input.incomeBp });
      figure('logistic_expense', -ti[r], { kind: 'transport', baseSen: dv[r] });
      figure('logistics_net', lNet[r] - lFair[r], { kind: 'logistics', netSen: lNet[r], fairIncomeSen: lFair[r] });
    }
    for (const f of lg?.fairs ?? []) {
      const sen = f.incomeSen - f.costSen;
      if (sen === 0) continue;
      lines.push({
        id: `fair:${m}:${f.id}`, row: 'sd_net', month: m, cells: only(opRegionOf(f.region), sen), src: 'fair', day: null, ref: f.code,
        accountCode: null, accountName: null, text: f.name, party: f.venue, how: { kind: 'fair', incomeSen: f.incomeSen, costSen: f.costSen },
      });
    }
  }

  const folded = foldEstimateLines(lines);
  const byMonth = new Map(months.map((m) => [m, emptyRows()] as const));
  for (const l of folded) addInto(byMonth.get(l.month)![l.row], l.cells);
  const perMonth: OperationMonth[] = months.map((m) => {
    const rows = byMonth.get(m)!;
    for (const k of ROWS_OF('gross')) addInto(rows.gross, rows[k]);
    for (const k of ROWS_OF('expense')) addInto(rows.total_expense, rows[k]);
    addInto(rows.net, rows.gross);
    addInto(rows.net, rows.total_expense, -1);
    for (const k of ['net', 'logistics_net', 'sd_net'] as const) addInto(rows.net_after, rows[k]);
    return { month: m, rows, dos: fold(input.logistics.get(m)?.doCount ?? {}) };
  });

  const order = new Map(operationRows(0).map((r, i) => [r.key, i] as const));
  const regionRank = (l: OpLine) => OP_REGION_CODES.findIndex((r) => l.cells[r] !== 0);
  folded.sort((a, b) => order.get(a.row)! - order.get(b.row)! || a.month.localeCompare(b.month) || (a.day ?? '').localeCompare(b.day ?? '')
    || regionRank(a) - regionRank(b) || a.id.localeCompare(b.id));
  manpower.sort((a, b) => a.day.localeCompare(b.day) || a.lineId.localeCompare(b.lineId));
  income.sort((a, b) => a.month.localeCompare(b.month) || a.billNo.localeCompare(b.billNo));
  return { months, incomeBp: input.incomeBp, perMonth, lines: folded, income, manpower };
}

/** An estimate's copied lines on one row, month and account as one line (owner 2026-12-02): the
    estimate, not the month it copies, is what the figure holds. */
function foldEstimateLines(lines: readonly OpLine[]): OpLine[] {
  const out: OpLine[] = [];
  const at = new Map<string, OpLine>();
  for (const l of lines) {
    if (l.src !== 'estimate') { out.push(l); continue; }
    const id = `est:${l.row}:${l.month}:${l.accountCode ?? ''}`;
    const cur = at.get(id);
    if (cur) { addInto(cur.cells, l.cells); continue; }
    const one: OpLine = { ...l, id, cells: { ...l.cells }, day: null, ref: null, text: null, party: null, how: null };
    at.set(id, one);
    out.push(one);
  }
  return out.filter((l) => l.src !== 'estimate' || OP_REGION_CODES.some((r) => l.cells[r] !== 0));
}

/** The Operation sheet's estimates by row and month, every region added up (owner 2026-12-02). */
export function opEstimated(p: Pick<OperationPnl, 'lines'>): Estimated {
  const out: Estimated = {};
  for (const l of p.lines) if (l.src === 'estimate') addEstimate(out, l.row, l.month, opTotal(l.cells));
  return keptEstimates(out, () => true);
}

/** A row's figure over months and regions — the screen's columns add the same way. */
export const opSum = (p: OperationPnl, key: OpRowKey, months: readonly string[] = p.months, regions: readonly OpRegion[] = OP_REGION_CODES): number =>
  p.perMonth.filter((m) => months.includes(m.month)).reduce((s, m) => s + regions.reduce((t, r) => t + m.rows[key][r], 0), 0);
export { opTotal };


/** G&A's HQ teams on its own page (the owner's requirements, §3 Department P&L): every payroll
    line naming an HQ team, by account and month, and the ledger lines each team counted for the
    screen to list. deptLines carves them out of the account's G&A part onto the team's row
    (key team:<TEAM>) where the tree places the payroll accounts (`onTree`), so the page adds up
    to G&A's column on All. */
export type GaTeams = {
  onTree: string;
  parts: Array<{ team: GaTeam; code: string; month: string; sen: number; estimate: boolean }>;
  teams: Array<{ team: GaTeam; label: string; lines: Array<{ lineId: string; day: string; accountCode: string; notes: string | null; amountSen: number }> }>;
};

/** An HQ team's row on G&A's page: the key it goes by and its name. */
export const gaTeamRow = (team: GaTeam): { key: string; label: string } => ({ key: `team:${team}`, label: `${GA_TEAM_LABEL[team]} · salary, EPF, SOCSO, EIS, allowance` });

/** The HQ team a payroll leg names, when the plan keeps it in G&A; else null. */
export function gaTeamOf(account: DeptAccount | undefined, notes: string | null, plan: DepartmentPlan): GaTeam | null {
  const home = lineHome(account, notes, { payroll: true, recharge: false });
  return home.dept === 'ga' && home.team && resolveDept('ga', plan) === 'ga' ? home.team : null;
}

export function gaTeams(input: {
  months: readonly string[]; legs: readonly Leg[]; chart: ReadonlyMap<string, DeptAccount>; payroll: ReadonlySet<string>;
  plan: DepartmentPlan; layout: readonly LayoutItem[];
}): GaTeams {
  const inRange = new Set(input.months);
  const parts: GaTeams['parts'] = [];
  const listed = new Map<GaTeam, GaTeams['teams'][number]['lines']>();
  for (const l of input.legs) {
    if (!input.payroll.has(l.accountCode)) continue;
    const month = monthOf(l.day);
    const sen = l.debitSen - l.creditSen;
    if (!inRange.has(month) || sen === 0) continue;
    const team = gaTeamOf(input.chart.get(l.accountCode), l.notes, input.plan);
    if (!team) continue;
    const estimate = isEstimateLine(l.lineId);
    parts.push({ team, code: l.accountCode, month, sen, estimate });
    if (estimate) continue;
    const ls = listed.get(team) ?? [];
    ls.push({ lineId: l.lineId, day: l.day, accountCode: l.accountCode, notes: l.notes, amountSen: sen });
    listed.set(team, ls);
  }
  const placedCodes = new Set<string>();
  const walk = (items: readonly LayoutItem[]) => {
    for (const it of items) {
      if (it.kind === 'account' && it.code) placedCodes.add(it.code);
      if (it.kind === 'category') walk(it.children);
    }
  };
  walk(input.layout);
  const sortedPayroll = [...input.payroll].sort();
  const onTree = sortedPayroll.find((c) => placedCodes.has(c)) ?? (sortedPayroll.length > 0 ? sortedPayroll[0]! : 'PAYROLL');
  const teams = GA_TEAMS.filter((t) => listed.has(t)).map((t) => ({
    team: t, label: GA_TEAM_LABEL[t], lines: listed.get(t)!.sort((a, b) => a.day.localeCompare(b.day) || a.lineId.localeCompare(b.lineId)),
  }));
  return { onTree, parts, teams };
}


/** A P&L line split by department; its `est` is the part of its cells that is an estimate (owner
    2026-12-02), its `setup` the part worded as a setup and dismantle charge (owner 2026-12-08), its
    `units` the Showroom's part by showroom and `estUnits` that part's estimates (owner 2026-12-16),
    each absent when it holds none. */
export type SplitPnlLine = {
  code: string; name: string; cells: DeptCells; est?: DeptCells; setup?: DeptCells;
  units?: Record<string, number>; estUnits?: Record<string, number>;
};
/** A month of the books split by department. */
export type DeptMonthSplit = { month: string; blocks: Record<PnlBlock, readonly SplitPnlLine[]> };
export type DeptViewMonth = {
  month: string; salesSen: number; costOfSalesSen: number; grossSen: number; otherIncomeSen: number;
  expensesSen: number; taxationSen: number;
  betweenSen: number;
  baseSen: number | null;
  netSen: number;
};
export type DeptView = {
  dept: DeptColumn; basis: DeptBasis; months: string[]; perMonth: DeptViewMonth[]; tree: PnlLaid;
  between: LaidNode[];
  orders: { counted: number; notDelivered: number } | null;
  estimated: Estimated;
};

/** One month of the Performance P&L as a department on orders reads it: the product
    groups' sales and cost, the orders, and the commission account's bills for the month
    against what the monthly release booked on it (acc/performance-commission.ts). */
export type OrdersMonthIn = {
  month: string;
  groups: ReadonlyArray<{ key: string; label: string; salesSen: number; cogsSen: number }>;
  orders: { counted: number; notDelivered: number };
  /** `estimateSen`: the release an estimate stands for in the month (owner 2026-12-02), replaced with the real one.
      `standInSen`: a month no commission bill is keyed for yet, the bill its orders' Event Commission stands in
      with (owner 2026-12-08: 「commission还是空的」), an estimate; 0 once a bill is keyed. */
  commission: { billSen: number; releaseSen: number; estimateSen: number; standInSen: number } | null;
};
export type DeptOrders = {
  months: readonly OrdersMonthIn[];
  /** The commission account when it counts in this department: its line reads each month's
      bills in place of the release, as the Performance P&L does (「要包括commission」). */
  commission: { code: string; name: string; label: string } | null;
};

/** The selling department's merchandise on orders: its rate of each month's sales excluding
    service in place of the terminal charges it names (「merchant charge … 以percentage算」). */
export type DeptMerchandise = { codes: ReadonlySet<string>; bp: number; months: readonly MonthCharges[] };

const ORDER_FIGURE = 'order:';
/** The figure of a product group on the orders. */
export const orderFigureId = (group: string): string => `${ORDER_FIGURE}${group}`;
/** The product group a figure is of; null for any other figure's. */
export const orderGroupOf = (key: string): string | null => (key.startsWith(ORDER_FIGURE) ? key.slice(ORDER_FIGURE.length) : null);
function orderGroupNodes(months: readonly OrdersMonthIn[], pick: 'salesSen' | 'cogsSen'): LaidNode[] {
  const byKey = new Map<string, { label: string; cells: Record<string, number> }>();
  for (const m of months) {
    for (const g of m.groups) {
      const cur = byKey.get(g.key) ?? { label: g.label, cells: {} };
      cur.cells[m.month] = (cur.cells[m.month] ?? 0) + g[pick];
      byKey.set(g.key, cur);
    }
  }
  return [...byKey.entries()]
    .filter(([, x]) => Object.values(x.cells).some((v) => v !== 0))
    .map(([key, x]) => ({
      kind: 'account' as const, id: orderFigureId(key), key: orderFigureId(key), label: x.label, pct: null, children: [],
      cells: x.cells, amountSen: Object.values(x.cells).reduce((a, b) => a + b, 0),
    }));
}

const pctWords = (bp: number): string => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
export const figureNode = (id: string, label: string, cells: Record<string, number>): LaidNode => ({
  kind: 'account', id, key: id, label, pct: null, children: [], cells, amountSen: Object.values(cells).reduce((a, b) => a + b, 0),
});

/** What makes one column's own P&L: the month-by-month split, the fair transport Setup & dismantle
    carries (`moved`), on orders the selling department's orders, merchandise and booth set up, the
    operating and logistics at the month's rate (its accounts leave every column), the charges between
    departments, the selling department's supplier rebates on orders, and on G&A's own page its HQ
    teams carved out of the payroll accounts (`teams`; All shows the accounts). */
export type DeptLinesInput = {
  dept: DeptColumn; months: readonly string[]; split: readonly DeptMonthSplit[];
  moved: ReadonlySet<string>;
  orders: DeptOrders | null;
  merchandise: DeptMerchandise | null;
  booth: DeptBoothSetup | null;
  opex: DeptOpex | null;
  between: readonly BetweenRow[];
  rebates: readonly RebateFigure[] | null;
  teams: Pick<GaTeams, 'onTree' | 'parts'> | null;
};
/** One column's lines before they are laid on the tree, every figure per month in `cells`:
    each block's account lines and the figures that are no account's (the orders' product groups,
    the rebates), the charges between departments, the estimates. */
export type DeptLines = {
  blocks: Record<PnlBlock, { lines: LaidLine[]; figures: LaidNode[] }>;
  between: LaidNode[];
  estimated: Estimated;
  orders: { counted: number; notDelivered: number } | null;
};

/** One column's own P&L month by month (the Exhibition P&L, G&A, Operation …): each block's
    lines as the column took them — the books split as All splits them. By order, sales and
    cost of sales are the product groups' from the orders and the commission account reads
    its bills; merchandise stands where the terminal charges stood, operating and logistics at their
    rate where their bills stood; the fairs' booth set up is added to what is left booked on its
    account; the supplier rebates estimated from purchases
    (lib/supplier-rebates.ts) are added under other income. */
export function deptLines(input: DeptLinesInput): DeptLines {
  const orders = input.orders;
  const estimated: Estimated = {};
  const shown = new Map<string, Record<string, number>>();
  const blocks = {} as DeptLines['blocks'];
  for (const { block } of PNL_BLOCKS) {
    if (orders && (block === 'tradingIncome' || block === 'costOfSales')) {
      blocks[block] = { lines: [], figures: orderGroupNodes(orders.months, block === 'tradingIncome' ? 'salesSen' : 'cogsSen') };
      continue;
    }
    const byCode = new Map<string, { name: string; label?: string; cells: Record<string, number> }>();
    const add = (code: string, name: string, month: string, v: number) => {
      const cur = byCode.get(code) ?? { name, cells: {} };
      cur.cells[month] = (cur.cells[month] ?? 0) + v;
      byCode.set(code, cur);
    };
    const merch = block === 'expenses' ? input.merchandise : null;
    const opex = block === 'expenses' ? input.opex : null;
    const replaced: Array<{ code: string; name: string; sen: number }> = [];
    for (const m of input.split) {
      for (const l of m.blocks[block]) {
        const v = columnPart(input.dept, block, l, input.moved);
        if (v === 0 || opex?.codes.has(l.code)) continue;
        const e = l.est ? columnPart(input.dept, block, { code: l.code, cells: l.est }, input.moved) : 0;
        if (merch?.codes.has(l.code)) { replaced.push({ code: l.code, name: l.name, sen: v - e }); continue; }
        add(l.code, l.name, m.month, v);
        addEstimate(estimated, l.code, m.month, e);
      }
    }
    const teamCells = new Map<GaTeam, Record<string, number>>();
    if (block === 'expenses' && input.teams) {
      for (const p of input.teams.parts) {
        const cur = byCode.get(p.code);
        if (!cur || !(p.month in cur.cells)) continue;
        cur.cells[p.month] = cur.cells[p.month]! - p.sen;
        const t = teamCells.get(p.team) ?? {};
        t[p.month] = (t[p.month] ?? 0) + p.sen;
        teamCells.set(p.team, t);
        if (p.estimate) { addEstimate(estimated, p.code, p.month, -p.sen); addEstimate(estimated, `team:${p.team}`, p.month, p.sen); }
      }
    }
    const c = block === 'expenses' ? orders?.commission ?? null : null;
    if (c) {
      for (const m of orders!.months) {
        const v = m.commission ? m.commission.billSen + m.commission.standInSen - m.commission.releaseSen - m.commission.estimateSen : 0;
        if (v !== 0) add(c.code, c.name, m.month, v);
        if (m.commission) addEstimate(estimated, c.code, m.month, m.commission.standInSen - m.commission.estimateSen);
      }
      const cur = byCode.get(c.code);
      if (cur) cur.label = c.label;
    }
    if (merch) {
      const first = [...merch.codes].sort()[0]!;
      const named = [...new Map(replaced.map((r) => [r.code, r.name] as const)).entries()].map(([code, name]) => `${code} ${name}`).join(', ');
      const bookedSen = replaced.reduce((sum, r) => sum + r.sen, 0);
      for (const m of merch.months) if (m.merchandise !== 0) add(first, 'Merchandise', m.month, m.merchandise);
      const cur = byCode.get(first);
      if (cur) cur.label = `Merchandise — ${pctWords(merch.bp)} of sales excluding service, in place of ${named || 'the terminal charges'} (${fmtMoneySen(bookedSen)} booked)`;
    }
    if (opex) {
      for (const [month, sen] of Object.entries(opex.cells)) add(opex.code, opex.name, month, sen);
      const cur = byCode.get(opex.code);
      if (cur) cur.label = opex.label;
    }
    const booth = block === 'expenses' ? input.booth : null;
    if (booth) {
      for (const [month, sen] of Object.entries(booth.cells)) add(booth.code, booth.name, month, sen);
      for (const [month, sen] of Object.entries(booth.estimated)) addEstimate(estimated, booth.code, month, sen);
      const cur = byCode.get(booth.code);
      if (cur) cur.label = boothSetupLabel(booth);
    }
    const nonZero = (cells: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(cells).filter(([, v]) => v !== 0));
    const sum = (cells: Record<string, number>): number => Object.values(cells).reduce((a, b) => a + b, 0);
    const teamLines: LaidLine[] = GA_TEAMS.filter((t) => teamCells.has(t)).map((t) => ({ t, cells: nonZero(teamCells.get(t)!) }))
      .filter((x) => Object.keys(x.cells).length > 0)
      .map(({ t, cells }) => ({
        code: input.teams!.onTree, name: GA_TEAM_LABEL[t], ...gaTeamRow(t), cells, amountSen: sum(cells),
      }));
    const lines: LaidLine[] = [...teamLines, ...[...byCode.entries()]
      .map(([code, x]) => ({ code, x, cells: nonZero(x.cells) }))
      .filter((l) => Object.keys(l.cells).length > 0)
      .sort((a, b) => a.code.localeCompare(b.code))
      .map(({ code, x, cells }) => ({ code, name: x.name, ...(x.label ? { label: x.label } : {}), cells, amountSen: sum(cells) }))];
    if (block === 'expenses') for (const l of lines) shown.set(l.key ?? l.code, l.cells ?? {});
    const figures = block === 'otherIncome' ? (input.rebates ?? []).map((f) => figureNode(f.id, f.label, f.cells)) : [];
    blocks[block] = { lines, figures };
  }
  const between = input.between.flatMap((row) => {
    const cells = betweenCells(row, input.dept);
    return cells ? [figureNode(row.id, row.label, cells)] : [];
  });
  const counted = orders ? orders.months.reduce((x, m) => ({ counted: x.counted + m.orders.counted, notDelivered: x.notDelivered + m.orders.notDelivered }), { counted: 0, notDelivered: 0 }) : null;
  return { blocks, between, estimated: keptEstimates(estimated, (key, m) => (shown.get(key)?.[m] ?? 0) !== 0), orders: counted };
}

/** One column's own P&L laid on the P&L's tree, month by month: its blocks, the charges
    between departments, its profit — the same figures All adds up for its column. */
export function buildDeptView(input: DeptLinesInput & {
  basis: DeptBasis; layout: LayoutBlocks; companyId: number; base: ReadonlyMap<string, number> | null;
}): DeptView {
  const dl = deptLines(input);
  const tree = layOutPnl(dl.blocks, input.layout, input.companyId, null);
  const perMonth = viewMonths({ tree, between: dl.between, cell: (m) => m }, input.months, input.base);
  return { dept: input.dept, basis: input.basis, months: [...input.months], perMonth, tree, between: dl.between, orders: dl.orders, estimated: dl.estimated };
}

/** A laid P&L's months in a few figures: sales, cost, gross, other income, expenses, charges, profit. `cell`: the key a
    month's figures stand under. */
export function viewMonths(
  { tree, between, cell }: { tree: PnlLaid; between: readonly LaidNode[]; cell: (month: string) => string }, months: readonly string[], base: ReadonlyMap<string, number> | null,
): DeptViewMonth[] {
  return months.map((month) => {
    const v = (b: PnlBlock) => laidSum(tree[b], cell(month));
    const grossSen = v('tradingIncome') - v('costOfSales');
    const betweenSen = laidSum(between, cell(month));
    return {
      month, salesSen: v('tradingIncome'), costOfSalesSen: v('costOfSales'), grossSen, otherIncomeSen: v('otherIncome'),
      expensesSen: v('expenses'), taxationSen: v('taxation'), betweenSen,
      baseSen: base ? base.get(month) ?? 0 : null,
      netSen: grossSen + v('otherIncome') - v('expenses') - v('taxation') + betweenSen,
    };
  });
}

/** Actual's base, month by month: the sales as booked, less the service group's sales accounts, of what sells
    (`of`: its part of a line, the selling department's or one place's). */
export function bookedSalesExService(split: readonly DeptMonthSplit[], service: ReadonlySet<string>, of: (l: SplitPnlLine) => number): Map<string, number> {
  return new Map(split.map((m) => [
    m.month, m.blocks.tradingIncome.filter((l) => !service.has(l.code)).reduce((sum, l) => sum + of(l), 0),
  ] as const));
}

/** The expense accounts no department claims yet, over the months: named above the table and
    counted in a column of their own. */
export function unassignedOf(split: readonly DeptMonthSplit[]): Array<{ code: string; name: string; amountSen: number }> {
  const by = new Map<string, { name: string; amountSen: number }>();
  for (const m of split) {
    for (const l of m.blocks.expenses) {
      const v = l.cells.none ?? 0;
      if (v === 0) continue;
      const cur = by.get(l.code) ?? { name: l.name, amountSen: 0 };
      cur.amountSen += v;
      by.set(l.code, cur);
    }
  }
  return [...by.entries()].filter(([, x]) => x.amountSen !== 0).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([code, x]) => ({ code, name: x.name, amountSen: x.amountSen }));
}
