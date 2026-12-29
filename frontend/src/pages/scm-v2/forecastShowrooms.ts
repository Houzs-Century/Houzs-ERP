import { OTHERS, type ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import {
  ownOf, type DepartmentFigures, type DepartmentMonth, type DepartmentTotals, type ForecastDepartments, type ForecastPlaces, type TypedAs, type TypedMark,
} from '../../vendor/shared/forecast-pnl';

/** The one department a company's showrooms are (owner 2026-12-29: 「我希望是我点showroom然后才会有each showroom 给我填」): its key in
    the books, its name on the page, and its parts, each showroom and then Others, what names none. */
export type ShowroomParts = { key: string; label: string; units: ShowroomUnit[] };

/** The showrooms the forecast tells apart, by its columns; null where it tells none. */
export function showroomParts(places: ForecastPlaces | null, columns: ForecastDepartments['columns']): ShowroomParts | null {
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
const totalsAdded = (rows: readonly DepartmentTotals[]): DepartmentTotals => {
  const sum = (key: keyof DepartmentTotals): number => total(rows, (t) => t[key]);
  return {
    tradingIncomeSen: sum('tradingIncomeSen'), costOfSalesSen: sum('costOfSalesSen'), grossProfitSen: sum('grossProfitSen'), otherIncomeSen: sum('otherIncomeSen'), expensesSen: sum('expensesSen'),
    betweenSen: sum('betweenSen'), profitBeforeTaxSen: sum('profitBeforeTaxSen'), taxationSen: sum('taxationSen'), netProfitSen: sum('netProfitSen'),
  };
};

/** A month with one more department beside its own: these showrooms added up, on the sales they have together. */
export function withShowroomsAdded(month: DepartmentMonth, parts: ShowroomParts, keys: readonly string[]): DepartmentMonth {
  const its = month.departments.filter((d) => keys.includes(d.key));
  const basisOf = new Map(byId(its.flatMap((d) => d.lines), (l) => l.code).map((of) => [of[0]!.code, total(of, (l) => l.basisSen)] as const));
  const added: DepartmentFigures = {
    key: parts.key, label: parts.label,
    fairs: figuresAdded(its.flatMap((d) => d.fairs), (x) => x.key),
    lines: figuresAdded(its.flatMap((d) => d.lines), (l) => l.code).map((l) => ({ ...l, basisSen: basisOf.get(l.code) ?? 0, bySupplier: [] })),
    figures: figuresAdded(its.flatMap((d) => d.figures), (x) => x.id),
    between: byId(its.flatMap((d) => d.between), (b) => b.id).map((of) => ({ ...of[0]!, amountSen: total(of, (b) => b.amountSen), averaged: of.some((b) => b.averaged) })),
    totals: totalsAdded(its.map((d) => d.totals)),
  };
  const baseSen = total(keys, (key) => ownOf(month.ownSales, key)?.baseSen ?? 0);
  return { ...month, departments: [...month.departments, added], ownSales: { ...month.ownSales, [parts.key]: { salesSen: added.totals.tradingIncomeSen, baseSen } } };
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
export function othersNotTicked(months: ReadonlyArray<DepartmentMonth | undefined>, ticked: readonly ShowroomUnit[]): { expensesSen: number; otherIncomeSen: number } | null {
  if (ticked.some((u) => u.key === OTHERS)) return null;
  const its = months.flatMap((m) => m?.departments.find((d) => d.key === OTHERS)?.totals ?? []);
  const expensesSen = total(its, (t) => t.expensesSen);
  const otherIncomeSen = total(its, (t) => t.otherIncomeSen);
  return expensesSen === 0 && otherIncomeSen === 0 ? null : { expensesSen, otherIncomeSen };
}
