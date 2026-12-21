import { blockOfSection, forecastSalesSen, isSalesAccount, type ForecastAccount, type ForecastGrid, type ForecastLines } from './forecast-pnl';

/** A month's typed drivers on the Forecast P&L (owner 2026-12-18): each one, when typed, replaces the figure worked out for it. */
export type ForecastDrivers = { newOrdersSen: number | null; depositBp: number | null; undatedBp: number | null };

/** No driver typed. */
export const NO_DRIVERS: ForecastDrivers = { newOrdersSen: null, depositBp: null, undatedBp: null };

/** 'YYYY-MM' → the month's typed drivers; a month with none is absent. */
export type DriverGrid = Record<string, ForecastDrivers>;

/** Months from an order's month to its planned delivery month (4: four or more), or no delivery date. */
export const LAG_KEYS = ['0', '1', '2', '3', '4', 'none'] as const;
/** One of `LAG_KEYS`. */
export type LagKey = (typeof LAG_KEYS)[number];

/** The delivery spread of dated orders, in basis points of their value, by months after the order month. */
export type LagBp = Record<'0' | '1' | '2' | '3' | '4', number>;

/** What the books and the orders say, as read: the revenue booked by month and by the month of the order it came from
    (null: no order), the orders taken by month, what the orders waiting more than 3 months owed at the start of each
    month of the window, the window's orders by delivery lag, and the open orders' balances by planned delivery month
    (a passed date in the current month), those with no date, and what earlier orders paid this month and the books
    have not taken yet. Months are YYYY-MM; amounts in sen. */
export type AutoHistory = {
  revenueByOrderMonth: Array<{ month: string; orderMonth: string | null; sen: number }>;
  ordersByMonth: Record<string, number>;
  poolOwedAtStart: Record<string, number>;
  lagSen: Partial<Record<LagKey, number>>;
  openBook: { datedSen: Record<string, number>; undatedSen: number; receivedNotBookedSen: number };
};

/** How each line follows the sales over the window: the sales lines' weights, the lines that move with the sales in
    basis points of them (cost of goods, commission, merchandise), every other line's monthly average in sen. */
export type LineProfile = { salesWeights: Record<string, number>; bp: Record<string, number>; averageSen: Record<string, number> };

/** Where a month's new orders come from: the Performance view's sales, or the window's monthly average. */
export type NewOrdersFrom = 'performance' | 'average';

/** Everything the worked-out forecast is made from but what is typed: the current month and the share of it still to
    come, the window (the 3 finished months), the months worked out, the history, each month's new orders, the profile. */
export type AutoInputs = {
  current: string;
  remainingFraction: number;
  window: string[];
  horizon: string[];
  history: AutoHistory;
  newOrders: Record<string, number>;
  newOrdersFrom: NewOrdersFrom;
  profile: LineProfile;
};

/** One worked-out month's sales, part by part, with the drivers it used and whether each was typed. */
export type AutoRevenueMonth = {
  month: string;
  newOrdersSen: number;
  newOrdersTyped: boolean;
  depositBp: number;
  depositTyped: boolean;
  undatedBp: number;
  undatedTyped: boolean;
  depositSen: number;
  bookedSen: number;
  datedSen: number;
  undatedSen: number;
  newOrdersBalanceSen: number;
  revenueSen: number;
};

/** The rates the window gives (null: nothing to measure) and every worked-out month. */
export type AutoRevenue = {
  depositBp: number | null;
  undatedBp: number | null;
  lagBp: LagBp;
  undatedShareBp: number;
  months: AutoRevenueMonth[];
};

/** A month whose sales are worked out, as money: the deposits, and the rest. */
export type TimedSales = { depositSen: number; balanceSen: number };

/** The grid as it counts: what is typed, the worked-out figures under it in the months that take them. */
export type EffectiveForecast = { grid: ForecastGrid; revenue: AutoRevenue | null; autoMonths: string[]; timedSales: Record<string, TimedSales> };

const BP = 10000;
const round = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const ratioBp = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * BP) : null);
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** 'YYYY-MM' moved by `n` months. */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** `count` months from `first`, in order. */
export const monthsFrom = (first: string, count: number): string[] => Array.from({ length: count }, (_, k) => addMonths(first, k));

/** The share of a month's new orders the books took in that same month, over the window. */
export function depositRateBp(window: readonly string[], h: Pick<AutoHistory, 'revenueByOrderMonth' | 'ordersByMonth'>): number | null {
  const months = new Set(window);
  const own = sum(h.revenueByOrderMonth.filter((r) => months.has(r.month) && r.orderMonth === r.month).map((r) => r.sen));
  return ratioBp(own, sum(window.map((m) => h.ordersByMonth[m] ?? 0)));
}

