// ----------------------------------------------------------------------------
// DepartmentPnl — the Department P&L tab (owner 2026-11-19: an Operation report =
// his "Operation PNL - Auto" sheet, a G&A report = admin, IT, legal and HQ, and
// 「我要可以看全部的，也要可以看单独部门的」; 2026-11-25: his three categories — each P&L
// Actual (the sales invoices), Performance (the sales orders) or Forecast — the
// P&L picker above choosing, here `dbasis`, Actual when absent). Each company
// has its own departments (its plan: Houzs — Exhibition, Operation, Logistics and
// its branch Setup & dismantle, G&A; 2990 — Showroom, G&A). The selling department
// pays the others a rate of its sales excluding service: G&A, Operation (part of it
// on to Logistics), Setup & dismantle. Owner 2026-12-03 (「可以，照做」) and 2026-12-04
// (the Overall P&L moved here; 「all department 我只想看total」):
//   • All departments — the company's P&L, the Total only: in Actual the company P&L
//     page itself (Reports.tsx PnLTab: its months, chart and layout), in Performance
//     the departments added up (DepartmentPnlAll.tsx);
//   • a department — its own P&L month by month on the same tree: its part of the
//     books (Performance: the selling department's sales and cost from its orders),
//     the charges between departments (+ paid to it, - paid by it), its profit — the
//     same profit as its column on All; G&A with its HQ teams, Operation with its
//     sheet by DO and region beside. Nothing is spread. Owner 2026-12-07 on Operation,
//     Logistics and G&A (「这个可以帮我放上去吗？ 应该是income - 那些expense」): a
//     department the others pay reads income first — the charges between departments
//     at the top, then its other income, then its expenses — the selling department
//     keeps them under its expenses, as charges it pays. A company selling in its
//     showrooms has them told apart (owner 2026-12-16: 「showroom PNL 我要可以单看一个
//     showroom，或多个showroom」; Actual too, 2026-12-29): tick boxes pick the showrooms, a
//     column each beside their Total, its fairs a department of their own (departmentPnlPage.ts).
// A line or a group is dragged by its name to where it should stand (owner 2026-12-28:
// 「我希望houzs的报表特别是cash flow， pnl都要能拖」), on the P&L's one layout, whichever
// department shows it (reports/useLayoutMoves).
// A figure opens the lines behind it under its line (owner 2026-11-20:「我希望这里
// 点开也能看」; DepartmentPnlLines.tsx), adding up to it; a charge opens its months at
// the rate. Server: backend/src/scm/routes/acc-departments.ts. The view lives in the URL.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Settings } from 'lucide-react';
import { monthEnd, monthStart } from '../../lib/dateRangePresets';
import { useReturnState } from '../../lib/returnState';
import { fmtDateOrDash } from '../../../../shared/src/vendor/shared/format';
import { isRebateKey } from '../../vendor/shared/forecast-rebates';
import { monthlyDepth } from '../../vendor/scm/lib/report-monthly';
import {
  useDepartmentPlan, useDepartmentView, useDepartmentsAll, useDepartmentsAllFor, useDepartmentsOperation, useSaveDepartmentRate,
  type DepartmentPlan, type DepartmentView, type DepartmentsAll, type DepartmentsOperation, type DeptBasis, type DeptColumnKey, type DeptMonth, type DeptNode,
  type DeptViewKind, type GaTeams, type OpLine, type OpRegion, type RateKey, type ShowroomUnit,
} from '../../vendor/scm/lib/department-queries';
import { useReportTree, type Level } from './ReportLayoutTree';
import { AllView, type AllMonth } from './DepartmentPnlAll';
import { PnLTab } from './Reports';
import { DeptLinesPanel } from './DepartmentPnlLines';
import { OpLinesPanel, RatePanel, regionNameOf } from './DepartmentPnlUnits';
import { OperatingRateBox } from './DepartmentOpex';
import { SupplierRebatesBox } from './DepartmentRebates';
import { ShowroomAccountsBox } from './DepartmentShowroomAccounts';
import { DragRows, NOT_LAID } from './reports/DragRows';
import { FinanceGrid, fmtMoney, gridNameAt, type GridColumn, type GridRow } from './reports/FinanceGrid';
import { FinanceDateRange } from './reports/FinanceDateRange';
import {
  ReportExports, ReportHeaderActions, ReportMessage, ReportSwitch, ReportTiles, ReportToolbar, Segmented, TickBoxes, useReportSubtitle,
  type ReportTile,
} from './reports/reportParts';
import { monthColumns as statementMonths, monthName, monthsSpanned } from './reports/statementColumns';
import { ESTIMATE_NOTE, boothCells, deptEstimateText, estimateCells, standInCells } from './reports/pnlEstimates';
import { CodesSwitch, LevelTool, levelWord, useShowCodes } from './reports/statementTools';
import { AboutFigures, DisplayTools } from './reports/ToolbarPop';
import { allDepartmentsOn, departmentOn } from './reports/laidAgain';
import { laidRows } from './reports/layoutDrop';
import { gridRows, withGrips, type RowPlace } from './reports/tableRows';
import { ACROSS_BLOCKS, dragHint, useReportDrag, type TableDrag } from './reports/useLayoutMoves';
import { blockShows, folderOpen, laidDepth, nameWithoutCode } from '../../vendor/scm/lib/report-layout';
import { ownLines, placedBy, type PnlBlock } from '../../vendor/shared/report-laying';
import { useReportRange } from './reports/useReportRange';
import { gridSheet, pctOf } from './logisticsColumns';
import { ALL_TOTAL, allLines, allLinesBy, isAllLaidOut } from './departmentPnlAllLines';
import { monthsIn, othersHold, othersLeftOut, pageColumns, pageFigures, sumIn, tickedOf, tickedParam, withNames, type PageFigures } from './departmentPnlPage';
import {
  BASIS_WORDS, CHARGES_WORDS, MODES, datesOf, departmentBlockWords, departmentRows, departmentTiles, newestFirst, notAsBooked, pctText, rateText, short, spanText, whole,
  withEstimateMeta, type Mode,
} from './departmentPnlParts';
import shell from './reports/ReportShell.module.css';
import s from './Logistics.module.css';

