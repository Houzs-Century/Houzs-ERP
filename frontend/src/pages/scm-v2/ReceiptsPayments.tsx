// ----------------------------------------------------------------------------
// ReceiptsPayments — the Cash Flow tab (owner 2026-09-06/07: 我希望做一个
// receipt & Payment 版式 … 做; named Cash Flow on 2026-09-18 — 我认为 cash flow
// 其实就等于我的 R&P), in the owner's Claude Design (batch 6, step 4).
// AutoCount's shape: RECEIPTS above PAYMENTS, opening and closing per column.
// Columns: Total, By month (one read of the same endpoint per month, Total
// leftmost) or Settlement / Deposit, which is what the page opens on (owner
// 2026-12-28 「我希望cash flow 我打开都是settleement/deposit 先」). The Total column
// covers EVERY bank and cash account; in the Total view the Accounts picker adds
// an account's own column beside it, on paper as on the screen. Rows in the
// owner's own accounts (a supplier payment read through what it settled, rule
// A), or by debtor / creditor. A figure opens the entries behind it right under
// its row; Excel, PDF and Print carry the table AS SHOWN — the columns, the
// lines at the level chosen (owner 2026-09-19: 我这页显示什么就要 export 什么).
// The rows sit on the report's LAYOUT (docs/bugs/0912; the Cash Flow tree since
// 2026-09-18): every top category is In or Out and prints as a section with
// its own subtotal name, a running subtotal is a bold line, the unassigned
// groups sit last, then Cash surplus / (deficit), Balance b/f and Balance c/f,
// each split into the banks and the card money not yet in the bank (the Card
// column: a swipe is Cash In on its own day, owner 2026-11-05).
// Settlement / Deposit (owner 2026-11-09, his Receipt & Payment workbook): the By
// month reads with each month as two columns, Settlement | Deposit, as the layout
// splits each group or line and each customer's payment goes by its own kind (a payment
// that completes an order on a later day than the first one is the Settlement);
// a line not split prints one figure across its month (reports/cashFlowSplit).
// P&L forecast (2026-11-24, step 2 of the forecast port): in the two monthly views, a
// switch puts the Forecast P&L as cash beside each month — Actual | P&L forecast — and
// the months after this one as the forecast alone, on the same tree, its balances
// running on from the actual (reports/cashFlowForecast); a forecast figure opens where
// it came from and how it was timed. The rows, % beside, the levels, the codes and the
// papers treat a forecast's column as an Actual one (owner 2026-12-21 「做」).
// Capex & financing (step 3): a button in the monthly views opens
// the table of money planned outside the trading cycle (reports/CapexFinancingDialog);
// its amounts sit in the forecast column on their own account in their month.
// Orders & bills (step 4): the switch, now Forecast, also puts the money already in
// hand beside the later months' P&L forecast — open orders' balances by delivery
// date, the bills the books owe by their due dates; a figure opens the order or the
// bill behind it. The running month (owner 2026-12-28 「做」) stands as Actual | Upcoming |
// Month total | P&L forecast, and the next month opens from its Month total; a forecast
// that could not be read says so and leaves the Actual alone on the page.
// Trade finance (step 5): a button beside Capex & financing opens the facility's plan
// (reports/TradeFinanceDialog) — the draws owed repaid with their interest, the chosen
// suppliers' dues drawn and repaid a tenor later — in both forecast columns.
// Collection rates (owner 2026-12-22): a button beside them opens the Deposit % and
// Settlement % the P&L forecast brings the customers' money in by from the current
// month on, measured and typed (reports/CollectionRatesDialog).
// A section, a group or a line is dragged by its name (owner 2026-12-28: 「我希望houzs的
// 报表特别是cash flow， pnl都要能拖」; reports/useLayoutMoves): the page lays every
// report it has read again, its forecasts' too, and reads none of them again.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookOpen, Check, ChevronDown, X } from 'lucide-react';
import { useQueries } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthContext';
import { useReturnState } from '../../lib/returnState';
import { useAccounts } from '../../vendor/scm/lib/accounting-queries';
import { AUTOCOUNT_LINE_ID, AUTOCOUNT_LINE_LABEL, balanceParts, CARD_COLUMN, rpReportPath, useRpReport, withAutoCountLine, type RpEntry, type RpReport } from '../../vendor/scm/lib/rp-report-queries';
import { useJournalRefs, type JournalDocument, type JournalRefs } from '../../vendor/scm/lib/journal-refs';
import { DataTable, type Column } from '../../components/DataTable';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import { mergeColumns, rpLines } from '../../vendor/scm/lib/report-monthly';
import { cashFlowSheet, fmtRp } from '../../vendor/scm/lib/rp-report-pdf';
import { flattenLaid, leafKeys, linesVisible, pctOf, type LaidNode } from '../../vendor/scm/lib/report-layout';
import { statementColumnsTable, type ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { fmtDate, fmtDateOrDash } from '../../../../shared/src/vendor/shared/format';
import { DocumentsUnread, JournalDocLink, orderDocument } from './finance/JournalDocLink';
import { useReportTree, type Level } from './ReportLayoutTree';
import { ReportLayoutEditor } from './ReportLayoutEditor';
import { FinanceDateRange } from './reports/FinanceDateRange';
import { useReportRange } from './reports/useReportRange';
import {
  ReportExports, ReportHeaderActions, ReportMessage, ReportSwitch, ReportTool, ReportToolbar, Segmented, useReportSubtitle,
} from './reports/reportParts';
import { StatementSkeleton, StatementTable } from './reports/StatementTable';
import { CodesSwitch, linesWithCodes, useShowCodes } from './reports/statementTools';
import { MONTH_COUNTS, columnsSpan, headingWords, monthColumns, monthName, type StatementColumn, type StatementLine } from './reports/statementColumns';
import { docTotalsLine, splitColumns, splitLines, splitPctBase } from './reports/cashFlowSplit';
import { forecastColumns, forecastLegend, forecastNote, isForecastKey, isMonthTotalKey, partiesInOrder, rollForecast } from './reports/cashFlowForecast';
import { ColumnLegend } from './reports/ColumnLegend';
import { cashFlowOn, cashForecastOn } from './reports/laidAgain';
import { dragHint, useReportDrag } from './reports/useLayoutMoves';
import { useCashFlowForecast } from '../../vendor/scm/lib/cash-flow-forecast-queries';
import { CapexFinancingDialog } from './reports/CapexFinancingDialog';
import { TradeFinanceDialog } from './reports/TradeFinanceDialog';
import { CollectionRatesDialog } from './reports/CollectionRatesDialog';
import { OpeningBillsDialog } from './reports/OpeningBillsDialog';
import {
  REPORT_CHART_COLORS, ReportBarChart, chartMonths, thousands, useChartMonths, useChartPeriods,
  type ChartBarSeries, type ChartMonth,
} from './reports/ReportBarChart';
import type { ChartWindow } from './reports/chartWindow';
import type { DashboardChartPeriod } from '../../vendor/scm/lib/dashboard-queries';
import st from './reports/Statement.module.css';
import s from './ReceiptsPayments.module.css';

type CashView = 'total' | 'month' | 'split';
const VIEWS: ReadonlyArray<{ value: CashView; label: string }> = [
  { value: 'total', label: 'Total' },
  { value: 'month', label: 'By month' },
  { value: 'split', label: 'Settlement / Deposit' },
];
const ROWS: ReadonlyArray<{ value: 'accounts' | 'party'; label: string }> = [
  { value: 'accounts', label: 'By account' },
  { value: 'party', label: 'By debtor / creditor' },
];
const MONTH_OPTIONS = MONTH_COUNTS.map((n) => ({ value: n, label: String(n) }));

const sidesOf = (n: LaidNode): Array<'R' | 'P'> => {
  const flows = new Set<string>();
  const walk = (x: LaidNode): void => { if (x.children.length === 0) flows.add(x.flow ?? 'net'); else x.children.forEach(walk); };
  walk(n);
  const out: Array<'R' | 'P'> = [];
  if (flows.has('in') || flows.has('net')) out.push('R');
  if (flows.has('out') || flows.has('net')) out.push('P');
  return out;
};

const nodesById = (r: RpReport | undefined): Map<string, LaidNode> => {
  const out = new Map<string, LaidNode>();
  for (const top of r?.layout.tree ?? []) for (const { node } of flattenLaid(top.children)) out.set(node.id, node);
  return out;
};

const SOURCE_WORD: Partial<Record<string, string>> = {
  PV: 'Payment voucher', SOPAY: 'Customer payment', SIPAY: 'Customer payment', RCT: 'Receipt', ODR: 'Other debtor receipt',
  SETTLE: 'Settlement', SETTLEBANK: 'Settlement', SETTLECARD: 'Settlement', SETTLEFOR: 'Settlement', SETTLEAT: 'Settlement', COMPANYIN: 'Company transfer', MANUAL: 'Journal', CASHUP: 'Cash-up', AUTOCOUNT: 'AutoCount',
};

type DrillEntry = RpEntry & { idx: number };
type Filed = { word: string; number: string | null; document: JournalDocument | null };
const baseOf = (e: RpEntry): string => String(e.sourceType ?? '').replace(/_REVERSAL$/, '');
const PAYMENTS = new Set(['SOPAY', 'SIPAY']);
const WITH_DOCUMENT = new Set([...PAYMENTS, 'PV', 'RCT', 'ODR']);
const filedOf = (e: RpEntry, refs: JournalRefs): Filed => {
  const document = e.orderNo ? orderDocument(e.orderNo) : refs.entries[e.jeNo]?.document ?? null;
  return { word: SOURCE_WORD[baseOf(e)] ?? e.sourceType ?? '—', number: document?.number ?? (PAYMENTS.has(baseOf(e)) ? null : e.sourceDocNo), document };
};
const forecastFrom = (e: RpEntry, refs: JournalRefs, month: (ym: string) => string): Filed => {
  const doc = e.sourceDocNo ?? '';
  const says = (word: string): Filed => ({ word, number: null, document: null });
  if (e.sourceType === 'FORECAST_INPUT') return says('Capex & financing');
  if (e.sourceType === 'FORECAST_ORDER') return { word: 'Order', number: doc, document: e.orderNo ? orderDocument(e.orderNo) : null };
  if (e.sourceType === 'FORECAST_BILL') return { word: 'Bill', number: doc, document: refs.bills[doc] ?? null };
  if (e.sourceType === 'FORECAST_TF') return says('Trade finance');
  if (e.sourceType === 'FORECAST_BOOKS') return says(`Payroll ${month(doc)} (books)`);
  return says(`Forecast P&L ${month(doc)}`);
};
const filedText = (f: Filed): string => (f.number ? `${f.word} ${f.number}` : f.word);
const filedCell = (f: Filed): ReactNode => (f.document ? <>{f.word} <JournalDocLink doc={f.document} /></> : filedText(f));
const STILL_TO_COME = 'Still to come';
const moved = (e: DrillEntry): boolean => !String(e.sourceType ?? '').startsWith('FORECAST');
const AMOUNT_COLUMN: Column<DrillEntry> = {
  key: 'amount', label: 'Amount', align: 'right', render: (e) => fmtRp(e.sen),
  getValue: (e) => e.sen, exportValue: (e) => e.sen / 100, exportFormat: 'money',
};
const drillColumnsOf = (col: StatementColumn | null, refs: JournalRefs): Column<DrillEntry>[] => {
  if (col == null || !isForecastKey(col.key)) {
    return [
      { key: 'date', label: 'Date', render: (e) => fmtDateOrDash(e.entryDate), getValue: (e) => e.entryDate, exportFormat: 'date' },
      { key: 'journal', label: 'Journal', render: (e) => e.jeNo, getValue: (e) => e.jeNo },
      { key: 'document', label: 'Document', render: (e) => filedCell(filedOf(e, refs)), getValue: (e) => filedText(filedOf(e, refs)) },
      { key: 'party', label: 'Party', render: (e) => e.party ?? '—', getValue: (e) => e.party ?? '' },
      { key: 'account', label: 'Account', render: (e) => e.column, getValue: (e) => e.column },
      AMOUNT_COLUMN,
    ];
  }
  const whole = isMonthTotalKey(col.key);
  const from = (e: DrillEntry, month: (ym: string) => string): Filed => (whole && moved(e) ? filedOf(e, refs) : forecastFrom(e, refs, month));
  return [
    ...(whole ? [{
      key: 'date', label: 'Date', render: (e: DrillEntry) => (moved(e) ? fmtDateOrDash(e.entryDate) : STILL_TO_COME), getValue: (e: DrillEntry) => (moved(e) ? e.entryDate : STILL_TO_COME),
    }] : []),
    { key: 'from', label: 'From', render: (e) => filedCell(from(e, (ym) => monthName(`${ym}-01`))), getValue: (e) => filedText(from(e, (ym) => ym)) },
    { key: 'party', label: 'Who', render: (e) => e.party ?? '—', getValue: (e) => e.party ?? '' },
    { key: 'note', label: 'How it is timed', render: (e) => e.narration ?? '—', getValue: (e) => e.narration ?? '' },
    AMOUNT_COLUMN,
  ];
};


const EMPTY_IN = 'No money came in on these accounts in the period.';
const EMPTY_OUT = 'No money went out of these accounts in the period.';

/** The Total view's lines: a column per account picked, then Total with its
 *  % of the side's total; the surplus as % of the receipts; the card memo
 *  lines in the Total column only. */
export function cashFlowLines(r: RpReport, codes: readonly string[]): StatementLine[] {
  const cells = (per: Record<string, number> | undefined, total: number, pct: number | null) => ({
    ...Object.fromEntries(codes.map((c) => [c, { amountSen: per?.[c] ?? 0, pct: null }])),
    total: { amountSen: total, pct },
  });
  const t = r.totals;
  const out: StatementLine[] = [];
  for (const n of r.layout.tree) {
    if (n.kind === 'subtotal') { out.push({ id: n.id, label: n.label, kind: 'net', depth: 0, cells: cells(n.cells, n.amountSen, null) }); continue; }
    out.push({ id: `blk:${n.id}`, label: n.label, kind: 'block', depth: 0, cells: {} });
    for (const { node, depth } of flattenLaid(n.children)) {
      out.push({
        id: node.id, label: node.label, depth,
        kind: node.kind === 'account' ? 'row' : node.kind === 'unassigned' ? 'unassigned' : 'category',
        ...(node.code ? { code: node.code } : {}),
        ...(node.totalLabel ? { totalLabel: node.totalLabel } : {}),
        cells: cells(node.cells, node.amountSen, node.pct),
      });
    }
    if (n.children.length === 0) out.push({ id: `empty:${n.id}`, label: n.flow === 'out' ? EMPTY_OUT : EMPTY_IN, kind: 'memo', depth: 1, cells: {} });
    out.push({ id: `tot:${n.id}`, label: n.totalLabel ?? `Total ${n.label}`, kind: 'total', depth: 0, cells: cells(n.cells, n.amountSen, n.pct) });
  }
  const surplusPer = Object.fromEntries(r.columns.map((c) => [c.code, (t.receipts[c.code] ?? 0) - (t.payments[c.code] ?? 0)]));
  const surplus = t.receiptsTotalSen - t.paymentsTotalSen;
  out.push({ id: 'net:surplus', label: 'Cash surplus / (deficit)', kind: 'net', depth: 0, cells: cells(surplusPer, surplus, pctOf(surplus, t.receiptsTotalSen)) });
  /* Each balance in two parts, the banks and the card money not yet in the bank (owner 2026-11-05). */
  const parts = (id: string, per: Record<string, number>, total: number): StatementLine[] =>
    balanceParts(r, id, per, total).map((p) => ({ id: p.id, label: p.label, kind: 'row', depth: 1, cells: cells(p.per, p.sen, null) }));
  out.push({ id: 'bal:opening', label: 'Balance b/f', kind: 'total', depth: 0, cells: cells(r.opening, t.openingTotalSen, null) });
  out.push(...parts('bal:opening', r.opening, t.openingTotalSen));
  out.push({ id: 'bal:closing', label: 'Balance c/f', kind: 'net', depth: 0, cells: cells(t.closing, t.closingTotalSen, null) });
  out.push(...parts('bal:closing', t.closing, t.closingTotalSen));
  /* Customers' money AutoCount recorded after the books started (owner 2026-11-08): grey, in the Total column only, in no total. */
  return withAutoCountLine(r, out, (depth, sen): StatementLine =>
    ({ id: AUTOCOUNT_LINE_ID, label: AUTOCOUNT_LINE_LABEL, kind: 'memo', depth, drill: true, cells: { total: { amountSen: sen, pct: null } } }));
}

/** By month: each column the report for its month (rpLines: every line's % of
 *  its side, the surplus's of the receipts), merged by line id. */
export function cashFlowMonthLines(columns: StatementColumn[], byKey: Partial<Record<string, RpReport>>): StatementLine[] {
  return mergeColumns(columns.filter((c) => byKey[c.key]).map((c) => ({ key: c.key, lines: rpLines(byKey[c.key]!) })));
}


export const ReceiptsPaymentsTab = () => {
  const r = useReportRange();
  const [view, setView] = useReturnState<CashView>('view', 'split');
  const [byParty, setByParty] = useReturnState('byParty', false);
  const [forecast, setForecast] = useReturnState('forecast', false);
  const [inputsOpen, setInputsOpen] = useState(false);
  const [tfOpen, setTfOpen] = useState(false);
  const [ratesOpen, setRatesOpen] = useState(false);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [months, setMonths] = useReturnState<number>('months', 6);
  const [level, setLevel] = useReturnState<Level>('level', 'all');
  const [showPct, setShowPct] = useReturnState('showPct', true);
  const [showCodes, setShowCodes] = useShowCodes();
  const [editing, setEditing] = useState(false);
  const [ticked, setTicked] = useReturnState<string[]>('ticked', []);
  const { can } = useAuth();
  const canArrange = can('scm.payment_voucher.post');
  const canPlan = can('scm.payment_voucher.write');
  const tree = useReportTree(level);
  const chartWin = useChartMonths(r.from, r.to, r.usable);
  const accountsQ = useAccounts();
  const money = useMemo(() => (accountsQ.data?.accounts ?? []).filter((a) => a.acc_money === true && a.is_active), [accountsQ.data]);

  const monthly = view !== 'total';
  const q = useRpReport(r.usable && view === 'total' ? r.from : '', r.usable && view === 'total' ? r.to : '', [], byParty);
  const columns = useMemo(() => (r.usable && monthly ? monthColumns(r.to, months, r.today, true) : []), [r.usable, monthly, r.to, months, r.today]);
  const monthReads = useQueries({
    queries: columns.map((c) => {
      const refs = view === 'split' && c.kind === 'period';
      return {
        queryKey: refs ? ['report-rp', c.from, c.to, '', byParty, 'refs'] : ['report-rp', c.from, c.to, '', byParty],
        queryFn: () => authedFetch<RpReport>(rpReportPath(c.from, c.to, [], byParty, refs)),
        staleTime: 30_000,
      };
    }),
  });
  const forecastOn = forecast && monthly;
  const periodKeys = columns.filter((c) => c.kind === 'period').map((c) => c.key);
  const fq = useCashFlowForecast(forecastOn ? (periodKeys[periodKeys.length - 1] ?? '') : '', forecastOn ? (periodKeys[0] ?? '') : '', byParty);
  const forecastReports = fq.data ? [...fq.data.months, ...(fq.data.docs?.months ?? [])].map((m) => m.report) : [];
  const drag = useReportDrag('rp', [q.data, ...monthReads.map((x) => x.data), fq.data?.current?.upcoming, ...forecastReports].map((x) => x?.layout.asOf), {
    parties: byParty, paused: editing, hint: DRAG_HINT, shownBy: null,
  });
  const onLayout = (x: RpReport): RpReport => cashFlowOn(x, drag.later(x.layout.asOf));
  const byKey: Partial<Record<string, RpReport>> = {};
  columns.forEach((c, i) => { const d = monthReads[i]?.data; if (d) byKey[c.key] = onLayout(d); });
  const fcColumns = useMemo(() => (forecastOn && fq.data ? forecastColumns(columns, fq.data) : null), [forecastOn, fq.data, columns]);
  const allByKey: Partial<Record<string, RpReport>> = forecastOn && fq.data ? { ...byKey, ...rollForecast(cashForecastOn(fq.data, drag.later), byKey) } : byKey;

  const report = q.data && onLayout(q.data);
  const codes = useMemo(() => (report ? report.columns.map((c) => c.code).filter((c) => ticked.includes(c)) : []), [report, ticked]);
  const totalColumns: StatementColumn[] = useMemo(() => [
    ...codes.map((code): StatementColumn => ({ key: code, label: code, sub: report?.columns.find((c) => c.code === code)?.name ?? '', kind: 'period', from: r.from, to: r.to, pct: false })),
    { key: 'total', label: 'Total', sub: 'Every bank and cash account', kind: 'total', from: r.from, to: r.to, pct: true },
  ], [codes, report, r.from, r.to]);
  const monthCols = fcColumns ?? columns;
  const splitCols = useMemo(() => (view === 'split' ? splitColumns(monthCols) : []), [view, monthCols]);
  const shownColumns = view === 'total' ? totalColumns : view === 'split' ? splitCols : monthCols;
  const docsLine = view === 'split' ? docTotalsLine(columns, byKey) : null;
  const monthLines = (): StatementLine[] => {
    const merged = drag.ordered(cashFlowMonthLines(monthCols, allByKey));
    return byParty ? partiesInOrder(merged) : merged;
  };
  const lines = view === 'total'
    ? (report ? cashFlowLines(report, codes) : [])
    : view === 'split' ? [...(docsLine ? [docsLine] : []), ...splitLines(monthLines(), monthCols, splitPctBase(allByKey))] : monthLines();
  const shown = linesVisible(lines, level, tree.open);
  const depth = lines.reduce((d, l) => Math.max(d, l.depth), 0);
  const loading = view === 'total' ? q.isLoading : monthReads.some((x) => x.isLoading) || (forecastOn && fq.isLoading);
  const failures = (view === 'total' ? [q] : monthReads).flatMap((x) => (x.isError ? [x.error.message] : []));
  const head = view === 'total' ? report : byKey.total;
  const noAccounts = head?.columns.length === 0;
  const span = columnsSpan(monthly ? columns : shownColumns);
  const rowsWord = byParty ? 'by debtor / creditor' : 'by account';
  const periodText = monthly ? `${monthName(span.from)} – ${monthName(span.to)} · ${months} months` : `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  const layoutWord = head?.layout.stored ? ' · on the saved layout' : '';
  const splitWord = view === 'split' ? ' · each month Settlement | Deposit as the layout splits each group or line' : '';
  const forecastWord = forecastOn && fq.data ? ' · with the forecasts' : '';
  useReportSubtitle(r.usable ? `${periodText} · every bank and cash account · ${rowsWord} · % of the side's total${splitWord}${forecastWord}${layoutWord}` : 'Pick dates.');

  const entriesFor = (l: StatementLine, col: StatementColumn | null): { entries: DrillEntry[]; label: string } => {
    const fromForecast = col != null && isForecastKey(col.key);
    const whole = view === 'split' || !fromForecast;
    const at = whole ? (col?.group ?? col) : col;
    const src = view === 'total' ? report : allByKey[at?.key ?? 'total'];
    const heading = col ? headingWords(col) : '';
    const label = whole ? heading || (at?.label ?? 'Total') : `${heading} ${col.label}`.trim();
    if (l.id === AUTOCOUNT_LINE_ID) return { entries: (src?.autoCount?.entries ?? []).map((e, idx) => ({ ...e, idx })), label };
    const node = nodesById(src).get(l.id);
    if (!src || !node) return { entries: [], label };
    const sides = sidesOf(node);
    const keys = leafKeys(node);
    const account = view === 'total' && col?.kind === 'period' ? col.key : null;
    const entries = src.entries
      .filter((e) => sides.includes(e.side) && keys.includes(e.rowKey) && (account == null || e.column === account))
      .map((e, idx) => ({ ...e, idx }));
    return { entries, label };
  };

  const sheet = (): ReportSheet | null => {
    if (view === 'total') return report ? cashFlowSheet(report, { columns: codes, level, open: tree.open, pct: showPct, codes: showCodes }) : null;
    if (columns.some((c) => !byKey[c.key]) || (forecastOn && !fq.data)) return null;
    const split = view === 'split';
    const sheetCols = split ? splitCols : monthCols;
    return {
      title: 'Cash Flow',
      subtitle: split
        ? `Settlement / Deposit${forecastOn ? ' with the forecasts' : ''} · ${periodText} · every bank and cash account · ${rowsWord} · ${showPct ? "% of the month's side total beside" : 'amounts'}`
        : `By month${forecastOn ? ' with the forecasts' : ''} · ${periodText} · every bank and cash account · ${rowsWord} · ${showPct ? "% of the side's total beside" : 'amounts'}`,
      meta: [{ label: 'Months', value: `${monthName(span.from)} – ${monthName(span.to)}` }, { label: 'Rows', value: rowsWord }],
      tables: [statementColumnsTable(sheetCols.map((c) => ({
        key: c.key, label: c.label, pct: showPct && c.pct, edge: c.kind === 'total', ...(c.group ? { group: c.group.label } : {}), ...(c.over ? { over: c.over.label } : {}),
      })), linesWithCodes(shown, showCodes))],
      fmt: fmtRp,
    };
  };
  const monthsInName = `${span.from.slice(0, 7)}-${span.to.slice(0, 7)}`;
  const withForecast = forecastOn ? '-forecast' : '';
  const fileBase = view === 'total' ? `cash-flow-${r.from}-to-${r.to}` : `cash-flow-${view === 'split' ? 'settlement-deposit' : 'monthly'}${withForecast}-${monthsInName}`;

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={fileBase} onLayout={canArrange ? () => { setEditing((v) => !v); drag.moves.settle(); } : undefined} layoutOn={editing} />
      </ReportHeaderActions>
      <ReportToolbar>
        <FinanceDateRange />
        <ReportTool label="Columns"><Segmented options={VIEWS} value={view} onChange={setView} label="Columns" /></ReportTool>
        {view === 'total' && money.length > 0 && (
          <ReportTool label="Accounts">
            <AccountsPicker accounts={[...money.map((a) => ({ code: a.account_code, name: a.account_name })), ...(report?.columns.filter((c) => c.code === CARD_COLUMN) ?? [])]} ticked={ticked} onTicked={setTicked} />
          </ReportTool>
        )}
        {monthly && (
          <ReportTool label="Months"><Segmented options={MONTH_OPTIONS} value={months} onChange={setMonths} label="Months" /></ReportTool>
        )}
        <ReportTool label="Rows">
          <Segmented options={ROWS} value={byParty ? 'party' : 'accounts'} onChange={(v) => setByParty(v === 'party')} label="Show debtor and creditor names" />
        </ReportTool>
        {monthly && (
          <>
            <ReportSwitch on={forecast} onChange={setForecast}>Forecast</ReportSwitch>
            <button type="button" className={s.pickerButton} onClick={() => setInputsOpen(true)}>Capex &amp; financing</button>
            <button type="button" className={s.pickerButton} onClick={() => setTfOpen(true)}>Trade finance</button>
            <button type="button" className={s.pickerButton} onClick={() => setRatesOpen(true)}>Collection rates</button>
          </>
        )}
        {depth >= 2 && (
          <ReportTool label="Levels">
            <Segmented
              options={[...Array.from({ length: depth }, (_, i) => ({ value: (i + 1) as Level, label: `L${i + 1}` })), { value: 'all' as Level, label: 'All' }]}
              value={level}
              onChange={setLevel}
              label="Levels"
            />
          </ReportTool>
        )}
        <ReportSwitch on={showPct} onChange={setShowPct}>% beside</ReportSwitch>
        <CodesSwitch on={showCodes} onChange={setShowCodes} />
        <button type="button" className={s.pickerButton} onClick={() => setOpeningOpen(true)}>Opening bills</button>
      </ReportToolbar>
      {editing && <ReportLayoutEditor report="rp" onClose={() => setEditing(false)} />}
      {inputsOpen && <CapexFinancingDialog onClose={() => setInputsOpen(false)} canWrite={canPlan} />}
      {tfOpen && <TradeFinanceDialog onClose={() => setTfOpen(false)} canWrite={canPlan} />}
      {ratesOpen && <CollectionRatesDialog onClose={() => setRatesOpen(false)} canWrite={canPlan} />}
      {openingOpen && <OpeningBillsDialog onClose={() => setOpeningOpen(false)} canWrite={canArrange} />}
      {chartWin && <CashFlowChart win={chartWin} />}
      {!r.usable && <ReportMessage>Pick dates.</ReportMessage>}
      {r.usable && failures.length > 0 && (
        <ReportMessage tone="error">
          {view === 'total' ? 'The report did not load.' : `${failures.length} column(s) did not load.`} {failures[0]}
        </ReportMessage>
      )}
      {r.usable && forecastOn && fq.isError && (
        <ReportMessage tone="error">
          {fq.data ? 'The forecast was not read again, so it shows as last read.' : 'The forecast was not read, so only Actual shows.'} Press Refresh to read it again. Reason: {fq.error.message}
        </ReportMessage>
      )}
      {r.usable && loading && <StatementSkeleton label="Working the period out" />}
      {r.usable && !loading && noAccounts && (
        <ReportMessage>This company has no active bank or cash account.</ReportMessage>
      )}
      {r.usable && !loading && lines.length > 0 && forecastOn && fq.data && (
        <ColumnLegend items={forecastLegend(monthCols)} />
      )}
      {r.usable && !loading && lines.length > 0 && !noAccounts && (
        <StatementTable
          widthsKey={view === 'total' ? 'cf-total' : `cf-${view}${withForecast}`}
          head="Account"
          columns={shownColumns}
          lines={lines}
          shown={shown}
          level={level}
          tree={tree}
          showPct={showPct}
          showCodes={showCodes}
          fmt={fmtRp}
          finalId="bal:closing"
          strongIds={STRONG}
          drillRows="figures"
          figureOpens={view === 'split' ? (_l, col, across) => !col.group || across : undefined}
          renderLines={(l, col, close, colSpan) => {
            const { entries, label } = entriesFor(l, col);
            return <EntriesRow key={`e:${l.id}`} title={l.label} sub={label} entries={entries} column={col} colSpan={colSpan} onClose={close} />;
          }}
          note={[
            view === 'split' ? SPLIT_NOTE : '',
            forecastOn && fq.data ? forecastNote(fq.data, byParty) : '',
            view === 'split' ? '' : forecastOn ? 'Click a figure for what is behind it.' : PCT_NOTE,
          ].filter(Boolean).join(' ')}
          drillKey={`${view}|${r.from}|${r.to}|${byParty}|${months}|${codes.join(',')}|${forecastOn}`}
          ariaLabel="Cash flow"
          drag={drag.table}
        />
      )}
    </>
  );
};