/** Of what the orders waiting more than 3 months owed at the start of each window month, the share the books took in it. */
export function undatedRateBp(window: readonly string[], h: Pick<AutoHistory, 'revenueByOrderMonth' | 'poolOwedAtStart'>): number | null {
  const months = new Set(window);
  const booked = sum(h.revenueByOrderMonth
    .filter((r) => months.has(r.month) && r.orderMonth !== null && r.orderMonth < addMonths(r.month, -3))
    .map((r) => r.sen));
  return ratioBp(booked, sum(window.map((m) => h.poolOwedAtStart[m] ?? 0)));
}

/** How the window's dated orders spread from order month to delivery month, and the share of the orders with no date. */
export function lagShares(lagSen: AutoHistory['lagSen']): { lagBp: LagBp; undatedShareBp: number } {
  const dated = LAG_KEYS.filter((k) => k !== 'none').map((k) => Math.max(lagSen[k] ?? 0, 0));
  const datedTotal = sum(dated);
  const none = Math.max(lagSen.none ?? 0, 0);
  const bps = datedTotal > 0 ? dated.map((v) => Math.round((v / datedTotal) * BP)) : [0, BP, 0, 0, 0];
  const biggest = bps.indexOf(Math.max(...bps));
  bps[biggest] = (bps[biggest] ?? 0) + BP - sum(bps);
  return {
    lagBp: { '0': bps[0] ?? 0, '1': bps[1] ?? 0, '2': bps[2] ?? 0, '3': bps[3] ?? 0, '4': bps[4] ?? 0 },
    undatedShareBp: ratioBp(none, datedTotal + none) ?? 0,
  };
}

/** Each worked-out month's sales (owner 2026-12-18): the month's new orders times the deposit share, what the books took
    this month from earlier orders, the open orders due that month, a share of what the orders with no delivery date owe,
    and the balances of the forecast's own new orders by the usual delivery spread. A typed driver wins. */
export function autoRevenue(i: AutoInputs, drivers: DriverGrid): AutoRevenue {
  const depositBp = depositRateBp(i.window, i.history);
  const undatedBp = undatedRateBp(i.window, i.history);
  const { lagBp, undatedShareBp } = lagShares(i.history.lagSen);
  const lags = [lagBp['0'], lagBp['1'], lagBp['2'], lagBp['3'], lagBp['4']];
  const spread = new Map<string, number>();
  const booked = sum(i.history.revenueByOrderMonth.filter((r) => r.month === i.current && r.orderMonth !== i.current).map((r) => r.sen));
  const open = i.history.openBook;
  let pool = Math.max(open.undatedSen, 0);
  const months = i.horizon.map((month, at): AutoRevenueMonth => {
    const typed = hasOwn(drivers, month) ? drivers[month]! : NO_DRIVERS;
    const isCurrent = month === i.current;
    const newOrdersSen = typed.newOrdersSen ?? Math.max(i.newOrders[month] ?? 0, 0);
    const dBp = typed.depositBp ?? depositBp ?? 0;
    const uBp = typed.undatedBp ?? undatedBp ?? 0;
    const depositSen = round((newOrdersSen * dBp) / BP);
    const toTake = isCurrent ? Math.max(newOrdersSen - (i.history.ordersByMonth[month] ?? 0), 0) : newOrdersSen;
    const rest = (toTake * Math.max(BP - dBp, 0)) / BP;
    const undatedRest = (rest * undatedShareBp) / BP;
    lags.forEach((bp, k) => {
      const lands = i.horizon.at(at + k);
      if (lands !== undefined) spread.set(lands, (spread.get(lands) ?? 0) + ((rest - undatedRest) * bp) / BP);
    });
    const share = isCurrent ? Math.min(Math.max(i.remainingFraction, 0), 1) : 1;
    const undatedSen = round((pool * uBp * share) / BP);
    pool = pool - undatedSen + undatedRest;
    const bookedSen = isCurrent ? booked : 0;
    const datedSen = Math.max(open.datedSen[month] ?? 0, 0) + (isCurrent ? Math.max(open.receivedNotBookedSen, 0) : 0);
    const newOrdersBalanceSen = round(spread.get(month) ?? 0);
    return {
      month,
      newOrdersSen, newOrdersTyped: typed.newOrdersSen !== null,
      depositBp: dBp, depositTyped: typed.depositBp !== null,
      undatedBp: uBp, undatedTyped: typed.undatedBp !== null,
      depositSen, bookedSen, datedSen, undatedSen, newOrdersBalanceSen,
      revenueSen: depositSen + bookedSen + datedSen + undatedSen + newOrdersBalanceSen,
    };
  });
  return { depositBp, undatedBp, lagBp, undatedShareBp, months };
}

