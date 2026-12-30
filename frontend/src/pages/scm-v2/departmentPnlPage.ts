// ----------------------------------------------------------------------------
// departmentPnlPage — what one department's page adds up, and in which columns: its
// figures by month or, on the Showroom showroom by showroom (owner 2026-12-16:
// 「showroom PNL 我要可以单看一个showroom，或多个showroom」, on both bases since 2026-12-29), the
// ticked showrooms' months.
// Whole range: a column per ticked showroom, then their Total; by month: the Total, then
// each month, the newest leftmost, each split by showroom when asked. Pure.
// ----------------------------------------------------------------------------

import {
  OTHERS, unitMonth,
  type DepartmentView, type DeptMonth, type DeptNode, type Estimated, type ShowroomUnit, type ShowroomsView,
} from '../../vendor/scm/lib/department-queries';
import { eachPnlBlock, ownSum, type PnlBlock, type PnlLaid } from '../../vendor/shared/report-laying';
import { fmtMoney, type GridColumn } from './reports/FinanceGrid';
import { newestFirst, short, spanText, type Mode } from './departmentPnlParts';

const atFirst = (units: readonly ShowroomUnit[]): ShowroomUnit[] => {
  const showrooms = units.filter((u) => u.key !== OTHERS);
  return showrooms.length > 0 ? showrooms : [...units];
};
/** The parts of the Showroom ticked in the address: at first every showroom, Others off. */
export function tickedOf(raw: string | null, units: readonly ShowroomUnit[]): ShowroomUnit[] {
  if (raw === null) return atFirst(units);
  const keys = raw.split(',');
  const known = units.filter((u) => keys.includes(u.key));
  return known.length > 0 || raw === '' ? known : atFirst(units);
}
/** What the address keeps for these ticks: nothing when they are as at first. */
export const tickedParam = (keys: readonly string[], units: readonly ShowroomUnit[]): string | null =>
  (keys.join(',') === atFirst(units).map((u) => u.key).join(',') ? null : keys.join(','));

/** The ticked showrooms as words. */
export const namesOf = (units: readonly ShowroomUnit[], between: string): string => units.map((u) => u.label).join(between);
/** The department with the showrooms ticked in it. */
export const withNames = (label: string, ticked: readonly ShowroomUnit[] | null): string => (ticked && ticked.length > 0 ? `${label}: ${namesOf(ticked, ', ')}` : label);

/** What a column adds up: its months and, showroom by showroom, whose (null: the page is one). */
export type ColumnScope = { months: string[]; units: string[] | null };

/** The page's columns, and what each adds up. `ticked`: the showrooms shown, null on any other page. */
export function pageColumns(at: {
  months: readonly string[]; mode: Mode; split: boolean; showPct: boolean; ticked: readonly ShowroomUnit[] | null;
}): { columns: GridColumn[]; scopes: ReadonlyMap<string, ColumnScope> } {
  const columns: GridColumn[] = [];
  const scopes = new Map<string, ColumnScope>();
  const units = at.ticked ? at.ticked.map((u) => u.key) : null;
  const several = at.ticked && at.ticked.length > 1 ? at.ticked : null;
  const add = (c: Omit<GridColumn, 'kind' | 'width'>, scope: ColumnScope) => {
    columns.push({ ...c, kind: 'money', width: at.showPct ? 172 : c.total ? 130 : 120 });
    scopes.set(c.key, scope);
  };
  const all = [...at.months];
  const span = spanText(all);
  if (at.mode === 'single') {
    for (const u of several ?? []) add({ key: `T:${u.key}`, label: u.label, sub: span }, { months: all, units: [u.key] });
    add({ key: 'T', label: at.ticked?.length === 1 ? at.ticked[0]!.label : 'Total', sub: span, total: true }, { months: all, units });
    return { columns, scopes };
  }
  for (const { key, name, months } of [{ key: 'T', name: span, months: all }, ...newestFirst(all).map((m) => ({ key: m, name: short(m), months: [m] }))]) {
    if (several && at.split) {
      for (const u of several) add({ key: `${key}:${u.key}`, label: u.label, group: name }, { months, units: [u.key] });
      add({ key, label: 'Total', group: name, total: true, edge: true }, { months, units });
    } else if (key === 'T') add({ key, label: 'Total', sub: name, total: true, edge: true }, { months, units });
    else add({ key, label: name }, { months, units });
  }
  return { columns, scopes };
}

/** A figure's cells within a column, month by month. */
export const monthsIn = (cells: Readonly<Record<string, number>>, scope: ColumnScope): Record<string, number> =>
  Object.fromEntries(scope.months.map((m) => [m, scope.units ? scope.units.reduce((x, u) => x + (cells[unitMonth(u, m)] ?? 0), 0) : cells[m] ?? 0]));
/** A figure within a column. */
export const sumIn = (cells: Readonly<Record<string, number>>, scope: ColumnScope): number =>
  Object.values(monthsIn(cells, scope)).reduce((a, b) => a + b, 0);