const STRONG = new Set(['net:surplus']);
const DRAG_HINT = dragHint('a section, a group or a line by its name to move it', 'every company',
  'In another group a line takes that group’s Settlement / Deposit split, unless it has one of its own. New groups, names and what each company shows are under Layout.');
const SPLIT_NOTE = 'Each month in Settlement and Deposit as the layout splits each group or line (Layout); a customer’s payment is the Settlement when it completes the order on a later day than the first payment, else a Deposit. A line not split prints one figure across its month. Each % is of its month’s side total, as By month (a receipt of Total Cash In, a payment of the payments), so a line’s Settlement % and Deposit % add up to its By month %. Click a Total, or a figure across a month, for the entries behind it.';
const PCT_NOTE = '% beside each receipt is of the receipts, beside each payment of the payments; the surplus’s is of the receipts. Click a figure for the entries behind it.';

function EntriesRow({ title, sub, entries, column, colSpan, onClose }: { title: string; sub: string; entries: DrillEntry[]; column: StatementColumn | null; colSpan: number; onClose: () => void }) {
  const { refs, failed } = useJournalRefs(
    entries.filter((e) => e.jeNo && !e.orderNo && WITH_DOCUMENT.has(baseOf(e))).map((e) => e.jeNo),
    entries.flatMap((e) => (e.sourceType === 'FORECAST_BILL' && e.sourceDocNo ? [e.sourceDocNo] : [])),
  );
  const columns = useMemo(() => drillColumnsOf(column, refs), [column, refs]);
  return (
    <tr className={st.linesRow}>
      <td colSpan={colSpan}>
        <div className={st.lines} role="region" aria-label={`Entries of ${title}`}>
          <div className={st.linesHead}>
            <BookOpen size={14} strokeWidth={1.75} aria-hidden className={st.linesIcon} />
            <span className={st.linesTitle}>
              <span className={st.linesName}>{title}</span>
              <span className={st.linesSub}> · {sub} · {entries.length === 1 ? '1 entry' : `${entries.length} entries`}</span>
            </span>
            <button type="button" className={st.linesClose} title="Close the lines" aria-label="Close the lines" onClick={onClose}>
              <X size={12} strokeWidth={2} aria-hidden />
            </button>
          </div>
          <DataTable<DrillEntry>
            tableId="rp-drill-entries"
            exportName="receipts-payments-entries"
            exportXlsx
            columns={columns}
            rows={entries}
            emptyLabel="No entry behind this figure."
            getRowKey={(e) => e.idx}
          />
          {failed && <DocumentsUnread />}
        </div>
      </td>
    </tr>
  );
}