/** Sales of `totalSen` over the sales lines by their weights, adding up to it exactly (the largest line takes the sen
    left); with no weight to go by, all on `home`. */
export function splitSales(totalSen: number, weights: Record<string, number>, home: string | null): Record<string, number> {
  const codes = Object.keys(weights).filter((c) => weights[c] !== 0).sort();
  const whole = sum(codes.map((c) => weights[c]!));
  if (totalSen === 0) return {};
  if (codes.length === 0 || whole <= 0) return home === null ? {} : { [home]: totalSen };
  const parts: Record<string, number> = Object.fromEntries(codes.map((c) => [c, round((totalSen * weights[c]!) / whole)]));
  const largest = codes.reduce((a, b) => (Math.abs(weights[b]!) > Math.abs(weights[a]!) ? b : a));
  parts[largest] = parts[largest]! + totalSen - sum(Object.values(parts));
  return parts;
}

/** The first sales line, where sales go when nothing says how to split them. */
export const salesHome = (accounts: readonly ForecastAccount[]): string | null =>
  accounts.filter(isSalesAccount).map((a) => a.code).sort()[0] ?? null;

/** A month's worked-out lines for sales of `salesSen`: the sales lines (unless `withSales` is false: they are typed), the
    lines that move with the sales at their share of them, every other line at its average. */
export function autoLines(salesSen: number, profile: LineProfile, withSales: boolean, home: string | null): ForecastLines {
  const out: ForecastLines = {};
  if (withSales) for (const [code, sen] of Object.entries(splitSales(salesSen, profile.salesWeights, home))) out[code] = { amtSen: sen };
  for (const [code, bp] of Object.entries(profile.bp)) {
    const sen = round((salesSen * bp) / BP);
    if (sen !== 0) out[code] = { amtSen: sen };
  }
  for (const [code, sen] of Object.entries(profile.averageSen)) if (sen !== 0) out[code] = { amtSen: sen };
  return out;
}

/** Whether any sales line of the month is typed: the typed sales then stand for the month's sales, whole. */
export const salesTyped = (typed: ForecastLines, accounts: readonly ForecastAccount[]): boolean =>
  accounts.some((a) => isSalesAccount(a) && hasOwn(typed, a.code));

/** A month as it counts: the worked-out lines with what is typed over them. Typed sales stand alone, and the lines
    that move with the sales follow them. */
export function effectiveMonth(typed: ForecastLines, autoSalesSen: number, profile: LineProfile, accounts: ForecastAccount[]): ForecastLines {
  const own = salesTyped(typed, accounts);
  const salesSen = own ? forecastSalesSen(typed, accounts) : autoSalesSen;
  return { ...autoLines(salesSen, profile, !own, salesHome(accounts)), ...typed };
}

/** The forecast as it counts: every worked-out month that takes the worked-out figures (a month switched off keeps only
    what is typed), the typed months besides, and, for a month whose sales are worked out, its sales as money. */
export function effectiveForecast(
  typed: ForecastGrid, autoFill: Readonly<Record<string, boolean>>, drivers: DriverGrid, inputs: AutoInputs | null, accounts: ForecastAccount[],
): EffectiveForecast {
  const grid: ForecastGrid = { ...typed };
  if (!inputs) return { grid, revenue: null, autoMonths: [], timedSales: {} };
  const revenue = autoRevenue(inputs, drivers);
  const autoMonths: string[] = [];
  const timedSales: Record<string, TimedSales> = {};
  for (const r of revenue.months) {
    if (hasOwn(autoFill, r.month) && autoFill[r.month] === false) continue;
    const lines = hasOwn(typed, r.month) ? typed[r.month]! : {};
    grid[r.month] = effectiveMonth(lines, r.revenueSen, inputs.profile, accounts);
    autoMonths.push(r.month);
    if (!salesTyped(lines, accounts)) timedSales[r.month] = { depositSen: r.depositSen, balanceSen: r.revenueSen - r.depositSen };
  }
  return { grid, revenue, autoMonths, timedSales };
}

/** Whether a line is a stock count (opening or closing stock): no figure of the forecast's. */
export const isStockLine = (a: Pick<ForecastAccount, 'section' | 'name'>): boolean =>
  blockOfSection(a.section) === 'costOfSales' && /\bSTOCKS?\b/i.test(a.name);

/** The profile from the window's books: `drByAccount` is each line's debit less credit over the `months` months of the
    window; `follows` names the commission and merchandise lines, which move with the sales like the cost of goods. */
