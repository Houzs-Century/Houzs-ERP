// ----------------------------------------------------------------------------
// forecastPerformanceView — what the Forecast P&L's Performance view shows for
// one choice of department (owner 2026-12-11: 「是不是可以用这数据算回forecast
// performance 的每个department的pnl？」, then 「做」): All departments — the company,
// the departments added up — or one department's part of every line with the
// charges between departments; and what typing in one of its boxes saves (owner
// 2026-12-15: 「要可以手动更改，by amount or percentage」). Pure; the arithmetic is
// vendor/shared/forecast-pnl.ts (departmentMonthFigures, shareOut).
// ----------------------------------------------------------------------------

import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import type { ForecastTyping } from '../../vendor/scm/lib/forecast-queries';
import {
  departmentMonthFigures, shareOut, typedOn,
  type CompanyMonth, type DepartmentFigures, type DepartmentMonth, type DepartmentTotals, type FairMonth, type ForecastAccount, type ForecastCell,
  type ForecastDepartments, type ForecastGrid, type SupplierGrid, type TypedGrid, type TypedMark,
} from '../../vendor/shared/forecast-pnl';

export const ALL_DEPARTMENTS = 'all';

/** One month as the view shows it; `salesSen` is the company's, what every % is of. */
export type MonthView = Pick<CompanyMonth, 'salesSen' | 'events' | 'estimated'> & Pick<DepartmentFigures, 'fairs' | 'lines' | 'figures' | 'between' | 'totals'>;

/** Each month's figures, the company's and each department's, with what was typed over them. */
export function departmentMonths(
  months: readonly string[], grid: ForecastGrid, sup: SupplierGrid, accounts: ForecastAccount[], fairs: readonly FairMonth[],
  replaced: ReadonlySet<string>, depts: ForecastDepartments, typed: TypedGrid,
): Record<string, DepartmentMonth> {
  const fairOf = new Map(fairs.map((m) => [m.month, m] as const));
  return Object.fromEntries(months.map((m) =>
    [m, departmentMonthFigures(grid[m] ?? {}, sup[m] ?? {}, accounts, fairOf.get(m) ?? null, replaced, depts, typed[m] ?? {})] as const));
}

const hasAnything = (d: DepartmentFigures): boolean =>
  d.fairs.some((x) => x.amountSen !== 0 || x.typed !== null) || d.lines.length > 0 || d.figures.length > 0 || d.between.length > 0;

/** The choices: All departments, then each department with anything in any month, in the
    Department P&L's order. */
export function departmentChoices(months: readonly DepartmentMonth[]): Array<{ value: string; label: string }> {
  const seen = new Map<string, { label: string; any: boolean }>();
  for (const m of months) {
    for (const d of m.departments) {
      const cur = seen.get(d.key) ?? { label: d.label, any: false };
      cur.any = cur.any || hasAnything(d);
      seen.set(d.key, cur);
    }
  }
  return [{ value: ALL_DEPARTMENTS, label: 'All departments' }, ...[...seen].filter(([, x]) => x.any).map(([value, x]) => ({ value, label: x.label }))];
}

const NO_TOTALS: DepartmentTotals = {
  tradingIncomeSen: 0, costOfSalesSen: 0, grossProfitSen: 0, otherIncomeSen: 0, expensesSen: 0, betweenSen: 0, profitBeforeTaxSen: 0, taxationSen: 0, netProfitSen: 0,
};

/** One month for the choice: the company's, or the department's (empty in a month it has no column). */
export function viewOf(m: DepartmentMonth, dept: string): MonthView {
  const t = m.total;
  const common = { salesSen: t.salesSen, events: t.events, estimated: t.estimated };
  if (dept === ALL_DEPARTMENTS) return { ...common, fairs: t.fairs, lines: t.lines, figures: t.figures, between: [], totals: { ...t.totals, betweenSen: 0 } };
  const d = m.departments.find((x) => x.key === dept);
  if (!d) return { ...common, fairs: t.fairs.map((x) => ({ ...x, amountSen: 0, typed: null, systemSen: 0, bp: null })), lines: [], figures: [], between: [], totals: NO_TOTALS };
  return { ...common, fairs: d.fairs, lines: d.lines, figures: d.figures, between: d.between, totals: d.totals };
}

/** A figure's share of the month's sales, to one decimal. */
export const pctOfSales = (sen: number, salesSen: number): string => {
  if (salesSen === 0) return '—';
  const pct = Math.round((sen / salesSen) * 1000) / 10;
  return `${(pct === 0 ? 0 : pct).toFixed(1)}%`;
};

/** One figure a box shows: its amount and what was typed on it. */
export type ShownFigure = TypedMark & { amountSen: number };
export type BoxKind = 'amount' | 'percent';

/** A box at rest: the amount, or its % of the month's sales (a typed % as typed); empty where there is no figure. */
export function boxText(kind: BoxKind, x: ShownFigure | undefined, salesSen: number): string {
  if (!x || (x.amountSen === 0 && x.typed === null)) return '';
  if (kind === 'amount') return fmtSenPlain(x.amountSen);
  return x.typed === 'percent' && x.bp !== null ? `${(x.bp / 100).toFixed(2).replace(/0$/, '')}%` : pctOfSales(x.amountSen, salesSen);
}

/** What a box says to anything that is no number. */
export const ASK_A_NUMBER = 'Enter a number, like 1980 or 45.';
const AMOUNT = /^-?\d{1,10}(\.\d{1,2})?$/;
const PERCENT = /^-?\d{1,4}(\.\d{1,2})?$/;

/** What leaving a box saves: the amount or the % typed ("45%" is a % in either box), null to take the typed figure off
    (the box emptied), undefined when nothing changed, 'bad' when it is no number. An income line (`income`) takes an
    amount only, never below zero. */
export function typedCell(
  kind: BoxKind, text: string, rest: string, x: Pick<ShownFigure, 'amountSen' | 'typed' | 'bp'>, income: boolean,
): ForecastCell | null | undefined | 'bad' {
  const t = text.replace(/[,\s]/g, '').replace(/^\((.+)\)$/, '-$1');
  const digits = t.replace(/%$/, '');
  if (digits === '') return x.typed ? null : undefined;
  if (text.trim() === rest) return undefined;
  const as: BoxKind = digits === t ? kind : 'percent';
  if (!(as === 'amount' ? AMOUNT : PERCENT).test(digits) || (income && (as === 'percent' || digits.startsWith('-')))) return 'bad';
  const n = Math.round(Number(digits) * 100) + 0;
  if (x.typed === as && n === (as === 'amount' ? x.amountSen : x.bp)) return undefined;
  return as === 'amount' ? { amtSen: n } : { bp: n };
}

/** The change a typed cell is: the department's own, or — on All departments — each department's by the line's
    usual shares, any other department's typed figure on the line taken off. */
export function typingOf(depts: ForecastDepartments, typed: TypedGrid, dept: string, month: string, line: string, cell: ForecastCell | null): ForecastTyping {
  if (dept !== ALL_DEPARTMENTS) return { month, line, cells: { [dept]: cell } };
  const off = Object.fromEntries(Object.keys(typedOn(typed, month, line)).map((k) => [k, null] as const));
  return { month, line, cells: cell ? { ...off, ...shareOut(depts, line, cell) } : off };
}