type DeptChoice = { value: string; label: string; kind: 'all' | DeptViewKind };

/** All, then each department of the company; Logistics' branch, Setup & dismantle, after Logistics. */
export function departmentChoices(plan: DepartmentPlan | undefined): DeptChoice[] {
  const out: DeptChoice[] = [{ value: 'all', label: 'All departments', kind: 'all' }];
  for (const d of plan?.departments ?? []) {
    out.push({ value: d.key, label: d.label, kind: d.view });
    for (const b of plan?.branches ?? []) if (b.under === d.key) out.push({ value: b.key, label: b.label, kind: 'setupDismantle' });
  }
  return out;
}

/** The basis the address names (the P&L picker's): Performance, else Actual. */
export const basisOfParams = (params: URLSearchParams): DeptBasis => (params.get('dbasis') === 'performance' ? 'performance' : 'actual');

const OP_VIEWS: ReadonlyArray<{ value: 'pnl' | 'sheet'; label: string }> = [{ value: 'pnl', label: 'P&L' }, { value: 'sheet', label: 'Sheet by DO & region' }];
const RATE_LABEL: Record<RateKey, string> = { ga: 'G&A share percent', operation: 'Operation percent', merchandise: 'Merchandise percent' };
const UPDATING = 'The report is being updated — reload the page in a minute.';
const DRAG = {
  parties: false, paused: false, shownBy: 'the Forecast P&L',
  hint: dragHint(ACROSS_BLOCKS, 'every department, every company and the Forecast P&L', 'New groups, names and what each company shows are under Layout, on All departments in Actual.'),
};

function useParam(): [URLSearchParams, (k: string, v: string | null) => void] {
  const [params, setParams] = useSearchParams();
  const setParam = (k: string, v: string | null) => setParams((prev) => {
    const n = new URLSearchParams(prev);
    if (v == null) n.delete(k); else n.set(k, v);
    return n;
  }, { replace: true });
  return [params, setParam];
}

/** All departments in Actual is the company's P&L page itself; the rest are the department pages. */
export const DepartmentPnlTab = () => {
  const [params, setParam] = useParam();
  const basis = basisOfParams(params);
  const plan = useDepartmentPlan(basis);
  const views = useMemo(() => departmentChoices(plan.data), [plan.data]);
  const wanted = params.get('dv');
  const known = plan.data != null && !plan.isPlaceholderData;
  const current = views.find((v) => v.value === wanted) ?? (known || !wanted ? views[0]! : null);
  const picker = <Segmented options={views} value={current?.value ?? 'all'} onChange={(v) => setParam('dv', v === 'all' ? null : v)} label="Department" />;
  if (basis === 'actual' && current?.kind === 'all') return <PnLTab departmentPicker={picker} />;
  return <DepartmentPages plan={plan} current={current} basis={basis} picker={picker} />;
};