type Cells = Record<string, number>;
/** The page's figures, each by cell: a month's or, showroom by showroom, a showroom's month. `sales`: its own, wherever the
    layout has their lines. */
export type PageFigures = {
  name: string;
  tree: PnlLaid;
  between: DeptNode[];
  sales: Cells;
  of: (f: (m: DeptMonth) => number) => Cells;
  estimated: Estimated;
  anyEstimate: boolean;
  orders: { counted: number; notDelivered: number } | null;
};

const kept = (nodes: readonly DeptNode[], shown: ReadonlySet<string>): DeptNode[] => nodes.flatMap((n): DeptNode[] => {
  if (n.children.length === 0) return Object.entries(n.cells ?? {}).some(([k, v]) => v !== 0 && shown.has(k)) ? [n] : [];
  const children = kept(n.children, shown);
  return children.length > 0 ? [{ ...n, children }] : [];
});

const salesOf = (tree: PnlLaid, cells: readonly string[]): Cells => Object.fromEntries(cells.map((k) => [k, ownSum(tree, 'tradingIncome', k)]));

/** The page's figures; with showrooms ticked, theirs alone: a row none of them has is left out. */
export function pageFigures(p: DepartmentView, rooms: ShowroomsView | null, ticked: readonly ShowroomUnit[]): PageFigures {
  if (!rooms) {
    return {
      name: p.label, tree: p.tree, between: p.between, estimated: p.estimated, anyEstimate: Object.keys(p.estimated).length > 0, orders: p.orders,
      sales: salesOf(p.tree, p.perMonth.map((m) => m.month)),
      of: (f) => Object.fromEntries(p.perMonth.map((m) => [m.month, f(m)])),
    };
  }
  const shown = new Set(ticked.flatMap((u) => p.months.map((m) => unitMonth(u.key, m))));
  const counted = p.orders ? ticked.map((u) => rooms.orders[u.key] ?? { counted: 0, notDelivered: 0 }) : null;
  return {
    name: ticked.length === 1 ? ticked[0]!.label : p.label,
    tree: eachPnlBlock((b) => kept(rooms.tree[b], shown)),
    between: kept(rooms.between, shown),
    estimated: rooms.estimated,
    anyEstimate: Object.values(rooms.estimated).some((cells) => Object.entries(cells ?? {}).some(([k, v]) => v !== 0 && shown.has(k))),
    orders: counted && { counted: counted.reduce((x, o) => x + o.counted, 0), notDelivered: counted.reduce((x, o) => x + o.notDelivered, 0) },
    sales: salesOf(rooms.tree, rooms.perMonth.map((m) => unitMonth(m.unit, m.month))),
    of: (f) => Object.fromEntries(rooms.perMonth.map((m) => [unitMonth(m.unit, m.month), f(m)])),
  };
}

/** What Others holds while it is not ticked. */
export type LeftOut = { salesSen: number; costOfSalesSen: number; expensesSen: number; otherIncomeSen: number };
/** These added up; null when nothing. */
export function leftOutOf(its: readonly LeftOut[]): LeftOut | null {
  const sum = (key: keyof LeftOut): number => its.reduce((x, m) => x + m[key], 0);
  const left: LeftOut = { salesSen: sum('salesSen'), costOfSalesSen: sum('costOfSalesSen'), expensesSen: sum('expensesSen'), otherIncomeSen: sum('otherIncomeSen') };
  return Object.values(left).every((sen) => sen === 0) ? null : left;
}
/** What Others holds while it is not ticked, so the showrooms' profit is not read as the whole Showroom's; null when nothing. */
export function othersLeftOut(rooms: ShowroomsView, ticked: readonly ShowroomUnit[]): LeftOut | null {
  if (ticked.some((u) => u.key === OTHERS)) return null;
  const its = rooms.perMonth.filter((m) => m.unit === OTHERS).map((m) => unitMonth(OTHERS, m.month));
  const own = (block: PnlBlock): number => its.reduce((x, cell) => x + ownSum(rooms.tree, block, cell), 0);
  return leftOutOf([{ salesSen: own('tradingIncome'), costOfSalesSen: own('costOfSales'), expensesSen: own('expenses'), otherIncomeSen: own('otherIncome') }]);
}
/** The same as words. */
export function othersHold(left: LeftOut): string {
  const named: Array<[number, string]> = [[left.salesSen, 'sales'], [left.costOfSalesSen, 'cost of sales'], [left.expensesSen, 'expenses'], [left.otherIncomeSen, 'other income']];
  const parts = named.filter(([sen]) => sen !== 0).map(([sen, what]) => `RM ${fmtMoney(sen)} of ${what}`);
  return `${[parts.slice(0, -1).join(', '), parts.at(-1)].filter(Boolean).join(' and ')} with no showroom written on them`;
}
