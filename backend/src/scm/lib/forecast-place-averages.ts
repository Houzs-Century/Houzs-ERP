// ----------------------------------------------------------------------------
// forecast-place-averages — the Forecast P&L's Performance of a company that
// sells in its showrooms and at fairs, place by place (owner 2026-12-28:
// 「performance 要by each showroom + exhibition， 每个地方的sales 不一样」), from the
// Department P&L's Performance over the 3 whole months before this one: each
// column's month-average of every account, and of its orders by product group on
// the accounts the group sells and costs on (Finance's item group accounts), so
// each month's arithmetic (scm/shared/forecast-places.ts) has one kind of line.
// What the selling department pays the others at a rate, each of its places pays,
// and so its operating and logistics (`opex`, department-opex.ts).
// Pure; the route reads (acc-departments.ts placeColumnsOver).
// ----------------------------------------------------------------------------

import { PERFORMANCE_GROUPS, performanceGroupOf, type PerformanceGroup } from '../../acc/performance-pnl';
import type { PlaceColumns } from '../routes/acc-departments';
import { forecastAverages, forecastBetween } from './forecast-averages';
import type { GroupAccounts } from './forecast-fairs';
import { orderFigureId } from './department-pnl';
import { OTHERS } from './department-showrooms';
import { isSalesAccount, ownOf, type ForecastAccount, type ForecastDepartments, type ForecastPlaces } from '../shared/forecast-pnl';

const NOTHING: ReadonlySet<string> = new Set();
const roundSen = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));

/** The accounts each product group of the orders stands on: those of the item group of its own name, else of the first one
    that counts in it; one with none takes Others', else the first pair, so no order is left out. Only accounts the
    forecast has a line for, the sales one among the sales. */
export function groupAccounts(bound: readonly GroupAccounts[], accounts: readonly ForecastAccount[]): ForecastPlaces['groups'] {
  const lines = new Set(accounts.map((a) => a.code));
  const salesLines = new Set(accounts.filter(isSalesAccount).map((a) => a.code));
  const pairs = bound.filter((b) => salesLines.has(b.sales) && lines.has(b.purchase)).sort((a, b) => a.group.localeCompare(b.group));
  const pairOf = (key: string): GroupAccounts | undefined => {
    const its = pairs.filter((b) => performanceGroupOf({ item_group: b.group, item_code: null }) === key);
    return its.find((b) => b.group.toLowerCase() === key) ?? its.at(0);
  };
  const rest = pairOf('others') ?? pairs.at(0);
  return Object.fromEntries(PERFORMANCE_GROUPS.flatMap(({ key }) => {
    const at = pairOf(key) ?? rest;
    return at ? [[key, { sales: at.sales, cost: at.purchase }] as const] : [];
  }));
}

type ByColumn = Record<string, Record<string, number>>;
function putAverage(lines: ByColumn, code: string, column: string, sumSen: number, months: number): void {
  const avg = roundSen(sumSen / months);
  if (avg === 0) return;
  const at = (lines[code] ??= {});
  at[column] = (ownOf(at, column) ?? 0) + avg;
}

/** Each place's orders over `months` months, by product, as the view's departments have them on the sales accounts: account →
    place → a month's average. */
export function placeSalesAverages(sold: ReadonlyMap<string, readonly PerformanceGroup[]>, groups: ForecastPlaces['groups'], months: number): ByColumn {
  const out: ByColumn = {};
  for (const [place, its] of sold) {
    for (const g of its) {
      const on = ownOf(groups, g.key);
      if (on) putAverage(out, on.sales, place, g.salesSen, months);
    }
  }
  return out;
}

/** The view's departments: the places' averages, the rates each pays, and where the places sell. */
export function placeDepartments(read: PlaceColumns, bound: readonly GroupAccounts[], accounts: readonly ForecastAccount[]): ForecastDepartments {
  const groups = groupAccounts(bound, accounts);
  const { lines } = forecastAverages({
    months: read.months, columns: read.columns.map((x) => ({ key: x.key, lines: x.lines, skip: NOTHING })), carried: new Set(accounts.map((a) => a.code)), replaced: NOTHING,
  });
  const orders = new Map(Object.keys(groups).map((key) => [orderFigureId(key), groups[key]!] as const));
  for (const col of read.columns) {
    for (const [block, side] of [['tradingIncome', 'sales'], ['costOfSales', 'cost']] as const) {
      for (const f of col.lines.blocks[block].figures) {
        const on = orders.get(f.id);
        if (on) putAverage(lines, on[side], col.key, read.months.reduce((s, m) => s + (f.cells?.[m] ?? 0), 0), read.months.length);
      }
    }
  }
  const paying = [...read.sell, OTHERS];
  return {
    months: read.months, columns: read.columns.map(({ key, label }) => ({ key, label })), selling: read.selling, setupDismantle: null, lines,
    homes: Object.fromEntries(accounts.map((a) => [a.code, read.homeOf(a.code)] as const)),
    figures: [],
    between: forecastBetween(read.rated, [], read.months).flatMap((b) => (b.payer === read.selling ? paying.map((payer) => ({ ...b, payer })) : [b])),
    salesShares: {}, rebates: [],
    places: { sell: read.sell, fairs: 'exhibition', others: OTHERS, department: read.selling, service: read.service, groups, opex: read.opex },
  };
}