function DepartmentPages({ plan, current, basis, picker }: {
  plan: ReturnType<typeof useDepartmentPlan>; current: DeptChoice | null; basis: DeptBasis; picker: ReactNode;
}) {
  const [params, setParam] = useParam();
  const r = useReportRange();
  const kind = current?.kind ?? null;
  const mode: Mode = params.get('dm') === 'months' ? 'months' : 'single';
  const split = params.get('dsplit') === '1';
  const showPct = params.get('dpct') !== '0';
  const [showCodes, setShowCodes] = useShowCodes();
  const [level, setLevel] = useReturnState<Level>('level', 'all');
  const [setting, setSetting] = useState(false);
  const sheetView = kind === 'operation' && params.get('dop') === 'sheet';
  const onPage = kind != null && kind !== 'all' && !sheetView;
  const page = onPage && !plan.isPlaceholderData;
  const apart = plan.data?.showrooms ?? null;
  const units = page && current?.value === plan.data?.selling ? apart : null;
  const ticks = params.get('dsr');
  const ticked = useMemo(() => (units ? tickedOf(ticks, units) : null), [units, ticks]);

  const from = r.usable ? monthStart(r.from) : monthStart(r.today);
  const to = r.usable ? monthEnd(r.to) : monthEnd(r.today);
  const period = from.slice(0, 7) === to.slice(0, 7) ? monthName(from) : `${monthName(from)} – ${monthName(to)}`;
  const partMonths = r.usable && (r.from !== from || r.to !== to);
  useReportSubtitle(`${period}${partMonths ? ' · whole months' : ''} · ${BASIS_WORDS[basis].name}${current ? ` · ${withNames(current.label, ticked)}` : ''} · RM`);

  const all = useDepartmentsAll(basis, from, to, kind === 'all');
  const allMonths = useMemo(() => (kind === 'all' && mode === 'months' ? statementMonths(to, monthsSpanned(from, to), r.today, false) : []), [kind, mode, from, to, r.today]);
  const eachMonth = useDepartmentsAllFor(basis, allMonths.length > 1 ? allMonths : [], allMonths.length > 1);
  const months = useMemo((): AllMonth[] | null => {
    const reads = allMonths.length === 1 ? [all.data] : eachMonth.complete ? eachMonth.data : null;
    if (allMonths.length === 0 || !reads || !reads.every((d) => d != null && isAllLaidOut(d))) return null;
    return allMonths.map((column, i) => ({ column, p: reads[i]! }));
  }, [allMonths, all.data, eachMonth.complete, eachMonth.data]);
  const dept = useDepartmentView(current?.value ?? '', basis, from, to, page);
  const op = useDepartmentsOperation(from, to, sheetView);
  const q = kind === 'all' ? all : sheetView ? op : page ? dept : plan;
  const drag = useReportDrag('pnl', [all.data, ...eachMonth.data, dept.data].map((d) => d?.layoutAsOf), DRAG);
  const { later, ordered } = drag;
  const laid = useMemo(() => {
    if (!all.data || !isAllLaidOut(all.data)) return null;
    const on = (read: DepartmentsAll) => allDepartmentsOn(read, later(read.layoutAsOf));
    const p = on(all.data);
    if (!months) return { p, ...allLines(p) };
    const byMonth = allLinesBy([{ key: ALL_TOTAL, p }, ...months.map((m) => ({ key: m.column.key, p: on(m.p) }))]);
    return { p, ...byMonth, lines: ordered(byMonth.lines) };
  }, [all.data, months, later, ordered]);
  const monthsPending = allMonths.length > 1 && !eachMonth.complete && eachMonth.error == null;
  const deptReady = dept.data != null && Array.isArray(dept.data.between) && (!units || dept.data.showrooms != null);
  const deptOn = useMemo(() => (dept.data && deptReady ? departmentOn(dept.data, later(dept.data.layoutAsOf)) : null), [dept.data, deptReady, later]);
  const deptDepth = page && deptOn ? Math.max(...Object.values(deptOn.tree).map(laidDepth)) : 0;
  const sets = page && deptOn ? settingsOf(deptOn, ticked ? deptOn.showrooms : null) : [];

  return (
    <>
      <ReportToolbar>
        <FinanceDateRange label="Months" />
        {picker}
        {units && ticked && <TickBoxes options={units} ticked={ticked.map((u) => u.key)} onChange={(keys) => setParam('dsr', tickedParam(keys, units))} label="Showrooms" />}
        {kind === 'operation' && <Segmented options={OP_VIEWS} value={sheetView ? 'sheet' : 'pnl'} onChange={(v) => setParam('dop', v === 'pnl' ? null : v)} label="Operation P&L or its sheet" />}
        {kind != null && <Segmented options={MODES} value={mode} onChange={(v) => setParam('dm', v === 'single' ? null : v)} label="Whole range or by month" />}
        {kind != null && (
          <DisplayTools>
            {kind === 'all' && laid && <LevelTool depth={monthlyDepth(laid.lines)} level={level} onLevel={setLevel} />}
            {page && <LevelTool depth={deptDepth} level={level} onLevel={setLevel} />}
            <ReportSwitch on={showPct} onChange={(v) => setParam('dpct', v ? null : '0')}>{sheetView ? '% of DO' : kind === 'all' ? '% beside' : '% of sales'}</ReportSwitch>
            {sheetView && mode === 'months' && <ReportSwitch on={split} onChange={(v) => setParam('dsplit', v ? '1' : null)}>Split each month by region</ReportSwitch>}
            {ticked && ticked.length > 1 && mode === 'months' && <ReportSwitch on={split} onChange={(v) => setParam('dsplit', v ? '1' : null)}>Split each month by showroom</ReportSwitch>}
            {(kind === 'all' || page) && <CodesSwitch on={showCodes} onChange={setShowCodes} />}
          </DisplayTools>
        )}
        {sets.length > 0 && (
          <button type="button" className={`${shell.btn} ${setting ? shell.btnOn : ''}`} aria-expanded={setting} onClick={() => setSetting((x) => !x)}>
            <Settings size={14} strokeWidth={1.75} aria-hidden />Settings
          </button>
        )}
        <AboutFigures says={page && deptOn ? ratesSay(deptOn) : []} />
      </ReportToolbar>
      {setting && sets.length > 0 && <section className={shell.toolbar} aria-label="Settings">{sets.map((x) => <div key={x.key} style={{ flexBasis: '100%' }}>{x.box}</div>)}</section>}
      {!r.usable && <ReportMessage>Pick dates.</ReportMessage>}
      {plan.isError && <ReportMessage tone="error">The departments could not be read — {plan.error instanceof Error ? plan.error.message : String(plan.error)}</ReportMessage>}
      {q.isError && <ReportMessage tone="error">The report could not be read — {q.error instanceof Error ? q.error.message : String(q.error)}</ReportMessage>}
      {(q.isLoading || (onPage && !page)) && <ReportTiles tiles={['Income', 'Expenses', 'Result'].map((label) => ({ key: label, label, value: '' }))} label="Department totals" pending />}
      {((kind === 'all' && all.data && !laid) || (page && dept.data && !deptReady)) && <ReportMessage>{UPDATING}</ReportMessage>}
      {kind === 'all' && laid && monthsPending && <ReportMessage>Reading the months one by one — their columns come in once every month is read.</ReportMessage>}
      {kind === 'all' && eachMonth.error != null && <ReportMessage tone="error">A month could not be read — {eachMonth.error instanceof Error ? eachMonth.error.message : String(eachMonth.error)}</ReportMessage>}
      {kind === 'all' && laid && <AllView p={laid.p} months={months} laid={laid} level={level} showPct={showPct} showCodes={showCodes} period={period} drag={drag.table} />}
      {ticked?.length === 0 && <ReportMessage>Tick at least one.</ReportMessage>}
      {page && deptOn && ticked?.length !== 0 && (
        <DeptView p={deptOn} ticked={ticked} apart={apart != null} mode={mode} split={split} level={level} showPct={showPct} showCodes={showCodes} period={period} drag={drag.table} />
      )}
      {sheetView && op.data && <OperationView p={op.data} mode={mode} split={split} showPct={showPct} period={period} />}
    </>
  );
}

type DetailOf = (keys: string[], title: string) => GridRow['detail'];
type EstimateOf = (key: string) => GridRow['estimate'];
function nodeRows(at: string, nodes: readonly DeptNode[], cellsOf: (n: DeptNode) => Record<string, number>, detailOf: DetailOf, showCodes: boolean, estimateOf: EstimateOf): GridRow[] {
  return nodes.map((n) => (n.children.length > 0
    ? { id: `${at}:${n.id}`, label: n.label, kids: nodeRows(at, n.children, cellsOf, detailOf, showCodes, estimateOf), totalLabel: `Total ${n.label}`, cells: cellsOf(n), detail: detailOf(leafKeys(n), n.label) }
    : {
      id: `${at}:${n.id}`, label: showCodes ? n.label : nameWithoutCode(n.label, n.code), cells: cellsOf(n), detail: detailOf(leafKeys(n), n.label),
      estimate: n.kind === 'account' ? estimateOf(n.key ?? n.code ?? n.id) : undefined,
    }));
}
const leafKeys = (n: DeptNode): string[] => (n.kind === 'account' ? [n.key ?? n.code ?? n.id] : n.children.flatMap(leafKeys));
const hasNoLedgerLines = (key: string): boolean => key.startsWith('order:');
const placesOf = (at: string, nodes: readonly DeptNode[]): Array<[string, RowPlace]> => nodes.flatMap((n) => {
  if (n.kind !== 'account') return placesOf(at, n.children);
  const code = placedBy(n);
  return code === null ? [] : [[`${at}:${n.id}`, { code, home: n.home ?? null }] as [string, RowPlace]];
});
const withPct = (rows: GridRow[], base: Record<string, number>): GridRow[] =>
  rows.map((r) => ({ ...r, pct: pctOf(r.cells, base), ...(r.kids ? { kids: withPct(r.kids, base) } : {}) }));

