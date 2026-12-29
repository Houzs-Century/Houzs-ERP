// ----------------------------------------------------------------------------
// Reports — the P&L and the Balance sheet (GL redesign item 6), in the owner's
// Claude Design (batch 6, step 2): the report shell's header and toolbar, the
// statement table, the views Single / By month, levels, "% beside". The P&L is
// the Department P&L's Actual for All departments, the company's (owner
// 2026-12-04: the Overall P&L moved there, its Compare dropped: 跟上一期或去年同期
// 比较 这个不需要). One source: /accounting/reports/*
// over v_gl_entries — a column IS the report for its period, so these can
// never argue with the Journal / GL / TB beside them, nor a month with itself.
//
// SIGNS (owner 2026-09-14, docs/bugs/0910: expense 可以不用（）吗？因为本身就是费用
// 除非他当月是 ct 大过 debit 才（）): every figure is the positive amount it is —
// an expense is a cost, not a negative — and only a line whose credits beat
// its debits in the period (a reversal, a closing-stock credit) prints in
// parentheses; a loss is a negative net and reads the same way. The four
// Finance reports share this rule through fmtSenPlain — 1,234.56, no RM, as the
// Cash Flow reads (owner 2026-09-19: P&L 的 RM 前缀拿掉，和 cash flow 一样).
//
// LAYOUT (owner 2026-09-14, docs/bugs/0911: 我想要有 level，父子 account 分层 …
// 我要能自己调动排版 … P&L 那边不是每个 expense 都有 percentage): each block is
// drawn on the report's layout — the server lays the period's figures on the
// owner's tree of categories (one tree, shared by every company, ticked per
// company) — with a subtotal on every category, % of sales on every row, and
// L1..Ln to open the tree to a depth. Layout opens the editor for whoever may
// read the statements. The Balance Sheet draws the same way on its own tree
// (docs/bugs/0912), every line's % of TOTAL ASSETS, both sides.
//
// BY MONTH (docs/bugs/0916, owner: 能看每个月的): the same endpoint asked once per
// column, Total leftmost then newest → oldest; the balance sheet's columns are
// month-end balances and it has no Total. The range's last month anchors it.
//
// LINES (owner 2026-09-14: 点开看明细其实就是看 general ledger; 2026-09-18: 那笔费用
// 挂在那个月份的下面): an account's name opens its lines for the whole period
// under its row, a figure that column's; the lines carry "Open in General
// ledger ›". A category's figure opens the ledger on every account under it.
//
// DRAGGED (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」): a line or
// a group is dragged by its name to where it should stand, saved at once on the same
// layout, with Undo (reports/useLayoutMoves); the page lays what it has read again.
//
// EXPORTS (owner 2026-09-19: 我这页显示什么就要 export 什么): Excel, PDF and Print
// carry the statement as shown — these columns, the lines at this level, the %
// beside or not — through the shared report sheet.
// ----------------------------------------------------------------------------

