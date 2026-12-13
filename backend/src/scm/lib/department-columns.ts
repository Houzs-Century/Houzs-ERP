// ----------------------------------------------------------------------------
// department-columns — what each column of the Department P&L takes (owner 2026-12-03,
// All = the Overall P&L's accounts per department): a department's part
// of every P&L line as the split gives it, the fair transport whole to Setup &
// dismantle and so the income billed for setup and dismantle (owner 2026-12-08), and
// the charges between departments (department-charges.ts) as rows of
// their own, + in the department paid, - in the one paying, so they come out even in
// the Total. Pure.
// ----------------------------------------------------------------------------

import type { ChargeRates, MonthCharges } from './department-charges';
import type { DeptCells, PnlBlock } from './department-pnl';
import type { Department, DeptKey } from './department-rows';

/** A column: one of the company's departments, Logistics' branch Setup & dismantle, or the
    expenses no department claims yet ('none'). */
export type DeptColumn = DeptKey | 'setupDismantle';

/** The company's columns in order: its departments, Setup & dismantle right after Logistics
    when the company has the branch. */
export function planColumns(departments: readonly Department[], setupDismantle: boolean): DeptColumn[] {
  const out: DeptColumn[] = [];
  for (const d of departments) {
    out.push(d);
    if (d === 'logistics' && setupDismantle) out.push('setupDismantle');
  }
  return out;
}

const sumCells = (cells: DeptCells): number => Object.values(cells).reduce((a: number, b) => a + b, 0);

const hasBranch = (moved: ReadonlySet<string>): boolean => moved.size > 0;

/** The column one part of a split line counts in: a setup and dismantle charge is Setup &
    dismantle's where the company has the branch, any other part its department's. A company
    has the branch exactly where it carries fair transport accounts (`moved`, the route's
    hasSetupDismantle). */
export const partColumn = (part: { dept: DeptKey; setup: boolean }, moved: ReadonlySet<string>): DeptColumn =>
  (part.setup && hasBranch(moved) ? 'setupDismantle' : part.dept);

/** What one column takes of one split line: the fair transport accounts (`moved`) go whole to
    Setup & dismantle, whichever department booked them, and so does the line's part worded as a
    setup and dismantle charge (`setup`) where the company has the branch; any other part is the
    column's own. */
export function columnPart(column: DeptColumn, block: PnlBlock, line: { code: string; cells: DeptCells; setup?: DeptCells }, moved: ReadonlySet<string>): number {
  if (block === 'expenses' && moved.has(line.code)) return column === 'setupDismantle' ? sumCells(line.cells) : 0;
  const setup = hasBranch(moved) ? line.setup ?? {} : {};
  if (column === 'setupDismantle') return sumCells(setup);
  return (line.cells[column] ?? 0) - (setup[column] ?? 0);
}

/** A charge between departments, month by month: who pays it, who is paid, and its rate of the
    month's sales excluding service (null: the in-house trips, priced trip by trip). */
export type BetweenRow = { id: string; label: string; payer: DeptColumn; payee: DeptColumn; bp: number | null; months: Record<string, number> };

const pct = (bp: number): string => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;

/** The charges between departments over the months: the selling department pays G&A, Operation
    and Setup & dismantle their rates, Operation passes Logistics its rate, and Setup & dismantle
    pays Logistics for the in-house setup and dismantle trips (`trips`, only where the branch is). */
export function betweenRows(input: {
  charges: readonly MonthCharges[]; rates: ChargeRates; selling: Department; trips: ReadonlyMap<string, number> | null;
}): BetweenRow[] {
  const r = input.rates;
  const of = (pick: (m: MonthCharges) => number): Record<string, number> =>
    Object.fromEntries(input.charges.map((m) => [m.month, pick(m)] as const).filter(([, v]) => v !== 0));
  const rows: BetweenRow[] = [
    { id: 'charge:ga', label: `G&A — ${pct(r.gaBp)} of sales excluding service`, payer: input.selling, payee: 'ga', bp: r.gaBp, months: of((m) => m.ga) },
    { id: 'charge:operation', label: `Operation — ${pct(r.operationBp)} of sales excluding service`, payer: input.selling, payee: 'operation', bp: r.operationBp, months: of((m) => m.operation) },
    { id: 'charge:logistics', label: `Logistics — ${pct(r.logisticsBp)} of sales excluding service, from Operation`, payer: 'operation', payee: 'logistics', bp: r.logisticsBp, months: of((m) => m.logistics) },
    { id: 'charge:setupDismantle', label: `Setup & dismantle — ${pct(r.setupDismantleBp)} of sales excluding service`, payer: input.selling, payee: 'setupDismantle', bp: r.setupDismantleBp, months: of((m) => m.setupDismantle) },
    {
      id: 'charge:trips', label: 'In-house setup & dismantle trips, Setup & dismantle to Logistics', payer: 'setupDismantle', payee: 'logistics', bp: null,
      months: Object.fromEntries([...(input.trips ?? new Map<string, number>())].filter(([, v]) => v !== 0)),
    },
  ];
  return rows.filter((x) => x.payer !== x.payee && Object.keys(x.months).length > 0);
}

/** A charge's figure in one column, month by month: + where it is paid, - where it pays; null elsewhere. */
export function betweenCells(row: BetweenRow, column: DeptColumn): Record<string, number> | null {
  const sign = row.payee === column ? 1 : row.payer === column ? -1 : 0;
  if (sign === 0) return null;
  return Object.fromEntries(Object.entries(row.months).map(([m, v]) => [m, sign * v] as const));
}