function settingsOf(p: DepartmentView, rooms: DepartmentView['showrooms']): Array<{ key: string; box: ReactNode }> {
  const r = p.rates;
  const out: Array<{ key: string; box: ReactNode }> = [];
  if (p.dept === 'ga') out.push({ key: 'ga', box: <RateBox dept="ga" bp={r.gaBp} what="G&A share = sales excluding service ×" /> });
  if (p.dept === 'operation') out.push({ key: 'operation', box: <RateBox dept="operation" bp={r.operationBp} what="Operation = sales excluding service ×" /> });
  if (p.dept === p.selling && p.basis === 'performance' && p.merchandiseAccounts.length > 0) {
    out.push({ key: 'merchandise', box: <RateBox dept="merchandise" bp={r.merchandiseBp} what={`Merchandise (in place of ${p.merchandiseAccounts.join(', ')}) = sales excluding service ×`} /> });
  }
  if (p.operating) out.push({ key: 'operating', box: <OperatingRateBox rates={p.operating} /> });
  if (rooms) out.push({ key: 'accounts', box: <ShowroomAccountsBox accounts={rooms.accounts} units={rooms.units} /> });
  if (p.basis === 'performance' && p.rebateRules != null) out.push({ key: 'rebates', box: <SupplierRebatesBox rules={p.rebateRules} /> });
  return out;
}

function ratesSay(p: DepartmentView): string[] {
  const r = p.rates;
  if (p.dept === 'operation') return [`Operation passes ${rateText(r.logisticsBp)}% of the sales excluding service on to Logistics: the Logistics cost report’s rate, set there.`];
  if (p.dept === 'logistics') return [`Logistics is paid ${rateText(r.logisticsBp)}% of the sales excluding service by Operation: the Logistics cost report’s rate, set there.`];
  if (p.dept === 'setupDismantle') return [`Setup & dismantle is paid ${rateText(r.setupDismantleBp)}% of the sales excluding service: the Logistics cost report’s fair rate, set there.`];
  return p.dept === p.selling && p.between.length > 0
    ? ['Pays the other departments a rate of its sales excluding service, set on G&A and Operation under Settings, and in the Logistics cost report.']
    : [];
}

const NAMED_ELSEWHERE = "A line that names a showroom or a fair is on that one's page, not here.";
const APART_WORDS: Record<DeptBasis, Partial<Record<DeptColumnKey, string>>> = {
  performance: {
    showroom: "A showroom has the orders linked to it or sold at its venue, the lines that name it, the accounts kept to it and its orders' card fees, and pays the charges on its own sales. A line with none of these stays in Others, spread to no showroom.",
    exhibition: 'The fairs have the orders linked to them or sold at their venue on their days, and the lines that name them, whichever department booked them.',
    ga: NAMED_ELSEWHERE,
  },
  actual: {
    showroom: "A showroom has what is invoiced on the orders sold there, the goods bought for those orders and their stock until delivered, the lines that name it, the accounts kept to it and its orders' card fees, and pays the charges on its own sales. A line with none of these, such as display goods, stays in Others, spread to no showroom.",
    exhibition: 'The fairs have what is invoiced on the orders sold there, the goods bought for those orders and their stock until delivered, and the lines that name them, whichever department booked them.',
    ga: NAMED_ELSEWHERE,
  },
};

function footOf(p: DepartmentView, at: { orders: PageFigures['orders']; hasSales: boolean; apart: boolean }): string {
  const words: string[] = [];
  if (at.orders) {
    words.push(`Sales and cost of sales are the Performance P&L's own: the sales orders dated in each month (not draft or cancelled), delivered or not, each line's own cost — ${at.orders.counted.toLocaleString('en-US')} orders, ${at.orders.notDelivered.toLocaleString('en-US')} not yet delivered.`);
    const other = notAsBooked(p);
    words.push(`Expenses: what the ${p.label} department booked, by journal date${other ? `, ${other}` : ''}.`);
    if (Object.values(p.tree).flat().flatMap(leafKeys).some(isRebateKey)) {
      words.push("Other income adds each supplier rebate estimated from the month's bills from that supplier, and the display discount on the month's POs from it; the supplier's own credit notes are booked in Actual, not here.");
    }
  } else {
    words.push(`The books by journal date, month by month: the ${p.label} department's part of each account — the Chart of Accounts' Department column, a payroll line by the team it names, a recharge by its words.`);
  }
  const apart = at.apart ? APART_WORDS[p.basis][p.dept] : undefined;
  if (apart) words.push(apart);
  if (p.dept === 'ga') words.push("The HQ teams' pay is on rows of its own under the payroll account.");
  if (p.dept === 'setupDismantle') words.push("Its expenses are the fair transport accounts, whichever department booked them; the booth setup stays the selling department's. Its other income is what is billed for setup and dismantle: a bill line naming both.");
  words.push(`Charges between departments: plus what it is paid, minus what it pays, each a rate of the selling department's sales excluding service. Nothing is spread: every ${p.boothSetup ? 'other ' : ''}amount counts in the month it is booked, as the company P&L takes it.`);
  words.push(`Every % is of the column's ${at.hasSales ? 'sales' : 'sales excluding service'}. Click a figure for the lines behind it.`);
  return words.join(' ');
}

