import type { ForecastResponse, ForecastSave } from '../../vendor/scm/lib/forecast-queries';
import { NO_DRIVERS, anyDriver, type DriverGrid, type ForecastDrivers } from '../../vendor/shared/forecast-auto';
import { anyTyped, type PastTyped } from '../../vendor/shared/forecast-past';
import { inheritMonth, inheritUnderLines, ownOf, type DepartmentGrid, type ForecastCell, type ForecastGrid, type SupplierGrid } from '../../vendor/shared/forecast-pnl';
import { ALL_DEPARTMENTS } from './forecastPerformanceView';

/** What is typed, month by month: the company's lines, its purchase lines' suppliers, what is typed for one department (owner
    2026-12-21). */
export type TypedFigures = { grid: ForecastGrid; sup: SupplierGrid; departments: DepartmentGrid };
/** Everything typed on the Forecast P&L's Actual, as the page holds it until Save: the months' figures, the sales' drivers and
    each month's switch; `past`, what is typed on the months gone by since they went by (owner 2026-12-23: 「为什么9月到11月不能
    改吗」, then 「要」), over the forecast kept for each. */
export type ForecastDraft = TypedFigures & { past: TypedFigures; drivers: DriverGrid; autoFill: Record<string, boolean> };

const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : x));

/** The draft the server's read starts from. */
export const draftOf = (r: ForecastResponse): ForecastDraft => ({
  grid: r.months, sup: r.suppliers ?? {}, departments: r.departments ?? {}, drivers: r.drivers ?? {}, autoFill: r.autoFill ?? {},
  past: { grid: r.past?.months ?? {}, sup: r.past?.suppliers ?? {}, departments: r.past?.departments ?? {} },
});
/** Whether two drafts say the same, whatever order their keys came in. */
export const sameDraft = (a: ForecastDraft, b: ForecastDraft): boolean => canon(a) === canon(b);
/** Whether any line, supplier or department figure is typed. */
export const hasFigures = (d: ForecastDraft): boolean =>
  [d.grid, d.sup, d.departments].some((g) => Object.values(g).some((lines) => Object.keys(lines).length > 0));
/** Whether the month was added to the grid or has a line typed in it. */
export const onGrid = (d: ForecastDraft, m: string): boolean => [d.grid, d.sup, d.departments].some((g) => m in g);
/** Whether anything of the month is typed: what its × clears. */
export const typedIn = (d: ForecastDraft, m: string): boolean => onGrid(d, m) || m in d.drivers;
/** One month of what is typed. */
export const figuresAt = (t: TypedFigures, m: string): PastTyped =>
  ({ lines: ownOf(t.grid, m) ?? {}, suppliers: ownOf(t.sup, m) ?? {}, departments: ownOf(t.departments, m) ?? {} });

type UnderLines = Record<string, Record<string, Record<string, ForecastCell>>>;
const without = <T>(g: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(g).filter(([k]) => k !== key));
const put = <T extends object>(g: Record<string, T>, key: string, value: T): Record<string, T> =>
  (Object.keys(value).length > 0 ? { ...g, [key]: value } : without(g, key));
/** The figures under the lines, a supplier's or a department's, with one set or cleared; a line or a month left with none goes. */
export function withCellUnder(g: UnderLines, m: string, code: string, id: string, cell: ForecastCell | null): UnderLines {
  const lines = ownOf(g, m) ?? {};
  const cells = ownOf(lines, code) ?? {};
  return put(g, m, put(lines, code, cell ? { ...cells, [id]: cell } : without(cells, id)));
}

/** A line typed over, or its typed figure taken off (null). On a department it is that department's; on All departments it
    is the company's, in place of whatever single departments have typed on the line that month. */
export function withLineTyped<T extends TypedFigures>(d: T, m: string, code: string, dept: string, cell: ForecastCell | null): T {
  if (dept !== ALL_DEPARTMENTS) return { ...d, departments: withCellUnder(d.departments, m, code, dept, cell) };
  const lines = ownOf(d.grid, m) ?? {};
  const grid = cell ? { ...d.grid, [m]: { ...lines, [code]: cell } } : m in d.grid ? { ...d.grid, [m]: without(lines, code) } : d.grid;
  return { ...d, grid, departments: put(d.departments, m, without(ownOf(d.departments, m) ?? {}, code)) };
}

/** What is typed on a line for the showrooms and the fairs as the one `department` they are, from before each had its own page
    (owner 2026-12-29), as each one's own, the way they show (`parts`, sen by place); one typed for itself keeps its own. */
export function withPlacesTyped<T extends TypedFigures>(d: T, m: string, code: string, department: string, parts: Readonly<Record<string, number>>): T {
  const cells = ownOf(ownOf(d.departments, m), code) ?? {};
  if (!(department in cells)) return d;
  const theirs = Object.entries(parts).filter(([key]) => !(key in cells));
  const each = theirs.reduce((g, [key, sen]) => withCellUnder(g, m, code, key, { amtSen: sen }), d.departments);
  return { ...d, departments: withCellUnder(each, m, code, department, null) };
}

