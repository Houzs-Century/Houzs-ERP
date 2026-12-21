import type { ForecastResponse, ForecastSave } from '../../vendor/scm/lib/forecast-queries';
import { NO_DRIVERS, anyDriver, type DriverGrid, type ForecastDrivers } from '../../vendor/shared/forecast-auto';
import { inheritMonth, inheritUnderLines, ownOf, type DepartmentGrid, type ForecastCell, type ForecastGrid, type SupplierGrid } from '../../vendor/shared/forecast-pnl';
import { ALL_DEPARTMENTS } from './forecastPerformanceView';

/** Everything typed on the Forecast P&L's Actual, as the page holds it until Save: the company's lines, its purchase
    lines' suppliers, what is typed for one department (owner 2026-12-21), the sales' drivers and each month's switch. */
export type ForecastDraft = { grid: ForecastGrid; sup: SupplierGrid; departments: DepartmentGrid; drivers: DriverGrid; autoFill: Record<string, boolean> };

const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : x));

/** The draft the server's read starts from. */
export const draftOf = (r: ForecastResponse): ForecastDraft =>
  ({ grid: r.months, sup: r.suppliers ?? {}, departments: r.departments ?? {}, drivers: r.drivers ?? {}, autoFill: r.autoFill ?? {} });
/** Whether two drafts say the same, whatever order their keys came in. */
export const sameDraft = (a: ForecastDraft, b: ForecastDraft): boolean => canon(a) === canon(b);
/** Whether any line, supplier or department figure is typed. */
export const hasFigures = (d: ForecastDraft): boolean =>
  [d.grid, d.sup, d.departments].some((g) => Object.values(g).some((lines) => Object.keys(lines).length > 0));
/** Whether the month was added to the grid or has a line typed in it. */
export const onGrid = (d: ForecastDraft, m: string): boolean => [d.grid, d.sup, d.departments].some((g) => m in g);
/** Whether anything of the month is typed: what its × clears. */
export const typedIn = (d: ForecastDraft, m: string): boolean => onGrid(d, m) || m in d.drivers;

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
export function withLineTyped(d: ForecastDraft, m: string, code: string, dept: string, cell: ForecastCell | null): ForecastDraft {
  if (dept !== ALL_DEPARTMENTS) return { ...d, departments: withCellUnder(d.departments, m, code, dept, cell) };
  const lines = ownOf(d.grid, m) ?? {};
  const grid = cell ? { ...d.grid, [m]: { ...lines, [code]: cell } } : m in d.grid ? { ...d.grid, [m]: without(lines, code) } : d.grid;
  return { ...d, grid, departments: put(d.departments, m, without(ownOf(d.departments, m) ?? {}, code)) };
}

/** The typed drivers with one set or cleared; a month left with none goes. */
export function withDriver(g: DriverGrid, m: string, key: keyof ForecastDrivers, value: number | null): DriverGrid {
  const month: ForecastDrivers = { ...NO_DRIVERS, ...ownOf(g, m), [key]: value };
  return anyDriver(month) ? { ...g, [m]: month } : without(g, m);
}

/** A month with nothing typed in it any more; `keepSwitch`: a worked-out month keeps its Auto as set. */
export function withoutMonth(d: ForecastDraft, m: string, keepSwitch: boolean): ForecastDraft {
  return {
    grid: without(d.grid, m), sup: without(d.sup, m), departments: without(d.departments, m), drivers: without(d.drivers, m),
    autoFill: keepSwitch ? d.autoFill : without(d.autoFill, m),
  };
}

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

/** What Save sends: every month with something typed or switched off, each with its switch. */
export function draftToSave(d: ForecastDraft): ForecastSave {
  const off = Object.keys(d.autoFill).filter((m) => d.autoFill[m] === false);
  const sent = [...new Set([...[d.grid, d.sup, d.departments, d.drivers].flatMap((g) => Object.keys(g)), ...off])].sort();
  return {
    months: Object.fromEntries(sent.map((m) => [m, ownOf(d.grid, m) ?? {}])),
    suppliers: d.sup,
    departments: d.departments,
    drivers: d.drivers,
    autoFill: Object.fromEntries(sent.map((m) => [m, d.autoFill[m] !== false])),
  };
}