function DeptView({ p, ticked, apart, mode, split, level, showPct, showCodes, period, drag }: {
  p: DepartmentView; ticked: readonly ShowroomUnit[] | null; apart: boolean; mode: Mode; split: boolean; level: Level; showPct: boolean; showCodes: boolean; period: string;
  drag: TableDrag | null;
}) {
  const { open, toggle } = useReportTree(level);
  const fold = { level, open, toggle };
  const fromOrders = p.orders != null;
  const words = BASIS_WORDS[p.basis];
  const rooms = ticked ? p.showrooms : null;
  const f = useMemo(() => pageFigures(p, rooms, ticked ?? []), [p, rooms, ticked]);
  const hasSales = rooms != null || ownLines(f.tree, 'tradingIncome').length > 0 || ownLines(f.tree, 'costOfSales').length > 0;
  const paidByOthers = p.dept !== p.selling;
  const { columns, scopes } = useMemo(() => pageColumns({ months: p.months, mode, split, showPct, ticked: rooms ? ticked : null }), [p.months, mode, split, showPct, rooms, ticked]);
  const rows = useMemo<GridRow[]>(() => {
    const keys = columns.map((c) => c.key);
    const scope = (k: string) => scopes.get(k)!;
    const totals = (cells: Readonly<Record<string, number>>): Record<string, number> => Object.fromEntries(keys.map((k) => [k, sumIn(cells, scope(k))]));
    const by = (figure: (m: DeptMonth) => number): Record<string, number> => totals(f.of(figure));
    const cellsOf = (n: DeptNode): Record<string, number> => totals(n.cells ?? {});
    const base = hasSales ? totals(f.sales) : by((m) => m.baseSen ?? 0);
    const nameOf = (key: string) => ticked?.find((u) => u.key === key)?.label ?? key;
    const sub = (colKey: string) => {
      const { months, units } = scope(colKey);
      const whose = units ? units.map(nameOf).join(' + ') : colKey === 'T' ? 'Total' : null;
      return whose ? `${whose} · ${spanText(months)}` : spanText(months);
    };
    const detailIn = (b: PnlBlock): DetailOf => (accounts, title) => (accounts.length === 0 || accounts.some(hasNoLedgerLines) ? undefined : (colKey, close) => (
      <DeptLinesPanel title={title} sub={sub(colKey)} onClose={close}
        ask={{ view: p.dept === 'ga' ? 'ga' : 'dept', basis: p.basis, d: p.dept, block: b, ...datesOf(scope(colKey).months), keys: accounts, showrooms: scope(colKey).units }} />
    ));
    const standInOf = (key: string): string[] | null => (p.releaseEstimate && p.releaseEstimate.code === key ? p.releaseEstimate.standIn : null);
    const estimateOf: EstimateOf = (key) => {
      const partOf = (colKey: string) => monthsIn(f.estimated[key] ?? {}, scope(colKey));
      if (p.boothSetup?.code === key) return boothCells(keys, partOf);
      return p.commissionStandIn?.code === key ? standInCells(keys, partOf) : estimateCells(keys, partOf, standInOf(key));
    };
    const group = (b: PnlBlock, label: string, totalLabel: string, cells: Record<string, number>): GridRow | null => (blockShows(f.tree, b) ? {
      id: b, label, totalLabel, kind: 'block', kids: withPct(nodeRows(b, f.tree[b], cellsOf, detailIn(b), showCodes, estimateOf), base), cells, pct: pctOf(cells, base),
      detail: detailIn(b)(f.tree[b].flatMap(leafKeys), totalLabel),
    } : null);
    const baseCells = f.of((m) => m.baseSen ?? 0);
    const between = by((m) => m.betweenSen);
    const gross = by((m) => m.grossSen);
    const net = by((m) => m.netSen);
    const charges: GridRow | null = f.between.length === 0 ? null : {
      id: 'between', ...CHARGES_WORDS, kind: 'block', cells: between, pct: pctOf(between, base),
      kids: f.between.map((n): GridRow => {
        const cells = cellsOf(n);
        const bp = p.betweenRows.find((x) => x.id === n.id)?.bp ?? null;
        return {
          id: n.id, label: n.label, cells, pct: pctOf(cells, base),
          detail: (colKey, close) => (
            <RatePanel title={n.label} sub={sub(colKey)} bp={bp} months={scope(colKey).months} base={monthsIn(baseCells, scope(colKey))} cells={monthsIn(n.cells ?? {}, scope(colKey))} onClose={close} />
          ),
        };
      }),
    };
    const block = departmentBlockWords(f.name);
    return departmentRows({
      tradingIncome: group('tradingIncome', fromOrders ? 'SALES (SALES ORDERS BY SO DATE)' : block.tradingIncome.label, block.tradingIncome.totalLabel, by((m) => m.salesSen)),
      costOfSales: group('costOfSales', fromOrders ? "COST OF SALES (THE ORDERS' OWN)" : block.costOfSales.label, block.costOfSales.totalLabel, by((m) => m.costOfSalesSen)),
      gross: hasSales || blockShows(f.tree, 'tradingIncome') || blockShows(f.tree, 'costOfSales')
        ? { id: 'gross', label: 'GROSS PROFIT', kind: 'strong', cells: gross, pct: pctOf(gross, base) } : null,
      between: charges,
      otherIncome: group('otherIncome', block.otherIncome.label, block.otherIncome.totalLabel, by((m) => m.otherIncomeSen)),
      expenses: group('expenses', block.expenses.label, block.expenses.totalLabel, by((m) => m.expensesSen)),
      taxation: group('taxation', block.taxation.label, block.taxation.totalLabel, by((m) => m.taxationSen)),
      net: { id: 'net', label: `${f.name.toUpperCase()} PROFIT / (LOSS)`, kind: 'final', cells: net, pct: pctOf(net, base) },
      paidByOthers,
    });
  }, [p, f, ticked, columns, scopes, fromOrders, showCodes, hasSales, paidByOthers]);
  const laid = useMemo(() => {
    if (!drag) return NOT_LAID;
    const placed = new Map(Object.entries(f.tree).flatMap(([b, nodes]) => placesOf(b, nodes)));
    return laidRows(drag.report, gridRows(rows, (id) => placed.get(id) ?? null), drag.moves.layout, drag.chart);
  }, [drag, f, rows]);
  const tot = (figure: (m: DeptMonth) => number) => sumIn(f.of(figure), scopes.get('T')!);
  const counted = f.orders?.counted ?? 0;
  const tiles = departmentTiles({
    name: f.name, hasSales, paidByOthers, baseSub: `${words.sales}, the charges' base`,
    salesSub: fromOrders ? `${counted.toLocaleString('en-US')} order${counted === 1 ? '' : 's'} by SO date` : words.sales,
    salesSen: sumIn(f.sales, scopes.get('T')!), grossSen: tot((m) => m.grossSen), baseSen: tot((m) => m.baseSen ?? 0),
    expensesSen: tot((m) => m.expensesSen), betweenSen: tot((m) => m.betweenSen), netSen: tot((m) => m.netSen),
  });
  const title = `Department P&L · ${withNames(p.label, ticked)} · ${words.name}`;
  const left = rooms && ticked ? othersLeftOut(rooms, ticked) : null;
  const picked = ticked ? `${ticked.map((u) => u.key).join(',')}|${split ? 1 : 0}` : '';
  const sheet = () => {
    const sh = withEstimateMeta(gridSheet({ title, subtitle: `${period} · RM${levelWord(level)}`, period, nameLabel: 'Account', columns, rows, showPct, fold }), f.anyEstimate, p.boothSetup != null);
    return left ? { ...sh, meta: [...sh.meta, { label: 'Not in these figures', value: `Others: ${othersHold(left)}` }] } : sh;
  };
  return (
    <>
      <ReportHeaderActions><ReportExports sheet={sheet} fileBase={`department-pnl-${p.dept}-${p.basis}-${p.from.slice(0, 7)}-${p.to.slice(0, 7)}`} /></ReportHeaderActions>
      <ReportTiles tiles={tiles} label={`${f.name} totals`} />
      {left && <ReportMessage>Others is not ticked: {othersHold(left)} are not in these figures.</ReportMessage>}
      {p.logisticsProblem && (p.dept === 'logistics' || p.dept === 'setupDismantle') && (
        <ReportMessage>The fairs could not be read — {p.logisticsProblem}. The in-house setup and dismantle trips count none.</ReportMessage>
      )}
      <DragRows drag={drag} laid={laid} open={(id, depth) => folderOpen({ id, depth }, level, open)} nameAt={gridNameAt}>
        <FinanceGrid layoutKey={`department-pnl-${rooms ? 'showrooms' : 'dept'}-newest-first|${mode}|${showPct ? 1 : 0}`} nameColumn={{ label: 'Account', width: 380 }} columns={columns} rows={withGrips(rows, laid)} fold={fold} showPct={showPct}
          title={title} subtitle={`${period} · RM${levelWord(level)}`} ariaLabel={`Department P&L, ${p.label}`} drillKey={`${p.dept}|${p.basis}|${p.from}|${p.to}|${mode}|${picked}`}
          foot={<>{drag && <span>{drag.hint}</span>}<span>{footOf(p, { orders: f.orders, hasSales, apart })}{f.anyEstimate ? ` ${ESTIMATE_NOTE}` : ''}</span></>} />
      </DragRows>
      {p.teams && <TeamsList teams={p.teams} />}
    </>
  );
}

