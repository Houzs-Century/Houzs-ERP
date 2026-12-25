// ----------------------------------------------------------------------------
// forecastPerformanceView — what the Forecast P&L's Performance view shows for
// one choice of department (owner 2026-12-11: 「是不是可以用这数据算回forecast
// performance 的每个department的pnl？」, then 「做」): All departments — the company,
// the departments added up — or one department's part of every line with the
// charges between departments; and what typing in one of its boxes saves (owner
// 2026-12-15: 「要可以手动更改，by amount or percentage」). Pure; the arithmetic is
// vendor/shared/forecast-pnl.ts (departmentMonthFigures, shareOut). The choices,
// a department's month, the charges and how a box is read serve Actual by
// department too (owner 2026-12-21, forecastActualView.ts).
// ----------------------------------------------------------------------------

import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import type { ForecastTyping } from '../../vendor/scm/lib/forecast-queries';
import { pctOf } from '../../vendor/scm/lib/report-layout';
import {
  departmentMonthFigures, isAmountCell, ownOf, shareOut, typedOn,
  type CompanyMonth, type DepartmentFigures, type DepartmentGrid, type DepartmentMonth, type DepartmentTotals, type FairMonth, type ForecastAccount, type ForecastCell,
  type ForecastDepartments, type ForecastGrid, type SupplierGrid, type SupplierPurchases, type TypedGrid, type TypedLine, type TypedMark,
} from '../../vendor/shared/forecast-pnl';
import { fmtPctBeside } from './reports/FinanceGrid';

export const ALL_DEPARTMENTS = 'all';

/** One month as a view shows it; `salesSen` is the company's, what every % is of, and `baseSen` its sales excluding service,
    what the charges between departments are of. */
export type MonthView = Pick<CompanyMonth, 'salesSen' | 'events' | 'estimated'> & Pick<DepartmentMonth, 'baseSen'>
  & Pick<DepartmentFigures, 'fairs' | 'lines' | 'figures' | 'between' | 'totals'>;

/** Each month's figures, the company's and each department's, with what was typed over them. `own`: what Actual has
    typed for single departments. */
