// ----------------------------------------------------------------------------
// ForecastActual — the Forecast P&L's Actual (owner 2026-09-21: 照 P&L 现在那棵树
// 一行一个户口填 … 按采购户口填 % … 我可以填 percentage 反推 amount, 也可以填 amount
// 反推 percentage 是吗 — 两个都可以，做). A planning grid: months across, the P&L's
// own accounts down, on the P&L's layout. A sales line takes an amount; every
// other line a % OR an amount — key one and the other box shows what it
// implies, in grey. A % is of the month's sales, except on a purchase line,
// whose % is of its OWN group's sales (owner 2026-09-29: purchase of bedding
// 应该是根据回他的 sales 的 amount 算，而不是 total sales). The arithmetic is
// vendor/shared/forecast-pnl.ts, the server's copy byte for byte. A new month
// inherits the previous month's percentages and starts its amounts blank. Save
// is the whole grid in ONE PUT, every month and department of it whatever is on
// the screen: a refused save names the cell and goes to it, and nothing is kept.
// Nothing here touches the books.
//
// A purchase line is shared out to its suppliers by what was bought from each
// over the last 3 finished months (owner 2026-12-21: 要，自动填): its arrow opens
// them, adding up to the line. Where they are typed (All departments), it opens
// every supplier that billed the line lately, an Add supplier picker and Other
// too; RM or % typed for one, like the line itself, stands in place of its part,
// the others keep theirs, and the line is their sum that month. Closed by
// default; a line with a supplier typed stands open.
//
// Worked out by itself (owner 2026-12-18: 我希望他是自动算的, every rule
// confirmed, then 做): from this month on, a month the server works out shows
// its figures under what is typed (vendor/shared/forecast-auto.ts): the sales
// from the orders, part by part in "How sales are worked out", every other line
// from the last 3 finished months. New orders, the deposit % and the
// no-delivery-date % are typed over there like any line; Auto on a month's head
// switches it off. A supplier's rebates follow what is bought from it that month
// (owner 2026-12-28), typed or shared out above. A company that sells in its
// showrooms takes the sales typed for each place on Performance as its new orders
// (the same day), a month switched off its sales from them alone.
//
// By department (owner 2026-12-21: 然后actual P&L 也要有department P&L，总之
// forecast performance P&L有的actual这里也要有哦): All departments, the departments
// added up, or one department's part of every line with the charges between
// departments, split as the Department P&L's Actual split the last 3 finished
// months (forecastActualView.ts). A figure typed on a department is that
// department's and counts in the company's, so in every report that reads the
// forecast; typed on All departments it is the company's, in place of theirs on
// that line once that is agreed to (forecastReplaceAsk.ts). The suppliers, Auto
// and how the sales are worked out are the whole company's: shown on a
// department, changed on All departments. Someone who may not write sees the
// figures and no box.
//
// Actual beside the forecast (owner 2026-12-22: 「我发现我有一点难做actual pnl 和
// forecast PNL compare，especially month-by-month」, then 「做」): By month, each month gone
// by shows its Actual, the forecast kept for it (rebuilt from the books where none was
// kept) and the difference, this month its Actual so far; a purchase line's suppliers as
// billed. Actual is read-only; the switch Actual beside turns them off (forecastCompare.ts).
//
// A month gone by is typed too (owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」):
// its lines, a department's part, a purchase line's suppliers, on its Forecast column.
// What is typed is kept apart (the draft's `past`) and stands over the forecast kept for
// the month, which stays under it: emptied, a box is back at the kept figure. The switch
// Auto and how the sales are worked out are the running months' alone.
//
// A box is named `month code [department or supplier] kind`, or `month driver`;
// the Performance view's names do not start with their month.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { useSaveForecast, type ForecastResponse, type ForecastSupplier, type useForecastActualDepartments } from '../../vendor/scm/lib/forecast-queries';
import {
  LINE_ID, NO_PURCHASES, OTHER_SUPPLIER, isAmountCell, isPurchaseAccount, isSalesAccount, nextMonth, ownOf,
  type DepartmentMonth, type ForecastAccount, type ForecastBlockKey, type ForecastCell, type SupplierFigure,
} from '../../vendor/shared/forecast-pnl';
import { NO_DRIVERS, effectiveForecast, type AutoRevenueMonth, type ForecastDrivers } from '../../vendor/shared/forecast-auto';
import { NO_SHARES, anyTyped, followsSales, type PastAt, type PastTyped } from '../../vendor/shared/forecast-past';
import { DeptLinesPanel } from './DepartmentPnlLines';
import { ForecastGridBox } from './ForecastGridBox';
import { ForecastSheet } from './ForecastSheet';
import { SourcePanel, linesBehind, sourceRow, tableSources } from './ForecastSource';
import { useForecastDepartment, type ForecastTools, type useUnread } from './ForecastTools';
import {
  actualByDepartment, companyAlone, fmtBp, keptAt, lineBoxes, lineTitle, pastSupplierTitle, pastTitle, supplierHow, supplierTitle, windowName, workedOut, workedSales,
} from './forecastActualView';
import { COMPARE_LEGEND, DIFFERENCE_TITLE, actualKey, columnOf, compareColumns, keptTitle, pastMonths } from './forecastCompare';
import {
  draftToSave, figuresAt, onGrid, typedIn, withAuto, withCellUnder, withDriver, withLineTyped, withMonthAdded, withPast, withoutMonth, withoutPast,
  type ForecastDraft, type TypedFigures,
} from './forecastDraft';
import {
  ALL_DEPARTMENTS, ASK_A_NUMBER, departmentChoices, departmentHint, pctOfSales, performanceOn, viewOf, type BoxKind, type MonthView, type PerformanceOn,
} from './forecastPerformanceView';
import { printingOf, type PrintedLine, type PrintedMonth } from './forecastPrinted';
import { useReplaceAsk, type Replacing } from './forecastReplaceAsk';
import type { ForecastBlock } from './forecastRows';
import { TOTAL, forecastColumns, forecastTableRows, groupsOver, lineCells, monthsWithin } from './forecastTable';
import { ColumnLegend } from './reports/ColumnLegend';
import { fmtPctBeside, type GridRow, type GridValue } from './reports/FinanceGrid';
import { ReportMessage, ReportSwitch } from './reports/reportParts';
import { monthName } from './reports/statementColumns';
import { useForecastCompare } from './useForecastCompare';
import type { ForecastGridState } from './useForecastGrid';
import type { LayoutMoves } from './reports/useLayoutMoves';
import f from './reports/Forecast.module.css';

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'That was not accepted.');
const monthFull = (m: string): string =>
  new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const rateTitle = (a: ForecastAccount, bp: number | null): string =>
  `${bp === null ? '%' : `${fmtBp(bp)}%`} of ${a.basis && a.basis.length > 0 ? `this line's own sales: ${a.basis.join(' + ')}` : "the month's sales"}`;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTHS_TO_PICK = 6;
