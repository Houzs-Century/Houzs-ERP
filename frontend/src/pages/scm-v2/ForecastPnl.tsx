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
// as `dbasis` does on the Department P&L; `fdept` the Performance department.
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
import { Fragment, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, X } from 'lucide-react';
import { ReportShell } from './reports/ReportShell';
import { getActiveCompanyId } from '../../lib/activeCompany';
import { fmtMoneyAtRest } from '../../vendor/scm/components/MoneyInput';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import {
  OTHER_SUPPLIER, inheritMonth, inheritSuppliers, isAmountCell, isPurchaseAccount, isSalesAccount, monthFigures, nextMonth, sortedMonths,
  type ForecastAccount, type ForecastBlockKey, type ForecastCell, type ForecastFigures, type ForecastGrid, type ForecastLines, type SupplierGrid, type SupplierLines,
} from '../../vendor/shared/forecast-pnl';
import { NO_DRIVERS, effectiveForecast, salesTyped, type AutoRevenueMonth, type DriverGrid, type ForecastDrivers } from '../../vendor/shared/forecast-auto';
import { forecastBlocks, type ForecastBlock as Block, type ForecastRow as Row } from './forecastRows';
import { AMOUNT_COLUMN, type ReportSheet, type SheetRow } from '../../vendor/scm/lib/report-sheet';
import { useForecast, useSaveForecast, type ForecastSave, type ForecastSupplier } from '../../vendor/scm/lib/forecast-queries';
import { useBooksToast } from './books/BooksToast';
import { ReportExports, ReportHeaderActions, ReportMessage, Segmented, useReportSubtitle } from './reports/reportParts';
import { ForecastPerformance } from './ForecastPerformance';
import { monthName } from './reports/statementColumns';
import { useForecastColumns } from './forecastColumns';
import f from './reports/Forecast.module.css';

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'That was not accepted.');

const monthLabel = (m: string): string => monthName(m);
const monthFull = (m: string): string =>
  new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtBp = (bp: number): string => (bp / 100).toFixed(2).replace(/\.?0+$/, '');
const pctOfSales = (sen: number, salesSen: number): string => (salesSen !== 0 ? `${((sen / salesSen) * 100).toFixed(1)}%` : '—');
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


const AmountBox = ({ valueSen, impliedSen, onCommit, label, cellKey, auto }: { valueSen: number | null; impliedSen: number | null; onCommit: (sen: number | null) => void; label: string; cellKey: string; auto: boolean }) => {
  const [draft, setDraft] = useState(fmtMoneyAtRest(valueSen));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(fmtMoneyAtRest(valueSen)); }, [valueSen, focused]);
  const commit = () => {
    const t = draft.trim().replace(/[,\s]/g, '');
    if (t === '' || t === '-') { if (valueSen != null) onCommit(null); setDraft(''); return; }
    const n = Number(t);
    if (!/^-?\d+(\.\d{1,2})?$/.test(t) || !Number.isFinite(n)) { setDraft(fmtMoneyAtRest(valueSen)); return; }
    const sen = Math.round(n * 100);
    if (sen !== valueSen) onCommit(sen);
    setDraft(fmtMoneyAtRest(sen));
  };
  return (
    <input
      type="text" inputMode="decimal" className={`${f.box} ${valueSen != null ? f.boxTyped : auto ? f.autoBox : ''}`} value={draft} data-cell={cellKey} aria-label={label}
      placeholder={impliedSen == null ? '' : fmtMoneyAtRest(impliedSen)}
      onFocus={() => { setFocused(true); setDraft(valueSen == null ? '' : (valueSen / 100).toFixed(2)); }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { setFocused(false); commit(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); } else if (e.key === 'Escape') { setDraft(fmtMoneyAtRest(valueSen)); e.currentTarget.blur(); } }}
    />
  );
};