const TEAM_COLUMNS: GridColumn[] = [
  { key: 'team', label: 'Team', kind: 'text', width: 170 },
  { key: 'account', label: 'Account', kind: 'text', width: 110 },
  { key: 'line', label: 'Line', kind: 'text', width: 360 },
  { key: 'amount', label: 'Amount', kind: 'money', width: 120 },
];
function TeamsList({ teams }: { teams: GaTeams }) {
  const rows: GridRow[] = teams.flatMap((t) => t.lines.map((l) => ({
    id: l.lineId, label: fmtDateOrDash(l.day),
    cells: {
      team: { node: t.label, text: t.label }, account: { node: l.accountCode, text: l.accountCode },
      line: { node: l.notes ?? '—', text: l.notes ?? '', title: l.notes ?? undefined }, amount: l.amountSen,
    },
  })));
  return (
    <>
      <h3 className={s.listTitle}>HQ payroll lines counted <span className={s.hint}>A salary-journal line counts for the team its words name (FINANCE - SALARY - OCT2026).</span></h3>
      {rows.length === 0 ? <p className={s.hint}>No HQ team&rsquo;s payroll line in these months.</p> : (
        <FinanceGrid fold={null} layoutKey="department-pnl-ga-teams" nameColumn={{ label: 'Date', width: 124 }} columns={TEAM_COLUMNS} rows={rows} title="HQ payroll lines counted" ariaLabel="HQ payroll lines counted" />
      )}
    </>
  );
}

type OpRegionCol = DepartmentsOperation['regions'][number];
type Scope = { months: string[]; regions: OpRegion[] };

function opColumns(regions: readonly OpRegionCol[], months: readonly string[], mode: Mode, split: boolean, width: number): { columns: GridColumn[]; scopes: Map<string, Scope> } {
  const scopes = new Map<string, Scope>();
  const columns: GridColumn[] = [];
  const add = (c: GridColumn, sc: Scope) => { columns.push(c); scopes.set(c.key, sc); };
  const all = [...months];
  const codes = regions.map((r) => r.code);
  const span = spanText(all);
  if (mode === 'single') {
    for (const r of regions) add({ key: r.code, label: r.name, kind: 'money', width }, { months: all, regions: [r.code] });
    add({ key: 'T', label: 'Total', sub: span, kind: 'money', width, total: true }, { months: all, regions: codes });
    return { columns, scopes };
  }
  add({ key: 'T:all', label: 'Total', sub: `${all.length} month${all.length === 1 ? '' : 's'}`, kind: 'money', width, total: true, edge: true }, { months: all, regions: codes });
  for (const m of newestFirst(all)) {
    if (!split) { add({ key: m, label: short(m), kind: 'money', width }, { months: [m], regions: codes }); continue; }
    for (const r of regions) add({ key: `${m}:${r.code}`, label: r.name, group: short(m), kind: 'money', width }, { months: [m], regions: [r.code] });
    add({ key: `${m}:T`, label: 'Total', group: short(m), kind: 'money', width, total: true, edge: true }, { months: [m], regions: codes });
  }
  return { columns, scopes };
}