const monthsToAdd = (last: string | undefined, current: string): string[] => {
  const out: string[] = [];
  let m = last && last >= current ? nextMonth(last) : current;
  for (let i = 0; i < MONTHS_TO_PICK; i += 1) { out.push(m); m = nextMonth(m); }
  return out;
};
const OTHER = 'other';
const ORDERS_TAKEN = 'The orders taken this month, drafts and cancelled ones left out.';
const SALES_BOOKED = "The month's sales in the books.";
const BILLED = { named: 'What it billed the line this month.', other: 'The rest of the line: what no supplier billed (a journal, the stock).' } as const;
const NOT_LISTED = 'What the books hold here on no line of the forecast: an account it does not list (inactive, or a header account), or a figure no account carries.';

const CELL_RE = /^(\d{4}-\d{2}(?: [^\s:]+){0,2}?(?: amount| percent)?)(?=:|$)/;
/** The box a refused save names ("2026-10 900-T003 amount") and what the server says of it. */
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

type SupplierRow = { id: string; name: string };
const OTHER_ROW: SupplierRow = { id: OTHER_SUPPLIER, name: 'Other (new suppliers)' };
const byName = (a: SupplierRow, b: SupplierRow): number => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** The supplier rows open under a purchase line, by name, then Other: the ones
    with a figure in a month shown (kept whatever their status; one the list no
    longer knows is named as such) and, where they are typed, the active
    suppliers that billed the line lately, the ones added here (`added`, null
    where nothing is typed) and Other. */
export function supplierRowsFor(code: string, list: readonly ForecastSupplier[], withFigure: ReadonlySet<string>, added: readonly string[] | null): SupplierRow[] {
  const byId = new Map(list.map((s) => [s.id, s]));
  const toType = added ? [...list.filter((s) => s.active && s.recent.includes(code)).map((s) => s.id), ...added] : [];
  const ids = [...new Set([...withFigure, ...toType])].filter((id) => id !== OTHER_SUPPLIER);
  const rows = ids.map((id) => ({ id, name: byId.get(id)?.name ?? `Unknown supplier (${id})` })).sort(byName);
  return added || withFigure.has(OTHER_SUPPLIER) ? [...rows, OTHER_ROW] : rows;
}

const noteOf = (window: readonly string[], bought: readonly string[], performance: PerformanceOn | null): string => 'From this month on, every month is worked out by itself: its sales from the orders (How sales are worked out), '
  + 'the cost of goods, commission and merchandise at their share of the sales over the last 3 finished months, a supplier’s rebates by its terms on what is bought from it that month, every other line at its 3-month average. '
  + `Whatever is typed wins, a line or a driver; untick Auto on a month to keep it to what is typed${performance === 'places' ? ' (its sales still follow those typed for the places on Performance)' : ''}. `
  + 'Sales lines take an amount; every other line takes a % of that month’s sales — a purchase line, of its own group’s sales — or an amount. '
  + 'Type in either box: the one you typed is kept and the other shows what it implies, in grey. '
  + `A purchase line is shared out to its suppliers by what was bought from each over ${windowName(bought)} (the arrow in front of it opens them), and the Cash Flow pays each after its payment term. `
  + 'RM or % typed for a supplier stands in place of its part, the others keep theirs, and the line is their sum that month. '
  + `By department: every line is split as the Department P&L’s Actual split it over ${windowName(window)}, and the departments charge each other at its rates. `
  + 'A figure typed on a department is that department’s and counts in the company’s; typed on All departments it is shared out, in place of what single departments have typed on the line (it asks first). '
  + 'Subtotals, gross profit and net profit follow the P&L’s layout. Click a figure, or the i beside a box, for where it comes from. '
  + 'By month, Actual stands beside the forecast: each month gone by as its Actual (the P&L’s; on a department, the Department P&L’s), '
  + 'the forecast kept for it on its 1st (rebuilt from the books and the orders as they stood that day where none was kept) and Actual less the forecast; '
  + 'a figure typed on a month gone by stands in place of the kept one, in the side-by-side P&L and on the Dashboard too, and emptied it is the kept one again; '
  + 'this month’s Actual so far; a purchase line’s suppliers as billed. Switch Actual beside off to see the forecast alone. '
  + 'Nothing here posts to the books.';
const WORDS = 'targets per account on the P&L’s layout';
const SUM_TITLE = 'The sum of its suppliers this month.';
const SUM_BOX_TITLE = `${SUM_TITLE} Empty what is typed for a supplier to type the line itself.`;
const SUM_PART_TITLE = 'Its part of the suppliers’ sum this month. The suppliers are typed on All departments.';
const COMPANY_HINT = 'Months, suppliers and how the sales are worked out are the whole company’s: change them on All departments.';
const WHOLE_HINT = 'Whole range only shows: pick By month to type.';
const NEW_ORDERS_TITLE = {
  performance: "The month's new orders: the Performance view's sales (the fairs' forecasts, or what is typed there).",
  places: "The month's new orders: the Performance view's sales, what is typed there for a showroom or Exhibition, or its orders' average over the last 3 finished months.",
  average: "The month's new orders: the average of the last 3 finished months' orders.",
} as const;
const AUTO_HOW = {
  deposits: "Paid when the order is taken: the month's new orders times the deposit %, measured over the last 3 finished months.",
  depositRate: "of the month's new orders paid as a deposit.",
  booked: 'What the books already took this month from orders taken before it.',
  due: 'The balances of the open orders whose delivery date is in the month (a date passed without delivery counts this month).',
  undated: 'Each month, a share of what the orders with no delivery date owe, measured over the last 3 finished months.',
  undatedRate: 'of what the orders with no delivery date owe comes in this month.',
  balances: "The rest of the forecast's own new orders, by the usual time from order to delivery.",
} as const;
const TYPED_SALES_TITLE = 'The sales typed on the lines below stand for this month.';
const PAST_SALES_TITLE = 'Sales are typed on the lines below: each stands in place of its own part of this.';
const AUTO_TITLE = 'Worked out by itself under what is typed. Untick to keep the month to what is typed.';

