// ----------------------------------------------------------------------------
// ForecastPnl — /scm/forecast (owner 2026-09-21: 照 P&L 现在那棵树一行一个户口填
// … 按采购户口填 % … 我可以填 percentage 反推 amount, 也可以填 amount 反推
// percentage 是吗 — 两个都可以，做). A planning grid: months across, the P&L's
// own accounts down, laid on the P&L's layout tree the way the statement
// prints. A sales line takes an amount (the month's forecast sales are their
// sum); every other line a % OR an amount — key one and the other box shows
// what it implies, in grey. A % is of the month's sales, except on a purchase
// line, whose % is of its OWN group's sales (owner 2026-09-29: purchase of
// bedding 应该是根据回他的 sales 的 amount 算，而不是 total sales — the item-group
// bindings say which; the box's tooltip names them). Category subtotals, block
// totals, gross profit, profit before tax and net profit follow the
// statement's own arithmetic (vendor/shared/forecast-pnl.ts — the server's
// copy byte for byte, so the Dashboard reads what this page shows). A new
// month inherits the previous month's percentages and starts its amounts
// blank. Save is the whole grid in ONE PUT: a refused save names the cell
// and scrolls to it, and nothing is kept. Nothing here touches the books.
//
// A purchase line splits by supplier (2026-11-24, step 1 of the Hookka
// forecast port): its ▸ opens the company's suppliers that billed that line
// lately, any supplier keyed under it, an Add supplier picker and Other; each
// takes RM or % like the line itself. A line with any supplier figure that
// month IS their sum — its own boxes show the sum, greyed, and its own figure
// stays saved for when the suppliers are cleared. Closed (the default), a
// line still shows the suppliers that carry a figure.
//
// Two views (owner 2026-12-03: 我的 forecast P&L 也可能需要分 actual 和
// performance， performance 就是根据 project 的), for a company that sells at
// fairs: Actual, this grid, and Performance (ForecastPerformance.tsx), the
// fairs' own forecasts with Finance's other lines, else their 3-month average,
// by department, typed over on its own. `fbasis` in the address names the view,
// as `dbasis` does on the Department P&L; `fdept` the department of either.
//
// By department (owner 2026-12-21: 然后actual P&L 也要有department P&L，总之
// forecast performance P&L有的actual这里也要有哦), for both companies: All
// departments, the departments added up, or one department's part of every line
// with the charges between departments, split as the Department P&L's Actual
// split the last 3 finished months (forecastActualView.ts). A figure typed on a
// department is that department's and counts in the company's, so in every report
// that reads the forecast; typed on All departments it is the company's, in
// place of theirs on that line. The suppliers, Auto and how the sales are worked
// out are the whole company's: shown on a department, changed on All
// departments. Someone who may not write sees the figures and no box.
//
// Worked out by itself (owner 2026-12-18: 我希望他是自动算的, every rule
// confirmed, then 做): from this month on, a month the server works out shows
// its figures under what is typed (vendor/shared/forecast-auto.ts,
// the server's copy byte for byte): the sales from the orders, part by part in
// "How sales are worked out" above the grid, every other line from the last 3
// finished months. New orders, the deposit % and the no-delivery-date % are
// typed over there like any line; Auto on a month's head switches it off (a
// month typed by hand before this reads off).
//
// In the owner's Claude Design (batch 6 §5.10, step 15), inside the report
// shell: the months it covers as the grey line; the bar — Add month (the six
// after the last, or Other…), "A new month inherits the % of the month
// before.", Show / Hide empty lines, Unsaved changes, Save; the grid in the
// Finance dress with each month's RM and % sales; toasts for an added month
// and a save; Excel / PDF / Print of the grid as shown.
// ----------------------------------------------------------------------------
import { Fragment, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { ReportShell } from './reports/ReportShell';
import { getActiveCompanyId } from '../../lib/activeCompany';
import { fmtMoneyAtRest } from '../../vendor/scm/components/MoneyInput';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import {
  OTHER_SUPPLIER, isAmountCell, isPurchaseAccount, isSalesAccount, nextMonth, ownOf,
  type ForecastAccount, type ForecastBlockKey, type ForecastCell,
} from '../../vendor/shared/forecast-pnl';
import { NO_DRIVERS, effectiveForecast, type AutoRevenueMonth, type ForecastDrivers } from '../../vendor/shared/forecast-auto';
import { forecastBlocks, type ForecastBlock as Block, type ForecastRow as Row } from './forecastRows';
import { AMOUNT_COLUMN, type ReportSheet, type SheetRow } from '../../vendor/scm/lib/report-sheet';
import { useForecast, useForecastActualDepartments, useSaveForecast, type ForecastSupplier } from '../../vendor/scm/lib/forecast-queries';
import { useBooksToast } from './books/BooksToast';
import { ReportExports, ReportHeaderActions, ReportMessage, Segmented, useReportSubtitle } from './reports/reportParts';
import { ForecastPerformance } from './ForecastPerformance';
import { ForecastBetween, ForecastDepartmentBar, ForecastFigures, useForecastDepartment } from './ForecastDepartmentParts';
import { ForecastGridBox } from './ForecastGridBox';
import { actualByDepartment, companyAlone, fmtBp, lineBoxes, lineTitle, windowName, workedOut, type ActualLine, type ActualMonth } from './forecastActualView';
import {
  draftOf, draftToSave, hasFigures, onGrid, sameDraft, typedIn, withAuto, withCellUnder, withDriver, withLineTyped, withMonthAdded, withoutMonth, type ForecastDraft,
} from './forecastDraft';
import { ALL_DEPARTMENTS, ASK_A_NUMBER, betweenSheet, departmentChoices, departmentHint, pctOfSales, viewOf, type BoxKind } from './forecastPerformanceView';
import { monthName } from './reports/statementColumns';
import { useForecastColumns } from './forecastColumns';
import f from './reports/Forecast.module.css';

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'That was not accepted.');