function OperationView({ p, mode, split, showPct, period }: { p: DepartmentsOperation; mode: Mode; split: boolean; showPct: boolean; period: string }) {
  const { columns, scopes } = useMemo(() => opColumns(p.regions, p.months, mode, split, showPct ? 172 : 120), [p.regions, p.months, mode, split, showPct]);
  const codes = useMemo(() => p.regions.map((r) => r.code), [p.regions]);
  const byMonth = useMemo(() => new Map(p.perMonth.map((m) => [m.month, m] as const)), [p]);
  const linesOf = useMemo(() => {
    const out = new Map<string, OpLine[]>();
    for (const l of p.lines) out.set(l.row, [...(out.get(l.row) ?? []), l]);
    return out;
  }, [p.lines]);
  const rows = useMemo<GridRow[]>(() => {
    const label = (k: string) => p.rows.find((x) => x.key === k)?.label ?? k;
    const detailOf = (rowKeys: readonly string[], title: string): GridRow['detail'] => (colKey, close) => {
      const sc = scopes.get(colKey);
      if (!sc) return null;
      const picked = rowKeys.flatMap((k) => linesOf.get(k) ?? []).filter((l) => sc.months.includes(l.month))
        .map((l) => ({ l, sen: sc.regions.reduce((x, r) => x + l.cells[r], 0) })).filter((x) => x.sen !== 0);
      if (picked.length === 0) return null;
      return (
        <OpLinesPanel p={p} title={title} sub={scopeText(p, sc)} lines={picked} regions={sc.regions} months={sc.months} onClose={close}
          rowOf={(l) => (rowKeys.length > 1 ? label(l.row) : null)} />
      );
    };
    const money = (k: string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const [key, sc] of scopes) {
        let v = 0;
        for (const m of sc.months) { const mm = byMonth.get(m); if (mm) for (const r of sc.regions) v += mm.rows[k]?.[r] ?? 0; }
        out[key] = v;
      }
      return out;
    };
    const doValue = money('do_value');
    const estimateOf = (k: string): GridRow['estimate'] => {
      const est = (linesOf.get(k) ?? []).filter((l) => l.src === 'estimate');
      if (est.length === 0) return undefined;
      const out: Record<string, string> = {};
      for (const [key, sc] of scopes) {
        const text = deptEstimateText(sc.months.map((m) => ({
          ym: m, sen: est.filter((l) => l.month === m).reduce((x, l) => x + sc.regions.reduce((y, r) => y + l.cells[r], 0), 0),
        })));
        if (text) out[key] = text;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    };
    const line = (k: string, kind?: GridRow['kind']): GridRow => {
      const cells = money(k);
      return { id: k, label: label(k), kind, cells, pct: pctOf(cells, doValue), detail: detailOf([k], label(k)), estimate: estimateOf(k) };
    };
    const has = (k: string) => p.perMonth.some((m) => codes.some((r) => (m.rows[k]?.[r] ?? 0) !== 0));
    const shown = p.rows.filter((x) => !x.optional || has(x.key));
    const out: GridRow[] = [];
    const total = p.rows.find((x) => x.group === 'expense_total');
    for (const x of shown) {
      if (x.group === 'expense_total') continue;
      if (x.group === 'expense') {
        if (out.some((r) => r.id === 'warehouse')) continue;
        const cells = money(total?.key ?? 'total_expense');
        const expense = shown.filter((k) => k.group === 'expense');
        out.push({
          id: 'warehouse', label: 'Expense:- Warehouse', totalLabel: total?.label ?? 'Total', kind: 'block',
          kids: expense.map((k) => line(k.key)), cells, pct: pctOf(cells, doValue), detail: detailOf(expense.map((k) => k.key), total?.label ?? 'Total'),
        });
        continue;
      }
      out.push(line(x.key, x.kind === 'line' ? undefined : x.kind));
    }
    return out;
  }, [p, scopes, byMonth, codes, linesOf]);
  const total = (k: string) => p.perMonth.reduce((x, m) => x + codes.reduce((y, r) => y + (m.rows[k]?.[r] ?? 0), 0), 0);
  const doValue = total('do_value');
  const tiles: ReportTile[] = [
    { key: 'do', label: 'Delivery Order', value: whole(doValue), sub: `${p.perMonth.reduce((x, m) => x + codes.reduce((y, r) => y + m.dos[r], 0), 0).toLocaleString('en-US')} DOs` },
    { key: 'gross', label: 'Gross profit', value: whole(total('gross')), sub: `${pctText(total('gross'), doValue)} of DO value` },
    { key: 'exp', label: 'Warehouse expenses', value: whole(total('total_expense')), sub: `${pctText(total('total_expense'), doValue)} of DO value` },
    { key: 'net', label: 'Net after logistics & setup/dismantle', value: whole(total('net_after')), tone: total('net_after') < 0 ? 'late' : 'good', sub: `${pctText(total('net_after'), doValue)} of DO value` },
  ];
  const anyEstimate = p.lines.some((l) => l.src === 'estimate');
  const sheet = () => withEstimateMeta(gridSheet({ fold: null, title: 'Operation sheet · by DO and region', subtitle: `${period} · RM`, period, nameLabel: 'Category', columns, rows, showPct }), anyEstimate, false);
  return (
    <>
      <ReportHeaderActions><ReportExports sheet={sheet} fileBase={`department-pnl-operation-${p.from.slice(0, 7)}-${p.to.slice(0, 7)}`} /></ReportHeaderActions>
      <ReportTiles tiles={tiles} label="Operation totals" />
      <div className={s.rates}>
        <RateBox dept="operation" bp={p.incomeBp} what="Operation income = DO value ×" />
        <span className={s.rate}>(-) Logistic Expense = the Logistics cost report&rsquo;s Transport Income ({rateText(p.logisticsIncomeBp)}% of DO), set under Logistics.</span>
      </div>
      {p.logisticsProblem && <ReportMessage>The fairs could not be read — {p.logisticsProblem}. Profit / (Loss) From Setup/Dismantle counts no fair.</ReportMessage>}
      <FinanceGrid fold={null} layoutKey={`department-pnl-operation-newest-first|${mode}|${split ? 1 : 0}|${showPct ? 1 : 0}`} nameColumn={{ label: 'Category', width: 400 }} columns={columns} rows={rows} showPct={showPct}
        title="Operation sheet · by DO and region" subtitle={`${period} · RM`} ariaLabel="Operation sheet, by DO and region" drillKey={`${p.from}|${p.to}|${mode}|${split}`}
        foot={<span>
          Every % is of the Delivery Order value in its column; KL carries Singapore. Warehouse rows: the Chart of Accounts&rsquo; Department column (each
          account&rsquo;s row and region). Manpower: the salary journal&rsquo;s LOGISTIC (ADMIN), WAREHOUSE OPERATIONS, PROCUREMENT and OPERATION
          STOREKEEPER lines — a line naming its region (PG / KL / SBH) is that region&rsquo;s, else shared by the month&rsquo;s DO value. Income: the
          WAREHOUSE CHARGES and OPERATION CHARGES lines on Other Debtor bills, in the month they name. From Logistics = the Logistics cost
          report&rsquo;s net less its fair income; From Setup/Dismantle = each fair&rsquo;s transport income less its setup and dismantle transport.
          Click a figure for the lines behind it; Gross Profit and the Net rows add up the rows above.{anyEstimate ? ` ${ESTIMATE_NOTE}` : ''}
        </span>} />
      <ManpowerList p={p} />
      <OpIncomeList p={p} />
    </>
  );
}