function AccountsPicker({ accounts, ticked, onTicked }: {
  accounts: Array<{ code: string; name: string }>;
  ticked: string[];
  onTicked: (codes: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const value = ticked.length === 0
    ? 'Total only'
    : ticked.length === 1
      ? `Total + ${accounts.find((a) => a.code === ticked[0])?.name ?? ticked[0]}`
      : `Total + ${ticked.length} accounts`;
  const toggle = (code: string) => onTicked(ticked.includes(code) ? ticked.filter((c) => c !== code) : [...ticked, code]);
  return (
    <div className={s.picker} ref={ref}>
      <button type="button" className={s.pickerButton} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {value}<ChevronDown size={13} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <div className={s.pop} role="dialog" aria-label="Add an account's column">
          <div className={s.popHead}>
            <div className={s.popTitle}>Add an account&apos;s column</div>
            <div className={s.popSub}>Total always shows every bank and cash account together.</div>
          </div>
          <div className={s.popList}>
            {accounts.map((a) => {
              const on = ticked.includes(a.code);
              return (
                <button key={a.code} type="button" role="checkbox" aria-checked={on} aria-label={`Column ${a.code}`} className={s.popRow} onClick={() => toggle(a.code)}>
                  <span className={`${s.tick} ${on ? s.tickOn : ''}`} aria-hidden>{on && <Check size={11} strokeWidth={3} />}</span>
                  <span className={s.popName}>{a.name}</span>
                  <span className={s.popCode}>{a.code}</span>
                </button>
              );
            })}
          </div>
          <div className={s.popFoot}>
            <button type="button" className={s.popLink} onClick={() => onTicked(accounts.map((a) => a.code))}>Tick all</button>
            <button type="button" className={s.popLink} onClick={() => onTicked([])}>Total only</button>
            <span className={s.grow} />
            <button type="button" className={s.popDone} onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

const CASH_SERIES: ChartBarSeries[] = [
  { key: 'in', label: 'Money in', color: REPORT_CHART_COLORS.petrol },
  { key: 'out', label: 'Money out', color: REPORT_CHART_COLORS.gold },
];

/** A month of the Cash flow chart — the builder's figures as they are. */
export function cashChartMonth(p: DashboardChartPeriod): Omit<ChartMonth, 'month'> | null {
  const c = p.cashFlow;
  if (!c) return null;
  const deficit = c.netSen < 0;
  return {
    values: { in: c.inSen, out: c.outSen },
    bottom: [
      { label: 'Cash surplus / (deficit)', value: fmtRp(c.netSen), loss: deficit },
      { label: 'Balance c/f', value: fmtRp(c.closingSen) },
    ],
    under: { text: thousands(c.netSen), loss: deficit },
  };
}

function CashFlowChart({ win }: { win: ChartWindow }) {
  const periods = useChartPeriods(win, 'cash');
  return (
    <ReportBarChart
      title="Money in and out"
      series={CASH_SERIES}
      months={chartMonths(win, periods.byMonth, cashChartMonth)}
      win={win}
      loading={periods.isLoading}
      failed={periods.isError}
      note="Under each month: the cash surplus, RM thousand — red is a deficit. Shaded months are in the period; click a month to open it."
    />
  );
}