type DriverKey = keyof ForecastDrivers;
const DRIVERS: Record<DriverKey, { row: string; cell: string; label: string; kind: BoxKind }> = {
  newOrdersSen: { row: 'New orders', cell: 'New orders', label: 'new orders amount', kind: 'amount' },
  depositBp: { row: 'Deposit %', cell: 'Deposit %', label: 'deposit percent', kind: 'percent' },
  undatedBp: { row: 'No delivery date %', cell: 'No delivery date %', label: 'no delivery date percent', kind: 'percent' },
};
const isDriver = (name: string): boolean => Object.values(DRIVERS).some((d) => d.cell === name);
const ofActual = (box: string): boolean => /^\d{4}-/.test(box);
const KINDS: readonly string[] = ['amount', 'percent'];
const readName = (box: string): { month: string; driver: string | null; code: string; under: string } => {
  const [month = '', code = '', under = ''] = box.split(' ');
  const rest = box.slice(month.length + 1);
  return isDriver(rest) ? { month, driver: rest, code: '', under: '' } : { month, driver: null, code, under: KINDS.includes(under) ? '' : under };
};

const linesOf = <L extends { code: string }>(months: readonly string[], lines: (m: string) => readonly L[]): ReadonlyMap<string, ReadonlyMap<string, L>> =>
  new Map(months.map((m) => [m, new Map(lines(m).map((l) => [l.code, l]))]));
