import {
  blockOfSection, forecastSalesSen, isSalesAccount, monthFigures, ownOf,
  type ForecastAccount, type ForecastGrid, type ForecastLines, type SupplierGrid, type SupplierLines, type SupplierPurchases,
} from './forecast-pnl';
import { workRebates, type RebateTerms, type WorkedRebates } from './forecast-rebates';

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

/** A supplier's rebates on a line of other income: the line its credit notes are booked on (`account`) and the purchase lines
    its goods are on (`goods`). */
export type LineRebate = RebateTerms & { supplierId: string; account: string; goods: string[] };

/** How each line follows the sales over the window: the sales lines' weights, the lines that move with the sales in
    basis points of them (cost of goods, commission, merchandise), every other line's monthly average in sen; and the
    suppliers' rebates, which follow what is bought from each: their own credit notes are in no average. */
export type LineProfile = { salesWeights: Record<string, number>; bp: Record<string, number>; averageSen: Record<string, number>; rebates: LineRebate[] };

/** Where a month's new orders come from: the Performance view's sales, the same place by place (a company that sells in its
    showrooms: what is typed for a place, the window's monthly average of one with none), or that average alone. */
export type NewOrdersFrom = 'performance' | 'places' | 'average';

/** Everything the worked-out forecast is made from but what is typed: the current month and the share of it still to
    come, the window (the 3 finished months), the months worked out, the history, each month's new orders, the profile.
    `typedSales`: the sales typed for the places on the Performance view alone, month → sales account → sen; a month with
    none is absent (newOrdersIn). */