export function departmentMonths(
  months: readonly string[], grid: ForecastGrid, sup: SupplierGrid, own: DepartmentGrid, accounts: ForecastAccount[], purchases: SupplierPurchases,
  fairs: readonly FairMonth[], replaced: ReadonlySet<string>, depts: ForecastDepartments, typed: TypedGrid,
): Record<string, DepartmentMonth> {
  const fairOf = new Map(fairs.map((m) => [m.month, m] as const));
  return Object.fromEntries(months.map((m) =>
    [m, departmentMonthFigures(grid[m] ?? {}, sup[m] ?? {}, own[m] ?? {}, accounts, purchases, fairOf.get(m) ?? null, replaced, depts, typed[m] ?? {})] as const));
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

/** What the department bar says of the choice: what it shows or, to someone who may type, what typing on it does. */
export function departmentHint(dept: string, canType: boolean): string {
  if (dept === ALL_DEPARTMENTS) {
    return canType ? 'All departments is the departments added up. A figure typed here is shared out to them by their usual share.' : 'The company: the departments added up.';
  }
  return canType ? 'Typed for this department only.' : 'Its part of every line, and what the departments charge each other.';
}

const NO_TOTALS: DepartmentTotals = {
  tradingIncomeSen: 0, costOfSalesSen: 0, grossProfitSen: 0, otherIncomeSen: 0, expensesSen: 0, betweenSen: 0, profitBeforeTaxSen: 0, taxationSen: 0, netProfitSen: 0,
};

/** One month for the choice: the company's, or the department's (empty in a month it has no column). */
export function viewOf(m: DepartmentMonth, dept: string): MonthView {
  const t = m.total;
  const common = { salesSen: t.salesSen, baseSen: m.baseSen, events: t.events, estimated: t.estimated };
  if (dept === ALL_DEPARTMENTS) return { ...common, fairs: t.fairs, lines: t.lines, figures: t.figures, between: [], totals: { ...t.totals, betweenSen: 0 } };
  const d = m.departments.find((x) => x.key === dept);
  if (!d) return { ...common, fairs: t.fairs.map((x) => ({ ...x, amountSen: 0, typed: null, systemSen: 0, bp: null })), lines: [], figures: [], between: [], totals: NO_TOTALS };
  return { ...common, fairs: d.fairs, lines: d.lines, figures: d.figures, between: d.between, totals: d.totals };
}

type WithBetween = { between: MonthView['between']; totals: DepartmentTotals } | undefined;
/** The charges between departments with anything in any of the months, each once. */
export function betweenRows(months: readonly WithBetween[]): Array<{ id: string; label: string; averaged: boolean }> {
  const seen = new Map<string, { id: string; label: string; averaged: boolean }>();
  for (const x of months.flatMap((v) => v?.between ?? [])) {
    if (!seen.has(x.id)) seen.set(x.id, { id: x.id, label: x.averaged ? `${x.label} (3-month average)` : x.label, averaged: x.averaged });
  }
  return [...seen.values()];
}
/** One of them in a month: + paid to the department, - paid by it. */
export const betweenSen = (month: WithBetween, id: string): number =>
  (month?.between ?? []).reduce((s, x) => (x.id === id ? s + x.amountSen : s), 0);
/** A figure's share of the month's sales as the table prints a %; nothing in a month without sales. */
export const pctOfSales = (sen: number, salesSen: number): string => {
  const pct = pctOf(sen, salesSen);
  return pct === null ? '' : fmtPctBeside(pct);
};
/** A typed % as its box writes it: to one decimal, or to the two it was typed with. */
export const typedPct = (bp: number): string => {
  const text = `${(Math.abs(bp) / 100).toFixed(2).replace(/0$/, '')}%`;
  return bp < 0 ? `(${text})` : text;
};

/** One figure a box shows: its amount and what was typed on it. */
export type ShownFigure = TypedMark & { amountSen: number };
export type BoxKind = 'amount' | 'percent';

/** A box at rest: the amount, or its % of the month's sales (a typed % as typed); empty where there is no figure. */
export function boxText(kind: BoxKind, x: ShownFigure | undefined, salesSen: number): string {
  if (!x || (x.amountSen === 0 && x.typed === null)) return '';
  if (kind === 'amount') return fmtSenPlain(x.amountSen);
  return x.typed === 'percent' && x.bp !== null ? typedPct(x.bp) : pctOfSales(x.amountSen, salesSen);
}

/** What a box says to anything that is no number. */
export const ASK_A_NUMBER = 'Enter a number, like 1980 or 45.';
const AMOUNT = /^-?\d{1,10}(\.\d{1,2})?$/;
const PERCENT = /^-?\d{1,4}(\.\d{1,2})?$/;

/** What is typed in a box: the amount or the % ("45%" is a % in either box, brackets are below zero), null for nothing,
    'bad' for what is no number. */
export function readBox(kind: BoxKind, text: string): ForecastCell | null | 'bad' {
  const t = text.replace(/[,\s]/g, '').replace(/^\((.+)\)$/, '-$1');
  const digits = t.replace(/%$/, '');
  if (digits === '') return null;
  const as: BoxKind = digits === t ? kind : 'percent';
  if (!(as === 'amount' ? AMOUNT : PERCENT).test(digits)) return 'bad';
  const n = Math.round(Number(digits) * 100) + 0;
  return as === 'amount' ? { amtSen: n } : { bp: n };
}

/** What leaving a box saves: the amount or the % typed, null to take the typed figure off (the box emptied), undefined
    when nothing changed, 'bad' when it is no number. An income line (`income`) takes an amount only, never below zero. */
export function typedCell(
  kind: BoxKind, text: string, rest: string, x: Pick<ShownFigure, 'amountSen' | 'typed' | 'bp'>, income: boolean,
): ForecastCell | null | undefined | 'bad' {
  const cell = readBox(kind, text);
  if (cell === null) return x.typed ? null : undefined;
  if (text.trim() === rest) return undefined;
  if (cell === 'bad' || (income && (!isAmountCell(cell) || cell.amtSen < 0))) return 'bad';
  const same = isAmountCell(cell) ? x.typed === 'amount' && cell.amtSen === x.amountSen : x.typed === 'percent' && cell.bp === x.bp;
  return same ? undefined : cell;
}

const addedUp = (cells: readonly ForecastCell[]): ForecastCell | null => {
  if (cells.length === 0) return null;
  if (cells.every(isAmountCell)) return { amtSen: cells.reduce((s, c) => s + c.amtSen, 0) };
  return cells.some(isAmountCell) ? null : { bp: cells.reduce((s, c) => s + (isAmountCell(c) ? 0 : c.bp), 0) };
};
const SAME_BP = 0.00005;
const sameCell = (a: ForecastCell, b: ForecastCell | undefined): boolean =>
  b !== undefined && (isAmountCell(a) ? isAmountCell(b) && a.amtSen === b.amtSen : !isAmountCell(b) && Math.abs(a.bp - b.bp) < SAME_BP);

/** What single departments have typed on a line themselves. Every typed figure is stored by department, so one typed on All
    departments is known by its parts: they are what All departments shares their sum out to. Those are nobody's own. */
export function typedByDepartments(depts: ForecastDepartments, typed: TypedGrid, month: string, line: string): TypedLine {
  const cells = typedOn(typed, month, line);
  const whole = addedUp(Object.values(cells));
  if (!whole) return cells;
  const parts = shareOut(depts, line, whole);
  const shared = Object.keys(parts).length === Object.keys(cells).length && Object.entries(cells).every(([k, c]) => sameCell(c, ownOf(parts, k)));
  return shared ? {} : cells;
}

/** The change a typed cell is: the department's own, or — on All departments — each department's by the line's
    usual shares, any other department's typed figure on the line taken off. */
export function typingOf(depts: ForecastDepartments, typed: TypedGrid, dept: string, month: string, line: string, cell: ForecastCell | null): ForecastTyping {
  if (dept !== ALL_DEPARTMENTS) return { month, line, cells: { [dept]: cell } };
  const off = Object.fromEntries(Object.keys(typedOn(typed, month, line)).map((k) => [k, null] as const));
  return { month, line, cells: cell ? { ...off, ...shareOut(depts, line, cell) } : off };
}