/** The typed drivers with one set or cleared; a month left with none goes. */
export function withDriver(g: DriverGrid, m: string, key: keyof ForecastDrivers, value: number | null): DriverGrid {
  const month: ForecastDrivers = { ...NO_DRIVERS, ...ownOf(g, m), [key]: value };
  return anyDriver(month) ? { ...g, [m]: month } : without(g, m);
}

/** A month with nothing typed in it any more; `keepSwitch`: a worked-out month keeps its Auto as set. */
export function withoutMonth(d: ForecastDraft, m: string, keepSwitch: boolean): ForecastDraft {
  return {
    ...d, grid: without(d.grid, m), sup: without(d.sup, m), departments: without(d.departments, m), drivers: without(d.drivers, m),
    autoFill: keepSwitch ? d.autoFill : without(d.autoFill, m),
  };
}

/** A month gone by typed on (`change`). With no forecast kept for it (`kept` false) it starts from what was typed while it ran,
    which stands for it until then. */
export function withPast(d: ForecastDraft, m: string, kept: boolean, change: (t: TypedFigures) => TypedFigures): ForecastDraft {
  const ran = figuresAt(d, m);
  const fresh = !kept && !anyTyped(figuresAt(d.past, m));
  const { grid, sup, departments } = change(fresh
    ? { grid: put(d.past.grid, m, ran.lines), sup: put(d.past.sup, m, ran.suppliers), departments: put(d.past.departments, m, ran.departments) }
    : d.past);
  return { ...d, past: { grid: put(grid, m, ownOf(grid, m) ?? {}), sup, departments } };
}
/** A month gone by with nothing typed on it any more: its forecast as it was. */
export const withoutPast = (d: ForecastDraft, m: string): ForecastDraft =>
  ({ ...d, past: { grid: without(d.past.grid, m), sup: without(d.past.sup, m), departments: without(d.past.departments, m) } });

/** A month's Auto pressed: off is kept, on again is no mark at all where none was saved (`marked`: one was). */
export const withAuto = (d: ForecastDraft, m: string, on: boolean, marked: boolean): ForecastDraft =>
  ({ ...d, autoFill: on && !marked ? without(d.autoFill, m) : { ...d.autoFill, [m]: on } });

/** A month added from the one before it: its percentages, a supplier's and a department's too, and none of its amounts. */
export function withMonthAdded(d: ForecastDraft, m: string, before: string | undefined): ForecastDraft {
  const from = <T>(g: Record<string, T>): T | undefined => (before === undefined ? undefined : ownOf(g, before));
  return {
    ...d,
    grid: { ...d.grid, [m]: inheritMonth(from(d.grid)) },
    sup: put(d.sup, m, inheritUnderLines(from(d.sup))),
    departments: put(d.departments, m, inheritUnderLines(from(d.departments))),
  };
}

const monthsOf = (...grids: ReadonlyArray<Record<string, unknown>>): string[] => [...new Set(grids.flatMap((g) => Object.keys(g)))].sort();
const only = <T>(g: Record<string, T>, months: readonly string[]): Record<string, T> => Object.fromEntries(Object.entries(g).filter(([m]) => months.includes(m)));

/** What Save sends: every month from `current` on with something typed or switched off, each with its switch, and the months
    gone by whose typed figures are not the `saved` ones, each whole. What was typed on a month while it ran is not sent once it
    is gone by, unless it is what changed. `current` is the server's month, '' where it is not known: every month is sent. */
export function draftToSave(d: ForecastDraft, saved: ForecastDraft, current: string): ForecastSave {
  const off = Object.keys(d.autoFill).filter((m) => d.autoFill[m] === false);
  const ran = (x: ForecastDraft, m: string): string => canon([figuresAt(x, m), ownOf(x.drivers, m) ?? null, x.autoFill[m] ?? true]);
  const sent = [...new Set([...monthsOf(d.grid, d.sup, d.departments, d.drivers), ...off])].filter((m) => m >= current || ran(d, m) !== ran(saved, m)).sort();
  const past = [d.past, saved.past].flatMap((p) => monthsOf(p.grid, p.sup, p.departments));
  const changed = [...new Set(past)].filter((m) => canon(figuresAt(d.past, m)) !== canon(figuresAt(saved.past, m))).sort();
  return {
    months: Object.fromEntries(sent.map((m) => [m, ownOf(d.grid, m) ?? {}])),
    suppliers: only(d.sup, sent),
    departments: only(d.departments, sent),
    drivers: only(d.drivers, sent),
    autoFill: Object.fromEntries(sent.map((m) => [m, d.autoFill[m] !== false])),
    ...(changed.length > 0 ? {
      past: { months: Object.fromEntries(changed.map((m) => [m, ownOf(d.past.grid, m) ?? {}])), suppliers: only(d.past.sup, changed), departments: only(d.past.departments, changed) },
    } : {}),
  };
}