const PercentBox = ({ bp, impliedBp, onCommit, label, cellKey, title, auto }: { bp: number | null; impliedBp: number | null; onCommit: (bp: number | null) => void; label: string; cellKey: string; title?: string; auto: boolean }) => {
  const [draft, setDraft] = useState(bp == null ? '' : fmtBp(bp));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(bp == null ? '' : fmtBp(bp)); }, [bp, focused]);
  const commit = () => {
    const t = draft.trim().replace(/%/g, '');
    if (t === '') { if (bp != null) onCommit(null); return; }
    const n = Number(t);
    if (!/^\d+(\.\d{1,2})?$/.test(t) || !Number.isFinite(n)) { setDraft(bp == null ? '' : fmtBp(bp)); return; }
    const next = Math.round(n * 100);
    if (next !== bp) onCommit(next);
    setDraft(fmtBp(next));
  };
  return (
    <input
      type="text" inputMode="decimal" className={`${f.box} ${f.pctBox} ${bp != null ? f.boxTyped : auto ? f.autoBox : ''}`} value={draft} data-cell={cellKey} aria-label={label} title={title}
      placeholder={impliedBp == null ? '' : fmtBp(impliedBp)}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { setFocused(false); commit(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); } else if (e.key === 'Escape') { setDraft(bp == null ? '' : fmtBp(bp)); e.currentTarget.blur(); } }}
    />
  );
};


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

const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : x));
const sameGrid = (a: ForecastGrid | SupplierGrid | DriverGrid | Record<string, boolean>, b: ForecastGrid | SupplierGrid | DriverGrid | Record<string, boolean>): boolean => canon(a) === canon(b);
const own = <T,>(o: Readonly<Record<string, T>>, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const hasAnyCell = (g: ForecastGrid, s: SupplierGrid): boolean =>
  Object.values(g).some((lines) => Object.keys(lines).length > 0) || Object.values(s).some((byAccount) => Object.keys(byAccount).length > 0);

/** The typed drivers with one set or cleared; a month left with none goes. */
export function withDriver(g: DriverGrid, m: string, key: keyof ForecastDrivers, value: number | null): DriverGrid {
  const month: ForecastDrivers = { newOrdersSen: null, depositBp: null, undatedBp: null, ...(own(g, m) ? g[m] : {}), [key]: value };
  const next: DriverGrid = { ...g };
  if (month.newOrdersSen === null && month.depositBp === null && month.undatedBp === null) delete next[m]; else next[m] = month;
  return next;
}

/** What Save sends: every month with something typed (a line, a supplier, a driver) or switched off, each with its switch. */
export function forecastToSave(grid: ForecastGrid, sup: SupplierGrid, drivers: DriverGrid, autoFill: Readonly<Record<string, boolean>>): ForecastSave {
  const sent = [...new Set([...Object.keys(grid), ...Object.keys(sup), ...Object.keys(drivers), ...Object.keys(autoFill).filter((m) => autoFill[m] === false)])].sort();
  return {
    months: Object.fromEntries(sent.map((m) => [m, own(grid, m) ? grid[m]! : {}])),
    suppliers: sup,
    drivers,
    autoFill: Object.fromEntries(sent.map((m) => [m, autoFill[m] !== false])),
  };
}

/** A month's supplier figures with one cell set or cleared; an account or a month left empty goes. */
export function withSupplierCell(g: SupplierGrid, m: string, code: string, id: string, cell: ForecastCell | null): SupplierGrid {
  const month: SupplierLines = { ...(g[m] ?? {}) };
  const cells: Record<string, ForecastCell> = { ...(month[code] ?? {}) };
  if (cell) cells[id] = cell; else delete cells[id];
  if (Object.keys(cells).length > 0) month[code] = cells; else delete month[code];
  const next: SupplierGrid = { ...g };
  if (Object.keys(month).length > 0) next[m] = month; else delete next[m];
  return next;
}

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

const NOTE = 'From this month on, every month is worked out by itself: its sales from the orders (How sales are worked out, above), '
  + 'the cost of goods, commission and merchandise at their share of the sales over the last 3 finished months, every other line at its 3-month average. '
  + 'Whatever is typed wins, a line or a driver; untick Auto on a month to keep it to what is typed. '
  + 'Sales lines take an amount; every other line takes a % of that month’s sales — a purchase line, of its own group’s sales — or an amount. '
  + 'Type in either box: the one you typed is kept and the other shows what it implies, in grey. '
  + 'A purchase line can be split by supplier (▸): each supplier takes RM or % like the line, and while any supplier has a figure that month the line is their sum. '
  + 'Subtotals, gross profit, profit before tax and net profit follow the P&L’s layout. '
  + 'Nothing here posts to the books.';
const SUM_TITLE = 'The sum of its suppliers this month. Clear the suppliers to type the line itself.';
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
  actual: "Worked out from the orders and the last 3 months; a figure Finance types wins.",
  performance: "The fairs' forecasts, with Finance's other lines, else their 3-month average. By department.",
};