export type AutoInputs = {
  current: string;
  remainingFraction: number;
  window: string[];
  horizon: string[];
  history: AutoHistory;
  newOrders: Record<string, number>;
  newOrdersFrom: NewOrdersFrom;
  typedSales: Record<string, Record<string, number>>;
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

/** A supplier's rebates in a worked-out month: `on`, the purchase line most of its goods are on (null: none bought), and
    `lineSen`, the whole of their line with nothing typed on it, its average and every rebate on it. */
export type MonthRebate = LineRebate & WorkedRebates & { on: string | null; lineSen: number };

/** The grid as it counts: what is typed, the worked-out figures under it in the months that take them; `salesOnly`: the
    months kept to what is typed that take their worked-out sales alone, the places' sales being typed on the Performance
    view; `rebates`: the suppliers' rebates in the worked-out months, whether their line is typed or not. */
export type EffectiveForecast = {
  grid: ForecastGrid; revenue: AutoRevenue | null; autoMonths: string[]; salesOnly: string[]; timedSales: Record<string, TimedSales>; rebates: Record<string, MonthRebate[]>;
};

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

/** A month's new orders with none typed on it: in a month kept to what is typed (`autoFill` false), the sales typed for its
    places alone, once there are any. */
export function newOrdersIn(i: Pick<AutoInputs, 'newOrders' | 'typedSales'>, autoFill: Readonly<Record<string, boolean>>, month: string): number {
  const alone = ownOf(autoFill, month) === false ? ownOf(i.typedSales, month) : undefined;
  return Math.max(alone ? sum(Object.values(alone)) : i.newOrders[month] ?? 0, 0);
}

/** Each worked-out month's sales (owner 2026-12-18): the month's new orders times the deposit share, what the books took
    this month from earlier orders, the open orders due that month, a share of what the orders with no delivery date owe,
    and the balances of the forecast's own new orders by the usual delivery spread. A typed driver wins. */
export function autoRevenue(i: AutoInputs, drivers: DriverGrid, autoFill: Readonly<Record<string, boolean>>): AutoRevenue {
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
    const newOrdersSen = typed.newOrdersSen ?? newOrdersIn(i, autoFill, month);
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

/** A month as it counts, the suppliers' rebates apart (withRebates): the worked-out lines with what is typed over them. Typed
    sales stand alone, and the lines that move with the sales follow them. */
export function effectiveMonth(typed: ForecastLines, autoSalesSen: number, profile: LineProfile, accounts: ForecastAccount[]): ForecastLines {
  const own = salesTyped(typed, accounts);
  const salesSen = own ? forecastSalesSen(typed, accounts) : autoSalesSen;
  return { ...autoLines(salesSen, profile, !own, salesHome(accounts)), ...typed };
}

/** The suppliers' rebates of a worked-out month (owner 2026-12-28), each on what the month's purchase lines buy from the
    supplier (monthFigures' suppliers, typed or shared out), put on its line of other income beside the line's average; a line
    that is typed stays as typed. The display discount is no part of them: the books keep it in the cost of goods. */
export function withRebates(
  lines: ForecastLines, typed: ForecastLines, profile: LineProfile, suppliers: SupplierLines, accounts: ForecastAccount[], purchases: SupplierPurchases,
): { lines: ForecastLines; rebates: MonthRebate[] } {
  if (profile.rebates.length === 0) return { lines, rebates: [] };
  const goods = new Set(profile.rebates.flatMap((r) => r.goods));
  const bought = monthFigures(lines, suppliers, accounts.filter((a) => isSalesAccount(a) || goods.has(a.code)), purchases).lines;
  const worked = profile.rebates.map((r) => {
    const parts = bought.filter((l) => r.goods.includes(l.code))
      .flatMap((l) => l.bySupplier.filter((s) => s.supplierId === r.supplierId).map((s) => ({ code: l.code, sen: s.amountSen })))
      .sort((a, b) => b.sen - a.sen);
    return { ...r, ...workRebates(r, sum(parts.map((x) => x.sen))), on: parts[0]?.code ?? null };
  });
  const rebates = worked.map((r): MonthRebate => ({
    ...r, lineSen: (ownOf(profile.averageSen, r.account) ?? 0) + sum(worked.filter((x) => x.account === r.account).map((x) => x.sponsorSen + x.salesSen)),
  }));
  const out: ForecastLines = { ...lines };
  for (const { account, lineSen } of rebates) {
    if (hasOwn(typed, account)) continue;
    if (lineSen === 0) delete out[account];
    else out[account] = { amtSen: lineSen };
  }
  return { lines: out, rebates };
}

/** The forecast as it counts: every worked-out month that takes the worked-out figures (a month switched off keeps only
    what is typed), the typed months besides, and, for a month whose sales are worked out, its sales as money. A month
    switched off with its places' sales typed on the Performance view and none here takes its worked-out sales, on the
    products as they are typed there (owner 2026-12-28: 「actual forecast应该是根据我houzs的actual forecast算法一样去填」).
    `suppliers` and `purchases`: what is typed for the purchase lines' suppliers and what was bought from each, for the
    rebates. */
export function effectiveForecast(
  typed: ForecastGrid, autoFill: Readonly<Record<string, boolean>>, drivers: DriverGrid, inputs: AutoInputs | null, accounts: ForecastAccount[],
  suppliers: SupplierGrid, purchases: SupplierPurchases,
): EffectiveForecast {
  const grid: ForecastGrid = { ...typed };
  if (!inputs) return { grid, revenue: null, autoMonths: [], salesOnly: [], timedSales: {}, rebates: {} };
  const revenue = autoRevenue(inputs, drivers, autoFill);
  const autoMonths: string[] = [];
  const salesOnly: string[] = [];
  const timedSales: Record<string, TimedSales> = {};
  const rebates: Record<string, MonthRebate[]> = {};
  for (const r of revenue.months) {
    const lines = ownOf(typed, r.month) ?? {};
    const own = salesTyped(lines, accounts);
    if (ownOf(autoFill, r.month) === false) {
      const placed = ownOf(inputs.typedSales, r.month);
      if (own || !placed) continue;
      const sales = splitSales(r.revenueSen, placed, salesHome(accounts));
      grid[r.month] = { ...lines, ...Object.fromEntries(Object.entries(sales).map(([code, sen]) => [code, { amtSen: sen }])) };
      salesOnly.push(r.month);
      timedSales[r.month] = { depositSen: r.depositSen, balanceSen: r.revenueSen - r.depositSen };
      continue;
    }
    const month = withRebates(effectiveMonth(lines, r.revenueSen, inputs.profile, accounts), lines, inputs.profile, ownOf(suppliers, r.month) ?? {}, accounts, purchases);
    grid[r.month] = month.lines;
    if (month.rebates.length > 0) rebates[r.month] = month.rebates;
    autoMonths.push(r.month);
    if (!own) timedSales[r.month] = { depositSen: r.depositSen, balanceSen: r.revenueSen - r.depositSen };
  }
  return { grid, revenue, autoMonths, salesOnly, timedSales, rebates };
}

/** Whether a line is a stock count (opening or closing stock): no figure of the forecast's. */
export const isStockLine = (a: Pick<ForecastAccount, 'section' | 'name'>): boolean =>
  blockOfSection(a.section) === 'costOfSales' && /\bSTOCKS?\b/i.test(a.name);

/** The profile from the window's books: `drByAccount` is each line's debit less credit over the `months` months of the
    window, the credit notes `rebates` stand for left out; `follows` names the commission and merchandise lines, which move
    with the sales like the cost of goods. */
export function lineProfile(p: {
  accounts: readonly ForecastAccount[]; months: number; drByAccount: Readonly<Record<string, number>>; follows: ReadonlySet<string>; rebates: LineRebate[];
}): LineProfile {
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
  return { salesWeights, bp, averageSen, rebates: p.rebates };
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
