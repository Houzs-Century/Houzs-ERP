// ----------------------------------------------------------------------------
// forecastShowroomColumns — the Forecast P&L's Showroom page, side by side: under
// every month a column for each showroom ticked, its whole P&L down it to type in,
// and then the month's Total (owner 2026-12-29: 「应该是一个 showroom 就一个 column 吧，
// 然后才会有 monthly total，因为每个 showroom 的 costing expenses 也是不一样的」); a month that
// stands as Actual | Forecast | Difference has the three of each. A showroom's column
// is the page's own keyed as `unitMonth` keys a month, so the table adds it up like any
// other; the Total keeps the keys the columns had. The same in both views. Pure.
// ----------------------------------------------------------------------------

import { unitMonth, type ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import { TOTAL, type MonthViews, type Scopes } from './forecastTable';
import type { GridColumn, GridRow } from './reports/FinanceGrid';

type Units = readonly ShowroomUnit[];
type Laid = { columns: GridColumn[]; scopes: Scopes };
type Line = Omit<GridRow, 'id' | 'label'>;

const DIFFERENCE_WIDTH = 120;

const monthsTogether = (columns: readonly GridColumn[]): GridColumn[][] => {
  const out: GridColumn[][] = [];
  for (const c of columns) {
    const last = out.at(-1);
    if (last && c.group !== undefined && last[0]!.group === c.group) last.push(c); else out.push([c]);
  }
  return out;
};

/** The page's columns (`columns`, and what each adds up) laid by showroom: each month's once for every showroom, then added up
    as they were, under the month's name; over the whole range, one column for each and the Total. A showroom's alone is typed
    in, so the Total is as wide as a figure that is not; it alone keeps a month's tools. A difference is a % of nothing. */
export function columnsByShowroom({ columns, scopes }: Laid, units: Units, showPct: boolean): Laid {
  const plain = showPct ? 172 : 120;
  const wholeRange = columns.length === 1 && columns[0]!.key === TOTAL;
  const laid: GridColumn[] = [];
  const over = new Map(scopes);
  for (const block of monthsTogether(columns)) {
    const first = block[0]!;
    const alone = first.group === undefined;
    const month = wholeRange ? undefined : first.group ?? (first.key === TOTAL ? first.sub : first.label);
    const named = (c: GridColumn, name: string): GridColumn => ({
      ...c, over: month, ...(alone ? { label: name, sub: wholeRange ? c.sub : undefined } : { group: name }),
      ...(c.tint === 'difference' ? { noPct: true, width: DIFFERENCE_WIDTH } : {}),
    });
    for (const u of units) {
      for (const c of block) {
        const key = unitMonth(u.key, c.key);
        over.set(key, scopes.get(c.key)!.map((m) => unitMonth(u.key, m)));
        laid.push({ ...named(c, u.label), key, widthKey: c.widthKey ?? c.key, total: false, tools: undefined, ...(alone ? { edge: false, softEdge: true } : {}) });
      }
    }
    for (const c of block) {
      const its = named(c, 'Total');
      laid.push({
        ...its, total: true, width: Math.min(its.width, plain), ...(c.tint === 'difference' || c.widthKey === 'actual' ? {} : { widthKey: 'total' }), ...(alone ? { edge: !wholeRange } : {}),
      });
    }
  }
  return { columns: laid, scopes: over };
}

/** Every month of the page by its key in the table: its department's own (`dept`), and each showroom's. */
export const monthsByShowroom = (tables: ReadonlyMap<string, MonthViews>, dept: string): MonthViews =>
  Object.fromEntries([...tables].flatMap(([on, its]) => Object.entries(its).map(([m, v]) => [on === dept ? m : unitMonth(on, m), v] as const)));

/** What a figure opens: in a showroom's column what it opens on that one's own page (`of`), in any other the department's. */
export const detailByShowroom = (dept: string, of: (on: string) => GridRow['detail']): GridRow['detail'] => (key, close) => {
  const at = key.indexOf('|');
  return (at < 0 ? of(dept)?.(key, close) : of(key.slice(0, at))?.(key.slice(at + 1), close)) ?? null;
};

/** A line across the page: its row on the department (`rowOn` of `dept`), and each showroom's own row in that one's columns. A
    zero shows where its own row shows it. */
export function rowByShowroom(dept: string, units: Units, rowOn: (on: string) => Line): Line {
  const rows = new Map([dept, ...units.map((u) => u.key)].map((on) => [on, rowOn(on)] as const));
  const across = <T>(of: (row: Line) => Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries([...rows].flatMap(([on, row]) => Object.entries(of(row)).map(([key, x]) => [on === dept ? key : unitMonth(on, key), x] as const)));
  const estimate = across((row) => row.estimate ?? {});
  return {
    ...rows.get(dept)!,
    cells: across((row) => (row.zeroShows ? row.cells : Object.fromEntries(Object.entries(row.cells).map(([key, x]) => [key, x === 0 ? null : x])))),
    pct: across((row) => row.pct ?? {}),
    ...(Object.keys(estimate).length > 0 ? { estimate } : {}),
    zeroShows: [...rows.values()].some((row) => row.zeroShows),
    detail: detailByShowroom(dept, (on) => rows.get(on)?.detail),
  };
}