const goTo = (el: HTMLInputElement | undefined) => {
  if (typeof el?.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
  el?.focus();
};

type Props = {
  read: ForecastResponse;
  typed: ForecastDraft;
  grid: ForecastGridState;
  blocks: readonly ForecastBlock[];
  arrange: LayoutMoves;
  split: ReturnType<typeof useForecastActualDepartments>;
  tools: ForecastTools;
  unread: ReturnType<typeof useUnread>;
  say: (text: string) => void;
};

export function ForecastActual({ read, typed, grid, blocks, arrange, split: splitRead, tools, unread, say }: Props) {
  const save = useSaveForecast();
  const ask = useReplaceAsk();
  const canType = useAuth().can('scm.payment_voucher.write');
  const [pick, setPick] = useState('');
  const [otherMonth, setOtherMonth] = useState('');
  const [refusal, setRefusal] = useState<{ message: string; unread: string | null } | null>(null);
  const [goal, setGoal] = useState<{ box: string; month: string; dept: string } | null>(null);
  const { accounts } = read;
  const purchases = read.purchases ?? NO_PURCHASES;
  const { change } = grid;

  const inputs = read.auto?.ok === true ? read.auto.inputs : null;
  const horizon = useMemo(() => new Set(inputs?.horizon ?? []), [inputs]);
  const today = todayMyt();
  const current = today.slice(0, 7);
  const base = useMemo(() => effectiveForecast(typed.grid, typed.autoFill, typed.drivers, inputs, accounts, typed.sup, purchases), [typed, inputs, accounts, purchases]);
  const held = useMemo(() => [...new Set([typed.grid, typed.sup, typed.departments].flatMap((g) => Object.keys(g)).concat([...horizon]))].sort(), [typed, horizon]);
  const months = useMemo(() => held.filter((m) => m >= current), [held, current]);

  const shares = splitRead.data?.departments ?? null;
  const byDept = useMemo(() => (shares ? actualByDepartment(held, base, typed, inputs, accounts, purchases, shares) : null), [held, base, typed, inputs, accounts, purchases, shares]);
  const choices = useMemo(() => departmentChoices(Object.values(byDept?.months ?? {}), []), [byDept]);
  const { dept, label: deptLabel, asked, choose } = useForecastDepartment(choices);
  const all = dept === ALL_DEPARTMENTS;
  const editable = canType && all;
  const waiting = !shares && (asked || [typed.departments, typed.past.departments].some((g) => Object.keys(g).length > 0));
  const views = useMemo<Record<string, MonthView | undefined>>(
    () => Object.fromEntries(held.map((m) => [m, byDept ? viewOf(byDept.months[m]!, dept) : companyAlone(m, base, typed, accounts, purchases)])),
    [held, byDept, dept, base, typed, accounts, purchases],
  );
  const shown = useMemo(() => monthsWithin(months, tools.from, tools.to), [months, tools.from, tools.to]);
  const ran = useMemo(() => new Set(held.filter((m) => m < current && typedIn(typed, m))), [held, current, typed]);
  const split = useMemo<PastAt>(() => ({ accounts, follows: followsSales(inputs), shares: shares ?? NO_SHARES, purchases }), [accounts, inputs, shares, purchases]);
  const beside = useForecastCompare({ current, today, from: tools.from, to: tools.to, byMonth: tools.mode === 'months', ahead: shown, ran, since: typed.past, dept, split, live: views });
  const compared = beside.shows;
  const printing = useMemo(() => printingOf(blocks, null), [blocks]);
  const table = useMemo<Record<string, PrintedMonth | undefined>>(
    () => Object.fromEntries(Object.entries({ ...views, ...beside.views }).map(([key, v]) => [key, v && printing.month(v)])),
    [views, beside.views, printing],
  );
  const linesAt = useMemo(() => linesOf(Object.keys(table), (k) => table[k]?.lines ?? []), [table]);
  const companyAt = useMemo(() => {
    const monthAt = (m: string): Pick<DepartmentMonth['total'], 'lines'> | undefined => (byDept ? (beside.forecasts.get(m)?.now ?? ownOf(byDept.months, m))?.total : beside.views[m] ?? views[m]);
    return linesOf([...new Set([...held, ...beside.forecasts.keys()])], (m) => monthAt(m)?.lines ?? []);
  }, [held, byDept, views, beside.views, beside.forecasts]);
  const backAt = useMemo(() => new Map([...beside.forecasts].flatMap(([m, { now, kept }]) => (now && kept ? [[m, keptAt(kept, now.total.salesSen, split)] as const] : []))), [beside.forecasts, split]);
  const autoMonths = useMemo(
    () => new Map((base.revenue?.months ?? []).filter((r) => base.autoMonths.includes(r.month) || ownOf(inputs?.typedSales, r.month) !== undefined).map((r) => [r.month, r] as const)),
    [base, inputs],
  );
  const timedSales = byDept?.timedSales ?? base.timedSales;
  const rebates = byDept?.rebates ?? base.rebates;
  const workedAt = useMemo(
    () => new Map(inputs ? [...autoMonths].map(([m, r]) => [m, base.autoMonths.includes(m)
      ? workedOut(r.revenueSen, views[m]?.salesSen ?? 0, inputs.profile, rebates[m] ?? [], inputs.window, accounts)
      : workedSales(r.revenueSen, ownOf(inputs.typedSales, m) ?? {}, accounts)] as const) : []),
    [inputs, base, autoMonths, views, rebates, accounts],
  );

  const gone = (key: string): boolean => key < current && columnOf(key).kind === 'forecast';
  const since = (m: string): PastTyped => figuresAt(typed.past, m);
  const keptOf = (m: string) => beside.forecasts.get(m)?.kept ?? null;
  const typedAt = (m: string): PastTyped => (gone(m) && (keptOf(m) || anyTyped(since(m))) ? since(m) : figuresAt(typed, m));
  const typeOn = (m: string, to: <T extends TypedFigures>(t: T) => T) => change((d) => (gone(m) ? withPast(d, m, keptOf(m) !== null, to) : to(d)));
  const salesTypedOn = (m: string): boolean => accounts.some((a) => isSalesAccount(a) && [since(m).lines, since(m).departments].some((x) => a.code in x));

  const clearTool = (m: string, verb: string, title: string, clear: (d: ForecastDraft) => ForecastDraft): ReactNode => (
    <button type="button" className={f.remove} onClick={() => { unread.drop(m); change(clear); }} aria-label={`${verb} ${monthName(m)}`} title={title}>
      <X size={10} strokeWidth={2.5} aria-hidden />
    </button>
  );
  const monthTools = (m: string): ReactNode => {
    if (gone(m)) return editable && anyTyped(since(m)) ? clearTool(m, 'Clear', 'Clear what is typed on this month: back to its forecast as it was (on Save)', (d) => withoutPast(d, m)) : null;
    const worked = horizon.has(m);
    const clears = editable && typedIn(typed, m);
    if (!worked && !clears) return null;
    return (
      <>
        {worked && (
          <label className={f.autoTick} title={AUTO_TITLE}>
            <input type="checkbox" checked={typed.autoFill[m] !== false} disabled={!editable} aria-label={`Work out ${monthName(m)}`}
              onChange={(e) => { const on = e.target.checked; change((d) => withAuto(d, m, on, m in (grid.saved?.autoFill ?? {}))); }} />
            Auto
          </label>
        )}
        {clears && clearTool(m, worked ? 'Clear' : 'Remove', worked ? 'Clear what is typed in this month (on Save)' : 'Remove this month (on Save)', (d) => withoutMonth(d, m, worked))}
      </>
    );
  };
  const { columns, scopes } = compared
    ? compareColumns({ past: beside.past, ahead: shown, current, today, showPct: tools.showPct, typing: canType, tools: monthTools })
    : forecastColumns({ months: shown, mode: tools.mode, showPct: tools.showPct, typing: canType, tools: monthTools });
  const cols = [...new Set([...scopes.values()].flat())];
  const live = (key: string): boolean => key === TOTAL || (columnOf(key).kind === 'forecast' && key >= current);
  const onScreen = [...(compared ? beside.past.map((p) => p.month) : []), ...shown];
  const autoAt = new Map<string, AutoRevenueMonth>([...autoMonths, ...(compared ? beside.revenue : [])]);

  const lineOf = (m: string, code: string): PrintedLine | undefined => linesAt.get(m)?.get(code);
  const salesOf = (m: string): number => table[m]?.salesSen ?? 0;
  const basisOf = (m: string, a: ForecastAccount): number => lineOf(m, a.code)?.basisSen
    ?? (a.basis && a.basis.length > 0 ? a.basis.reduce((s, code) => s + (companyAt.get(m)?.get(code)?.amountSen ?? 0), 0) : salesOf(m));
  const left = Object.keys(unread.unread).filter(ofActual);
  const leftOn = new Set(left.map((box) => readName(box).code));
  const supplierList = read.supplierList ?? [];
  const averagedOver = shares?.months ?? inputs?.window ?? [];
  const sources = tableSources({
    basis: 'actual', dept, label: deptLabel, scopes, views: table, between: shares?.between ?? [], averaged: `Its monthly average over ${windowName(averagedOver)}.`, averagedOver,
    teams: splitRead.data?.teams ?? [], lines: shares?.lines ?? {},
  });
  const forLive = (detail: GridRow['detail']): GridRow['detail'] => (detail ? (key, close) => (live(key) ? detail(key, close) : null) : detail);
  const teamPaid = (team: string, sen: number): number => {
    const code = sources.teams.list.find((t) => t.key === team)?.code;
    return code ? printing.sen(LINE_ID.account(code), sen) : sen;
  };
  const teamPartsAt = (key: string): Record<string, number> => {
    if (!table[key]) return {};
    const { kind, month } = columnOf(key);
    if (kind === 'forecast') return sources.teams.parts(key);
    const got = Object.fromEntries(Object.entries(beside.teams(actualKey(month)) ?? {}).map(([team, sen]) => [team, teamPaid(team, sen)]));
    if (kind === 'actual') return got;
    const f = sources.teams.parts(month);
    return Object.fromEntries([...new Set([...Object.keys(got), ...Object.keys(f)])].map((t) => [t, (got[t] ?? 0) - (f[t] ?? 0)] as const));
  };
  const othersAt = (block: ForecastBlockKey) => (key: string): number => (columnOf(key).kind === 'forecast' || !table[key] ? 0 : beside.others(actualKey(columnOf(key).month))[block] ?? 0);
  const apart = (block: ForecastBlockKey): { first: GridRow[]; last: GridRow[] } => {
    const sen = othersAt(block);
    if (!cols.some((k) => sen(k) !== 0)) return { first: [], last: [] };
    return {
      first: [],
      last: [{ id: `others:${block}`, label: 'Not on a forecast line', ...lineCells(scopes, sen, salesOf, (k) => (sen(k) === 0 ? null : { sen: sen(k), look: null, title: NOT_LISTED, boxes: null })) }],
    };
  };

  const showBox = (box: string) => {
    const { month, driver, code, under } = readName(box);
    const own = (shares?.columns ?? []).some((c) => c.key === under);
    for (const id of driver ? ['auto'] : groupsOver(blocks, code)) tools.fold.toggle(id, false);
    if (code && !leftOn.has(code) && !onScreen.some((m) => lineOf(m, code))) grid.setHideEmpty(false);
    if (under && !own) grid.openSuppliers(code, true);
    const at = choices.some((c) => c.value === under) ? under : ALL_DEPARTMENTS;
    tools.reveal(month, at, current);
    setGoal({ box, month, dept: at });
  };
  const goalShows = goal !== null && tools.mode === 'months' && dept === goal.dept && onScreen.includes(goal.month);
  useEffect(() => {
    if (!goal || !goalShows) return;
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[data-cell]')];
    goTo(boxes.find((x) => x.dataset.cell === goal.box) ?? boxes.find((x) => x.dataset.cell?.startsWith(`${goal.box} `)));
    setGoal(null);
  }, [goal, goalShows]);

  const placeOf = (box: string): string => {
    const { month, driver, code, under } = readName(box);
    const account = accounts.find((a) => a.code === code);
    const whose = shares?.columns.find((c) => c.key === under)?.label ?? (under === OTHER_SUPPLIER ? OTHER_ROW.name : supplierList.find((s) => s.id === under)?.name);
    return [monthFull(month), driver ?? (account ? `${code} · ${account.name}` : code), whose].filter(Boolean).join(', ');
  };
  const doSave = () => {
    const box = document.querySelector<HTMLInputElement>('table input[aria-invalid="true"]')?.dataset.cell ?? left[0];
    if (box) {
      say(ASK_A_NUMBER);
      setRefusal({ message: `${placeOf(box)}: ${ASK_A_NUMBER}`, unread: box });
      showBox(box);
      return;
    }
    if (!grid.dirty) { say('Nothing to save'); return; }
    setRefusal(null);
    const body = draftToSave(typed, grid.saved ?? typed, inputs?.current ?? '');
    save.mutate(body, {
      onSuccess: () => {
        const n = Object.keys({ ...body.months, ...body.past?.months }).length;
        grid.setSaved(typed);
        say(`Forecast saved · ${n} ${n === 1 ? 'month' : 'months'}`);
      },
      onError: (e) => {
        const r = refusalOf(e);
        setRefusal({ message: r.message, unread: null });
        if (r.cell) showBox(r.cell);
      },
    });
  };

  const lastMonth = months.at(-1);
  const monthChoices = monthsToAdd(lastMonth, current);
  const picked = pick && (pick === OTHER || monthChoices.includes(pick)) ? pick : (monthChoices[0] ?? '');
  const add = () => {
    const m = (picked === OTHER ? otherMonth : picked).trim();
    if (!MONTH_RE.test(m)) return;
    if (m < current) {
      const reaches = pastMonths(current, `${m}-01`, '').includes(m);
      setRefusal(reaches ? null : { message: `${monthFull(m)} has gone by, and only the last 12 months gone by can be typed.`, unread: null });
      if (!reaches) return;
      tools.reveal(m, ALL_DEPARTMENTS, current);
      setPick('');
      say(`${monthFull(m)} has gone by · type on its Forecast, beside its Actual`);
      return;
    }
    if (onGrid(typed, m)) { setRefusal({ message: `${monthFull(m)} is already on the grid.`, unread: null }); return; }
    const before = held.filter((x) => x < m).at(-1) ?? lastMonth;
    change((d) => withMonthAdded(d, m, before));
    if (monthsWithin([m], tools.from, tools.to).length === 0) tools.setRange('', '');
    setRefusal(null);
    setPick('');
    say(`${monthFull(m)} added · type its sales; every other line kept its %`);
  };

  const cellTyped = (m: string, code: string): ForecastCell | null => (all ? ownOf(typedAt(m).lines, code) ?? null : null);
  const bySuppliers = (m: string, code: string): boolean => lineOf(m, code)?.keyed === 'suppliers';
  const typeOver = (m: string, a: ForecastAccount, by: Replacing['by'], to: Parameters<typeof typeOn>[1]) => {
    const id = LINE_ID.account(a.code);
    const theirs = all && !bySuppliers(m, a.code) ? printing.cells(id, ownOf(typedAt(m).departments, a.code) ?? {}) : {};
    ask({ line: `${a.code} · ${a.name}`, month: m, theirs, columns: shares?.columns ?? [], by: by === null || by === 'supplier' ? by : printing.cell(id, by) }, () => typeOn(m, to));
  };
  const boxesOf = (m: string, code: string) => lineBoxes(lineOf(m, code), bySuppliers(m, code) ? null : cellTyped(m, code));
  const saysOf = (m: string, a: ForecastAccount, typing: boolean): string | null => {
    if (bySuppliers(m, a.code)) return !all ? SUM_PART_TITLE : typing ? SUM_BOX_TITLE : SUM_TITLE;
    const printed = (sen: number | undefined): number => printing.sen(LINE_ID.account(a.code), sen ?? 0);
    const company = companyAt.get(m)?.get(a.code);
    const at = { line: lineOf(m, a.code), dept, cell: cellTyped(m, a.code), cells: ownOf(typedAt(m).departments, a.code) ?? {}, shares, canType: typing };
    const month = beside.past.find((p) => p.month === m);
    const back = backAt.get(m);
    if (month && back) {
      const keptSen = printed(keptOf(m)?.total.lines.find((l) => l.code === a.code)?.amountSen);
      return pastTitle({ ...at, companySen: printed(company?.amountSen), keptSen, backSen: printed(back(a.code)), how: keptTitle({ ...month, typed: false }) });
    }
    const worked = workedAt.get(m)?.(a) ?? null;
    return lineTitle({ ...at, account: a, companySen: printed(company?.systemSen), worked: worked && { ...worked, sen: printed(worked.sen) } });
  };

  const lineAt = (m: string, a: ForecastAccount): GridValue => {
    const line = lineOf(m, a.code);
    const sen = line?.amountSen ?? null;
    const x = boxesOf(m, a.code);
    const says = saysOf(m, a, canType);
    const income = isSalesAccount(a);
    const turned = printing.turned(LINE_ID.account(a.code));
    const pctTitle = [rateTitle(a, line?.bp ?? null), says].filter(Boolean).join('. ');
    const look = x.typed ? 'typed' as const : null;
    if (!canType) return { sen, look, title: a.basis && a.basis.length > 0 ? pctTitle : says, boxes: null };
    const pair = (box: (kind: BoxKind) => ReactNode): GridValue => ({
      sen, look, title: null,
      boxes: <>{box('amount')}{tools.showPct && (income ? <span className={f.share}>{line ? pctOfSales(line.amountSen, salesOf(m)) : ''}</span> : box('percent'))}</>,
    });
    if (line && bySuppliers(m, a.code)) {
      const sums = { amount: fmtSenPlain(line.amountSen), percent: line.bp === null ? '' : fmtPctBeside(line.bp / 100) };
      return pair((kind) => (
        <input type="text" readOnly tabIndex={-1} className={`${f.box} ${kind === 'percent' ? f.pctBox : f.fill} ${f.sumBox}`} value={sums[kind]} title={says ?? undefined}
          aria-label={`${m} ${a.code} ${kind}`} data-cell={`${m} ${a.code} ${kind}`} />
      ));
    }
    return pair((kind) => {
      const name = all ? `${m} ${a.code} ${kind}` : `${m} ${a.code} ${dept} ${kind}`;
      return (
        <ForecastGridBox kind={kind} typed={kind === 'amount' ? x.amountSen : x.bp} shows={kind === 'amount' ? x.shownSen : x.shownBp} counts={x.typed === null} amountOnly={income} turned={turned}
          label={`${m} ${a.code} ${kind}`} cellKey={name} title={kind === 'amount' ? says : pctTitle} unread={ownOf(unread.unread, name) ?? null}
          onType={(c) => typeOver(m, a, c, (d) => withLineTyped(d, m, a.code, dept, c))} onUnread={unread.keep} />
      );
    });
  };

  const plainAt = (key: string, code: string): GridValue => {
    const sen = lineOf(key, code)?.amountSen;
    return sen === undefined ? null : { sen, look: null, title: columnOf(key).kind === 'actual' ? null : beside.says(key, code), boxes: null };
  };
  const estimatesOf = (code: string): Record<string, string> =>
    Object.fromEntries(cols.flatMap((k) => { const text = columnOf(k).kind === 'actual' ? beside.says(k, code) : null; return text ? [[k, text] as const] : []; }));

  const suppliersOpen = (code: string): boolean => ownOf(grid.openLines, code) ?? onScreen.some((m) => bySuppliers(m, code));
  const suppliersAt = (m: string, code: string): SupplierFigure[] => lineOf(m, code)?.bySupplier ?? [];
  const supplierRows = (a: ForecastAccount): GridRow[] => {
    const withFigure = new Set(cols.flatMap((m) => suppliersAt(m, a.code).map((s) => s.supplierId)));
    const suppliers = supplierRowsFor(a.code, supplierList, withFigure, editable ? ownOf(grid.added, a.code) ?? [] : null);
    const turned = printing.turned(LINE_ID.account(a.code));
    const rows = suppliers.map((s): GridRow => {
      const at = (m: string) => suppliersAt(m, a.code).find((x) => x.supplierId === s.id);
      return {
        id: `sup:${a.code}:${s.id}`, label: s.name, screenOnly: !withFigure.has(s.id),
        ...lineCells(scopes, (m) => at(m)?.amountSen ?? 0, (m) => basisOf(m, a), (m) => {
          const fig = at(m);
          const sen = fig?.amountSen ?? null;
          if (!live(m) && !gone(m)) {
            if (sen === null) return null;
            return { sen, look: null, title: columnOf(m).kind === 'actual' ? BILLED[s.id === OTHER_SUPPLIER ? 'other' : 'named'] : beside.says(m, a.code), boxes: null };
          }
          const own = fig !== undefined && fig.keyed !== 'share';
          const look = own ? 'typed' as const : null;
          const says = backAt.has(m) ? pastSupplierTitle({ figure: fig, all, canType: editable }) : supplierTitle({ figure: fig, code: a.code, purchases, all, canType: editable });
          const pctTitle = [rateTitle(a, fig?.bp ?? null), says].filter(Boolean).join('. ');
          if (!editable) return { sen, look, title: fig ? pctTitle : null, boxes: null };
          const box = (kind: BoxKind, value: number | null) => {
            const name = `${m} ${a.code} ${s.id} ${kind}`;
            return (
              <ForecastGridBox kind={kind} typed={fig?.keyed === kind ? value : null} shows={value} counts={!own} amountOnly={false} turned={turned}
                label={`${m} ${a.code} ${s.name} ${kind}`} cellKey={name} title={kind === 'percent' ? pctTitle : says} unread={ownOf(unread.unread, name) ?? null}
                onType={(c) => { grid.openSuppliers(a.code, true); typeOver(m, a, 'supplier', (d) => ({ ...d, sup: withCellUnder(d.sup, m, a.code, s.id, c) })); }} onUnread={unread.keep} />
            );
          };
          return { sen, look, title: null, boxes: <>{box('amount', fig?.amountSen ?? null)}{tools.showPct && box('percent', fig?.bp ?? null)}</> };
        }),
        zeroShows: onScreen.some((m) => at(m)?.amountSen === 0),
        detail: (key, close) => {
          if (!live(key)) return null;
          const own = (scopes.get(key) ?? []).flatMap((m) => { const fig = at(m); return fig ? [{ m, fig }] : []; });
          return own.length === 0 ? null : (
            <SourcePanel title={`${s.name} · ${a.code}`} sub={sources.sub(key)} ask={null} onClose={close} rows={() => own.map(({ m, fig }) =>
              sourceRow({ id: m, month: m, sen: fig.amountSen, account: `${a.code} · ${a.name}`, text: s.name, how: supplierHow({ figure: fig, code: a.code, purchases, all }) }))} />
          );
        },
      };
    });
    if (!editable) return rows;
    const listed = new Set(suppliers.map((s) => s.id));
    const more = supplierList.filter((s) => s.active && !listed.has(s.id));
    return [...rows, {
      id: `sup:${a.code}:add`, label: '', screenOnly: true, cells: {},
      lead: (
        <select className={f.supPick} value="" aria-label={`Add a supplier under ${a.code}`} disabled={more.length === 0} onChange={(e) => { if (e.target.value) grid.addSupplier(a.code, e.target.value); }}>
          <option value="">{more.length === 0 ? 'No other supplier' : 'Add supplier…'}</option>
          {more.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      ),
    }];
  };

  const lineSource = (a: ForecastAccount): GridRow['detail'] => (key, close) => {
    const name = `${a.code} · ${a.name}`;
    const { kind, month } = columnOf(key);
    if (kind === 'actual') {
      const line = lineOf(key, a.code);
      const ask = line ? linesBehind({ basis: 'actual', dept, block: line.block, home: line.home, key: a.code, months: [month], places: null }) : null;
      return ask ? <DeptLinesPanel title={name} sub={`${monthName(month)} · booked`} ask={ask} onClose={close} /> : null;
    }
    if (!live(key)) return null;
    const own = (scopes.get(key) ?? []).flatMap((m) => { const line = lineOf(m, a.code); return line ? [{ m, line }] : []; });
    if (own.length === 0) return null;
    const usual = own.find(({ m, line }) => line.keyed !== 'suppliers' && boxesOf(m, a.code).typed === null);
    return (
      <SourcePanel title={name} sub={sources.sub(key)} onClose={close} ask={usual ? linesBehind({ basis: 'actual', dept, block: usual.line.block, home: usual.line.home, key: a.code, months: averagedOver, places: null }) : null}
        rows={() => own.flatMap(({ m, line }) => (all && line.keyed === 'suppliers'
          ? line.bySupplier.map((s) => sourceRow({
            id: `${m}:${s.supplierId}`, month: m, sen: s.amountSen, account: name, text: s.supplierId === OTHER_SUPPLIER ? OTHER_ROW.name : supplierList.find((x) => x.id === s.supplierId)?.name ?? s.supplierId,
            how: supplierHow({ figure: s, code: a.code, purchases, all }),
          }))
          : [sourceRow({ id: m, month: m, sen: line.amountSen, account: name, how: saysOf(m, a, false) ?? 'Typed.' })]))} />
    );
  };
  const lineRow = (a: ForecastAccount): Omit<GridRow, 'id' | 'label'> => {
    const splits = isPurchaseAccount(a) && (editable || cols.some((m) => suppliersAt(m, a.code).length > 0));
    const open = splits && suppliersOpen(a.code);
    const estimate = estimatesOf(a.code);
    return {
      ...lineCells(scopes, (m) => lineOf(m, a.code)?.amountSen ?? 0, (m) => basisOf(m, a), (m) => (live(m) || gone(m) ? lineAt(m, a) : plainAt(m, a.code))),
      ...(Object.keys(estimate).length > 0 ? { estimate } : {}),
      zeroShows: onScreen.some((m) => lineOf(m, a.code)?.amountSen === 0),
      detail: lineSource(a),
      ...(open ? { under: supplierRows(a) } : {}),
      ...(splits ? {
        lead: (
          <button type="button" className={f.chevron} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the suppliers of ${a.code}`}
            title={open ? 'Hide the suppliers' : 'Show the suppliers'} onClick={() => grid.openSuppliers(a.code, !open)}>{open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}</button>
        ),
      } : {}),
    };
  };

  const driverAt = (m: string, r: AutoRevenueMonth, key: DriverKey, how: string): GridValue => {
    const { cell, label, kind } = DRIVERS[key];
    const own = (ownOf(typed.drivers, m) ?? NO_DRIVERS)[key];
    const worked = key === 'newOrdersSen' ? r.newOrdersSen : key === 'depositBp' ? r.depositBp : r.undatedBp;
    const says = kind === 'percent' ? `${fmtBp(worked)}% ${how}` : how;
    const title = own === null ? says : `Typed. ${says}`;
    const at = { sen: kind === 'amount' ? worked : worked / 100, look: own === null ? null : 'typed' as const };
    if (!live(m)) return { sen: at.sen, look: null, title: `${says} ${beside.says(m, '') ?? ''}`.trim(), boxes: null };
    if (!editable) return { ...at, title, boxes: null };
    const name = `${m} ${cell}`;
    const taken = (c: ForecastCell | null): number | null => (c === null ? null : isAmountCell(c) ? Math.max(c.amtSen, 0) : Math.min(c.bp, 10_000));
    return {
      ...at, title: null,
      boxes: (
        <>
          <ForecastGridBox kind={kind} typed={own} shows={worked} counts amountOnly={kind === 'amount'} turned={false} label={`${m} ${label}`} cellKey={name} title={`${title} Type to replace.`}
            unread={ownOf(unread.unread, name) ?? null} onType={(c) => change((d) => ({ ...d, drivers: withDriver(d.drivers, m, key, taken(c)) }))} onUnread={unread.keep} />
          {kind === 'amount' && tools.showPct && <span className={f.share} />}
        </>
      ),
    };
  };
  const autoOf = (key: string): AutoRevenueMonth[] => (scopes.get(key) ?? []).flatMap((m) => autoAt.get(m) ?? []);
  const besideOf = (actual: ((month: string) => number | null) | null, forecast: (r: AutoRevenueMonth) => number, title: string) => (key: string): GridValue => {
    const { kind, month } = columnOf(key);
    const got = actual ? actual(month) : null;
    if (got === null) return null;
    if (kind === 'actual') return { sen: got, look: null, title, boxes: null };
    const r = autoAt.get(month);
    return r ? { sen: got - forecast(r), look: null, title: DIFFERENCE_TITLE, boxes: null } : null;
  };
  const autoCells = (at: (key: string, months: AutoRevenueMonth[]) => GridValue, aside: ((key: string) => GridValue) | null): GridRow['cells'] =>
    Object.fromEntries([...scopes.keys()].map((key): [string, GridValue] => {
      if (columnOf(key).kind !== 'forecast') return [key, aside ? aside(key) : null];
      const rs = autoOf(key);
      return [key, rs.length > 0 ? at(key, rs) : null];
    }));
  const partRow = (id: string, label: string, how: string, part: (r: AutoRevenueMonth) => number, driver: DriverKey | null, aside: ((key: string) => GridValue) | null): GridRow => ({
    id: `auto:${id}`, label,
    cells: autoCells((key, rs) => (driver && key !== TOTAL ? driverAt(key, rs[0]!, driver, how) : { sen: rs.reduce((s, r) => s + part(r), 0), look: null, title: how, boxes: null }), aside),
    detail: (key, close) => {
      if (!live(key)) return null;
      const rs = autoOf(key).filter((r) => part(r) !== 0);
      if (rs.length === 0) return null;
      const typedIt = (m: string): boolean => driver !== null && (ownOf(typed.drivers, m) ?? NO_DRIVERS)[driver] !== null;
      return <SourcePanel title={label} sub={sources.sub(key)} ask={null} onClose={close} rows={() => rs.map((r) => sourceRow({ id: r.month, month: r.month, sen: part(r), how: typedIt(r.month) ? 'Typed.' : how }))} />;
    },
  });
  const rateRow = (id: string, driver: DriverKey, how: string): GridRow =>
    ({ id: `auto:${id}`, label: DRIVERS[driver].row, isPct: true, cells: autoCells((key, rs) => (key === TOTAL ? null : driverAt(key, rs[0]!, driver, how)), null) });
  const salesBooked = (m: string): number | null => table[actualKey(m)]?.salesSen ?? null;
  const source: GridRow | null = inputs && cols.some((m) => autoAt.has(m)) ? {
    id: 'auto', label: all ? 'How sales are worked out' : 'How sales are worked out (whole company)', totalLabel: 'Sales worked out', kind: 'block',
    cells: autoCells((key, rs) => {
      const replaced = gone(key) ? salesTypedOn(key) : live(key) && key !== TOTAL && !(key in timedSales);
      return { sen: rs.reduce((s, r) => s + r.revenueSen, 0), look: replaced ? 'average' : null, title: replaced ? (gone(key) ? PAST_SALES_TITLE : TYPED_SALES_TITLE) : live(key) ? null : beside.says(key, ''), boxes: null };
    }, besideOf(salesBooked, (r) => r.revenueSen, SALES_BOOKED)),
    kids: [
      partRow('new-orders', DRIVERS.newOrdersSen.row, NEW_ORDERS_TITLE[inputs.newOrdersFrom], (r) => r.newOrdersSen, 'newOrdersSen', besideOf(beside.newOrders, (r) => r.newOrdersSen, ORDERS_TAKEN)),
      rateRow('deposit-rate', 'depositBp', AUTO_HOW.depositRate),
      partRow('deposits', 'Deposits', AUTO_HOW.deposits, (r) => r.depositSen, null, null),
      partRow('booked', 'Booked this month so far', AUTO_HOW.booked, (r) => r.bookedSen, null, null),
      partRow('due', 'Orders due this month', AUTO_HOW.due, (r) => r.datedSen, null, null),
      rateRow('undated-rate', 'undatedBp', AUTO_HOW.undatedRate),
      partRow('undated', 'No delivery date', AUTO_HOW.undated, (r) => r.undatedSen, null, null),
      partRow('new-balances', "New orders' balances", AUTO_HOW.balances, (r) => r.newOrdersBalanceSen, null, null),
    ],
  } : null;

  const performance = performanceOn(read);
  const selling = dept === shares?.selling;
  const sheetMonths = compared && shown.length === 0 ? beside.past.map((p) => p.month) : shown;
  const rows = sheetMonths.length === 0 || waiting ? [] : forecastTableRows({
    dept: all ? null : { name: deptLabel ?? dept, selling },
    scopes, views: table, blocks, showCodes: tools.showCodes, source, ...sources,
    groupDetail: (block, title, codes) => forLive(sources.groupDetail(block, title, codes)),
    chargeDetail: (id, title) => forLive(sources.chargeDetail(id, title)),
    teams: { ...sources.teams, detail: (team, label) => forLive(sources.teams.detail(team, label)), parts: teamPartsAt },
    shows: (code) => !grid.hideEmpty || leftOn.has(code) || cols.some((m) => lineOf(m, code) !== undefined),
    line: lineRow,
    figure: () => null,
    apart,
  });

  const unsplit = splitRead.isError ? `The departments could not be read: ${errText(splitRead.error)}` : 'Reading the last 3 months’ P&L for the departments…';
  const alert = refusal && (refusal.unread === null || refusal.unread in unread.unread) ? refusal.message : null;
  return (
    <ForecastSheet
      title="Forecast P&L" view={performance ? 'Actual' : null} words={WORDS} fileBase="forecast-pnl" salesSub="forecast, by sales invoices" tools={tools} arrange={arrange} blocks={blocks}
      department={{ dept, label: deptLabel, selling, choices, choose, hint: shares ? [departmentHint(dept, canType), canType && !all ? 'It counts in All departments and in every report that reads this forecast.' : ''].filter(Boolean).join(' ') : unsplit }}
      every={months} months={sheetMonths} views={table} columns={columns} rows={rows} split={shares} note={noteOf(averagedOver, purchases.months, performance)}
      extra={(
        <>
          {beside.offered && <ReportSwitch on={beside.on} onChange={beside.setOn}>Actual beside</ReportSwitch>}
          <button type="button" className={f.toggle} onClick={() => grid.setHideEmpty((h) => !h)}>{grid.hideEmpty ? 'Show empty lines' : 'Hide empty lines'}</button>
        </>
      )}
      bar={(
        <>
          {canType && (
            <div className={f.bar} role="toolbar" aria-label="Forecast tools">
              {editable ? (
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
              ) : <span className={f.hint}>{COMPANY_HINT}</span>}
              {tools.mode === 'single' && shown.length > 1 && <span className={f.hint}>{WHOLE_HINT}</span>}
              <span className={f.grow} />
              {grid.dirty && <span className={f.unsaved}>Unsaved changes</span>}
              <button type="button" className={`${f.save} ${grid.dirty ? '' : f.saveIdle}`} onClick={doSave} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>
            </div>
          )}
          {alert && <p role="alert" className={f.alert}>{alert}</p>}
          {read.auto && !read.auto.ok && <p className={f.empty}>The months could not be worked out ({read.auto.reason}). Only what is typed shows.</p>}
          {compared && beside.problem && <p className={f.empty}>{beside.problem}</p>}
          {compared && !beside.problem && beside.waiting && <p className={f.empty}>Reading Actual for the months beside the forecast…</p>}
          {compared && <ColumnLegend items={COMPARE_LEGEND} />}
        </>
      )}
      instead={months.length === 0
        ? <p className={f.empty}>{canType ? 'No month yet — pick one above and press Add month.' : 'No month yet.'}</p>
        : waiting ? <ReportMessage tone={splitRead.isError ? 'error' : 'calm'}>{unsplit}</ReportMessage> : null}
    />
  );
}