const monthLabel = (m: string): string => monthName(m);
const monthFull = (m: string): string =>
  new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const basisTitle = (a: ForecastAccount): string =>
  (a.basis && a.basis.length > 0 ? `% of this line's own sales: ${a.basis.join(' + ')}` : "% of the month's sales");
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const mytMonth = (): string => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);
/** The six months a new one is picked from: those after the last on the grid (or from this month). */
export const monthsToAdd = (last: string | undefined, today: string): string[] => {
  const out: string[] = [];
  let m = last ? nextMonth(last) : today;
  for (let i = 0; i < 6; i += 1) { out.push(m); m = nextMonth(m); }
  return out;
};
const OTHER = 'other';

const CELL_RE = /^(\d{4}-\d{2}(?: [^\s:]+){0,2}?(?: amount| percent)?)(?=:|$)/;
/** The server names the cell ("2026-10 900-T003 amount") and says why; the
    page shows the sentence and scrolls to the cell it names. */
export function refusalOf(e: unknown): { cell: string | null; message: string } {
  const o = (e ?? {}) as { cell?: unknown; body?: unknown };
  let message = errText(e);
  let named: string | null = typeof o.cell === 'string' ? o.cell : null;
  if (typeof o.body === 'string') {
    try {
      const b = JSON.parse(o.body) as { cell?: unknown; message?: unknown };
      if (typeof b.cell === 'string') named = b.cell;
      if (typeof b.message === 'string' && b.message) message = b.message;
    } catch { }
  }
  if (named) return { cell: named, message };
  const m = CELL_RE.exec(message);
  return { cell: m ? m[1]! : null, message };
}

const NOTHING_TYPED: ForecastDraft = { grid: {}, sup: {}, departments: {}, drivers: {}, autoFill: {} };
type SupplierRow = { id: string; name: string };
const OTHER_ROW: SupplierRow = { id: OTHER_SUPPLIER, name: 'Other (new suppliers)' };
const byName = (a: SupplierRow, b: SupplierRow): number => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** The supplier rows under a purchase line. Open: the active suppliers that
    billed the line lately, any supplier keyed under it in some month (kept
    whatever its status; one the list no longer knows is named as such), the
    ones added here, by name, then Other. Closed: the keyed ones alone. */
export function supplierRowsFor(code: string, open: boolean, list: ForecastSupplier[], keyedIds: ReadonlySet<string>, addedIds: readonly string[]): SupplierRow[] {
  const byId = new Map(list.map((s) => [s.id, s]));
  const ids = new Set([...keyedIds].filter((id) => id !== OTHER_SUPPLIER));
  if (open) {
    for (const s of list) if (s.active && s.recent.includes(code)) ids.add(s.id);
    for (const id of addedIds) ids.add(id);
  }
  const rows = [...ids].map((id) => ({ id, name: byId.get(id)?.name ?? `Unknown supplier (${id})` })).sort(byName);
  return open || keyedIds.has(OTHER_SUPPLIER) ? [...rows, OTHER_ROW] : rows;
}

/** In the Finance report shell (batch 6 §4.3), under Reports › Plan. */
export const ForecastPnl = () => (
  <ReportShell report="forecast">
    <ForecastGridPage />
  </ReportShell>
);

const noteOf = (window: readonly string[]): string => 'From this month on, every month is worked out by itself: its sales from the orders (How sales are worked out, above), '
  + 'the cost of goods, commission and merchandise at their share of the sales over the last 3 finished months, every other line at its 3-month average. '
  + 'Whatever is typed wins, a line or a driver; untick Auto on a month to keep it to what is typed. '
  + 'Sales lines take an amount; every other line takes a % of that month’s sales — a purchase line, of its own group’s sales — or an amount. '
  + 'Type in either box: the one you typed is kept and the other shows what it implies, in grey. '
  + 'A purchase line can be split by supplier (the arrow in front of it): each supplier takes RM or % like the line, and while any supplier has a figure that month the line is their sum. '
  + `By department: every line is split as the Department P&L’s Actual split it over ${windowName(window)}, and the departments charge each other at its rates. `
  + 'A figure typed on a department is that department’s and counts in the company’s; typed on All departments it is shared out, in place of what single departments have typed on the line. '
  + 'Subtotals, gross profit, profit before tax and net profit follow the P&L’s layout. '
  + 'Nothing here posts to the books.';
const SUM_TITLE = 'The sum of its suppliers this month. Clear the suppliers to type the line itself.';
const SUM_PART_TITLE = 'Its part of the suppliers’ sum this month. The suppliers are typed on All departments.';
const COMPANY_HINT = 'Months, suppliers and how the sales are worked out are the whole company’s: change them on All departments.';
const NEW_ORDERS_TITLE = {
  performance: "The month's new orders: the Performance view's sales (the fairs' forecasts, or what is typed there). Type to replace.",
  average: "The month's new orders: the average of the last 3 finished months' orders. Type to replace.",
} as const;
const TYPED_SALES_TITLE = 'The sales typed on the lines below stand for this month.';
const AUTO_TITLE = 'Worked out by itself under what is typed. Untick to keep the month to what is typed.';

