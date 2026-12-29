// ----------------------------------------------------------------------------
// DepartmentPnlAll — All departments on the orders (Performance; in Actual, All is
// the company P&L page itself, Reports.tsx PnLTab): the company's P&L, the Total only
// (owner 2026-12-04: 「all department 我只想看total，不要显示每个department的」) — by
// month, the Total then each month's own (owner 2026-12-08: 「为什么all department 没有by
// month?」) — the P&L's own table, its rows and tree, the Codes switch, the levels, blank
// empty cells, no repeated Total, the estimates shaded — the departments added up, so the
// charges between them come out even and show nowhere. On orders the Total has no lines
// of its own: a department's own page opens the lines behind its figures.
// ----------------------------------------------------------------------------

import { useMemo, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { linesVisible } from '../../vendor/scm/lib/report-layout';
import { statementColumnsTable, type ReportSheet } from '../../vendor/scm/lib/report-sheet';
import type { DepartmentsAll } from '../../vendor/scm/lib/department-queries';
import { useReportTree, type Level } from './ReportLayoutTree';
import { DeptLinesPanel } from './DepartmentPnlLines';
import { ReportExports, ReportHeaderActions, ReportMessage, ReportTiles, type ReportTile } from './reports/reportParts';
import { StatementTable, StockNotClosed } from './reports/StatementTable';
import { ESTIMATE_NOTE, boothText, deptEstimateText, releaseText, standInText } from './reports/pnlEstimates';
import type { StatementColumn, StatementLine } from './reports/statementColumns';
import { linesWithCodes } from './reports/statementTools';
import type { TableDrag } from './reports/useLayoutMoves';
import { fmtMoney } from './reports/FinanceGrid';
import { ownSum } from '../../vendor/shared/report-laying';
import { ALL_TOTAL, type AllLaidOut } from './departmentPnlAllLines';
import { BASIS_WORDS, notAsBooked, pctText, spanText, whole, withEstimateMeta } from './departmentPnlParts';
import st from './reports/Statement.module.css';

function Opened({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return <tr className={st.linesRow}><td colSpan={colSpan}><div className={st.lines}>{children}</div></td></tr>;
}

function TotalOnOrders({ title, orders, onClose }: { title: string; orders: boolean; onClose: () => void }) {
  return (
    <div role="region" aria-label={`Lines of ${title}`} className={st.linesHead}>
      <p className={st.linesState}>
        {orders
          ? 'These are the sales orders’ own figures, by product group: no ledger line stands behind them.'
          : 'On orders the Total adds the departments up: pick a department above for the lines behind its figures.'}
      </p>
      <button type="button" className={st.linesClose} title="Close" aria-label="Close the lines" onClick={onClose}><X size={12} strokeWidth={2} aria-hidden /></button>
    </div>
  );
}

/** A month's column and the read its figures come from (By month). */
export type AllMonth = { column: StatementColumn; p: DepartmentsAll };

export function AllView({ p, months, laid, level, showPct, showCodes, period, drag }: {
  p: DepartmentsAll; months: readonly AllMonth[] | null; laid: AllLaidOut; level: Level; showPct: boolean; showCodes: boolean; period: string; drag: TableDrag | null;
}) {
  const tree = useReportTree(level);
  const words = BASIS_WORDS[p.basis];
  const columns = useMemo<StatementColumn[]>(() => [
    { key: ALL_TOTAL, label: 'Total', sub: p.basis === 'actual' ? 'the books' : 'departments added up', kind: 'total', from: p.from, to: p.to, pct: true },
    ...(months ?? []).map((m) => m.column),
  ], [p, months]);
  const readOf = (column: StatementColumn): DepartmentsAll | null => (column.key === ALL_TOTAL ? p : months?.find((m) => m.column.key === column.key)?.p ?? null);
  const shown = linesVisible(laid.lines, level, tree.open);
  const span = spanText(p.months);

  const figureOpens = (l: StatementLine): boolean => p.basis === 'actual' && laid.of.has(l.id);
  const renderLines = (l: StatementLine, column: StatementColumn | null, close: () => void, colSpan: number): ReactNode => {
    const at = laid.of.get(l.id);
    if (!at) return null;
    if (p.basis !== 'actual') {
      const orders = at.keys.length > 0 && at.keys.every((k) => k.startsWith('order:'));
      return <Opened colSpan={colSpan}><TotalOnOrders title={l.label} orders={orders} onClose={close} /></Opened>;
    }
    return (
      <Opened colSpan={colSpan}>
        <DeptLinesPanel title={l.label} sub={column && column.key !== ALL_TOTAL ? column.label : `Total · ${span}`} onClose={close}
          ask={{ view: 'all', basis: p.basis, d: 'all', block: at.block, from: column?.from ?? p.from, to: column?.to ?? p.to, keys: at.keys, showrooms: null }} />
      </Opened>
    );
  };
  const estimateOf = (l: StatementLine, column: StatementColumn): string | null => {
    const at = laid.of.get(l.id);
    const read = readOf(column);
    if (l.kind !== 'row' || !at || !read) return null;
    const byMonth = read.estimated[ALL_TOTAL]?.[at.keys[0]!];
    if (!byMonth) return null;
    const parts = read.months.map((ym) => ({ ym, sen: byMonth[ym] ?? 0 }));
    if (read.commissionStandIn?.code === at.keys[0]) return standInText(parts);
    if (read.boothSetup?.code === at.keys[0]) return boothText(parts);
    const release = read.releaseEstimate;
    return release && release.code === at.keys[0] ? releaseText(parts, release.standIn) : deptEstimateText(parts);
  };
  const noteAfter = (l: StatementLine) => (l.id === 'tot:costOfSales' && p.basis === 'actual' && p.stock.closingProvisional ? (
    <StockNotClosed colSpan={columns.length + 1} countedOn={null} />
  ) : null);

  const t = p.totals[ALL_TOTAL];
  const sales = ownSum(p.blocks, 'tradingIncome', ALL_TOTAL);
  const gross = t?.grossProfitSen ?? 0;
  const net = t?.netProfitSen ?? 0;
  const tiles: ReportTile[] = [
    { key: 'sales', label: 'Sales', value: whole(sales), sub: words.sales },
    { key: 'gross', label: 'Gross profit', value: whole(gross), sub: `${pctText(gross, sales)} of sales` },
    { key: 'net', label: 'Net profit', value: whole(net), tone: net < 0 ? 'late' : 'good', sub: `${pctText(net, sales)} of sales` },
  ];
  const anyEstimate = [p, ...(months ?? []).map((m) => m.p)].some((r) => Object.keys(r.estimated).length > 0);
  const title = `Department P&L · all departments · ${words.name}`;
  const sheet = (): ReportSheet => withEstimateMeta({
    title,
    subtitle: `${period} · RM${showPct ? ' · % of sales beside' : ''}`,
    meta: [{ label: 'Months', value: period }],
    tables: [statementColumnsTable(columns.map((c) => ({ key: c.key, label: c.label, pct: c.pct && showPct, edge: c.kind === 'total' })), linesWithCodes(shown, showCodes))],
  }, anyEstimate, p.boothSetup != null);
  const other = notAsBooked(p);
  const note = p.basis === 'actual'
    ? 'Actual: the books by journal date, nothing spread.'
    : `Performance: the company's sales orders by SO date — sales and cost of sales by product group${other ? `, ${other}` : ''}; every other figure as booked, nothing spread. The charges between departments come out even, so the Total — the departments added up — carries none.`;
  return (
    <>
      <ReportHeaderActions><ReportExports sheet={sheet} fileBase={`department-pnl-all-${p.basis}-${p.from.slice(0, 7)}-${p.to.slice(0, 7)}`} /></ReportHeaderActions>
      <ReportTiles tiles={tiles} label="All departments totals" />
      {p.unassigned.lines.length > 0 && (
        <ReportMessage tone="error">
          {p.unassigned.label}: {p.unassigned.lines.map((l) => `${l.code} · ${l.name} (${fmtMoney(l.amountSen)})`).join('; ')} — give each a Department (or a Logistics row) on the Chart of Accounts; until then it is in the Total but in no department.
        </ReportMessage>
      )}
      {p.logisticsProblem && <ReportMessage>The fairs could not be read — {p.logisticsProblem}. The in-house setup and dismantle trips count none.</ReportMessage>}
      <StatementTable
        widthsKey="department-pnl-all"
        head="Account"
        columns={columns}
        lines={laid.lines}
        shown={shown}
        level={level}
        tree={tree}
        showPct={showPct}
        showCodes={showCodes}
        finalId="net:net"
        drillRows="figures"
        figureOpens={figureOpens}
        renderLines={renderLines}
        noteAfter={noteAfter}
        estimateOf={estimateOf}
        note={`${anyEstimate ? `${ESTIMATE_NOTE} ` : ''}${note} Each % is of the company's sales in its column. Pick a department above for the lines behind its figures.`}
        drillKey={`${p.basis}|${p.from}|${p.to}|${months ? 'months' : 'single'}`}
        ariaLabel="Department P&L, all departments"
        drag={drag}
      />
    </>
  );
}
