// ----------------------------------------------------------------------------
// perfVsForecastLines — Performance beside the Forecast's Performance, All
// departments (owner 2026-12-04: 「这个没有办法看performance vs forecast
// performance?」, then 「可以，做」): one table on the rows of the Forecast P&L's
// Performance view. Pure: the server reads each side, this lays them out.
//
// Performance is All departments on orders, the Total (GET /acc-events/departments/
// all?dbasis=performance): the selling department's sales and cost by product group,
// its commission bills, merchandise at its rate, every other figure as booked.
// Forecast Performance is the Forecast P&L's Performance view, All departments, as
// ForecastPerformance.tsx shows it (forecastPerformanceView.ts: the 3-month averages of
// the lines not keyed, what Finance typed over it), added up over the period's months.
//
// Each block: the fairs' lines, then the forecast's own rows (forecastRows.ts: the
// accounts and a supplier's rebates, Performance's from what was bought from it, the
// forecast's from the month's mattress and sofa cost), then what only Performance has.
// On a fairs' line Performance puts what that line stands in for:
// the product groups' sales (service apart) or cost, and the accounts of the same block
// the line replaces in the forecast (fairStandIns).
// A company that sells in its showrooms (owner 2026-12-28) has no fairs' lines: its forecast's
// rows are the accounts, and each product group stands on the ones it sells and costs on.
// Every Performance figure lands on one row, so a block's rows add up to its total. A line
// the layout has in another block than its own stands and counts there on both sides
// (owner 2026-12-29; forecastPrinted.ts), one only Performance has where its P&L prints it.
// Each % is of that side's own sales; the difference is Performance less Forecast
// Performance, on a period with a forecast.
// ----------------------------------------------------------------------------

import {
  FAIR_LINES, LINE_ID, fairLineOfGroup, nextMonth, ownOf,
  type FairLineDef, type FairLineKey, type FairMonth, type FairStandIn, type FairStandIns, type ForecastAccount, type ForecastBlockKey,
  type ForecastDepartments, type ForecastPlaces, type ForecastTotals, type SupplierPurchases, type TypedGrid,
} from '../../vendor/shared/forecast-pnl';
import { PNL_BLOCK_KEYS, ownLines, ownSum, pnlTotals, senIn, type PnlTotals } from '../../vendor/shared/report-laying';
import type { DepartmentsAll } from '../../vendor/scm/lib/department-queries';
import { blockShows } from '../../vendor/scm/lib/report-layout';
import type { MonthlyCell, MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import { ALL_TOTAL } from './departmentPnlAllLines';
import { departmentMonths, type OnActual } from './forecastPerformanceView';
import { printedTotals, type Printing } from './forecastPrinted';
import { COMPANY_BLOCKS, type ForecastBlock } from './forecastRows';

/** A cell's key: the view's, under its period by month. */
export const keyIn = (period: string | null, key: string): string => (period ? `${period}:${key}` : key);
export const PERF = 'performance';
export const FORECAST = 'forecast';
export const PERF_LESS_FORECAST = `${PERF}-${FORECAST}`;

/** The months from one to the other, both included, YYYY-MM. */
export function monthsIn(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) out.push(m);
  return out;
}

type InBlock = { block: ForecastBlockKey; sen: number };
/** The Forecast P&L's Performance view over a period, each line on the block it is of: each fairs' line, each kept account's
    line (by code), each figure that is no account's (by id) and the totals, its months added up. */
export type ForecastSide = {
  fairs: Partial<Record<FairLineKey, number>>;
  lines: Partial<Record<string, InBlock>>;
  figures: Partial<Record<string, InBlock>>;
  totals: ForecastTotals;
};

const NO_TOTALS: ForecastTotals = {
  tradingIncomeSen: 0, costOfSalesSen: 0, grossProfitSen: 0, otherIncomeSen: 0, expensesSen: 0, profitBeforeTaxSen: 0, taxationSen: 0, netProfitSen: 0,
};

