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
// Each block: the fairs' lines, then the forecast's own rows (forecastRows layBlock),
// then the estimates that are no account's (a supplier's rebate: Performance's from what
// was bought from it, the forecast's from the month's mattress and sofa cost), then what
// only Performance has. On a fairs' line Performance puts what that line stands in for:
// the product groups' sales (service apart) or cost, and the accounts the line replaces
// in the forecast (fairStandIns) where they sit in the same block.
// A company that sells in its showrooms (owner 2026-12-28) has no fairs' lines: its forecast's
// rows are the accounts, and each product group stands on the ones it sells and costs on.
// Every Performance figure lands on one row, so a block's rows add up to its total.
// Each % is of that side's own sales; the difference is Performance less Forecast
// Performance, on a period with a forecast.
// ----------------------------------------------------------------------------

import {
  FAIR_LINES, fairLineOfGroup, nextMonth, ownOf,
  type FairLineDef, type FairLineKey, type FairMonth, type FairStandIn, type FairStandIns, type ForecastAccount, type ForecastBlockKey,
  type ForecastDepartments, type ForecastPlaces, type ForecastTotals, type SupplierPurchases, type TypedGrid,
} from '../../vendor/shared/forecast-pnl';
import type { AllTotals, DepartmentsAll, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { MonthlyCell, MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import { ALL_TOTAL } from './departmentPnlAllLines';
import { departmentMonths, type OnActual } from './forecastPerformanceView';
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

/** The Forecast P&L's Performance view over a period: each fairs' line, each kept account's line
    (by code), each figure that is no account's (by id) and the totals, its months added up. */
export type ForecastSide = {
  fairs: Partial<Record<FairLineKey, number>>;
  lines: Partial<Record<string, number>>;
  figures: Partial<Record<string, { label: string; block: ForecastBlockKey; sen: number }>>;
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
    for (const l of f.lines) if (l.amountSen !== 0) out.lines[l.code] = (out.lines[l.code] ?? 0) + l.amountSen;
    for (const x of f.figures) out.figures[x.id] = { label: x.label, block: x.block, sen: (out.figures[x.id]?.sen ?? 0) + x.amountSen };
    for (const k of Object.keys(NO_TOTALS) as Array<keyof ForecastTotals>) out.totals[k] += f.totals[k];
  }
  return out;
}

const lineOfStandIn = (kind: FairStandIn): FairLineKey => (kind === 'goods' ? 'cogs_other' : kind);
const BLOCK_OF_LINE = new Map(FAIR_LINES.map((l) => [l.key, l.block] as const));
const standInsOf = (standIns: FairStandIns): Array<[FairStandIn, readonly string[]]> =>
  (Object.entries(standIns) as Array<[FairStandIn, string[] | undefined]>).flatMap(([k, codes]) => (codes ? [[k, codes] as [FairStandIn, readonly string[]]] : []));

const accountLine = (code: string, block: ForecastBlockKey, standIns: FairStandIns): FairLineKey | null => {
  for (const [kind, codes] of standInsOf(standIns)) {
    const key = lineOfStandIn(kind);
    if (codes.includes(code) && BLOCK_OF_LINE.get(key) === block) return key;
  }
  return null;
};

type PerfLine = { label: string; code: string | null; sen: number };
/** Performance over a period, as the table takes it: on each fairs' line, and every other figure
    by block and code (or, with no code, its own id). */
export type PerfSide = { fairs: Partial<Record<FairLineKey, number>>; rest: Map<string, PerfLine>; totals: AllTotals | null };

const BLOCK_KEYS: readonly ForecastBlockKey[] = ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses', 'taxation'];
const restKey = (block: ForecastBlockKey, codeOrId: string): string => `${block}|${codeOrId}`;

const accountOfGroup = (places: ForecastPlaces, block: ForecastBlockKey, group: string): string | null => {
  const on = ownOf(places.groups, group);
  if (!on) return null;
  return block === 'tradingIncome' ? on.sales : block === 'costOfSales' ? on.cost : null;
};

/** All departments' Total on orders, each figure on its fairs' line or kept by block and code. */
export function perfSideOf(p: DepartmentsAll, standIns: FairStandIns, places: ForecastPlaces | null): PerfSide {
  const side: PerfSide = { fairs: {}, rest: new Map(), totals: p.totals[ALL_TOTAL] ?? null };
  for (const block of BLOCK_KEYS) {
    const walk = (nodes: readonly DeptNode[]) => {
      for (const n of nodes) {
        if (n.kind !== 'account') { walk(n.children); continue; }
        const sen = n.cells?.[ALL_TOTAL] ?? 0;
        if (sen === 0) continue;
        const key = n.key ?? n.code ?? n.id;
        const group = key.startsWith('order:') ? key.slice('order:'.length) : null;
        const line = places ? null : group !== null ? fairLineOfGroup(block, group) : n.code ? accountLine(n.code, block, standIns) : null;
        if (line) {
          side.fairs[line] = (side.fairs[line] ?? 0) + sen;
          continue;
        }
        const code = (places && group !== null ? accountOfGroup(places, block, group) : n.code) ?? null;
        const at = restKey(block, code ?? n.id);
        const cur = side.rest.get(at);
        side.rest.set(at, { label: cur?.label ?? n.label, code, sen: (cur?.sen ?? 0) + sen });
      }
    };
    walk(p.blocks[block]);
  }
  return side;
}

/** One period of the table: its key (null: the whole range), All departments on orders over it,
    and the Forecast Performance of its months (null: none). */
export type PerfForecastRead = { period: string | null; perf: DepartmentsAll; forecast: ForecastSide | null };

const FAIRS_LABEL: Partial<Record<ForecastBlockKey, string>> = { tradingIncome: 'Sales and service', costOfSales: 'Cost of goods', expenses: 'Fair costs' };
const ONLY_PERF = 'Only in Performance';
const ESTIMATES = 'Estimates';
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

/** The table's lines: each block's fairs' lines, the forecast's rows and what only Performance
    has, with its total; gross profit; profit before tax and taxation where either side has tax;
    net profit. A period's Performance, Forecast Performance (where it has one) and their
    difference in each line's cells; an empty figure is left out. */
export function perfVsForecastLines(reads: readonly PerfForecastRead[], blocks: readonly ForecastBlock[], standIns: FairStandIns, places: ForecastPlaces | null): MonthlyLine[] {
  const sides = reads.map((r) => ({ r, perf: perfSideOf(r.perf, standIns, places) }));
  const cellsOf = (perfSen: (i: number) => number, fcSen: (i: number) => number): MonthlyLine['cells'] => {
    const cells: Partial<Record<string, MonthlyCell>> = {};
    sides.forEach(({ r, perf }, i) => {
      const p = perfSen(i);
      if (p !== 0) cells[keyIn(r.period, PERF)] = { amountSen: p, pct: pctOf(p, perf.totals?.tradingIncomeSen ?? 0) };
      if (!r.forecast) return;
      const f = fcSen(i);
      if (f !== 0) cells[keyIn(r.period, FORECAST)] = { amountSen: f, pct: pctOf(f, r.forecast.totals.tradingIncomeSen) };
      if (p !== 0 || f !== 0) cells[keyIn(r.period, PERF_LESS_FORECAST)] = { amountSen: p - f, pct: null };
    });
    return cells;
  };
  const any = (cells: MonthlyLine['cells']): boolean => Object.keys(cells).length > 0;
  const lines: MonthlyLine[] = [];

  const block = (b: (typeof COMPANY_BLOCKS)[ForecastBlockKey]) => {
    lines.push({ id: `blk:${b.key}`, label: b.title, kind: 'block', depth: 0, cells: {} });
    const fairLines = FAIR_LINES.filter((l) => l.block === b.key)
      .map((l) => ({ l, cells: cellsOf((i) => sides[i]!.perf.fairs[l.key] ?? 0, (i) => sides[i]!.r.forecast?.fairs[l.key] ?? 0) }))
      .filter((x) => any(x.cells));
    if (fairLines.length > 0) {
      const sum = (side: (i: number) => Partial<Record<FairLineKey, number>> | undefined) => (i: number) =>
        fairLines.reduce((s, x) => s + (side(i)?.[x.l.key] ?? 0), 0);
      lines.push({
        id: `fairs:${b.key}`, label: FAIRS_LABEL[b.key] ?? 'Fair lines', kind: 'category', depth: 1,
        cells: cellsOf(sum((i) => sides[i]!.perf.fairs), sum((i) => sides[i]!.r.forecast?.fairs)),
        hint: "The lines the fairs' forecasts stand in for. Hover a line for what each side puts on it.",
      });
      for (const x of fairLines) lines.push({ id: `fair:${x.l.key}`, label: x.l.label, kind: 'row', depth: 2, cells: x.cells, hint: fairLineHint(x.l, standIns) });
    }

    const own = blocks.find((x) => x.key === b.key);
    const ownCodes = new Set(own?.codes ?? []);
    const perfOf = (i: number, code: string): number => sides[i]!.perf.rest.get(restKey(b.key, code))?.sen ?? 0;
    const fcOf = (i: number, code: string): number => sides[i]!.r.forecast?.lines[code] ?? 0;
    const shown = new Set((own?.codes ?? []).filter((c) => sides.some((_, i) => perfOf(i, c) !== 0 || fcOf(i, c) !== 0)));
    for (const row of own?.rows ?? []) {
      if (row.kind === 'account') {
        const code = row.account.code;
        if (!shown.has(code)) continue;
        lines.push({
          id: `${b.key}|${row.id}`, label: `${code} · ${row.account.name}`, code, kind: 'row', depth: row.depth,
          cells: cellsOf((i) => perfOf(i, code), (i) => fcOf(i, code)),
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

    const estimates = new Map<string, string>();
    const only = new Map<string, Omit<PerfLine, 'sen'>>();
    for (const { perf } of sides) {
      for (const [at, l] of perf.rest) {
        if (!at.startsWith(`${b.key}|`)) continue;
        if (l.code == null) {
          if (!estimates.has(at)) estimates.set(at, l.label);
          continue;
        }
        if (ownCodes.has(l.code) || only.has(at)) continue;
        only.set(at, { label: l.label, code: l.code });
      }
    }
    for (const { r } of sides) {
      for (const [id, x] of Object.entries(r.forecast?.figures ?? {})) {
        const at = restKey(b.key, id);
        if (x && x.block === b.key && !estimates.has(at)) estimates.set(at, x.label);
      }
    }
    if (estimates.size > 0) {
      const perfAt = (i: number, at: string): number => sides[i]!.perf.rest.get(at)?.sen ?? 0;
      const fcAt = (i: number, at: string): number => sides[i]!.r.forecast?.figures[at.slice(b.key.length + 1)]?.sen ?? 0;
      const keys = [...estimates.keys()];
      lines.push({
        id: `est:${b.key}`, label: ESTIMATES, kind: 'category', depth: 1,
        cells: cellsOf((i) => keys.reduce((s, at) => s + perfAt(i, at), 0), (i) => keys.reduce((s, at) => s + fcAt(i, at), 0)),
        hint: "Figures that are no account's, such as a supplier's rebate: Performance's from what was bought from it, the forecast's from the month's mattress & sofa cost.",
      });
      for (const [at, label] of estimates) {
        lines.push({ id: `${b.key}|est:${at}`, label, kind: 'row', depth: 2, cells: cellsOf((i) => perfAt(i, at), (i) => fcAt(i, at)) });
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
      cells: cellsOf((i) => sides[i]!.perf.totals?.[b.sum] ?? 0, (i) => sides[i]!.r.forecast?.totals[b.sum] ?? 0),
    });
  };
  const net = (id: string, label: string, sum: keyof ForecastTotals) => {
    lines.push({ id, label, kind: 'net', depth: 0, cells: cellsOf((i) => sides[i]!.perf.totals?.[sum] ?? 0, (i) => sides[i]!.r.forecast?.totals[sum] ?? 0) });
  };

  block(COMPANY_BLOCKS.tradingIncome);
  block(COMPANY_BLOCKS.costOfSales);
  net('net:gross', 'GROSS PROFIT', 'grossProfitSen');
  block(COMPANY_BLOCKS.otherIncome);
  block(COMPANY_BLOCKS.expenses);
  const taxed = sides.some(({ r, perf }) => r.perf.blocks.taxation.length > 0 || (perf.totals?.taxationSen ?? 0) !== 0 || (r.forecast?.totals.taxationSen ?? 0) !== 0);
  if (taxed) {
    net('net:pbt', 'PROFIT BEFORE TAX', 'profitBeforeTaxSen');
    block(COMPANY_BLOCKS.taxation);
  }
  net('net:net', 'NET PROFIT', 'netProfitSen');
  return lines;
}
