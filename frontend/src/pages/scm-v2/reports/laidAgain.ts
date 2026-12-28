// ----------------------------------------------------------------------------
// laidAgain — a report as it was read, its figures on the layout its rows have since
// been dragged to (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」), as the
// server will lay it when it is next read: vendor/shared/report-laying.ts, the server's
// own. `at` is what useReportDrag's `later` says of the read: null leaves it as it came.
// ----------------------------------------------------------------------------

import type { CashFlowForecast } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import type { DepartmentView, DepartmentsAll } from '../../../vendor/scm/lib/department-queries';
import type { PnlViewsPayload } from '../../../vendor/scm/lib/pnl-views-queries';
import type { LaidNode, Layout, LayoutItem } from '../../../vendor/scm/lib/report-layout';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import { layOutAgain, layOutCashRows } from '../../../vendor/shared/report-laying';

/** The layout a read is to be laid on again, and for which company. */
export type LayoutFor = { layout: Layout; companyId: number };
export type Later = (asOf: string | undefined) => LayoutFor | null;

const itemsOf = ({ layout }: LayoutFor, block: string): LayoutItem[] => layout.blocks[block] ?? [];
const blocksOn = <B extends string>(blocks: Record<B, LaidNode[]>, at: LayoutFor, baseSen: number | null): Record<B, LaidNode[]> =>
  Object.fromEntries(Object.entries<LaidNode[]>(blocks).map(([b, nodes]) => [b, layOutAgain(nodes, itemsOf(at, b), at.companyId, baseSen)])) as Record<B, LaidNode[]>;

/** The P&L or the Balance Sheet: every list of its `layout` is a block. */
export function statementOn<R extends { layout: { baseSen: number | null } }>(r: R, at: LayoutFor | null): R {
  if (!at) return r;
  const blocks = Object.fromEntries(Object.entries<unknown>(r.layout).filter((x): x is [string, LaidNode[]] => Array.isArray(x[1])));
  return { ...r, layout: { ...r.layout, ...blocksOn(blocks, at, r.layout.baseSen), stored: true } };
}

/** The views side by side: each is laid on the P&L's layout. */
export const viewsOn = (r: PnlViewsPayload, at: LayoutFor | null): PnlViewsPayload =>
  (at ? { ...r, actual: statementOn(r.actual, at), performance: statementOn(r.performance, at), forecast: r.forecast && statementOn(r.forecast, at) } : r);

/** All departments; a % is of the column's sales, which the page works out. */
export const allDepartmentsOn = (r: DepartmentsAll, at: LayoutFor | null): DepartmentsAll => (at ? { ...r, blocks: blocksOn(r.blocks, at, null) } : r);

/** A department's page, with its showrooms' own figures. */
export const departmentOn = (r: DepartmentView, at: LayoutFor | null): DepartmentView =>
  (at ? { ...r, tree: blocksOn(r.tree, at, null), showrooms: r.showrooms && { ...r.showrooms, tree: blocksOn(r.showrooms.tree, at, null) } } : r);

/** The Cash Flow: its receipts and payments on the tree, whose totals stay as they are. */
export function cashFlowOn(r: RpReport, at: LayoutFor | null): RpReport {
  if (!at) return r;
  const { nodes, inSen, outSen } = layOutCashRows(itemsOf(at, 'accounts'), r, at.companyId);
  return { ...r, layout: { ...r.layout, stored: true, tree: nodes, inSen, outSen } };
}

/** Every report of the Cash Flow's forecast, each on the layout of its own read. */
export function cashForecastOn(f: CashFlowForecast, later: Later): CashFlowForecast {
  const on = <M extends { report: RpReport }>(m: M): M => ({ ...m, report: cashFlowOn(m.report, later(m.report.layout.asOf)) });
  return {
    ...f, months: f.months.map(on), docs: f.docs && { ...f.docs, months: f.docs.months.map(on) },
    current: f.current && { ...f.current, upcoming: cashFlowOn(f.current.upcoming, later(f.current.upcoming.layout.asOf)) },
  };
}