export function lineProfile(p: { accounts: readonly ForecastAccount[]; months: number; drByAccount: Readonly<Record<string, number>>; follows: ReadonlySet<string> }): LineProfile {
  const dr = (code: string): number => (hasOwn(p.drByAccount, code) ? p.drByAccount[code]! : 0);
  const salesWeights: Record<string, number> = {};
  for (const a of p.accounts) if (isSalesAccount(a) && dr(a.code) !== 0) salesWeights[a.code] = -dr(a.code);
  const revenue = sum(Object.values(salesWeights));
  const bp: Record<string, number> = {};
  const averageSen: Record<string, number> = {};
  for (const a of p.accounts) {
    const block = blockOfSection(a.section);
    const v = dr(a.code);
    if (block === null || block === 'tradingIncome' || v === 0 || isStockLine(a)) continue;
    if ((block === 'costOfSales' || (block === 'expenses' && p.follows.has(a.code))) && revenue > 0) {
      bp[a.code] = (v / revenue) * BP;
      continue;
    }
    const avg = round((block === 'otherIncome' ? -v : v) / Math.max(p.months, 1));
    if (avg !== 0) averageSen[a.code] = avg;
  }
  return { salesWeights, bp, averageSen };
}

const DRIVER_KEYS: ReadonlyArray<keyof ForecastDrivers> = ['newOrdersSen', 'depositBp', 'undatedBp'];
const MAX_SEN = 1_000_000_000_000;
const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const driverOk = (key: keyof ForecastDrivers, v: number): boolean =>
  Number.isInteger(v) && v >= 0 && v <= (key === 'newOrdersSen' ? MAX_SEN : BP);
const DRIVER_LABEL: Record<keyof ForecastDrivers, string> = { newOrdersSen: 'New orders', depositBp: 'Deposit %', undatedBp: 'No delivery date %' };

/** A month's drivers as stored, read leniently: what is not a driver is left out. */
export function driversOf(raw: unknown): ForecastDrivers {
  if (!isPlainObject(raw)) return NO_DRIVERS;
  const pick = (k: keyof ForecastDrivers): number | null => (typeof raw[k] === 'number' && driverOk(k, raw[k]) ? raw[k] : null);
  return { newOrdersSen: pick('newOrdersSen'), depositBp: pick('depositBp'), undatedBp: pick('undatedBp') };
}

/** Whether a month has any driver typed. */
export const anyDriver = (d: ForecastDrivers): boolean => DRIVER_KEYS.some((k) => d[k] !== null);

/** The typed drivers as the page sends them, checked: a month the grid carries, the three drivers only, new orders
    whole sen of 0 or more, a share in basis points from 0 to 10000, null for none. The first bad one is named and
    nothing is kept; a month with none typed is dropped. */
export function validateDrivers(raw: unknown, grid: Readonly<Record<string, unknown>>): { ok: true; drivers: DriverGrid } | { ok: false; cell: string; reason: string } {
  if (!isPlainObject(raw)) return { ok: false, cell: 'drivers', reason: 'drivers must be an object keyed YYYY-MM' };
  const out: DriverGrid = {};
  for (const month of Object.keys(raw).sort()) {
    if (!hasOwn(grid, month)) return { ok: false, cell: month, reason: 'drivers for a month that is not on the grid' };
    const v = raw[month];
    if (!isPlainObject(v)) return { ok: false, cell: month, reason: 'a month holds an object of drivers' };
    const stranger = Object.keys(v).find((k) => !(DRIVER_KEYS as readonly string[]).includes(k));
    if (stranger !== undefined) return { ok: false, cell: `${month} ${stranger}`, reason: 'not a driver of the forecast' };
    const d: ForecastDrivers = { ...NO_DRIVERS };
    for (const k of DRIVER_KEYS) {
      const x = v[k];
      if (x === undefined || x === null) continue;
      if (typeof x !== 'number' || !driverOk(k, x)) {
        return { ok: false, cell: `${month} ${DRIVER_LABEL[k]}`, reason: k === 'newOrdersSen' ? 'an amount of 0 or more' : 'a percentage from 0 to 100' };
      }
      d[k] = x;
    }
    if (anyDriver(d)) out[month] = d;
  }
  return { ok: true, drivers: out };
}

/** The per-month switch as the page sends it, checked: a month the grid carries, true or false. */
export function validateAutoFill(raw: unknown, grid: Readonly<Record<string, unknown>>): { ok: true; autoFill: Record<string, boolean> } | { ok: false; cell: string; reason: string } {
  if (!isPlainObject(raw)) return { ok: false, cell: 'autoFill', reason: 'autoFill must be an object keyed YYYY-MM' };
  const out: Record<string, boolean> = {};
  for (const month of Object.keys(raw).sort()) {
    if (!hasOwn(grid, month)) return { ok: false, cell: month, reason: 'a switch for a month that is not on the grid' };
    if (typeof raw[month] !== 'boolean') return { ok: false, cell: month, reason: 'the switch is true or false' };
    out[month] = raw[month];
  }
  return { ok: true, autoFill: out };
}