/** The Forecast Performance of a period's months; null when none of them has a fair starting,
    a month on the grid or a figure typed over the view — no forecast. Where the company sells in its
    showrooms every month from `today`'s on has one, typed or not. */
export function forecastSideOf(
  months: readonly string[], actual: OnActual, accounts: ForecastAccount[], purchases: SupplierPurchases,
  fairs: readonly FairMonth[], replaced: ReadonlySet<string>, depts: ForecastDepartments, typed: TypedGrid, today: string,
): ForecastSide | null {
  const withFair = new Set(fairs.filter((m) => m.events > 0).map((m) => m.month));
  const counted = months.filter((m) => m in actual.grid || m in typed || withFair.has(m) || (depts.places !== null && m >= today.slice(0, 7)));
  if (counted.length === 0) return null;
  const out: ForecastSide = { fairs: {}, lines: {}, figures: {}, totals: { ...NO_TOTALS } };
  for (const { total: f } of Object.values(departmentMonths(counted, actual, accounts, purchases, fairs, replaced, depts, typed))) {
    for (const x of f.fairs) if (x.amountSen !== 0) out.fairs[x.key] = (out.fairs[x.key] ?? 0) + x.amountSen;
    for (const l of f.lines) if (l.amountSen !== 0) out.lines[l.code] = { block: l.block, sen: (out.lines[l.code]?.sen ?? 0) + l.amountSen };
    for (const x of f.figures) out.figures[x.id] = { block: x.block, sen: (out.figures[x.id]?.sen ?? 0) + x.amountSen };
    for (const k of Object.keys(NO_TOTALS) as Array<keyof ForecastTotals>) out.totals[k] += f.totals[k];
  }
  return out;
}

const lineOfStandIn = (kind: FairStandIn): FairLineKey => (kind === 'goods' ? 'cogs_other' : kind);
const BLOCK_OF_LINE = Object.fromEntries(FAIR_LINES.map((l) => [l.key, l.block] as const)) as Record<FairLineKey, ForecastBlockKey>;
const standInsOf = (standIns: FairStandIns): Array<[FairStandIn, readonly string[]]> =>
  (Object.entries(standIns) as Array<[FairStandIn, string[] | undefined]>).flatMap(([k, codes]) => (codes ? [[k, codes] as [FairStandIn, readonly string[]]] : []));

const accountLine = (code: string, block: ForecastBlockKey, standIns: FairStandIns): FairLineKey | null => {
  for (const [kind, codes] of standInsOf(standIns)) {
    const key = lineOfStandIn(kind);
    if (codes.includes(code) && BLOCK_OF_LINE[key] === block) return key;
  }
  return null;
};

type RestLine = { label: string; code: string | null; sen: number };
/** One side over a period as the table takes it, each figure as its line prints: on each fairs' line, and every other by the
    block it stands in and its code (or, with no code, its own id); the totals of the blocks so, and `own`, before any line moved. */
export type TableSide = { fairs: Partial<Record<FairLineKey, number>>; rest: Map<string, RestLine>; totals: PnlTotals; own: PnlTotals };

const restKey = (block: ForecastBlockKey, codeOrId: string): string => `${block}|${codeOrId}`;

/** A figure of a side, on the block it is of (`home`): on a fairs' line, else an account's or one with an id alone; `stands`:
    where it prints when the forecast's rows have no line for it. */
type Figure = { fair: FairLineKey | null; code: string | null; id: string; label: string; home: ForecastBlockKey; stands: ForecastBlockKey; sen: number };
function sideOf(own: PnlTotals, figures: readonly Figure[], printing: Printing): TableSide {
  const fairs: TableSide['fairs'] = {};
  const rest: TableSide['rest'] = new Map();
  const printed = figures.map(({ fair, code, id, label, home, stands, sen }) => {
    const line = fair ? LINE_ID.fair(fair) : code !== null ? LINE_ID.account(code) : LINE_ID.figure(id);
    const block = printing.at(line) ?? stands;
    const amountSen = senIn(sen, home, block);
    if (fair) fairs[fair] = (fairs[fair] ?? 0) + amountSen;
    else {
      const at = restKey(block, code ?? id);
      const cur = rest.get(at);
      rest.set(at, { label: cur?.label ?? label, code, sen: (cur?.sen ?? 0) + amountSen });
    }
    return { block, home, amountSen };
  });
  return { fairs, rest, totals: printedTotals(own, printed), own };
}

