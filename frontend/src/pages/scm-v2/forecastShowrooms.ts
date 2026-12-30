import { OTHERS, type DepartmentView, type DeptMonth, type DeptNode, type ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import { leftOutOf, monthsIn, type LeftOut } from './departmentPnlPage';
import type { DepartmentShares } from '../../vendor/shared/forecast-departments';
import {
  ownOf, type DepartmentFigures, type DepartmentMonth, type DepartmentTotals, type ForecastAccount, type ForecastDepartments, type ForecastPlaces, type SupplierFigure, type TypedAs, type TypedMark,
} from '../../vendor/shared/forecast-pnl';

/** The one department a company's showrooms are (owner 2026-12-29: 「我希望是我点showroom然后才会有each showroom 给我填」): its key in
    the books, its name on the page, and its parts, each showroom and then Others, what names none. */
export type ShowroomParts = { key: string; label: string; units: ShowroomUnit[] };
/** The showrooms as a page shows them: their one department, and those ticked in it. */
export type ShowroomsShown = { parts: ShowroomParts; ticked: readonly ShowroomUnit[] };

type Places = Pick<ForecastPlaces, 'sell' | 'fairs' | 'others' | 'department'>;
/** Whether these figures are a place's: where the company sells, what names no place, or the showrooms added up. */
export const isPlace = <P extends Pick<Places, 'sell' | 'others' | 'department'>>(places: P | null, on: string): places is P =>
  places !== null && (places.sell.includes(on) || on === places.others || on === places.department);
/** The showrooms the forecast tells apart, by its columns; null where it tells none. */
export function showroomParts(places: Places | null, columns: ForecastDepartments['columns']): ShowroomParts | null {
  if (!places) return null;
  const nameOf = (key: string): string | undefined => columns.find((c) => c.key === key)?.label;
  const keys = [...places.sell.filter((key) => key !== places.fairs), places.others];
  return { key: places.department, label: nameOf(places.department) ?? 'Showroom', units: keys.map((key) => ({ key, label: nameOf(key) ?? key })) };
}

const isPart = (parts: ShowroomParts, key: string): boolean => parts.units.some((u) => u.key === key);

type Choice = { value: string; label: string };
/** The department bar with the showrooms as the one department they are, where the first of them stood. */
export function showroomChoices(choices: readonly Choice[], parts: ShowroomParts | null): Choice[] {
  if (!parts) return [...choices];
  const at = choices.findIndex((c) => isPart(parts, c.value));
  return choices.flatMap((c, i) => (isPart(parts, c.value) ? (i === at ? [{ value: parts.key, label: parts.label }] : []) : [c]));
}

type Figure = TypedMark & { amountSen: number };
const total = <T>(rows: readonly T[], of: (x: T) => number): number => rows.reduce((s, x) => s + of(x), 0);
const howTyped = (rows: readonly TypedMark[]): TypedAs | null => {
  const kinds = [...new Set(rows.flatMap((x) => x.typed ?? []))];
  return kinds.length > 1 ? 'mixed' : kinds[0] ?? null;
};
const byId = <T>(rows: readonly T[], idOf: (x: T) => string): T[][] => {
  const out = new Map<string, T[]>();
  for (const x of rows) out.set(idOf(x), [...(out.get(idOf(x)) ?? []), x]);
  return [...out.values()];
};
const figuresAdded = <T extends Figure>(rows: readonly T[], idOf: (x: T) => string): T[] => byId(rows, idOf).map((its) => ({
  ...its[0]!, amountSen: total(its, (x) => x.amountSen), systemSen: total(its, (x) => x.systemSen), typed: howTyped(its), bp: null,
}));
const suppliersAdded = (rows: readonly SupplierFigure[]): SupplierFigure[] =>
  byId(rows, (s) => s.supplierId).map((its) => ({ ...its[0]!, amountSen: total(its, (s) => s.amountSen), shareSen: total(its, (s) => s.shareSen), bp: null }));
const totalsAdded = (rows: readonly DepartmentTotals[]): DepartmentTotals => {
  const sum = (key: keyof DepartmentTotals): number => total(rows, (t) => t[key]);
  return {
    tradingIncomeSen: sum('tradingIncomeSen'), costOfSalesSen: sum('costOfSalesSen'), grossProfitSen: sum('grossProfitSen'), otherIncomeSen: sum('otherIncomeSen'), expensesSen: sum('expensesSen'),
    betweenSen: sum('betweenSen'), profitBeforeTaxSen: sum('profitBeforeTaxSen'), taxationSen: sum('taxationSen'), netProfitSen: sum('netProfitSen'),
  };
};

/** A month with one more department beside its own: these showrooms added up, on the sales they have together, a purchase
    line's % of those of its product. */
export function withShowroomsAdded(month: DepartmentMonth, parts: ShowroomParts, keys: readonly string[], accounts: readonly ForecastAccount[]): DepartmentMonth {
  const its = month.departments.filter((d) => keys.includes(d.key));
  const totals = totalsAdded(its.map((d) => d.totals));
  const products = new Map(accounts.map((a) => [a.code, a.basis ?? []] as const));
  const soldOf = (codes: readonly string[]): number => total(its.flatMap((d) => d.lines).filter((l) => codes.includes(l.code)), (l) => l.amountSen);
  const basisOf = (code: string): number => { const of = products.get(code) ?? []; return of.length > 0 ? soldOf(of) : totals.tradingIncomeSen; };
  const suppliers = new Map(byId(its.flatMap((d) => d.lines), (l) => l.code).map((of) => [of[0]!.code, suppliersAdded(of.flatMap((l) => l.bySupplier))] as const));
  const added: DepartmentFigures = {
    key: parts.key, label: parts.label,
    fairs: figuresAdded(its.flatMap((d) => d.fairs), (x) => x.key),
    lines: figuresAdded(its.flatMap((d) => d.lines), (l) => l.code).map((l) => ({ ...l, basisSen: basisOf(l.code), bySupplier: suppliers.get(l.code)! })),
    figures: figuresAdded(its.flatMap((d) => d.figures), (x) => x.id),
    between: byId(its.flatMap((d) => d.between), (b) => b.id).map((of) => ({ ...of[0]!, amountSen: total(of, (b) => b.amountSen), averaged: of.some((b) => b.averaged) })),
    totals,
  };
  const baseSen = total(keys, (key) => ownOf(month.ownSales, key)?.baseSen ?? 0);
  return { ...month, departments: [...month.departments, added], ownSales: { ...month.ownSales, [parts.key]: { salesSen: totals.tradingIncomeSen, baseSen } } };
}

/** The month a page with these showrooms reads: with them added up beside its own departments, where it does not show one
    alone; as it is on any other page (`rooms` null). */
export const asShown = (month: DepartmentMonth, rooms: ShowroomsShown | null, accounts: readonly ForecastAccount[]): DepartmentMonth =>
  (rooms && rooms.ticked.length !== 1 ? withShowroomsAdded(month, rooms.parts, rooms.ticked.map((u) => u.key), accounts) : month);

/** Whose figures a page has: its department's and, where that is showrooms added up, each ticked one's. */
export const shownOn = (dept: string, rooms: ShowroomsShown | null): string[] => [dept, ...(rooms && dept === rooms.parts.key ? rooms.ticked.map((u) => u.key) : [])];

/** The Department P&L's page of the Showroom as that of these showrooms alone, added up month by month; null where it tells none
    apart. */
export function showroomsRead(view: DepartmentView, keys: readonly string[]): DepartmentView | null {
  const { showrooms, months } = view;
  if (!showrooms) return null;
  const scope = { months, units: [...keys] };
  const at = (nodes: readonly DeptNode[]): DeptNode[] => nodes.map((n) => ({ ...n, ...(n.cells ? { cells: monthsIn(n.cells, scope) } : {}), children: at(n.children) }));
  const { tradingIncome, costOfSales, otherIncome, expenses, taxation } = showrooms.tree;
  return {
    ...view,
    tree: { tradingIncome: at(tradingIncome), costOfSales: at(costOfSales), otherIncome: at(otherIncome), expenses: at(expenses), taxation: at(taxation) },
    between: at(showrooms.between),
    estimated: Object.fromEntries(Object.entries(showrooms.estimated).map(([key, cells]) => [key, monthsIn(cells ?? {}, scope)])),
    perMonth: months.map((month): DeptMonth => {
      const sum = (of: (x: DeptMonth) => number): number => total(showrooms.perMonth.filter((x) => x.month === month && keys.includes(x.unit)), of);
      return {
        month, salesSen: sum((x) => x.salesSen), costOfSalesSen: sum((x) => x.costOfSalesSen), grossSen: sum((x) => x.grossSen), otherIncomeSen: sum((x) => x.otherIncomeSen),
        expensesSen: sum((x) => x.expensesSen), taxationSen: sum((x) => x.taxationSen), betweenSen: sum((x) => x.betweenSen), baseSen: sum((x) => x.baseSen ?? 0), netSen: sum((x) => x.netSen),
      };
    }),
  };
}

/** Actual's departments and who pays whom, with each place in front of the department they are, paying what it pays. */
export function chargesByPlace(d: DepartmentShares): Pick<ForecastDepartments, 'columns' | 'between'> {
  const { places } = d;
  if (!places) return d;
  return {
    columns: d.columns.flatMap((c) => (c.key === places.department ? [...places.columns, c] : [c])),
    between: d.between.flatMap((b) => (b.payer === places.department ? places.columns.map(({ key }) => ({ ...b, payer: key })) : [b])),
  };
}

/** Who pays whom, with the showrooms as the one department they are: how it reads anywhere but on one showroom's own page. */
export function chargesAsOne(d: Pick<ForecastDepartments, 'columns' | 'between'>, parts: ShowroomParts | null, dept: string): Pick<ForecastDepartments, 'columns' | 'between'> {
  if (!parts || isPart(parts, dept)) return d;
  const as = (key: string): string => (isPart(parts, key) ? parts.key : key);
  return {
    columns: [...d.columns, { key: parts.key, label: parts.label }],
    between: byId(d.between.map((b) => ({ ...b, payer: as(b.payer), payee: as(b.payee) })), (b) => `${b.id}|${b.payer}|${b.payee}`).map((of) => of[0]!),
  };
}

/** What Others holds over these months while it is not ticked beside the showrooms; null when nothing. */
export function othersNotTicked(months: ReadonlyArray<DepartmentMonth | undefined>, ticked: readonly ShowroomUnit[]): LeftOut | null {
  if (ticked.some((u) => u.key === OTHERS)) return null;
  return leftOutOf(months.flatMap((m) => m?.departments.find((d) => d.key === OTHERS)?.totals ?? []).map((t) => ({
    salesSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, expensesSen: t.expensesSen, otherIncomeSen: t.otherIncomeSen,
  })));
}