export type ForecastBasis = 'actual' | 'performance';
/** The address names the view: `fbasis=performance`, else Actual. Performance only for a company that sells at fairs. */
export const forecastBasisOf = (params: URLSearchParams, sellsAtFairs: boolean): ForecastBasis =>
  (sellsAtFairs && params.get('fbasis') === 'performance' ? 'performance' : 'actual');
const BASIS_OPTIONS: ReadonlyArray<{ value: ForecastBasis; label: string }> = [
  { value: 'actual', label: 'Actual' },
  { value: 'performance', label: 'Performance' },
];
const BASIS_HINT: Record<ForecastBasis, string> = {
  actual: 'Worked out from the orders and the last 3 months; a figure Finance types wins. By department.',
  performance: "The fairs' forecasts, with Finance's other lines, else their 3-month average. By department.",
};

type LinesAt = ReadonlyMap<string, ReadonlyMap<string, ActualLine>>;
const linesOf = (months: readonly string[], lines: (m: string) => readonly ActualLine[]): LinesAt =>
  new Map(months.map((m) => [m, new Map(lines(m).map((l) => [l.code, l]))]));
const goTo = (el: HTMLInputElement | null) => {
  if (typeof el?.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
  el?.focus();
};

function ForecastGridPage() {
  const q = useForecast(true);
  const save = useSaveForecast();
  const toast = useBooksToast();
  const companyId = getActiveCompanyId();
  const canType = useAuth().can('scm.payment_voucher.write');
  const [draft, setDraft] = useState<ForecastDraft | null>(null);
  const [saved, setSaved] = useState<ForecastDraft | null>(null);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [openLines, setOpenLines] = useState<Record<string, boolean>>({});
  const [added, setAdded] = useState<Record<string, string[]>>({});
  const [pick, setPick] = useState('');
  const [otherMonth, setOtherMonth] = useState('');
  const [refusal, setRefusal] = useState<{ cell: string | null; message: string } | null>(null);
  const [params, setParams] = useSearchParams();
  const [performanceSubtitle, setPerformanceSubtitle] = useState<string | null>(null);
  const sellsAtFairs = q.data?.sellsAtFairs === true;
  const basis = forecastBasisOf(params, sellsAtFairs);
  const cols = useForecastColumns(basis === 'performance' ? 'forecast:performance' : 'forecast:actual');
  const sq = useForecastActualDepartments(basis === 'actual' && (q.data !== undefined || params.get('fbasis') !== 'performance'));
  const setBasis = (b: ForecastBasis) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (b === 'performance') next.set('fbasis', 'performance'); else next.delete('fbasis');
    return next;
  }, { replace: true });

  const dirty = useMemo(() => draft !== null && saved !== null && !sameDraft(draft, saved), [draft, saved]);
  useEffect(() => {
    if (!q.data || dirty) return;
    const next = draftOf(q.data);
    setDraft(next);
    setSaved(next);
    setHideEmpty(hasFigures(next) || q.data.auto?.ok === true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the server's grid is adopted only when nothing typed stands in the way; `dirty` is the guard, not a trigger
  }, [q.data]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const typed = draft ?? NOTHING_TYPED;
  const accounts = useMemo(() => q.data?.accounts ?? [], [q.data]);
  const inputs = q.data?.auto?.ok === true ? q.data.auto.inputs : null;
  const horizon = useMemo(() => new Set(inputs?.horizon ?? []), [inputs]);
  const base = useMemo(() => effectiveForecast(typed.grid, typed.autoFill, typed.drivers, inputs, accounts), [typed, inputs, accounts]);
  const blocks = useMemo<Block[]>(() => forecastBlocks(accounts, q.data?.layout.blocks ?? {}, companyId), [accounts, q.data, companyId]);
  const months = useMemo(() => [...new Set([typed.grid, typed.sup, typed.departments].flatMap((g) => Object.keys(g)).concat([...horizon]))].sort(), [typed, horizon]);

  const shares = sq.data?.departments ?? null;
  const split = useMemo(() => (shares ? actualByDepartment(months, base, typed, inputs, accounts, shares) : null), [months, base, typed, inputs, accounts, shares]);
  const choices = useMemo(() => departmentChoices(Object.values(split?.months ?? {})), [split]);
  const { dept, label: deptLabel, asked: deptAsked, choose: setDept } = useForecastDepartment(choices);
  const all = dept === ALL_DEPARTMENTS;
  const editable = canType && all;
  const waiting = !shares && (deptAsked || Object.keys(typed.departments).length > 0);
  const views = useMemo<Record<string, ActualMonth | undefined>>(
    () => Object.fromEntries(months.map((m) => [m, split ? viewOf(split.months[m], dept) : companyAlone(m, base, typed, accounts)])),
    [months, split, dept, base, typed, accounts],
  );
  const linesAt = useMemo(() => linesOf(months, (m) => views[m]?.lines ?? []), [months, views]);
  const companyAt = useMemo(() => (split ? linesOf(months, (m) => split.months[m].total.lines) : linesAt), [months, split, linesAt]);
  const autoMonths = useMemo(() => new Map(base.autoMonths.flatMap((m) => base.revenue?.months.filter((r) => r.month === m).map((r) => [m, r] as const) ?? [])), [base]);
  const timedSales = split?.timedSales ?? base.timedSales;
  const workedAt = useMemo(
    () => new Map(inputs ? [...autoMonths].map(([m, r]) => [m, workedOut(r.revenueSen, views[m]?.salesSen ?? 0, inputs.profile, inputs.window, accounts)] as const) : []),
    [inputs, autoMonths, views, accounts],
  );

  const firstMonth = months.at(0);
  const lastMonth = months.at(-1);
  const monthChoices = monthsToAdd(lastMonth, mytMonth());
  const picked = pick && (pick === OTHER || monthChoices.includes(pick)) ? pick : (monthChoices[0] ?? '');
  const addTarget = picked === OTHER ? otherMonth : picked;
  const lineOf = (m: string, code: string): ActualLine | undefined => linesAt.get(m)?.get(code);
  const salesOf = (m: string): number => views[m]?.salesSen ?? 0;
  const amountOf = (m: string, codes: readonly string[]): number => codes.reduce((s, c) => s + (lineOf(m, c)?.amountSen ?? 0), 0);
  const suppliersOf = (code: string): Set<string> => new Set(months.flatMap((m) => lineOf(m, code)?.bySupplier.map((s) => s.supplierId) ?? []));
  const hasLine = (code: string): boolean => months.some((m) => lineOf(m, code) !== undefined);
  const supplierList = useMemo(() => q.data?.supplierList ?? [], [q.data]);

  const covered = firstMonth && lastMonth ? `${monthLabel(firstMonth)} – ${monthLabel(lastMonth)}` : null;
  useReportSubtitle(basis === 'performance' ? performanceSubtitle : covered
    ? `${covered} · ${months.length} ${months.length === 1 ? 'month' : 'months'} · targets per account on the P&L’s layout${deptLabel ? ` · ${deptLabel}` : ''}`
    : 'No month yet');

  const change = (to: (d: ForecastDraft) => ForecastDraft) => setDraft((d) => d && to(d));
  const onBad = () => toast.say(ASK_A_NUMBER);
  const add = () => {
    const m = addTarget.trim();
    if (!MONTH_RE.test(m)) return;
    if (onGrid(typed, m)) { setRefusal({ cell: null, message: `${monthFull(m)} is already on the grid.` }); return; }
    const before = months.filter((x) => x < m).at(-1) ?? lastMonth;
    change((d) => withMonthAdded(d, m, before));
    setRefusal(null);
    setPick('');
    toast.say(`${monthFull(m)} added · type its sales; every other line kept its %`);
  };
  const addSupplier = (code: string, id: string) => {
    if (!id) return;
    setAdded((a) => ({ ...a, [code]: [...(ownOf(a, code) ?? []).filter((x) => x !== id), id] }));
    setOpenLines((o) => ({ ...o, [code]: true }));
  };
  const doSave = () => {
    const unread = document.querySelector<HTMLInputElement>('table input[aria-invalid="true"]');
    if (unread) { onBad(); goTo(unread); return; }
    if (!draft || !dirty) { toast.say('Nothing to save'); return; }
    setRefusal(null);
    const body = draftToSave(draft);
    save.mutate(body, {
      onSuccess: () => {
        const n = Object.keys(body.months).length;
        setSaved(draft);
        toast.say(`Forecast saved · ${n} ${n === 1 ? 'month' : 'months'}`);
      },
      onError: (e) => {
        const r = refusalOf(e);
        setRefusal(r);
        if (r.cell) goTo(document.querySelector<HTMLInputElement>(`[data-cell="${r.cell}"]`));
      },
    });
  };

  const visibleRows = (block: Block): Row[] => {
    const out: Row[] = [];
    let closedAt: number | null = null;
    for (const r of block.rows) {
      if (closedAt != null && r.depth > closedAt) continue;
      closedAt = null;
      if (r.kind === 'account') {
        if (hideEmpty && !hasLine(r.account.code)) continue;
        out.push(r);
      } else {
        if (hideEmpty && !r.codes.some(hasLine)) continue;
        out.push(r);
        if (closed[r.id]) closedAt = r.depth;
      }
    }
    return out;
  };
  const blockTotal = (key: ForecastBlockKey, m: string): number => {
    const t = views[m]?.totals;
    if (!t) return 0;
    switch (key) {
      case 'tradingIncome': return t.tradingIncomeSen;
      case 'costOfSales': return t.costOfSalesSen;
      case 'otherIncome': return t.otherIncomeSen;
      case 'expenses': return t.expensesSen;
      default: return t.taxationSen;
    }
  };
  const afterOf = (key: ForecastBlockKey): { id: string; label: string; sen: (m: string) => number } | null => {
    if (key === 'costOfSales') return { id: 'gross-profit', label: 'GROSS PROFIT', sen: (m) => views[m]?.totals.grossProfitSen ?? 0 };
    if (key === 'expenses') return { id: 'profit-before-tax', label: 'PROFIT BEFORE TAX', sen: (m) => views[m]?.totals.profitBeforeTaxSen ?? 0 };
    if (key === 'taxation') return { id: 'net-profit', label: 'NET PROFIT', sen: (m) => views[m]?.totals.netProfitSen ?? 0 };
    return null;
  };
  const salesTitle = all ? 'How sales are worked out' : 'How sales are worked out (whole company)';
  const note = noteOf(shares?.months ?? inputs?.window ?? []);

  const sheet = (): ReportSheet | null => {
    if (!covered || waiting) return null;
    const rows: SheetRow[] = [];
    if (inputs) {
      const at = (part: (r: AutoRevenueMonth) => number): number[] => months.map((m) => { const r = autoMonths.get(m); return r ? part(r) : 0; });
      rows.push({ kind: 'block', depth: 0, label: salesTitle, cells: [] });
      rows.push({ kind: 'row', depth: 1, label: 'New orders', cells: at((r) => r.newOrdersSen) });
      rows.push({ kind: 'row', depth: 1, label: 'Deposits', cells: at((r) => r.depositSen) });
      rows.push({ kind: 'row', depth: 1, label: 'Booked this month so far', cells: at((r) => r.bookedSen) });
      rows.push({ kind: 'row', depth: 1, label: 'Orders due this month', cells: at((r) => r.datedSen) });
      rows.push({ kind: 'row', depth: 1, label: 'No delivery date', cells: at((r) => r.undatedSen) });
      rows.push({ kind: 'row', depth: 1, label: "New orders' balances", cells: at((r) => r.newOrdersBalanceSen) });
      rows.push({ kind: 'total', depth: 0, label: 'SALES WORKED OUT', cells: at((r) => r.revenueSen) });
    }
    for (const b of blocks) {
      rows.push({ kind: 'block', depth: 0, label: b.title, cells: [] });
      for (const r of visibleRows(b)) {
        if (r.kind === 'category') {
          rows.push({ kind: 'category', depth: r.depth, label: r.label, cells: months.map((m) => amountOf(m, r.codes)) });
          continue;
        }
        const code = r.account.code;
        rows.push({ kind: 'row', depth: r.depth, label: `${code} · ${r.account.name}`, cells: months.map((m) => lineOf(m, code)?.amountSen ?? 0) });
        if (!isPurchaseAccount(r.account)) continue;
        for (const s of supplierRowsFor(code, false, supplierList, suppliersOf(code), [])) {
          rows.push({ kind: 'row', depth: r.depth + 1, label: s.name, cells: months.map((m) => lineOf(m, code)?.bySupplier.find((x) => x.supplierId === s.id)?.amountSen ?? 0) });
        }
      }
      rows.push({ kind: 'total', depth: 0, label: `TOTAL ${b.title.toUpperCase()}`, cells: months.map((m) => blockTotal(b.key, m)) });
      if (b.key === 'expenses') rows.push(...betweenSheet(months.map((m) => views[m])));
      const after = afterOf(b.key);
      if (after) rows.push({ kind: 'net', depth: 0, label: after.label, cells: months.map(after.sen) });
    }
    return {
      title: deptLabel ? `Forecast P&L · ${deptLabel}` : 'Forecast P&L',
      subtitle: `${covered} · targets per account on the P&L’s layout`,
      meta: [
        { label: 'Period', value: covered }, { label: 'Rows', value: 'Targets per account · amounts' },
        ...(sellsAtFairs ? [{ label: 'View', value: 'Actual' }] : []), { label: 'Department', value: deptLabel ?? 'All departments' },
      ],
      tables: [{ columns: months.map((m) => AMOUNT_COLUMN(monthLabel(m))), rows }],
      notes: [note],
    };
  };

  if (q.isError) return <ReportMessage tone="error">{errText(q.error)}</ReportMessage>;
  if (!draft || !q.data) return <ReportMessage>Loading…</ReportMessage>;

  const colSpan = 1 + months.length * 2;
  const figures = (sen: (m: string) => number, strong: boolean): ReactElement => <ForecastFigures months={months} sen={sen} salesOf={salesOf} strong={strong} averaged={null} />;
  const pair = (m: string, amount: ReactNode, percent: ReactNode, look: { amount?: string; percent?: string; amountTitle?: string; percentTitle?: string } = {}): ReactElement => (
    <Fragment key={m}>
      <td className={`${f.cell} ${look.amount ?? ''}`} data-month={monthLabel(m)} title={look.amountTitle}>{amount}</td>
      <td className={`${f.pctCell} ${look.percent ?? ''}`} data-month={monthLabel(m)} title={look.percentTitle}>{percent}</td>
    </Fragment>
  );
  const sumBoxes = (m: string, code: string, line: ActualLine, title: string): ReactElement => {
    const box = (kind: BoxKind, value: string) => (
      <input type="text" readOnly tabIndex={-1} className={`${f.box} ${kind === 'percent' ? f.pctBox : ''} ${f.sumBox}`} value={value} title={title}
        aria-label={`${m} ${code} ${kind}`} data-cell={`${m} ${code} ${kind}`} />
    );
    return pair(m, box('amount', fmtMoneyAtRest(line.amountSen)), box('percent', line.bp === null ? '' : fmtBp(line.bp)));
  };

  const accountRow = (r: Extract<Row, { kind: 'account' }>): ReactElement => {
    const a = r.account;
    const purchase = editable && isPurchaseAccount(a);
    const open = openLines[a.code] === true;
    const cellsOf = (m: string): ReactElement => {
      const line = lineOf(m, a.code);
      const bySupplier = line?.keyed === 'suppliers';
      const sumTitle = all ? SUM_TITLE : SUM_PART_TITLE;
      if (bySupplier && canType) return sumBoxes(m, a.code, line, sumTitle);
      const cell = all ? ownOf(ownOf(typed.grid, m), a.code) ?? null : null;
      const x = lineBoxes(line, bySupplier ? null : cell);
      const says = bySupplier ? sumTitle : lineTitle({
        line, account: a, dept, cell, cells: ownOf(ownOf(typed.departments, m), a.code) ?? {}, companySen: companyAt.get(m)?.get(a.code)?.systemSen ?? 0,
        worked: workedAt.get(m)?.(a) ?? null, shares, canType,
      });
      const income = isSalesAccount(a);
      const salesShare = <span className={x.typed ? undefined : f.avgCell}>{line ? pctOfSales(line.amountSen, salesOf(m)) : ''}</span>;
      const pctTitle = income ? undefined : [basisTitle(a), says].filter(Boolean).join('. ');
      if (!canType) {
        return pair(m, line ? fmtSenPlain(line.amountSen) : '', income ? salesShare : line && line.bp !== null ? `${fmtBp(line.bp)}%` : '',
          { amount: x.typed ? f.typedCell : '', amountTitle: says ?? undefined, percentTitle: pctTitle });
      }
      const box = (kind: BoxKind) => (
        <ForecastGridBox kind={kind} typed={kind === 'amount' ? x.amountSen : x.bp} shows={kind === 'amount' ? x.shownSen : x.shownBp} counts={x.typed === null} amountOnly={income}
          label={`${m} ${a.code} ${kind}`} cellKey={all ? `${m} ${a.code} ${kind}` : `${m} ${a.code} ${dept} ${kind}`} title={kind === 'amount' ? says : pctTitle ?? null}
          onType={(c) => change((d) => withLineTyped(d, m, a.code, dept, c))} onBad={onBad} />
      );
      return pair(m, box('amount'), income ? salesShare : box('percent'), { amount: f.typeCell, percent: income ? '' : f.typeCell });
    };
    return (
      <tr key={r.id} data-row={r.id} className={f.row}>
        {/* One line, `code · name`, the report trees' own label (owner 2026-09-22:
            the two-line shape belongs to the journal and GL line tables). */}
        <td className={f.name} style={{ paddingLeft: 12 + (r.depth - 1) * 18 + (purchase ? 0 : 18) }}>
          {purchase && (
            <button type="button" className={f.chevron} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the suppliers of ${a.code}`}
              title={open ? 'Hide the suppliers' : 'Split by supplier'} onClick={() => setOpenLines((o) => ({ ...o, [a.code]: !open }))}>{open ? '▾' : '▸'}</button>
          )}
          {a.code} · {a.name}
        </td>
        {months.map(cellsOf)}
      </tr>
    );
  };

  const supplierRows = (r: Extract<Row, { kind: 'account' }>): ReactElement[] => {
    const a = r.account;
    if (!isPurchaseAccount(a)) return [];
    const open = editable && openLines[a.code] === true;
    const rows = supplierRowsFor(a.code, open, supplierList, suppliersOf(a.code), ownOf(added, a.code) ?? []);
    const pad = 12 + (r.depth - 1) * 18 + 36;
    const out = rows.map((s) => (
      <tr key={`${r.id}:sup:${s.id}`} data-row={`sup:${a.code}:${s.id}`} className={f.supRow}>
        <td className={f.name} style={{ paddingLeft: pad }}>{s.name}</td>
        {months.map((m) => {
          const fig = lineOf(m, a.code)?.bySupplier.find((x) => x.supplierId === s.id);
          if (!editable) return pair(m, fig ? fmtSenPlain(fig.amountSen) : '', fig && fig.bp !== null ? `${fmtBp(fig.bp)}%` : '', { percentTitle: basisTitle(a) });
          const box = (kind: BoxKind, value: number | null) => (
            <ForecastGridBox kind={kind} typed={fig?.keyed === kind ? value : null} shows={value} counts={false} amountOnly={false}
              label={`${m} ${a.code} ${s.name} ${kind}`} cellKey={`${m} ${a.code} ${s.id} ${kind}`} title={kind === 'percent' ? basisTitle(a) : null}
              onType={(c) => change((d) => ({ ...d, sup: withCellUnder(d.sup, m, a.code, s.id, c) }))} onBad={onBad} />
          );
          return pair(m, box('amount', fig?.amountSen ?? null), box('percent', fig?.bp ?? null), { amount: f.typeCell, percent: f.typeCell });
        })}
      </tr>
    ));
    if (open) {
      const listed = new Set(rows.map((s) => s.id));
      const more = supplierList.filter((s) => s.active && !listed.has(s.id));
      out.push(
        <tr key={`${r.id}:sup:add`} data-row={`sup:${a.code}:add`} className={f.supRow}>
          <td className={f.name} style={{ paddingLeft: pad }}>
            <select className={f.supPick} value="" aria-label={`Add a supplier under ${a.code}`} disabled={more.length === 0} onChange={(e) => addSupplier(a.code, e.target.value)}>
              <option value="">{more.length === 0 ? 'No other supplier' : 'Add supplier…'}</option>
              {more.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </td>
          <td colSpan={months.length * 2} />
        </tr>,
      );
    }
    return out;
  };

  const driverBox = (m: string, key: keyof ForecastDrivers, worked: number, label: string, cell: string, title: string | null): ReactNode => {
    const kind: BoxKind = key === 'newOrdersSen' ? 'amount' : 'percent';
    const own = (ownOf(typed.drivers, m) ?? NO_DRIVERS)[key];
    if (!editable) return <span className={own === null ? undefined : f.typedCell} title={title ?? undefined}>{kind === 'amount' ? fmtSenPlain(worked) : `${fmtBp(worked)}%`}</span>;
    const taken = (c: ForecastCell | null): number | null => (c === null ? null : isAmountCell(c) ? Math.max(c.amtSen, 0) : Math.min(c.bp, 10_000));
    return (
      <ForecastGridBox kind={kind} typed={own} shows={worked} counts amountOnly={kind === 'amount'} label={`${m} ${label}`} cellKey={`${m} ${cell}`} title={title}
        onType={(c) => change((d) => ({ ...d, drivers: withDriver(d.drivers, m, key, taken(c)) }))} onBad={onBad} />
    );
  };
  const autoRow = (id: string, label: string, title: string, sen: ((r: AutoRevenueMonth) => number) | null, box: ((m: string, r: AutoRevenueMonth) => ReactNode) | null): ReactElement => (
    <tr key={id} data-row={id} className={f.driverRow}>
      <td className={f.name} style={{ paddingLeft: 30 }} title={title}>{label}</td>
      {months.map((m) => {
        const r = autoMonths.get(m);
        if (!r) return pair(m, '', '');
        const typing = box && editable ? f.typeCell : '';
        const worked = sen?.(r) ?? 0;
        return sen ? pair(m, worked !== 0 ? fmtSenPlain(worked) : '', box?.(m, r) ?? '', { amount: f.autoCell, percent: typing }) : pair(m, box?.(m, r) ?? '', '', { amount: typing });
      })}
    </tr>
  );
  const autoRows = (): ReactElement[] => (!inputs ? [] : [
    <tr key="block:auto" data-row="block:auto" className={f.blockRow}><td colSpan={colSpan} className={f.name}>{salesTitle}</td></tr>,
    autoRow('auto:new-orders', 'New orders', NEW_ORDERS_TITLE[inputs.newOrdersFrom], null, (m, r) => driverBox(m, 'newOrdersSen', r.newOrdersSen, 'new orders amount', 'New orders', null)),
    autoRow('auto:deposits', 'Deposits', "Paid when the order is taken: the month's new orders times the deposit %, measured over the last 3 finished months.", (r) => r.depositSen,
      (m, r) => driverBox(m, 'depositBp', r.depositBp, 'deposit percent', 'Deposit %', "% of the month's new orders paid as a deposit")),
    autoRow('auto:booked', 'Booked this month so far', 'What the books already took this month from orders taken before it.', (r) => r.bookedSen, null),
    autoRow('auto:due', 'Orders due this month', "The balances of the open orders whose delivery date is in the month (a date passed without delivery counts this month).", (r) => r.datedSen, null),
    autoRow('auto:undated', 'No delivery date', 'Each month, a share of what the orders with no delivery date owe, measured over the last 3 finished months.', (r) => r.undatedSen,
      (m, r) => driverBox(m, 'undatedBp', r.undatedBp, 'no delivery date percent', 'No delivery date %', '% of what the orders with no delivery date owe that comes in this month')),
    autoRow('auto:new-balances', "New orders' balances", "The rest of the forecast's own new orders, by the usual time from order to delivery.", (r) => r.newOrdersBalanceSen, null),
    <tr key="auto:sales" data-row="auto:sales" className={f.totalRow}>
      <td className={f.name}>Sales worked out</td>
      {months.map((m) => {
        const r = autoMonths.get(m);
        if (!r) return pair(m, '', '');
        const replaced = !(m in timedSales);
        return pair(m, fmtSenPlain(r.revenueSen), '', { amount: replaced ? f.avgCell : '', amountTitle: replaced ? TYPED_SALES_TITLE : undefined });
      })}
    </tr>,
  ]);

  const basisBar = sellsAtFairs ? (
    <div className={f.bar} role="toolbar" aria-label="Forecast view">
      <span className={f.barLabel}>Forecast</span>
      <Segmented label="Forecast view" value={basis} onChange={setBasis} options={BASIS_OPTIONS} />
      <span className={f.hint}>{BASIS_HINT[basis]}</span>
    </div>
  ) : null;
  if (basis === 'performance') {
    return (
      <>
        {basisBar}
        <ForecastPerformance grid={typed.grid} sup={typed.sup} departments={typed.departments} accounts={accounts} blocks={blocks} today={mytMonth()} onSubtitle={setPerformanceSubtitle} cols={cols} />
      </>
    );
  }

  const unsplit = sq.isError ? `The departments could not be read: ${errText(sq.error)}` : 'Reading the last 3 months’ P&L for the departments…';
  const hint = shares ? [departmentHint(dept, canType), canType && !all ? 'It counts in All departments and in every report that reads this forecast.' : ''].filter(Boolean).join(' ') : unsplit;
  const table = (
    <div className={f.card}>
      <div className={`${f.scroll} ${canType ? f.typing : ''}`}>
        <table className={cols.tableClass} aria-label={deptLabel ? `Forecast P&L, Actual, ${deptLabel}` : 'Forecast P&L, Actual'}>
          {cols.colgroup(months)}
          <thead>
            <tr>
              <th className={`${f.name} ${f.nameHead}`} rowSpan={2}>Account{cols.handle('acc')}</th>
              {months.map((m) => {
                const worked = horizon.has(m);
                return (
                  <th key={m} colSpan={2} className={f.th}>
                    <span className={f.monthHead}>
                      <span>{monthLabel(m)}</span>
                      {worked && (
                        <label className={f.autoTick} title={AUTO_TITLE}>
                          <input type="checkbox" checked={typed.autoFill[m] !== false} disabled={!editable} aria-label={`Work out ${monthLabel(m)}`}
                            onChange={(e) => { const on = e.target.checked; change((d) => withAuto(d, m, on, m in (saved?.autoFill ?? {}))); }} />
                          Auto
                        </label>
                      )}
                      {editable && typedIn(typed, m) && (
                        <button type="button" className={f.remove} onClick={() => change((d) => withoutMonth(d, m, worked))} aria-label={`${worked ? 'Clear' : 'Remove'} ${monthLabel(m)}`}
                          title={worked ? 'Clear what is typed in this month (on Save)' : 'Remove this month (on Save)'}>
                          <X size={10} strokeWidth={2.5} aria-hidden />
                        </button>
                      )}
                    </span>
                    {cols.handle('period')}
                  </th>
                );
              })}
            </tr>
            <tr>
              {months.map((m) => (
                <Fragment key={m}>
                  <th className={f.sub}>RM</th>
                  <th className={f.sub}>% sales</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody key={dept}>
            {autoRows()}
            {blocks.map((b) => {
              const after = afterOf(b.key);
              return (
                <Fragment key={b.key}>
                  <tr data-row={`block:${b.key}`} className={f.blockRow}><td colSpan={colSpan} className={f.name}>{b.title}</td></tr>
                  {visibleRows(b).map((r) => r.kind === 'category' ? (
                    <tr key={r.id} data-row={r.id} className={f.catRow}>
                      <td className={f.name} style={{ paddingLeft: 12 + (r.depth - 1) * 18 }}>
                        <button type="button" onClick={() => setClosed((c) => ({ ...c, [r.id]: !c[r.id] }))} aria-label={`${closed[r.id] ? 'Open' : 'Close'} ${r.label}`} className={f.chevron}>{closed[r.id] ? '▸' : '▾'}</button>
                        {r.label}
                      </td>
                      {figures((m) => amountOf(m, r.codes), false)}
                    </tr>
                  ) : (
                    <Fragment key={r.id}>
                      {accountRow(r)}
                      {supplierRows(r)}
                    </Fragment>
                  ))}
                  <tr data-row={`total:${b.key}`} className={f.totalRow}>
                    <td className={f.name}>{`TOTAL ${b.title.toUpperCase()}`}</td>
                    {figures((m) => blockTotal(b.key, m), false)}
                  </tr>
                  {b.key === 'expenses' && <ForecastBetween months={months} views={views} averaged={`Its monthly average over ${windowName(shares?.months ?? [])}.`} />}
                  {after && (
                    <tr data-row={after.id} className={f.strongRow}>
                      <td className={f.name}>{after.label}</td>
                      {figures(after.sen, true)}
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={`${f.note} ${f.gridFoot}`}><span>{note}</span>{cols.reset}</div>
    </div>
  );

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={`forecast-pnl${firstMonth && lastMonth ? `-${firstMonth}-to-${lastMonth}` : ''}${all ? '' : `-${dept}`}`} />
      </ReportHeaderActions>
      {basisBar}
      {toast.node}
      {months.length > 0 && <ForecastDepartmentBar dept={dept} choices={choices} onChange={setDept} hint={hint} ownLine={canType && shares !== null} />}
      <div className={f.bar} role="toolbar" aria-label="Forecast tools">
        {editable && (
          <>
            <span className={f.barLabel}>Add month</span>
            <select className={f.select} value={picked} onChange={(e) => setPick(e.target.value)} aria-label="Month to add">
              {monthChoices.map((m) => <option key={m} value={m}>{monthFull(m)}</option>)}
              <option value={OTHER}>Other…</option>
            </select>
            {picked === OTHER && (
              <input type="month" className={f.monthInput} value={otherMonth} onChange={(e) => setOtherMonth(e.target.value)} aria-label="Other month to add" />
            )}
            <button type="button" className={f.btn} onClick={add}><Plus size={13} strokeWidth={2.5} aria-hidden />Add month</button>
            <span className={f.hint}>A new month inherits the % of the month before.</span>
          </>
        )}
        {canType && !all && <span className={f.hint}>{COMPANY_HINT}</span>}
        <span className={f.grow} />
        <button type="button" className={f.toggle} onClick={() => setHideEmpty((h) => !h)}>{hideEmpty ? 'Show empty lines' : 'Hide empty lines'}</button>
        {dirty && <span className={f.unsaved}>Unsaved changes</span>}
        {canType && <button type="button" className={`${f.save} ${dirty ? '' : f.saveIdle}`} onClick={doSave} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>}
      </div>
      {refusal && <p role="alert" className={f.alert}>{refusal.message}</p>}
      {q.data.auto && !q.data.auto.ok && <p className={f.empty}>The months could not be worked out ({q.data.auto.reason}). Only what is typed shows.</p>}
      {months.length === 0 && <p className={f.empty}>{canType ? 'No month yet — pick one above and press Add month.' : 'No month yet.'}</p>}
      {months.length > 0 && (waiting ? <ReportMessage tone={sq.isError ? 'error' : 'calm'}>{unsplit}</ReportMessage> : table)}
    </>
  );
}