const accountOfGroup = (places: ForecastPlaces, block: ForecastBlockKey, group: string): string | null => {
  const on = ownOf(places.groups, group);
  if (!on) return null;
  return block === 'tradingIncome' ? on.sales : block === 'costOfSales' ? on.cost : null;
};

/** All departments' Total on orders, each figure on its fairs' line or kept by block and code. */
export function perfSideOf(p: DepartmentsAll, standIns: FairStandIns, places: ForecastPlaces | null, printing: Printing): TableSide {
  const figures = PNL_BLOCK_KEYS.flatMap((home) => ownLines(p.blocks, home).flatMap(({ node: n, at }): Figure[] => {
    const sen = senIn(n.cells?.[ALL_TOTAL] ?? 0, at, home);
    if (sen === 0) return [];
    const key = n.key ?? n.code ?? n.id;
    const group = key.startsWith('order:') ? key.slice('order:'.length) : null;
    const fair = places ? null : group !== null ? fairLineOfGroup(home, group) : n.code ? accountLine(n.code, home, standIns) : null;
    const code = (places && group !== null ? accountOfGroup(places, home, group) : n.code) ?? null;
    return [{ fair, code, id: n.id, label: n.label, home, stands: at, sen }];
  }));
  return sideOf(pnlTotals((b) => ownSum(p.blocks, b, ALL_TOTAL)), figures, printing);
}

const forecastPrinted = (f: ForecastSide, printing: Printing): TableSide => {
  const line = (code: string | null, id: string, { block, sen }: InBlock): Figure => ({ fair: null, code, id, label: id, home: block, stands: block, sen });
  return sideOf(f.totals, [
    ...FAIR_LINES.flatMap((l): Figure[] => (f.fairs[l.key] === undefined ? [] : [{ ...line(null, l.key, { block: l.block, sen: f.fairs[l.key]! }), fair: l.key }])),
    ...Object.entries(f.lines).flatMap(([code, x]) => (x ? [line(code, code, x)] : [])),
    ...Object.entries(f.figures).flatMap(([id, x]) => (x ? [line(null, id, x)] : [])),
  ], printing);
};

/** One period of the table: its key (null: the whole range), All departments on orders over it,
    and the Forecast Performance of its months (null: none). */
export type PerfForecastRead = { period: string | null; perf: DepartmentsAll; forecast: ForecastSide | null };

const FAIRS_LABEL: Partial<Record<ForecastBlockKey, string>> = { tradingIncome: 'Sales and service', costOfSales: 'Cost of goods', expenses: 'Fair costs' };
const ONLY_PERF = 'Only in Performance';
const REBATE_HINT = "No account's: Performance's from what was bought from the supplier, the forecast's from the month's mattress & sofa cost.";
const FROM_ORDERS: Partial<Record<FairLineKey, string>> = {
  sales: "the sales orders' sales by product group, service apart",
  service: "the sales orders' service and transport income",
  cogs_matt_sofa: "the sales orders' mattress and sofa cost",
  cogs_bedframe: "the sales orders' bedframe cost",
  cogs_accessories: "the sales orders' accessory cost",
  cogs_other: "the sales orders' dining, service and other cost",
};

