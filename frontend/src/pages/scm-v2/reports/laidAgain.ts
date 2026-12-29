// ----------------------------------------------------------------------------
// laidAgain — a report as it was read, its figures on the layout its rows have since
// been dragged to (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」), as the
// server will lay it when it is next read: vendor/shared/report-laying.ts, the server's
// own. On the P&L a line may have changed blocks: the blocks' totals and the profits between
// them are added up again, the net profit is what it was. `at` is what useReportDrag's
// `later` says of the read: null leaves it as it came.
// ----------------------------------------------------------------------------

import type { CashFlowForecast } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import { unitMonth, type AllTotals, type DepartmentView, type DepartmentsAll, type DeptMonth } from '../../../vendor/scm/lib/department-queries';
import type { PnlViewsPayload } from '../../../vendor/scm/lib/pnl-views-queries';
import type { LaidNode, Layout, LayoutItem } from '../../../vendor/scm/lib/report-layout';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import { laidSum, layOutAgain, layOutCashRows, layOutPnlAgain, pnlTotals, type PnlLaid, type PnlTotals } from '../../../vendor/shared/report-laying';

/** The layout a read is to be laid on again, and for which company. */
export type LayoutFor = { layout: Layout; companyId: number };
export type Later = (asOf: string | undefined) => LayoutFor | null;

const itemsOf = ({ layout }: LayoutFor, block: string): LayoutItem[] => layout.blocks[block] ?? [];
const pnlBlocksOn = (laid: PnlLaid, at: LayoutFor, baseSen: number | null): PnlLaid => layOutPnlAgain(laid, at.layout.blocks, at.companyId, baseSen);
const totalsOf = (laid: PnlLaid, cell: string | null): PnlTotals => pnlTotals((b) => laidSum(laid[b], cell));

/** The P&L. */
export function pnlOn<R extends { layout: { baseSen: number | null } & PnlLaid; totals: object }>(r: R, at: LayoutFor | null): R {
  if (!at) return r;
  const laid = pnlBlocksOn(r.layout, at, r.layout.baseSen);
  return { ...r, layout: { ...r.layout, ...laid, stored: true }, totals: { ...r.totals, ...totalsOf(laid, null) } };
}

/** The Balance Sheet: a row stays in its block. */
export function balanceSheetOn<R extends { layout: { baseSen: number | null; assets: LaidNode[]; liabilities: LaidNode[]; equity: LaidNode[] } }>(r: R, at: LayoutFor | null): R {
  if (!at) return r;
  const on = (block: 'assets' | 'liabilities' | 'equity') => layOutAgain(r.layout[block], itemsOf(at, block), at.companyId, r.layout.baseSen);
  return { ...r, layout: { ...r.layout, assets: on('assets'), liabilities: on('liabilities'), equity: on('equity'), stored: true } };
}

/** The views side by side: each is laid on the P&L's layout. */
export const viewsOn = (r: PnlViewsPayload, at: LayoutFor | null): PnlViewsPayload =>
  (at ? { ...r, actual: pnlOn(r.actual, at), performance: pnlOn(r.performance, at), forecast: r.forecast && pnlOn(r.forecast, at) } : r);

/** All departments; a % is of the column's sales, which the page works out. */
export function allDepartmentsOn(r: DepartmentsAll, at: LayoutFor | null): DepartmentsAll {
  if (!at) return r;
  const blocks = pnlBlocksOn(r.blocks, at, null);
  const on = (key: string, had: AllTotals): AllTotals => {
    const t = totalsOf(blocks, key);
    return { ...t, betweenSen: had.betweenSen, profitBeforeTaxSen: t.profitBeforeTaxSen + had.betweenSen, netProfitSen: t.netProfitSen + had.betweenSen };
  };
  return { ...r, blocks, totals: Object.fromEntries(Object.entries(r.totals).flatMap(([key, had]) => (had ? [[key, on(key, had)]] : []))) };
}

function monthOn<M extends DeptMonth>(m: M, laid: PnlLaid, cell: string): M {
  const t = totalsOf(laid, cell);
  return {
    ...m, salesSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, grossSen: t.grossProfitSen, otherIncomeSen: t.otherIncomeSen, expensesSen: t.expensesSen,
    taxationSen: t.taxationSen,
  };
}
/** A department's page, with its showrooms' own figures. */
export function departmentOn(r: DepartmentView, at: LayoutFor | null): DepartmentView {
  if (!at) return r;
  const { showrooms } = r;
  const tree = pnlBlocksOn(r.tree, at, null);
  const rooms = showrooms && pnlBlocksOn(showrooms.tree, at, null);
  return {
    ...r, tree, perMonth: r.perMonth.map((m) => monthOn(m, tree, m.month)),
    showrooms: showrooms && rooms && { ...showrooms, tree: rooms, perMonth: showrooms.perMonth.map((m) => monthOn(m, rooms, unitMonth(m.unit, m.month))) },
  };
}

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
