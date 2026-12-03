// ----------------------------------------------------------------------------
// DepartmentPnlAll — All departments (owner 2026-12-03: 「我希望overall actual 和
// department （all department）actual 应该一样」, 「就是每个account的 detail」): the
// Overall P&L's own table — its rows and tree, the Codes switch, the levels, blank
// empty cells, no repeated Total, the estimates shaded — with a column per
// department, then the Total. The charges between departments are rows of their own:
// - in the department paying, + in the one paid, 0 in the Total. In Actual the
// Total is the Overall P&L, line by line. A department's figure opens its lines (the
// Total's too, in Actual); a charge opens its months at the rate.
// ----------------------------------------------------------------------------

import { useMemo, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { linesVisible } from '../../vendor/scm/lib/report-layout';
import { statementColumnsTable, type ReportSheet } from '../../vendor/scm/lib/report-sheet';
import type { AllColumnKey, DepartmentsAll } from '../../vendor/scm/lib/department-queries';
import { useReportTree, type Level } from './ReportLayoutTree';
import { DeptLinesPanel } from './DepartmentPnlLines';
import { RatePanel } from './DepartmentPnlUnits';
import { ReportExports, ReportHeaderActions, ReportMessage, ReportTiles, type ReportTile } from './reports/reportParts';
import { StatementTable } from './reports/StatementTable';
import { ESTIMATE_NOTE, deptEstimateText } from './reports/pnlEstimates';
import type { StatementColumn, StatementLine } from './reports/statementColumns';
import { linesWithCodes } from './reports/statementTools';
import { fmtMoney } from './reports/FinanceGrid';
import { ALL_TOTAL, chargeCells, type AllLaidOut } from './departmentPnlAllLines';
import { BASIS_WORDS, spanText, whole, withEstimateMeta } from './departmentPnlParts';
import st from './reports/Statement.module.css';

const COLUMN_SUB: Partial<Record<AllColumnKey, string>> = {
  operation: 'warehouse', logistics: 'delivery', setupDismantle: 'fair transport', ga: 'admin, IT, legal, HQ', none: 'give each a Department',
};

function Opened({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return <tr className={st.linesRow}><td colSpan={colSpan}><div className={st.lines}>{children}</div></td></tr>;
}

function TotalOnOrders({ title, orders, onClose }: { title: string; orders: boolean; onClose: () => void }) {
  return (
    <div role="region" aria-label={`Lines of ${title}`} className={st.linesHead}>
      <p className={st.linesState}>
        {orders
          ? 'These are the sales orders’ own figures, by product group: no ledger line stands behind them.'
          : 'On orders the Total adds the departments up: click a department’s figure for the lines behind it.'}
      </p>
      <button type="button" className={st.linesClose} title="Close" aria-label="Close the lines" onClick={onClose}><X size={12} strokeWidth={2} aria-hidden /></button>
    </div>
  );
}

export function AllView({ p, laid, level, showPct, showCodes, period }: {
  p: DepartmentsAll; laid: AllLaidOut; level: Level; showPct: boolean; showCodes: boolean; period: string;
}) {
  const tree = useReportTree(level);
  const words = BASIS_WORDS[p.basis];
  const labelOf = (key: string): string => (key === ALL_TOTAL ? 'Total' : p.columns.find((c) => c.key === key)?.label ?? key);
  const columns = useMemo<StatementColumn[]>(() => [
    ...p.columns.map((c): StatementColumn => {
      const sub = c.key === p.selling ? words.sales : COLUMN_SUB[c.key];
      return { key: c.key, label: c.label, ...(sub ? { sub } : {}), kind: 'period', from: p.from, to: p.to, pct: true };
    }),
    { key: ALL_TOTAL, label: 'Total', sub: p.basis === 'actual' ? 'the Overall P&L' : 'departments added up', kind: 'total', from: p.from, to: p.to, pct: true },
  ], [p, words]);
  const shown = linesVisible(laid.lines, level, tree.open);
  const span = spanText(p.months);

  const figureOpens = (l: StatementLine, c: StatementColumn): boolean => {
    const at = laid.of.get(l.id);
    if (!at) return false;
    if (at.block === 'between') return c.key !== ALL_TOTAL;
    if (c.key === ALL_TOTAL) return p.basis === 'actual';
    return !(p.basis === 'performance' && c.key === p.selling && (at.block === 'tradingIncome' || at.block === 'costOfSales'));
  };
  const renderLines = (l: StatementLine, column: StatementColumn | null, close: () => void, colSpan: number): ReactNode => {
    const at = laid.of.get(l.id);
    if (!at) return null;
    if (at.block === 'between') {
      const row = p.betweenRows.find((r) => r.id === at.keys[0]);
      if (!row) return null;
      const cells = column ? chargeCells(row, column.key) ?? {} : row.months;
      const sub = column ? `${column.label} · ${span}` : `${labelOf(row.payer)} to ${labelOf(row.payee)} · ${span}`;
      return <Opened colSpan={colSpan}><RatePanel title={l.label} sub={sub} bp={row.bp} months={p.months} base={p.base} cells={cells} onClose={close} /></Opened>;
    }
    const d = column && column.key !== ALL_TOTAL ? column.key as AllColumnKey : 'all';
    if (d === 'all' && p.basis !== 'actual') {
      const orders = at.keys.length > 0 && at.keys.every((k) => k.startsWith('order:'));
      return <Opened colSpan={colSpan}><TotalOnOrders title={l.label} orders={orders} onClose={close} /></Opened>;
    }
    return (
      <Opened colSpan={colSpan}>
        <DeptLinesPanel title={l.label} sub={`${labelOf(d === 'all' ? ALL_TOTAL : d)} · ${span}`} onClose={close}
          ask={{ view: 'all', basis: p.basis, d, block: at.block, from: p.from, to: p.to, keys: at.keys }} />
      </Opened>
    );
  };
  const estimateOf = (l: StatementLine, c: StatementColumn): string | null => {
    const at = laid.of.get(l.id);
    if (l.kind !== 'row' || !at || at.block === 'between') return null;
    const byMonth = p.estimated[c.key]?.[at.keys[0]!];
    return byMonth ? deptEstimateText(p.months.map((ym) => ({ ym, sen: byMonth[ym] ?? 0 }))) : null;
  };
  const noteAfter = (l: StatementLine) => (l.id === 'tot:costOfSales' && p.basis === 'actual' && p.stock.closingProvisional ? (
    <tr className={st.noteRow}><td colSpan={columns.length + 1}>Closing stock is what the shelves hold now — provisional until the month-end close books it.</td></tr>
  ) : null);

  const total = p.totals[ALL_TOTAL]?.netProfitSen ?? 0;
  const tiles: ReportTile[] = [
    ...p.columns.filter((c) => c.key !== 'none').map((c): ReportTile => {
      const sen = p.totals[c.key]?.netProfitSen ?? 0;
      return { key: c.key, label: `${c.label} profit`, value: whole(sen), tone: sen < 0 ? 'late' : 'good' };
    }),
    {
      key: ALL_TOTAL, label: p.basis === 'actual' ? 'Total · the Overall P&L' : 'Departments added up', value: whole(total), tone: total < 0 ? 'late' : 'good',
      sub: 'the charges between departments come out even',
    },
  ];
  const anyEstimate = Object.keys(p.estimated).length > 0;
  const title = `Department P&L · all departments · ${words.name}`;
  const sheet = (): ReportSheet => withEstimateMeta({
    title,
    subtitle: `${period} · RM${showPct ? ' · % of sales beside' : ''}`,
    meta: [{ label: 'Months', value: period }],
    tables: [statementColumnsTable(columns.map((c) => ({ key: c.key, label: c.label, pct: c.pct && showPct, edge: c.kind === 'total' })), linesWithCodes(shown, showCodes))],
  }, anyEstimate);
  const selling = p.columns.find((c) => c.key === p.selling)?.label ?? 'selling';
  const note = p.basis === 'actual'
    ? `Actual: the books by journal date, each account split by department as booked — the Chart of Accounts' Department column, a payroll line by the team it names, a recharge by its words; the fair transport is Setup & dismantle's. Nothing is spread. The charges between departments are rows of their own, each a rate of the ${selling} department's sales excluding service: minus where a department pays, plus where it is paid, so they come out even and the Total is the Overall P&L, line by line.`
    : `Performance: the ${selling} department on its sales orders by SO date — sales and cost of sales by product group, its commission at the month's commission bills, merchandise at its rate in place of the terminal charges; every other figure as booked, nothing spread. The charges between departments are rows of their own, each a rate of its sales excluding service: minus where a department pays, plus where it is paid, so they come out even in the Total, the departments added up.`;
  return (
    <>
      <ReportHeaderActions><ReportExports sheet={sheet} fileBase={`department-pnl-all-${p.basis}-${p.from.slice(0, 7)}-${p.to.slice(0, 7)}`} /></ReportHeaderActions>
      <ReportTiles tiles={tiles} label="Department totals" />
      {p.unassigned.lines.length > 0 && (
        <ReportMessage tone="error">
          {p.unassigned.label}: {p.unassigned.lines.map((l) => `${l.code} · ${l.name} (${fmtMoney(l.amountSen)})`).join('; ')} — give each a Department (or a Logistics row) on the Chart of Accounts; until then it counts in a column of its own.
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
        note={`${anyEstimate ? `${ESTIMATE_NOTE} ` : ''}${note} Each % is of the company's sales. Click a figure for the lines behind it; pick a department above for its own P&L month by month.`}
        drillKey={`${p.basis}|${p.from}|${p.to}`}
        ariaLabel="Department P&L, all departments"
      />
    </>
  );
}