/** A fairs' line's hover text: what each side puts on it. */
export function fairLineHint(line: FairLineDef, standIns: FairStandIns): string {
  const codes = standInsOf(standIns).filter(([kind]) => lineOfStandIn(kind) === line.key).flatMap(([, c]) => c);
  const parts = [FROM_ORDERS[line.key], codes.length > 0 ? `${codes.join(', ')} as on Performance` : null].filter((x): x is string => Boolean(x));
  return `Performance: ${parts.length > 0 ? parts.join('; ') : 'none'}. Forecast Performance: the fairs' forecasts.`;
}

const pctOf = (sen: number, base: number): number | null => (base === 0 ? null : Math.round((sen / base) * 1000) / 10);

/** The table's lines: each block's fairs' lines, the forecast's rows (`blocks`, on which `printing` stands) and what only
    Performance has, with its total; gross profit; profit before tax and taxation where either side has tax;
    net profit. A period's Performance, Forecast Performance (where it has one) and their
    difference in each line's cells; an empty figure is left out. */
export function perfVsForecastLines(
  reads: readonly PerfForecastRead[], blocks: readonly ForecastBlock[], standIns: FairStandIns, places: ForecastPlaces | null, printing: Printing,
): MonthlyLine[] {
  const sides = reads.map((r) => ({ r, perf: perfSideOf(r.perf, standIns, places, printing), forecast: r.forecast && forecastPrinted(r.forecast, printing) }));
  const cellsOf = (perfSen: (i: number) => number, fcSen: (i: number) => number): MonthlyLine['cells'] => {
    const cells: Partial<Record<string, MonthlyCell>> = {};
    sides.forEach(({ r, perf, forecast }, i) => {
      const p = perfSen(i);
      if (p !== 0) cells[keyIn(r.period, PERF)] = { amountSen: p, pct: pctOf(p, perf.own.tradingIncomeSen) };
      if (!forecast) return;
      const f = fcSen(i);
      if (f !== 0) cells[keyIn(r.period, FORECAST)] = { amountSen: f, pct: pctOf(f, forecast.own.tradingIncomeSen) };
      if (p !== 0 || f !== 0) cells[keyIn(r.period, PERF_LESS_FORECAST)] = { amountSen: p - f, pct: null };
    });
    return cells;
  };
  const any = (cells: MonthlyLine['cells']): boolean => Object.keys(cells).length > 0;
  const lines: MonthlyLine[] = [];

  const fairGroup = (on: ForecastBlockKey, home: ForecastBlockKey) => {
    const fairLines = FAIR_LINES.filter((l) => l.block === home && (printing.at(LINE_ID.fair(l.key)) ?? home) === on)
      .map((l) => ({ l, cells: cellsOf((i) => sides[i]!.perf.fairs[l.key] ?? 0, (i) => sides[i]!.forecast?.fairs[l.key] ?? 0) }))
      .filter((x) => any(x.cells));
    if (fairLines.length === 0) return;
    const sum = (side: (i: number) => TableSide | null) => (i: number) => fairLines.reduce((s, x) => s + (side(i)?.fairs[x.l.key] ?? 0), 0);
    lines.push({
      id: on === home ? `fairs:${on}` : `fairs:${on}:${home}`, label: FAIRS_LABEL[home] ?? 'Fair lines', kind: 'category', depth: 1,
      cells: cellsOf(sum((i) => sides[i]!.perf), sum((i) => sides[i]!.forecast)),
      hint: "The lines the fairs' forecasts stand in for. Hover a line for what each side puts on it.",
    });
    for (const x of fairLines) lines.push({ id: `fair:${x.l.key}`, label: x.l.label, kind: 'row', depth: 2, cells: x.cells, hint: fairLineHint(x.l, standIns) });
  };
  const block = (b: (typeof COMPANY_BLOCKS)[ForecastBlockKey]) => {
    lines.push({ id: `blk:${b.key}`, label: b.title, kind: 'block', depth: 0, cells: {} });
    for (const home of PNL_BLOCK_KEYS) fairGroup(b.key, home);

    const own = blocks.find((x) => x.key === b.key);
    const ownCodes = new Set(own?.codes ?? []);
    const perfOf = (i: number, code: string): number => sides[i]!.perf.rest.get(restKey(b.key, code))?.sen ?? 0;
    const fcOf = (i: number, code: string): number => sides[i]!.forecast?.rest.get(restKey(b.key, code))?.sen ?? 0;
    const shown = new Set((own?.codes ?? []).filter((c) => sides.some((_, i) => perfOf(i, c) !== 0 || fcOf(i, c) !== 0)));
    for (const row of own?.rows ?? []) {
      if (row.kind !== 'category') {
        const code = row.kind === 'account' ? row.account.code : row.id;
        if (!shown.has(code)) continue;
        lines.push({
          id: `${b.key}|${row.id}`, kind: 'row', depth: row.depth, cells: cellsOf((i) => perfOf(i, code), (i) => fcOf(i, code)),
          ...(row.kind === 'account' ? { label: `${code} · ${row.account.name}`, code } : { label: row.label, hint: REBATE_HINT }), ...(row.home === b.key ? {} : { home: row.home }),
        });
        continue;
      }
      const codes = row.codes.filter((c) => shown.has(c));
      if (codes.length === 0) continue;
      lines.push({
        id: `${b.key}|${row.id}`, label: row.label, kind: 'category', depth: row.depth,
        cells: cellsOf((i) => codes.reduce((s, c) => s + perfOf(i, c), 0), (i) => codes.reduce((s, c) => s + fcOf(i, c), 0)),
      });
    }

    const only = new Map<string, Omit<RestLine, 'sen'>>();
    for (const { perf } of sides) {
      for (const [at, l] of perf.rest) {
        if (at.startsWith(`${b.key}|`) && !ownCodes.has(at.slice(b.key.length + 1)) && !only.has(at)) only.set(at, { label: l.label, code: l.code });
      }
    }
    if (only.size > 0) {
      const perfAt = (i: number, at: string): number => sides[i]!.perf.rest.get(at)?.sen ?? 0;
      lines.push({
        id: `only:${b.key}`, label: ONLY_PERF, kind: 'category', depth: 1,
        cells: cellsOf((i) => [...only.keys()].reduce((s, at) => s + perfAt(i, at), 0), () => 0),
        hint: 'Figures of Performance the forecast has no line for.',
      });
      for (const [at, l] of only) {
        lines.push({ id: `${b.key}|only:${at}`, label: l.label, ...(l.code ? { code: l.code } : {}), kind: 'row', depth: 2, cells: cellsOf((i) => perfAt(i, at), () => 0) });
      }
    }
    lines.push({
      id: `tot:${b.key}`, label: b.total, kind: 'total', depth: 0,
      cells: cellsOf((i) => sides[i]!.perf.totals[b.sum], (i) => sides[i]!.forecast?.totals[b.sum] ?? 0),
    });
  };
  const net = (id: string, label: string, sum: keyof ForecastTotals) => {
    lines.push({ id, label, kind: 'net', depth: 0, cells: cellsOf((i) => sides[i]!.perf.totals[sum], (i) => sides[i]!.forecast?.totals[sum] ?? 0) });
  };

  block(COMPANY_BLOCKS.tradingIncome);
  block(COMPANY_BLOCKS.costOfSales);
  net('net:gross', 'GROSS PROFIT', 'grossProfitSen');
  block(COMPANY_BLOCKS.otherIncome);
  block(COMPANY_BLOCKS.expenses);
  const taxed = sides.some(({ r, perf, forecast }) => blockShows(r.perf.blocks, 'taxation')
    || [perf.totals, forecast?.own, forecast?.totals].some((t) => t !== undefined && t.taxationSen !== 0));
  if (taxed) {
    net('net:pbt', 'PROFIT BEFORE TAX', 'profitBeforeTaxSen');
    block(COMPANY_BLOCKS.taxation);
  }
  net('net:net', 'NET PROFIT', 'netProfitSen');
  return lines;
}
