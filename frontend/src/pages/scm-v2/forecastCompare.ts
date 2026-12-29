// ----------------------------------------------------------------------------
// forecastCompare — Actual beside the forecast on the Forecast P&L's Actual (owner
// 2026-12-22: 「我发现我有一点难做actual pnl 和 forecast PNL compare，especially
// month-by-month，第二点就是因为我看你需要看actual pnl 来做forecast actual pnl的
// reference / 还有就是我希望可以by supplier 去填purchase，就像hookka 这样」, then 「做」
// to the picture he was shown). Each month gone by as its Actual, its forecast as kept
// (rebuilt afterwards as at its 1st where it was never kept) with what is typed on it
// since (owner 2026-12-23), and Actual less the forecast; this month's Actual so far
// beside its forecast; the months ahead as they are.
// Actual is the P&L's, or on a department its page on the Department P&L; a purchase line
// goes by supplier as billed. Each figure is a column of its own, `A:<month>` and
// `D:<month>` beside the forecast's `<month>`, so the table adds them up as any month.
// Pure.
// ----------------------------------------------------------------------------

import type { ReactNode } from 'react';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import type { DepartmentView, DeptMonth, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { ActualPnl, ForecastKeptMonth } from '../../vendor/scm/lib/forecast-queries';
import {
  FORECAST_BLOCKS, OTHER_SUPPLIER, isPurchaseAccount, splitByWeights,
  type DepartmentTotals, type ForecastAccount, type ForecastBlockKey, type SupplierFigure, type SupplierPurchases,
} from '../../vendor/shared/forecast-pnl';
import { spanText } from './departmentPnlParts';
import type { MonthView } from './forecastPerformanceView';
import { TOTAL, type Scopes } from './forecastTable';
import type { LegendItem } from './reports/ColumnLegend';
import type { GridColumn } from './reports/FinanceGrid';
import { accountEstimateText, boothText, deptEstimateText, releaseText, standInText } from './reports/pnlEstimates';
import { monthName } from './reports/statementColumns';

/** The address's word for the switch: `fbeside=0` is off. */
export const BESIDE = 'fbeside';
const ACTUAL = 'A:';
const DIFFERENCE = 'D:';
/** The column of a month's Actual, and of Actual less its forecast. */
export const actualKey = (month: string): string => `${ACTUAL}${month}`;
export const differenceKey = (month: string): string => `${DIFFERENCE}${month}`;
export type ColumnKind = 'forecast' | 'actual' | 'difference';
/** What a column holds, and of which month. */
export function columnOf(key: string): { kind: ColumnKind; month: string } {
  if (key.startsWith(ACTUAL)) return { kind: 'actual', month: key.slice(ACTUAL.length) };
  if (key.startsWith(DIFFERENCE)) return { kind: 'difference', month: key.slice(DIFFERENCE.length) };
  return { kind: 'forecast', month: key };
}

const addMonths = (ym: string, n: number): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
/** The months gone by set beside their forecast: the last 3 finished ones, or those of the dates picked, at most 12 back. */
export function pastMonths(current: string, from: string, to: string): string[] {
  const open = from === '' && to === '';
  const floor = addMonths(current, open ? -3 : -12);
  const lo = from !== '' && from.slice(0, 7) > floor ? from.slice(0, 7) : floor;
  const before = addMonths(current, -1);
  const hi = to !== '' && to.slice(0, 7) < before ? to.slice(0, 7) : before;
  const out: string[] = [];
  for (let m = lo; m <= hi; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** A month gone by: its forecast as kept, or none; `typed`, whether anything is typed on it since — or, with none kept, was
    while it ran. */
export type PastMonth = { month: string; kept: Pick<ForecastKeptMonth, 'keptOn' | 'rebuilt'> | null; typed: boolean };
const pastWords = (p: PastMonth): string => {
  if (!p.kept) return p.typed ? 'as typed' : 'none kept';
  return p.typed ? 'typed over' : p.kept.rebuilt ? 'rebuilt' : `kept ${fmtDate(p.kept.keptOn)}`;
};
/** How a month gone by's forecast came to be, on hover. */
export function keptTitle(p: PastMonth): string {
  if (!p.kept) return p.typed ? 'The forecast as typed for this month: none was kept on its 1st.' : 'No forecast was kept for this month.';
  if (p.kept.rebuilt) return `Rebuilt as at ${fmtDate(`${p.month}-01`)}: worked out from the books and the orders as they stood that day, nothing typed.`;
  return `The forecast as it stood on ${fmtDate(p.kept.keptOn)}, kept that day.`;
}
export const DIFFERENCE_TITLE = 'Actual less the forecast.';

/** The legend above the table while Actual stands beside (owner 2026-12-22 「帮我用颜色区分吧，pnl 那边也是」): the same
    purple as the Cash Flow's P&L forecast. */
export const COMPARE_LEGEND: readonly LegendItem[] = [
  { tint: null, label: 'Actual', says: 'the books' },
  { tint: 'forecast', label: 'Forecast', says: 'the forecast (a month gone by: as it stood then, unless typed over since)' },
  { tint: 'difference', label: 'Difference', says: 'Actual less the forecast' },
];

/** The columns: the forecast's Total of the months from this one on, each month gone by as Actual | Forecast | Difference
    (Actual alone where it has no forecast and none may be typed), this month's Actual so far | Forecast | Difference, the
    months ahead; every forecast column purple and as wide as the others where it is typed in, every difference grey, Actual
    plain. */
export function compareColumns(at: {
  past: readonly PastMonth[]; ahead: readonly string[]; current: string; today: string; showPct: boolean; typing: boolean; tools: (month: string) => ReactNode;
}): { columns: GridColumn[]; scopes: Scopes } {
  const columns: GridColumn[] = [];
  const scopes = new Map<string, readonly string[]>();
  const put = (c: GridColumn) => { columns.push(c); scopes.set(c.key, [c.key]); };
  const plain = at.showPct ? 172 : 120;
  const typingWidth = at.typing ? (at.showPct ? 200 : 140) : plain;
  if (at.ahead.length > 1) {
    columns.push({ key: TOTAL, label: 'Total', sub: spanText(at.ahead), kind: 'money', width: at.showPct ? 172 : 144, total: true, edge: true });
    scopes.set(TOTAL, at.ahead);
  }
  const actual = (m: string, sub: string | null, alone: boolean) =>
    put({ key: actualKey(m), label: 'Actual', ...(sub ? { sub } : {}), group: monthName(m), kind: 'money', width: plain, ...(alone ? { edge: true } : { softEdge: true }), widthKey: 'actual' });
  const difference = (m: string) => put({ key: differenceKey(m), label: 'Difference', group: monthName(m), kind: 'money', width: plain, edge: true, widthKey: 'difference', tint: 'difference' });
  for (const p of at.past) {
    const alone = !p.kept && !p.typed && !at.typing;
    actual(p.month, null, alone);
    if (alone) continue;
    put({
      key: p.month, label: 'Forecast', sub: pastWords(p), group: monthName(p.month), kind: 'money', width: typingWidth, softEdge: true, widthKey: at.typing ? 'month' : 'kept',
      tools: at.tools(p.month), tint: 'forecast',
    });
    difference(p.month);
  }
  for (const m of at.ahead) {
    if (m !== at.current) { put({ key: m, label: monthName(m), kind: 'money', width: typingWidth, widthKey: 'month', tools: at.tools(m), tint: 'forecast' }); continue; }
    actual(m, `to ${fmtDate(at.today)}`, false);
    put({ key: m, label: 'Forecast', group: monthName(m), kind: 'money', width: typingWidth, softEdge: true, widthKey: 'month', tools: at.tools(m), tint: 'forecast' });
    difference(m);
  }
  return { columns, scopes };
}

type Line = MonthView['lines'][number];
/** A month of Actual: as the table reads a month, what an account's figure says on hover (an estimate's words, by code), what
    the books hold on no line of the forecast (an account it does not list), by block, and G&A's HQ teams' pay, by team. */
export type ActualMonth = { view: MonthView; says: Readonly<Record<string, string>>; others: Partial<Record<ForecastBlockKey, number>>; teams: Readonly<Record<string, number>> };

const ZERO: DepartmentTotals = {
  tradingIncomeSen: 0, costOfSalesSen: 0, grossProfitSen: 0, otherIncomeSen: 0, expensesSen: 0, betweenSen: 0, profitBeforeTaxSen: 0, taxationSen: 0, netProfitSen: 0,
};
const BLOCKS: readonly ForecastBlockKey[] = FORECAST_BLOCKS.map((b) => b.key);
const monthView = (salesSen: number, baseSen: number, lines: Line[], between: MonthView['between'], totals: DepartmentTotals): MonthView =>
  ({ salesSen, baseSen, events: 0, estimated: 0, fairs: [], figures: [], lines, between, totals });
const lineOf = (a: ForecastAccount, block: ForecastBlockKey, amountSen: number, basisSen: number, bySupplier: SupplierFigure[]): Line =>
  ({ code: a.code, name: a.name, section: a.section, block, amountSen, bp: null, basisSen, keyed: 'amount', bySupplier, typed: null, systemSen: amountSen });
const basisOf = (a: ForecastAccount, sen: (code: string) => number, salesSen: number): number =>
  (a.basis && a.basis.length > 0 ? a.basis.reduce((s, c) => s + sen(c), 0) : salesSen);

const figuresOf = (parts: Record<string, number>): SupplierFigure[] => Object.entries(parts).filter(([, sen]) => sen !== 0)
  .map(([supplierId, amountSen]): SupplierFigure => ({ supplierId, amountSen, bp: null, keyed: 'share', shareSen: amountSen }));
/** A purchase line's Actual by supplier: what each billed it in the month (`bought`), the rest of the line (`lineSen`: a bill
    with no supplier, a journal, the stock) Other. */
export function boughtBy(bought: SupplierPurchases | null, code: string, month: string, lineSen: number): SupplierFigure[] {
  const named: Record<string, number> = {};
  for (const [id, byMonth] of Object.entries(bought?.lines[code] ?? {})) if ((byMonth[month] ?? 0) !== 0) named[id] = byMonth[month]!;
  const rest = lineSen - Object.values(named).reduce((s, v) => s + v, 0);
  return figuresOf(rest !== 0 ? { ...named, [OTHER_SUPPLIER]: rest } : named);
}
/** A department's part of a purchase line (`lineSen`) by supplier, at the company's line's shares (`company`). */
export const sharedBy = (company: readonly SupplierFigure[], lineSen: number): SupplierFigure[] =>
  (company.length === 0 ? [] : figuresOf(splitByWeights(lineSen, Object.fromEntries(company.map((x) => [x.supplierId, x.amountSen] as const)), OTHER_SUPPLIER)));

/** A month of the company's Actual from its P&L: each account the forecast lists a line, a purchase line by supplier. */
export function companyActual(month: string, pnl: ActualPnl, accounts: readonly ForecastAccount[], bought: SupplierPurchases | null): ActualMonth {
  const listed = new Map(accounts.map((a) => [a.code, a] as const));
  const booked = new Map<string, { block: ForecastBlockKey; sen: number }>();
  const others: ActualMonth['others'] = {};
  for (const block of BLOCKS) {
    for (const l of pnl[block] ?? []) {
      if (!listed.has(l.code)) { others[block] = (others[block] ?? 0) + l.amountSen; continue; }
      booked.set(l.code, { block, sen: (booked.get(l.code)?.sen ?? 0) + l.amountSen });
    }
  }
  const t = pnl.totals;
  const sen = (code: string): number => booked.get(code)?.sen ?? 0;
  const lines = [...booked].filter(([, x]) => x.sen !== 0).map(([code, x]) => {
    const a = listed.get(code)!;
    return lineOf(a, x.block, x.sen, basisOf(a, sen, t.tradingIncomeSen), isPurchaseAccount(a) ? boughtBy(bought, code, month, x.sen) : []);
  });
  const says = Object.fromEntries(lines.flatMap((l) => { const text = accountEstimateText(pnl.estimates, l.code); return text ? [[l.code, text] as const] : []; }));
  const taxationSen = t.taxationSen ?? 0;
  const totals: DepartmentTotals = {
    tradingIncomeSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, grossProfitSen: t.grossProfitSen, otherIncomeSen: t.otherIncomeSen, expensesSen: t.expensesSen,
    betweenSen: 0, profitBeforeTaxSen: t.profitBeforeTaxSen ?? t.netProfitSen + taxationSen, taxationSen, netProfitSen: t.netProfitSen,
  };
  return { view: monthView(t.tradingIncomeSen, 0, lines, [], totals), says, others, teams: {} };
}

const TEAM = 'team:';
const leaves = (nodes: readonly DeptNode[]): DeptNode[] => nodes.flatMap((n) => (n.kind === 'subtotal' ? [] : n.children.length > 0 ? leaves(n.children) : [n]));
const deptTotals = (d: DeptMonth | undefined): DepartmentTotals => (d ? {
  tradingIncomeSen: d.salesSen, costOfSalesSen: d.costOfSalesSen, grossProfitSen: d.grossSen, otherIncomeSen: d.otherIncomeSen, expensesSen: d.expensesSen,
  betweenSen: d.betweenSen, profitBeforeTaxSen: d.netSen + d.taxationSen, taxationSen: d.taxationSen, netProfitSen: d.netSen,
} : ZERO);

type DeptRead = Pick<DepartmentView, 'tree' | 'between' | 'perMonth' | 'estimated' | 'teams' | 'releaseEstimate' | 'commissionStandIn' | 'boothSetup'>;
const deptSays = (view: DeptRead, code: string, parts: ReadonlyArray<{ ym: string; sen: number }>): string | null => {
  if (view.commissionStandIn?.code === code) return standInText(parts);
  if (view.boothSetup?.code === code) return boothText(parts);
  return view.releaseEstimate?.code === code ? releaseText(parts, view.releaseEstimate.standIn) : deptEstimateText(parts);
};

/** A department's Actual month by month from its page on the Department P&L (`view`): each account's part a line, the HQ
    teams' pay back on the accounts it was booked on (what of it is an estimate on the account the page shows the teams
    under), the charges between departments, its totals; its % of the company's sales (`company`) or, for a showroom or fairs told
    apart as places (`own`), of its own; a purchase line by supplier at the company's shares. */
export function departmentActual(
  view: DeptRead, months: readonly string[], accounts: readonly ForecastAccount[], company: (month: string) => ActualMonth | undefined, own: boolean,
): Record<string, ActualMonth> {
  const listed = new Map(accounts.map((a) => [a.code, a] as const));
  const out: Record<string, ActualMonth> = {};
  for (const m of months) {
    const booked = new Map<string, { block: ForecastBlockKey; sen: number }>();
    const add = (code: string, block: ForecastBlockKey, sen: number) => { if (sen !== 0) booked.set(code, { block, sen: (booked.get(code)?.sen ?? 0) + sen }); };
    const others: ActualMonth['others'] = {};
    const teams: Record<string, number> = {};
    const estimate: Record<string, number> = {};
    for (const block of BLOCKS) {
      for (const n of leaves(view.tree[block])) {
        const sen = n.cells?.[m] ?? 0;
        if (n.key?.startsWith(TEAM)) {
          teams[n.key] = (teams[n.key] ?? 0) + sen;
          let rest = sen;
          for (const l of view.teams?.find((t) => `${TEAM}${t.team}` === n.key)?.lines ?? []) {
            if (l.day.slice(0, 7) !== m || !listed.has(l.accountCode)) continue;
            add(l.accountCode, block, l.amountSen);
            rest -= l.amountSen;
          }
          if (n.code && listed.has(n.code)) add(n.code, block, rest); else if (rest !== 0) others[block] = (others[block] ?? 0) + rest;
          continue;
        }
        if (n.code && listed.has(n.code)) add(n.code, block, sen);
        else if (sen !== 0) others[block] = (others[block] ?? 0) + sen;
      }
    }
    for (const [key, byMonth] of Object.entries(view.estimated)) {
      const code = key.startsWith(TEAM) ? leaves(view.tree.expenses).find((n) => n.key === key)?.code : key;
      if (code) estimate[code] = (estimate[code] ?? 0) + (byMonth?.[m] ?? 0);
    }
    const says = Object.fromEntries(Object.entries(estimate).flatMap(([code, sen]) => {
      const text = deptSays(view, code, [{ ym: m, sen }]);
      return text ? [[code, text] as const] : [];
    }));
    const whole = company(m);
    const month = view.perMonth.find((x) => x.month === m);
    const companyLine = (code: string) => whole?.view.lines.find((l) => l.code === code);
    const salesSen = (own ? month?.salesSen : whole?.view.salesSen) ?? 0;
    const soldSen = (code: string): number => (own ? booked.get(code)?.sen : companyLine(code)?.amountSen) ?? 0;
    const lines = [...booked].filter(([, x]) => x.sen !== 0).map(([code, x]) => {
      const a = listed.get(code)!;
      const bySupplier = isPurchaseAccount(a) ? sharedBy(companyLine(code)?.bySupplier ?? [], x.sen) : [];
      return lineOf(a, x.block, x.sen, basisOf(a, soldSen, salesSen), bySupplier);
    });
    const between = view.between.flatMap((n) => { const sen = n.cells?.[m] ?? 0; return sen !== 0 ? [{ id: n.id, label: n.label, amountSen: sen, averaged: false }] : []; });
    out[m] = { view: monthView(salesSen, month?.baseSen ?? 0, lines, between, deptTotals(month)), says, others, teams };
  }
  return out;
}

const minus = (a: readonly SupplierFigure[], b: readonly SupplierFigure[]): SupplierFigure[] => {
  const sen: Record<string, number> = {};
  for (const x of a) sen[x.supplierId] = (sen[x.supplierId] ?? 0) + x.amountSen;
  for (const x of b) sen[x.supplierId] = (sen[x.supplierId] ?? 0) - x.amountSen;
  return figuresOf(sen);
};
const sharedWhole = (l: Line | undefined): boolean => !l || l.bySupplier.reduce((s, x) => s + x.amountSen, 0) === l.amountSen;
/** Actual less the forecast, line by line, charge by charge and in every total; no % of anything. Supplier by supplier only
    where both sides share the whole line out to their suppliers: else the suppliers' differences would not add up to the line's. */
export function differenceView(actual: MonthView, forecast: MonthView): MonthView {
  const codes = [...new Set([...actual.lines, ...forecast.lines].map((l) => l.code))];
  const lines = codes.flatMap((code): Line[] => {
    const a = actual.lines.find((l) => l.code === code);
    const f = forecast.lines.find((l) => l.code === code);
    const sen = (a?.amountSen ?? 0) - (f?.amountSen ?? 0);
    const bySupplier = sharedWhole(a) && sharedWhole(f) ? minus(a?.bySupplier ?? [], f?.bySupplier ?? []) : [];
    const base = (a ?? f)!;
    return sen === 0 && bySupplier.length === 0 ? [] : [{ ...base, amountSen: sen, systemSen: sen, bp: null, basisSen: 0, keyed: 'amount', typed: null, bySupplier }];
  });
  const ids = [...new Set([...actual.between, ...forecast.between].map((x) => x.id))];
  const between = ids.flatMap((id) => {
    const a = actual.between.filter((x) => x.id === id);
    const f = forecast.between.filter((x) => x.id === id);
    const sen = a.reduce((s, x) => s + x.amountSen, 0) - f.reduce((s, x) => s + x.amountSen, 0);
    return sen === 0 ? [] : [{ id, label: (a[0] ?? f[0])!.label, amountSen: sen, averaged: false }];
  });
  const totals = Object.fromEntries(Object.keys(ZERO).map((k) => {
    const key = k as keyof DepartmentTotals;
    return [key, actual.totals[key] - forecast.totals[key]] as const;
  })) as DepartmentTotals;
  return monthView(0, 0, lines, between, totals);
}