const scopeText = (p: DepartmentsOperation, sc: Scope): string =>
  `${spanText(sc.months)}${sc.regions.length < p.regions.length ? ` · ${sc.regions.map((r) => regionNameOf(p, r)).join(', ')}` : ''}`;

const text = (x: string | null | undefined) => ({ node: x ?? '—', text: x ?? '', title: x ?? undefined });

const MANPOWER_COLUMNS: GridColumn[] = [
  { key: 'row', label: 'Row', kind: 'text', width: 250 },
  { key: 'line', label: 'Line', kind: 'text', width: 330 },
  { key: 'region', label: 'Region', kind: 'text', width: 340 },
  { key: 'amount', label: 'Amount', kind: 'money', width: 120 },
];
function ManpowerList({ p }: { p: DepartmentsOperation }) {
  const label = (k: string) => p.rows.find((x) => x.key === k)?.label ?? k;
  const rows: GridRow[] = p.manpower.map((l) => ({
    id: l.lineId, label: fmtDateOrDash(l.day),
    cells: {
      row: text(label(l.row)), line: text(l.notes),
      region: text(l.region ? regionNameOf(p, l.region) : `by DO value · ${p.regions.filter((r) => l.cells[r.code] !== 0).map((r) => `${r.name} ${fmtMoney(l.cells[r.code])}`).join(' · ')}`),
      amount: l.amountSen,
    },
  }));
  return (
    <>
      <h3 className={s.listTitle}>Warehouse manpower · the salary journal&rsquo;s lines <span className={s.hint}>Write the region in the line (OPERATION STOREKEEPER PG SALARY) to put it in that region.</span></h3>
      {rows.length === 0 ? <p className={s.hint}>No warehouse team&rsquo;s payroll line in these months.</p> : (
        <FinanceGrid fold={null} layoutKey="department-pnl-op-manpower" nameColumn={{ label: 'Date', width: 124 }} columns={MANPOWER_COLUMNS} rows={rows} title="Warehouse manpower" ariaLabel="Warehouse manpower lines" />
      )}
    </>
  );
}

const OP_INCOME_COLUMNS: GridColumn[] = [
  { key: 'date', label: 'Bill date', kind: 'text', width: 100 },
  { key: 'for', label: 'For', kind: 'text', width: 80 },
  { key: 'to', label: 'Billed to', kind: 'text', width: 200 },
  { key: 'row', label: 'Row', kind: 'text', width: 200 },
  { key: 'region', label: 'Region', kind: 'text', width: 110 },
  { key: 'line', label: 'Line', kind: 'text', width: 260 },
  { key: 'amount', label: 'Amount', kind: 'money', width: 110 },
];
function OpIncomeList({ p }: { p: DepartmentsOperation }) {
  const label = (k: string) => p.rows.find((x) => x.key === k)?.label ?? k;
  const rows: GridRow[] = p.income.map((l) => ({
    id: l.lineId, label: l.billNo,
    cells: {
      date: text(fmtDateOrDash(l.billDate)), for: text(l.month), to: text(l.debtorName), row: text(label(l.key)),
      region: text(regionNameOf(p, l.region)), line: text(l.description), amount: l.amountSen,
    },
  }));
  return (
    <>
      <h3 className={s.listTitle}>Operation income billed · Other Debtor bills <span className={s.hint}>Bill WAREHOUSE CHARGES - NOV&rsquo;26 or OPERATION CHARGES - NOV&rsquo;26; the month is the one the line names.</span></h3>
      {rows.length === 0 ? <p className={s.hint}>No WAREHOUSE or OPERATION CHARGES line on an Other Debtor bill for these months.</p> : (
        <FinanceGrid fold={null} layoutKey="department-pnl-op-income" nameColumn={{ label: 'Bill', width: 150 }} columns={OP_INCOME_COLUMNS} rows={rows} title="Operation income billed" ariaLabel="Operation income billed" />
      )}
    </>
  );
}

function RateBox({ dept, bp, what }: { dept: RateKey; bp: number; what: ReactNode }) {
  const save = useSaveDepartmentRate();
  const [value, setValue] = useState(String(bp / 100));
  useEffect(() => { setValue(String(bp / 100)); }, [bp]);
  const n = Number(value);
  const dirty = value.trim() !== '' && Number.isFinite(n) && Math.round(n * 100) !== bp;
  const ok = Number.isFinite(n) && n >= 0 && n <= 100 && Math.round(n * 100) === n * 100;
  return (
    <span className={s.rate}>
      {what}
      <input type="number" min={0} max={100} step={0.01} value={value} onChange={(e) => setValue(e.target.value)} aria-label={RATE_LABEL[dept]} className={s.input} style={{ width: 64 }} />
      %
      {dirty && <button type="button" className={`${s.btn} ${s.btnSolid}`} disabled={!ok || save.isPending} onClick={() => save.mutate({ dept, pct: n })}>{save.isPending ? 'Saving…' : 'Save'}</button>}
    </span>
  );
}