import { useMemo, useState, type ReactNode } from 'react';
import { fmtDate, fmtSen, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import { DateField } from '../../vendor/scm/components/DateField';
import { useAuth } from '../../auth/AuthContext';
import { useReturnState } from '../../lib/returnState';
import { linesVisible, pctOf, type LaidNode } from '../../vendor/scm/lib/report-layout';
import type { PnlLaid } from '../../vendor/shared/report-laying';
import { useReportTree, type Level } from './ReportLayoutTree';
import { ReportLayoutEditor } from './ReportLayoutEditor';
import { balanceSheetLines, monthlyDepth, pnlLines } from '../../vendor/scm/lib/report-monthly';
import { useBalanceSheetForecast } from '../../vendor/scm/lib/bs-forecast-queries';
import { BS_FORECAST_LEGEND, bsForecastColumns, bsForecastNote, fbKey } from './reports/bsForecast';
import { ColumnLegend } from './reports/ColumnLegend';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { FinanceDateRange } from './reports/FinanceDateRange';
import { useReportRange } from './reports/useReportRange';
import {
  ReportExports, ReportHeaderActions, ReportMessage, ReportSwitch, ReportTiles, ReportTool, ReportToolbar, Segmented, useReportSubtitle,
  type ReportTile,
} from './reports/reportParts';
import { StatementSkeleton, StatementTable, StockNotClosed } from './reports/StatementTable';
import { ESTIMATE_NOTE, estimateText, type PnlEstimate } from './reports/pnlEstimates';
import { balanceSheetOn, pnlOn } from './reports/laidAgain';
import { CodesSwitch, LevelTool, MONTH_OPTIONS, levelWord, sheetTable, useColumnReads, useOpenLedger, useShowCodes } from './reports/statementTools';
import { DisplayTools } from './reports/ToolbarPop';
import { ACROSS_BLOCKS, dragHint, useReportDrag } from './reports/useLayoutMoves';
import {
  balanceColumns, columnsSpan, monthName, pnlColumns, statementLines,
  type StatementColumn, type StatementLine, type StatementView,
} from './reports/statementColumns';
import {
  PNL_SERIES, ReportBarChart, chartMonths, pnlBars, useChartMonths, useChartPeriods, type ChartMonth,
} from './reports/ReportBarChart';
import type { ChartWindow } from './reports/chartWindow';
import { pctBaseOf, type DashboardChartPeriod } from '../../vendor/scm/lib/dashboard-queries';
import s from './reports/Statement.module.css';

type Line = { code: string; name: string; amountSen: number };

/** A month of the P&L chart: the dashboard's own figures. */
export const pnlChartMonth = (p: DashboardChartPeriod): Omit<ChartMonth, 'month'> | null => (p.actual ? pnlBars(p.actual, pctBaseOf(p.actual)) : null);

function PnlChart({ win }: { win: ChartWindow }) {
  const periods = useChartPeriods(win, 'pnl');
  return (
    <ReportBarChart
      title="Revenue, cost and expenses"
      series={PNL_SERIES}
      months={chartMonths(win, periods.byMonth, pnlChartMonth)}
      win={win}
      loading={periods.isLoading}
      failed={periods.isError}
      note="Under each month: net profit, RM thousand — red is a loss. Shaded months are in the period; click a month to open it."
    />
  );
}

const VIEWS: ReadonlyArray<{ value: StatementView; label: string }> = [
  { value: 'single', label: 'Single' },
  { value: 'month', label: 'By month' },
];

const layoutWord = (stored: boolean | undefined): string =>
  stored ? ' · on the saved layout' : '';
const eachOf = <T, U>(byKey: Partial<Record<string, T>>, of: (d: T) => U): Partial<Record<string, U>> =>
  Object.fromEntries(Object.entries(byKey).flatMap(([k, d]) => (d === undefined ? [] : [[k, of(d)]])));

const MORE = 'New groups, names and what each company shows are under Layout.';
const PNL_DRAG = { parties: false, hint: dragHint(ACROSS_BLOCKS, 'every company and the Forecast P&L', MORE), shownBy: 'the Forecast P&L' };
const BS_DRAG = { parties: false, hint: dragHint('a line or a group by its name to move it within its block', 'every company', MORE), shownBy: null };

type PnlLayout = { stored: boolean; asOf?: string; baseSen: number | null } & PnlLaid;
type PnlResponse = {
  tradingIncome: Line[]; costOfSales: Line[]; otherIncome: Line[]; expenses: Line[];
  taxation?: Line[];
  stock?: { closingProvisional: boolean; asOf: string };
  layout: PnlLayout;
  totals: {
    tradingIncomeSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number; expensesSen: number;
    profitBeforeTaxSen?: number; taxationSen?: number; netProfitSen: number;
  };
  estimates?: PnlEstimate[];
};
const fetchPnl = (from: string, to: string) => authedFetch<PnlResponse>(`/accounting/reports/pnl?from=${from}&to=${to}`);

/** The company's P&L; `departmentPicker` is the Department P&L's department control, in its toolbar. */
export const PnLTab = ({ departmentPicker }: { departmentPicker: ReactNode }) => {
  const r = useReportRange();
  const [view, setView] = useReturnState<StatementView>('view', 'single');
  const [months, setMonths] = useReturnState<number>('months', 6);
  const [level, setLevel] = useReturnState<Level>('level', 'all');
  const [showPct, setShowPct] = useReturnState('showPct', true);
  const [showCodes, setShowCodes] = useShowCodes();
  const [editing, setEditing] = useState(false);
  const { can } = useAuth();
  const canArrange = can('scm.payment_voucher.post');
  const tree = useReportTree(level);
  const openLedger = useOpenLedger('P&L');
  const chartWin = useChartMonths(r.from, r.to, r.usable);

  const columns = useMemo(
    () => (r.usable ? pnlColumns(view, r.from, r.to, r.today, months) : []),
    [r.usable, r.from, r.to, r.today, view, months],
  );
  const reads = useColumnReads<PnlResponse>(columns, (c) => ['report-pnl', c.from, c.to], (c) => fetchPnl(c.from, c.to));
  const drag = useReportDrag('pnl', Object.values(reads.byKey).map((d) => d?.layout.asOf), { ...PNL_DRAG, paused: editing });
  const byKey = eachOf(reads.byKey, (d) => pnlOn(d, drag.later(d.layout.asOf)));
  const lines = drag.ordered(statementLines(columns, eachOf(byKey, pnlLines)));
  const depth = monthlyDepth(lines);
  const shown = linesVisible(lines, level, tree.open);
  const head = byKey[columns[0]?.key ?? ''];
  const stored = head?.layout.stored;
  const span = columnsSpan(columns);
  const anyEstimate = columns.some((c) => (reads.byKey[c.key]?.estimates?.length ?? 0) > 0);
  const estimateOf = (l: StatementLine, c: StatementColumn) => estimateText(reads.byKey[c.key]?.estimates, l);

  const periodText = view === 'month'
    ? `${monthName(span.from)} – ${monthName(span.to)} · ${months} months`
    : `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  const levelText = levelWord(level);
  useReportSubtitle(r.usable ? `${periodText} · % of sales${layoutWord(stored)}${levelText}` : 'Pick dates.');

  const fileBase = view === 'month' ? `pnl-monthly-${span.from.slice(0, 7)}-${span.to.slice(0, 7)}` : `pnl-${r.from}-to-${r.to}`;
  const sheet = (): ReportSheet | null => (reads.complete ? {
    title: 'P&L',
    subtitle: `${periodText} · ${showPct ? '% of sales beside' : 'amounts'}${layoutWord(stored)}${levelText}`,
    meta: [
      { label: 'Period', value: view === 'month' ? `${monthName(span.from)} – ${monthName(span.to)}` : `${fmtDate(r.from)} – ${fmtDate(r.to)}` },
      ...(anyEstimate ? [{ label: 'Estimates', value: 'Includes monthly costs not recorded yet, at last month\'s amount (not posted)' }] : []),
    ],
    tables: [sheetTable(view, columns, shown, showPct, showCodes, '% of sales')],
  } : null);

  const noteAfter = (l: StatementLine) => (l.id === 'tot:costOfSales' && head?.stock?.closingProvisional ? (
    <StockNotClosed colSpan={columns.length + 1} countedOn={fmtDate(head.stock.asOf)} />
  ) : null);

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={fileBase} onLayout={canArrange ? () => setEditing((v) => !v) : undefined} layoutOn={editing} />
      </ReportHeaderActions>
      <ReportToolbar>
        <FinanceDateRange />
        {departmentPicker}
        <Segmented options={VIEWS} value={view} onChange={setView} label="View" />
        {view === 'month' && (
          <ReportTool label="Months"><Segmented options={MONTH_OPTIONS} value={months} onChange={setMonths} label="Months" /></ReportTool>
        )}
        <DisplayTools>
          <LevelTool depth={depth} level={level} onLevel={setLevel} />
          <ReportSwitch on={showPct} onChange={setShowPct}>% beside</ReportSwitch>
          <CodesSwitch on={showCodes} onChange={setShowCodes} />
        </DisplayTools>
      </ReportToolbar>
      {editing && <ReportLayoutEditor report="pnl" onClose={() => setEditing(false)} />}
      {chartWin && <PnlChart win={chartWin} />}
      {!r.usable && <ReportMessage>Pick dates.</ReportMessage>}
      {r.usable && reads.failed > 0 && (
        <ReportMessage tone="error">
          {view === 'single' ? 'The statement did not load — change the dates to try again.' : `${reads.failed} column(s) did not load — change the dates to try again.`}
        </ReportMessage>
      )}
      {r.usable && reads.loading && <StatementSkeleton label="Working the period out" />}
      {r.usable && !reads.loading && lines.length > 0 && (
        <StatementTable
          widthsKey={view}
          head="Account"
          columns={columns}
          lines={lines}
          shown={shown}
          level={level}
          tree={tree}
          showPct={showPct}
          showCodes={showCodes}
          finalId="net:net"
          onCategoryFigure={openLedger}
          noteAfter={noteAfter}
          note={`${anyEstimate ? `${ESTIMATE_NOTE} ` : ''}Click an account’s name for its lines over the period, a figure for that column’s. Expenses print without brackets; only a line whose credits beat its debits, or a loss, prints in ( ).`}
          drillKey={`${view}|${r.from}|${r.to}|${months}`}
          ariaLabel="P&L"
          estimateOf={estimateOf}
          drag={drag.table}
        />
      )}
    </>
  );
};

type BsLayout = {
  stored: boolean;
  asOf?: string;
  baseSen: number | null;
  assets: LaidNode[]; liabilities: LaidNode[]; equity: LaidNode[];
};
type BsResponse = {
  assets: Line[]; liabilities: Line[]; equity: Line[];
  layout: BsLayout;
  totals: { assetsSen: number; liabilitiesSen: number; equitySen: number; earningsSen: number; checkSen: number };
};
const fetchBalanceSheet = (asOf: string) => authedFetch<BsResponse>(`/accounting/reports/balance-sheet?asOf=${asOf}`);
const STRONG_BS = new Set(['tot:assets']);

/** The balance sheet's tiles: what it owns, owes and is worth, and whether the two sides tie. */
export function balanceTiles(d: BsResponse | undefined): ReportTile[] {
  const t = d?.totals;
  const base = d?.layout.baseSen ?? null;
  const pct = (sen: number) => { const p = pctOf(sen, base); return p === null ? '' : `${p.toFixed(1)}% of total assets`; };
  const equity = t ? t.equitySen + t.earningsSen : 0;
  const check: ReportTile = t && t.checkSen !== 0
    ? { key: 'check', label: 'Check', value: `Out by ${fmtSen(Math.abs(t.checkSen))}`, sub: 'Assets less liabilities and equity', tone: 'late' }
    : { key: 'check', label: 'Check', value: t ? 'Balanced' : '—', sub: 'Assets = liabilities + equity', tone: t ? 'good' : 'plain' };
  return [
    { key: 'assets', label: 'Total assets', value: t ? fmtSenPlain(t.assetsSen) : '—', sub: 'Every % is a share of this' },
    { key: 'liabilities', label: 'Total liabilities', value: t ? fmtSenPlain(t.liabilitiesSen) : '—', sub: t ? pct(t.liabilitiesSen) : '' },
    { key: 'equity', label: 'Equity', value: t ? fmtSenPlain(equity) : '—', sub: t ? `With current period earnings ${fmtSenPlain(t.earningsSen)}` : '' },
    check,
  ];
}

export const BalanceSheetTab = () => {
  const r = useReportRange();
  const asAt = r.to || r.today;
  const [view, setView] = useReturnState<StatementView>('view', 'single');
  const [months, setMonths] = useReturnState<number>('months', 6);
  const [level, setLevel] = useReturnState<Level>('level', 'all');
  const [showPct, setShowPct] = useReturnState('showPct', true);
  const [editing, setEditing] = useState(false);
  const [forecast, setForecast] = useReturnState('forecast', false);
  const { can } = useAuth();
  const canArrange = can('scm.payment_voucher.post');
  const tree = useReportTree(level);
  const openLedger = useOpenLedger('Balance sheet');
  const usable = /^\d{4}-\d{2}-\d{2}$/.test(asAt);

  const columns = useMemo(() => (usable ? balanceColumns(view, asAt, r.today, months) : []), [usable, view, asAt, r.today, months]);
  const reads = useColumnReads<BsResponse>(columns, (c) => ['report-bs', c.to], (c) => fetchBalanceSheet(c.to));
  const forecastOn = forecast && view === 'month';
  const fq = useBalanceSheetForecast<BsResponse>(forecastOn);
  const shownCols = useMemo(() => (forecastOn && fq.data ? bsForecastColumns(columns, fq.data) : columns), [forecastOn, fq.data, columns]);
  const asRead: Partial<Record<string, BsResponse>> = {
    ...reads.byKey,
    ...(forecastOn && fq.data ? Object.fromEntries(fq.data.months.map((m) => [fbKey(m.month), m.report])) : {}),
  };
  const drag = useReportDrag('balance_sheet', Object.values(asRead).map((d) => d?.layout.asOf), { ...BS_DRAG, paused: editing });
  const byKey = eachOf(asRead, (d) => balanceSheetOn(d, drag.later(d.layout.asOf)));
  const lines = drag.ordered(statementLines(shownCols, eachOf(byKey, balanceSheetLines)));
  const depth = monthlyDepth(lines);
  const shown = linesVisible(lines, level, tree.open);
  const head = byKey[columns[0]?.key ?? ''];
  const stored = head?.layout.stored;
  const span = columnsSpan(columns);

  const periodText = view === 'month' ? `Month-end balances · ${monthName(span.from)} – ${monthName(span.to)}` : `As at ${fmtDate(asAt)}`;
  const levelText = levelWord(level);
  useReportSubtitle(usable ? `${periodText} · % of total assets${layoutWord(stored)}${levelText}` : 'Pick the day.');

  const sheet = (): ReportSheet | null => (reads.complete ? {
    title: 'Balance Sheet',
    subtitle: `${periodText} · ${showPct ? '% of total assets beside' : 'amounts'}${layoutWord(stored)}${levelText}`,
    meta: [{ label: 'As at', value: fmtDate(asAt) }],
    tables: [sheetTable(view, shownCols, shown, showPct, true, '% of total assets')],
  } : null);
  const fileBase = view === 'month' ? `balance-sheet-monthly${forecastOn ? '-forecast' : ''}-${span.from.slice(0, 7)}-${span.to.slice(0, 7)}` : `balance-sheet-${asAt}`;

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={fileBase} onLayout={canArrange ? () => setEditing((v) => !v) : undefined} layoutOn={editing} />
      </ReportHeaderActions>
      <ReportToolbar>
        <ReportTool label="As at">
          <DateField value={asAt} onChange={r.setAsAt} aria-label="Balance sheet as at" />
        </ReportTool>
        <ReportTool label="View"><Segmented options={VIEWS} value={view} onChange={setView} label="View" /></ReportTool>
        {view === 'month' && (
          <ReportTool label="Months"><Segmented options={MONTH_OPTIONS} value={months} onChange={setMonths} label="Months" /></ReportTool>
        )}
        <LevelTool depth={depth} level={level} onLevel={setLevel} />
        <ReportSwitch on={showPct} onChange={setShowPct}>% beside</ReportSwitch>
        {view === 'month' && <ReportSwitch on={forecastOn} onChange={setForecast}>Forecast</ReportSwitch>}
      </ReportToolbar>
      {editing && <ReportLayoutEditor report="balance_sheet" onClose={() => setEditing(false)} />}
      {usable && <ReportTiles label="Balance sheet figures" tiles={balanceTiles(head)} pending={!head && reads.loading} />}
      {!usable && <ReportMessage>Pick the day.</ReportMessage>}
      {usable && reads.failed > 0 && (
        <ReportMessage tone="error">
          {view === 'single' ? 'The statement did not load — pick the date once more.' : `${reads.failed} column(s) did not load — pick the date once more.`}
        </ReportMessage>
      )}
      {usable && forecastOn && fq.isError && <ReportMessage tone="error">The forecast did not load — switch it off and on to try again.</ReportMessage>}
      {usable && (reads.loading || (forecastOn && fq.isLoading)) && <StatementSkeleton label="Adding the ledger up" />}
      {usable && !reads.loading && !(forecastOn && fq.isLoading) && lines.length > 0 && forecastOn && fq.data && <ColumnLegend items={BS_FORECAST_LEGEND} />}
      {usable && !reads.loading && !(forecastOn && fq.isLoading) && lines.length > 0 && (
        <StatementTable
          widthsKey={view === 'month' ? (forecastOn ? 'month-forecast' : 'month') : 'single'}
          head="Account"
          columns={shownCols}
          lines={lines}
          shown={shown}
          level={level}
          tree={tree}
          showPct={showPct}
          showCodes
          finalId="net:check"
          strongIds={STRONG_BS}
          onCategoryFigure={openLedger}
          note={`Every line’s % is of total assets, on both sides. Click an account’s name or a figure for its lines in that month.${forecastOn && fq.data ? ` ${bsForecastNote(fq.data)}` : ''}`}
          drillKey={`${view}|${asAt}|${months}|${forecastOn}`}
          ariaLabel="Balance sheet"
          drag={drag.table}
        />
      )}
    </>
  );
};