function ForecastGridPage() {
  const q = useForecast(true);
  const save = useSaveForecast();
  const toast = useBooksToast();
  const companyId = getActiveCompanyId();
  const [grid, setGrid] = useState<ForecastGrid | null>(null);
  const [saved, setSaved] = useState<ForecastGrid | null>(null);
  const [sup, setSup] = useState<SupplierGrid>({});
  const [savedSup, setSavedSup] = useState<SupplierGrid>({});
  const [drivers, setDrivers] = useState<DriverGrid>({});
  const [savedDrivers, setSavedDrivers] = useState<DriverGrid>({});
  const [autoFill, setAutoFill] = useState<Record<string, boolean>>({});
  const [savedAutoFill, setSavedAutoFill] = useState<Record<string, boolean>>({});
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
  const setBasis = (b: ForecastBasis) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (b === 'performance') next.set('fbasis', 'performance');
    else { next.delete('fbasis'); next.delete('fdept'); }
    return next;
  }, { replace: true });

  useEffect(() => {
    if (!q.data) return;
    if (grid && saved && (!sameGrid(grid, saved) || !sameGrid(sup, savedSup) || !sameGrid(drivers, savedDrivers) || !sameGrid(autoFill, savedAutoFill))) return;
    const serverSup = q.data.suppliers ?? {};
    const serverDrivers = q.data.drivers ?? {};
    const serverAuto = q.data.autoFill ?? {};
    setGrid(q.data.months);
    setSaved(q.data.months);
    setSup(serverSup);
    setSavedSup(serverSup);
    setDrivers(serverDrivers);
    setSavedDrivers(serverDrivers);
    setAutoFill(serverAuto);
    setSavedAutoFill(serverAuto);
    setHideEmpty(hasAnyCell(q.data.months, serverSup) || q.data.auto?.ok === true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the server's grid is adopted only when nothing typed stands in the way; grid/saved/sup are the guard, not a trigger
  }, [q.data]);

  const accounts = useMemo(() => q.data?.accounts ?? [], [q.data]);
  const inputs = q.data?.auto?.ok === true ? q.data.auto.inputs : null;
  const horizon = useMemo(() => new Set(inputs?.horizon ?? []), [inputs]);
  const counted = useMemo(() => effectiveForecast(grid ?? {}, autoFill, drivers, inputs, accounts), [grid, autoFill, drivers, inputs, accounts]);
  const autoMonths = useMemo(() => new Set(counted.autoMonths), [counted]);
  const revenueOf = (m: string): AutoRevenueMonth | null => (autoMonths.has(m) ? counted.revenue?.months.find((x) => x.month === m) ?? null : null);
  const blocks = useMemo<Block[]>(() => forecastBlocks(accounts, q.data?.layout.blocks ?? {}, companyId), [accounts, q.data, companyId]);

  const months = useMemo(() => (grid ? [...new Set([...sortedMonths(grid), ...Object.keys(sup), ...horizon])].sort() : []), [grid, sup, horizon]);
  const lastMonth = months.length > 0 ? months[months.length - 1] : undefined;
  const firstMonth = months.length > 0 ? months[0] : undefined;
  const choices = monthsToAdd(lastMonth, mytMonth());
  const picked = pick && (pick === OTHER || choices.includes(pick)) ? pick : (choices[0] ?? '');
  const addTarget = picked === OTHER ? otherMonth : picked;
  const supOf = (m: string): Partial<SupplierLines> => (Object.prototype.hasOwnProperty.call(sup, m) ? sup[m]! : {});
  const figures = useMemo<Record<string, ForecastFigures | undefined>>(() => Object.fromEntries(months.map((m) => [m, monthFigures(own(counted.grid, m) ? counted.grid[m]! : {}, own(sup, m) ? sup[m]! : {}, accounts)])), [months, counted, sup, accounts]);
  const lineOf = (m: string, code: string) => figures[m]?.lines.find((l) => l.code === code);
  const amountOf = (m: string, codes: string[]): number => codes.reduce((s, c) => s + (lineOf(m, c)?.amountSen ?? 0), 0);
  const cellOf = (m: string, code: string): ForecastCell | null => {
    const lines: ForecastLines | undefined = grid?.[m];
    return lines && Object.prototype.hasOwnProperty.call(lines, code) ? lines[code]! : null;
  };
  const autoHas = (m: string, code: string): boolean => autoMonths.has(m) && cellOf(m, code) == null && own(counted.grid[m] ?? {}, code);
  const supplierCellOf = (m: string, code: string, id: string): ForecastCell | null => {
    const cells: Partial<Record<string, ForecastCell>> = supOf(m)[code] ?? {};
    return cells[id] ?? null;
  };
  const keyedSuppliers = (code: string): Set<string> => {
    const ids = new Set<string>();
    for (const m of months) for (const id of Object.keys(supOf(m)[code] ?? {})) ids.add(id);
    return ids;
  };
  const keyed = (code: string): boolean => months.some((m) => cellOf(m, code) != null || autoHas(m, code)) || keyedSuppliers(code).size > 0;
  const supplierList = useMemo(() => q.data?.supplierList ?? [], [q.data]);

  useReportSubtitle(basis === 'performance' ? performanceSubtitle : firstMonth && lastMonth
    ? `${monthLabel(firstMonth)} – ${monthLabel(lastMonth)} · ${months.length} ${months.length === 1 ? 'month' : 'months'} · targets per account on the P&L’s layout`
    : 'No month yet');

  const dirty = grid != null && saved != null && (!sameGrid(grid, saved) || !sameGrid(sup, savedSup) || !sameGrid(drivers, savedDrivers) || !sameGrid(autoFill, savedAutoFill));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const setCell = (m: string, code: string, cell: ForecastCell | null) => {
    setGrid((g) => {
      if (!g) return g;
      const lines: ForecastLines = { ...(g[m] ?? {}) };
      if (cell) lines[code] = cell; else delete lines[code];
      return { ...g, [m]: lines };
    });
  };
  const setSupplierCell = (m: string, code: string, id: string, cell: ForecastCell | null) => {
    setSup((g) => withSupplierCell(g, m, code, id, cell));
  };
  const driverOf = (m: string): ForecastDrivers => (own(drivers, m) ? drivers[m] : NO_DRIVERS);
  const setDriver = (m: string, key: keyof ForecastDrivers, value: number | null) => setDrivers((d) => withDriver(d, m, key, value));
  const setAuto = (m: string, on: boolean) => setAutoFill((a) => {
    const next = { ...a };
    if (on && !own(savedAutoFill, m)) delete next[m]; else next[m] = on;
    return next;
  });
  const removeMonth = (m: string) => {
    setGrid((g) => { if (!g) return g; const next = { ...g }; delete next[m]; return next; });
    setSup((g) => { const next = { ...g }; delete next[m]; return next; });
    setDrivers((g) => { const next = { ...g }; delete next[m]; return next; });
    if (!horizon.has(m)) setAutoFill((g) => { const next = { ...g }; delete next[m]; return next; });
  };
  const add = () => {
    const m = addTarget.trim();
    if (!MONTH_RE.test(m) || !grid) return;
    if (Object.prototype.hasOwnProperty.call(grid, m)) { setRefusal({ cell: null, message: `${monthFull(m)} is already on the grid.` }); return; }
    const before = months.filter((x) => x < m);
    const prev = before.length > 0 ? before[before.length - 1] : lastMonth;
    setGrid({ ...grid, [m]: inheritMonth(prev ? grid[prev] : undefined) });
    const carried = inheritSuppliers(prev ? sup[prev] : undefined);
    if (Object.keys(carried).length > 0) setSup({ ...sup, [m]: carried });
    setRefusal(null);
    setPick('');
    toast.say(`${monthFull(m)} added · type its sales; every other line kept its %`);
  };
  const addSupplier = (code: string, id: string) => {
    if (!id) return;
    setAdded((a) => ({ ...a, [code]: [...(a[code] ?? []).filter((x) => x !== id), id] }));
    setOpenLines((o) => ({ ...o, [code]: true }));
  };
  const doSave = () => {
    if (!grid) return;
    if (!dirty) { toast.say('Nothing to save'); return; }
    setRefusal(null);
    const sentSup = sup;
    const sentDrivers = drivers;
    const sentAuto = autoFill;
    const body = forecastToSave(grid, sup, drivers, autoFill);
    save.mutate(body, {
      onSuccess: () => {
        const n = Object.keys(body.months).length;
        setSaved(grid);
        setSavedSup(sentSup);
        setSavedDrivers(sentDrivers);
        setSavedAutoFill(sentAuto);
        toast.say(`Forecast saved · ${n} ${n === 1 ? 'month' : 'months'}`);
      },
      onError: (e) => {
        const r = refusalOf(e);
        setRefusal(r);
        if (r.cell) {
          const el = document.querySelector<HTMLInputElement>(`[data-cell="${r.cell}"]`);
          if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
          el?.focus();
        }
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
        if (hideEmpty && !keyed(r.account.code)) continue;
        out.push(r);
      } else {
        if (hideEmpty && !r.codes.some(keyed)) continue;
        out.push(r);
        if (closed[r.id]) closedAt = r.depth;
      }
    }
    return out;
  };
  const blockTotal = (key: ForecastBlockKey, m: string): number => {
    const t = figures[m]?.totals;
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
    if (key === 'costOfSales') return { id: 'gross-profit', label: 'GROSS PROFIT', sen: (m) => figures[m]?.totals.grossProfitSen ?? 0 };
    if (key === 'expenses') return { id: 'profit-before-tax', label: 'PROFIT BEFORE TAX', sen: (m) => figures[m]?.totals.profitBeforeTaxSen ?? 0 };
    if (key === 'taxation') return { id: 'net-profit', label: 'NET PROFIT', sen: (m) => figures[m]?.totals.netProfitSen ?? 0 };
    return null;
  };

  const sheet = (): ReportSheet | null => {
    if (!grid || !firstMonth || !lastMonth) return null;
    const rows: SheetRow[] = [];
    if (inputs) {
      const at = (pick: (r: AutoRevenueMonth) => number): number[] => months.map((m) => { const r = revenueOf(m); return r ? pick(r) : 0; });
      rows.push({ kind: 'block', depth: 0, label: 'How sales are worked out', cells: [] });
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
        for (const s of supplierRowsFor(code, false, supplierList, keyedSuppliers(code), [])) {
          rows.push({ kind: 'row', depth: r.depth + 1, label: s.name, cells: months.map((m) => lineOf(m, code)?.bySupplier.find((x) => x.supplierId === s.id)?.amountSen ?? 0) });
        }
      }
      rows.push({ kind: 'total', depth: 0, label: `TOTAL ${b.title.toUpperCase()}`, cells: months.map((m) => blockTotal(b.key, m)) });
      const after = afterOf(b.key);
      if (after) rows.push({ kind: 'net', depth: 0, label: after.label, cells: months.map(after.sen) });
    }
    return {
      title: 'Forecast P&L',
      subtitle: `${monthLabel(firstMonth)} – ${monthLabel(lastMonth)} · targets per account on the P&L’s layout`,
      meta: [{ label: 'Period', value: `${monthLabel(firstMonth)} – ${monthLabel(lastMonth)}` }, { label: 'Rows', value: 'Targets per account · amounts' }],
      tables: [{ columns: months.map((m) => AMOUNT_COLUMN(monthLabel(m))), rows }],
      notes: [NOTE],
    };
  };

  if (q.isError) return <ReportMessage tone="error">{errText(q.error)}</ReportMessage>;
  if (!grid || !q.data) return <ReportMessage>Loading…</ReportMessage>;

  const colSpan = 1 + months.length * 2;
  const TotalRow = ({ label, sen, strong = false, id }: { label: string; sen: (m: string) => number; strong?: boolean; id: string }) => (
    <tr data-row={id} className={strong ? f.strongRow : f.totalRow}>
      <td className={f.name}>{label}</td>
      {months.map((m) => {
        const v = sen(m);
        return (
          <Fragment key={m}>
            <td className={`${f.cell} ${v < 0 && strong ? f.loss : ''}`}>{fmtSenPlain(v)}</td>
            <td className={f.pctCell}>{pctOfSales(v, figures[m]?.salesSen ?? 0)}</td>
          </Fragment>
        );
      })}
    </tr>
  );
  const after = (key: ForecastBlockKey): ReactElement | null => {
    const a = afterOf(key);
    return a ? <TotalRow id={a.id} label={a.label} strong sen={a.sen} /> : null;
  };

  const accountRow = (r: Extract<Row, { kind: 'account' }>): ReactElement => {
    const a = r.account;
    const purchase = isPurchaseAccount(a);
    const open = openLines[a.code] === true;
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
        {months.map((m) => {
          const line = lineOf(m, a.code);
          if (line?.keyed === 'suppliers') {
            return (
              <Fragment key={m}>
                <td className={f.cell}>
                  <input type="text" readOnly tabIndex={-1} className={`${f.box} ${f.sumBox}`} value={fmtMoneyAtRest(line.amountSen)} title={SUM_TITLE}
                    aria-label={`${m} ${a.code} amount`} data-cell={`${m} ${a.code} amount`} />
                </td>
                <td className={f.pctCell}>
                  <input type="text" readOnly tabIndex={-1} className={`${f.box} ${f.pctBox} ${f.sumBox}`} value={line.bp == null ? '' : fmtBp(line.bp)} title={SUM_TITLE}
                    aria-label={`${m} ${a.code} percent`} data-cell={`${m} ${a.code} percent`} />
                </td>
              </Fragment>
            );
          }
          const cell = cellOf(m, a.code);
          const auto = autoHas(m, a.code);
          const amount = cell && isAmountCell(cell) ? cell.amtSen : null;
          const bp = cell && !isAmountCell(cell) ? cell.bp : null;
          return (
            <Fragment key={m}>
              <td className={f.cell}>
                <AmountBox valueSen={amount} impliedSen={bp != null || auto ? (line?.amountSen ?? 0) : null} label={`${m} ${a.code} amount`} cellKey={`${m} ${a.code} amount`}
                  auto={auto} onCommit={(sen) => setCell(m, a.code, sen == null ? null : { amtSen: sen })} />
              </td>
              <td className={f.pctCell}>
                {isSalesAccount(a)
                  ? <span className={auto ? f.avgCell : undefined}>{cell || auto ? pctOfSales(line?.amountSen ?? 0, figures[m]?.salesSen ?? 0) : ''}</span>
                  : <PercentBox bp={bp} impliedBp={amount != null || auto ? line?.bp ?? null : null} label={`${m} ${a.code} percent`} cellKey={`${m} ${a.code} percent`}
                      title={basisTitle(a)} auto={auto}
                      onCommit={(next) => setCell(m, a.code, next == null ? null : { bp: next })} />}
              </td>
            </Fragment>
          );
        })}
      </tr>
    );
  };

  const supplierRows = (r: Extract<Row, { kind: 'account' }>): ReactElement[] => {
    const a = r.account;
    if (!isPurchaseAccount(a)) return [];
    const open = openLines[a.code] === true;
    const rows = supplierRowsFor(a.code, open, supplierList, keyedSuppliers(a.code), added[a.code] ?? []);
    const pad = 12 + (r.depth - 1) * 18 + 36;
    const out = rows.map((s) => (
      <tr key={`${r.id}:sup:${s.id}`} data-row={`sup:${a.code}:${s.id}`} className={f.supRow}>
        <td className={f.name} style={{ paddingLeft: pad }}>{s.name}</td>
        {months.map((m) => {
          const cell = supplierCellOf(m, a.code, s.id);
          const fig = lineOf(m, a.code)?.bySupplier.find((x) => x.supplierId === s.id);
          const amount = cell && isAmountCell(cell) ? cell.amtSen : null;
          const bp = cell && !isAmountCell(cell) ? cell.bp : null;
          return (
            <Fragment key={m}>
              <td className={f.cell}>
                <AmountBox valueSen={amount} impliedSen={bp != null ? (fig?.amountSen ?? 0) : null} label={`${m} ${a.code} ${s.name} amount`} cellKey={`${m} ${a.code} ${s.id} amount`}
                  auto={false} onCommit={(sen) => setSupplierCell(m, a.code, s.id, sen == null ? null : { amtSen: sen })} />
              </td>
              <td className={f.pctCell}>
                <PercentBox bp={bp} impliedBp={amount != null ? fig?.bp ?? null : null} label={`${m} ${a.code} ${s.name} percent`} cellKey={`${m} ${a.code} ${s.id} percent`}
                  title={basisTitle(a)} auto={false} onCommit={(next) => setSupplierCell(m, a.code, s.id, next == null ? null : { bp: next })} />
              </td>
            </Fragment>
          );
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

  const autoCells = (cells: (m: string, r: AutoRevenueMonth) => ReactElement): ReactElement[] => months.map((m) => {
    const r = revenueOf(m);
    return <Fragment key={m}>{r ? cells(m, r) : <><td className={f.cell} /><td className={f.pctCell} /></>}</Fragment>;
  });
  const autoFigure = (sen: number): ReactElement => <td className={`${f.cell} ${f.autoCell}`}>{sen !== 0 ? fmtSenPlain(sen) : ''}</td>;
  const autoRow = (id: string, label: string, title: string, sen: (r: AutoRevenueMonth) => number): ReactElement => (
    <tr key={id} data-row={id} className={f.driverRow}>
      <td className={f.name} style={{ paddingLeft: 30 }} title={title}>{label}</td>
      {autoCells((_m, r) => <>{autoFigure(sen(r))}<td className={f.pctCell} /></>)}
    </tr>
  );
  const autoRows = (): ReactElement[] => (!inputs ? [] : [
    <tr key="block:auto" data-row="block:auto" className={f.blockRow}><td colSpan={colSpan} className={f.name}>How sales are worked out</td></tr>,
    <tr key="auto:new-orders" data-row="auto:new-orders" className={f.driverRow}>
      <td className={f.name} style={{ paddingLeft: 30 }} title={NEW_ORDERS_TITLE[inputs.newOrdersFrom]}>New orders</td>
      {autoCells((m, r) => (
        <>
          <td className={f.cell}>
            <AmountBox valueSen={driverOf(m).newOrdersSen} impliedSen={r.newOrdersSen} label={`${m} new orders amount`} cellKey={`${m} New orders`} auto
              onCommit={(sen) => setDriver(m, 'newOrdersSen', sen == null ? null : Math.max(sen, 0))} />
          </td>
          <td className={f.pctCell} />
        </>
      ))}
    </tr>,
    <tr key="auto:deposits" data-row="auto:deposits" className={f.driverRow}>
      <td className={f.name} style={{ paddingLeft: 30 }} title="Paid when the order is taken: the month's new orders times the deposit %, measured over the last 3 finished months.">Deposits</td>
      {autoCells((m, r) => (
        <>
          {autoFigure(r.depositSen)}
          <td className={f.pctCell}>
            <PercentBox bp={driverOf(m).depositBp} impliedBp={r.depositBp} label={`${m} deposit percent`} cellKey={`${m} Deposit %`} auto
              title="% of the month's new orders paid as a deposit" onCommit={(bp) => setDriver(m, 'depositBp', bp == null ? null : Math.min(bp, 10_000))} />
          </td>
        </>
      ))}
    </tr>,
    autoRow('auto:booked', 'Booked this month so far', 'What the books already took this month from orders taken before it.', (r) => r.bookedSen),
    autoRow('auto:due', 'Orders due this month', "The balances of the open orders whose delivery date is in the month (a date passed without delivery counts this month).", (r) => r.datedSen),
    <tr key="auto:undated" data-row="auto:undated" className={f.driverRow}>
      <td className={f.name} style={{ paddingLeft: 30 }} title="Each month, a share of what the orders with no delivery date owe, measured over the last 3 finished months.">No delivery date</td>
      {autoCells((m, r) => (
        <>
          {autoFigure(r.undatedSen)}
          <td className={f.pctCell}>
            <PercentBox bp={driverOf(m).undatedBp} impliedBp={r.undatedBp} label={`${m} no delivery date percent`} cellKey={`${m} No delivery date %`} auto
              title="% of what the orders with no delivery date owe that comes in this month" onCommit={(bp) => setDriver(m, 'undatedBp', bp == null ? null : Math.min(bp, 10_000))} />
          </td>
        </>
      ))}
    </tr>,
    autoRow('auto:new-balances', "New orders' balances", "The rest of the forecast's own new orders, by the usual time from order to delivery.", (r) => r.newOrdersBalanceSen),
    <tr key="auto:sales" data-row="auto:sales" className={f.totalRow}>
      <td className={f.name}>Sales worked out</td>
      {autoCells((m, r) => {
        const typedSales = salesTyped(grid[m] ?? {}, accounts);
        return (
          <>
            <td className={`${f.cell} ${typedSales ? f.avgCell : ''}`} title={typedSales ? TYPED_SALES_TITLE : undefined}>{fmtSenPlain(r.revenueSen)}</td>
            <td className={f.pctCell} />
          </>
        );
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
        <ForecastPerformance grid={grid} sup={sup} accounts={accounts} blocks={blocks} today={mytMonth()} onSubtitle={setPerformanceSubtitle} cols={cols} />
      </>
    );
  }

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={sheet} fileBase={firstMonth && lastMonth ? `forecast-pnl-${firstMonth}-to-${lastMonth}` : 'forecast-pnl'} />
      </ReportHeaderActions>
      {basisBar}
      {toast.node}
      <div className={f.bar} role="toolbar" aria-label="Forecast tools">
        <span className={f.barLabel}>Add month</span>
        <select className={f.select} value={picked} onChange={(e) => setPick(e.target.value)} aria-label="Month to add">
          {choices.map((m) => <option key={m} value={m}>{monthFull(m)}</option>)}
          <option value={OTHER}>Other…</option>
        </select>
        {picked === OTHER && (
          <input type="month" className={f.monthInput} value={otherMonth} onChange={(e) => setOtherMonth(e.target.value)} aria-label="Other month to add" />
        )}
        <button type="button" className={f.btn} onClick={add}><Plus size={13} strokeWidth={2.5} aria-hidden />Add month</button>
        <span className={f.hint}>A new month inherits the % of the month before.</span>
        <span className={f.grow} />
        <button type="button" className={f.toggle} onClick={() => setHideEmpty((h) => !h)}>{hideEmpty ? 'Show empty lines' : 'Hide empty lines'}</button>
        {dirty && <span className={f.unsaved}>Unsaved changes</span>}
        <button type="button" className={`${f.save} ${dirty ? '' : f.saveIdle}`} onClick={doSave} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>
      </div>
      {refusal && <p role="alert" className={f.alert}>{refusal.message}</p>}
      {q.data.auto && !q.data.auto.ok && <p className={f.empty}>The months could not be worked out ({q.data.auto.reason}). Only what is typed shows.</p>}
      {months.length === 0 && <p className={f.empty}>No month yet — pick one above and press Add month.</p>}
      {months.length > 0 && (
        <div className={f.card}>
          <div className={f.scroll}>
            <table className={cols.tableClass}>
              {cols.colgroup(months)}
              <thead>
                <tr>
                  <th className={`${f.name} ${f.nameHead}`} rowSpan={2}>Account{cols.handle('acc')}</th>
                  {months.map((m) => {
                    const worked = horizon.has(m);
                    const typedHere = own(grid, m) || own(sup, m) || own(drivers, m);
                    return (
                      <th key={m} colSpan={2} className={f.th}>
                        <span className={f.monthHead}>
                          <span>{monthLabel(m)}</span>
                          {worked && (
                            <label className={f.autoTick} title={AUTO_TITLE}>
                              <input type="checkbox" checked={autoFill[m] !== false} onChange={(e) => setAuto(m, e.target.checked)} aria-label={`Work out ${monthLabel(m)}`} />
                              Auto
                            </label>
                          )}
                          {typedHere && (
                            <button type="button" className={f.remove} onClick={() => removeMonth(m)} aria-label={`${worked ? 'Clear' : 'Remove'} ${monthLabel(m)}`}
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
              <tbody>
                {autoRows()}
                {blocks.map((b) => (
                  <Fragment key={b.key}>
                    <tr data-row={`block:${b.key}`} className={f.blockRow}><td colSpan={colSpan} className={f.name}>{b.title}</td></tr>
                    {visibleRows(b).map((r) => r.kind === 'category' ? (
                      <tr key={r.id} data-row={r.id} className={f.catRow}>
                        <td className={f.name} style={{ paddingLeft: 12 + (r.depth - 1) * 18 }}>
                          <button type="button" onClick={() => setClosed((c) => ({ ...c, [r.id]: !c[r.id] }))} aria-label={`${closed[r.id] ? 'Open' : 'Close'} ${r.label}`} className={f.chevron}>{closed[r.id] ? '▸' : '▾'}</button>
                          {r.label}
                        </td>
                        {months.map((m) => {
                          const v = amountOf(m, r.codes);
                          return (
                            <Fragment key={m}>
                              <td className={f.cell}>{fmtSenPlain(v)}</td>
                              <td className={f.pctCell}>{pctOfSales(v, figures[m]?.salesSen ?? 0)}</td>
                            </Fragment>
                          );
                        })}
                      </tr>
                    ) : (
                      <Fragment key={r.id}>
                        {accountRow(r)}
                        {supplierRows(r)}
                      </Fragment>
                    ))}
                    <TotalRow id={`total:${b.key}`} label={`TOTAL ${b.title.toUpperCase()}`} sen={(m) => blockTotal(b.key, m)} />
                    {after(b.key)}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className={`${f.note} ${f.gridFoot}`}><span>{NOTE}</span>{cols.reset}</div>
        </div>
      )}
    </>
  );
}
