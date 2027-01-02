import { getDb } from '../../db/client';
import type { Env } from '../../types';
import { averageWindow } from './forecast-averages';
import { loadFairSetup } from './forecast-fairs';
import { paginateAll } from './paginate-all';
import { orderBooksBy, readAutoHistory } from './forecast-auto-read';
import { loadLineRebates, type LineRebates } from './forecast-line-rebates';
import { readPlaceSales } from './forecast-place-orders';
import { loadShowroomsOf } from './department-showrooms-load';
import { OTHERS, placeKey } from './department-showrooms';
import { loadTyped } from './forecast-typed';
import { fairForecastByMonth, fairSalesAsAt } from '../../services/fairForecastMonths';
import { lineProfile, monthsFrom, type AutoInputs } from '../shared/forecast-auto';
import type { PlaceBook, PlacesSold } from '../shared/forecast-place-sold';
import { only, placeSales, typedForOpen, typedPlaceSales, typedPlaces } from '../shared/forecast-places';
import { LINE_ID, blockOfSection, isSalesAccount, type FairMonth, type ForecastAccount, type TypedGrid, type TypedMonth } from '../shared/forecast-pnl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;
type Read<T> = ({ ok: true } & T) | { ok: false; reason: string };

/** How many months the forecast works out, the current one first. */
export const AUTO_MONTHS = 12;

/** The share of `today`'s month still to come, today included. */
export function remainingFraction(today: string): number {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return (days - d + 1) / days;
}

const TYPED_INCOME = new Map<string, 'sales' | 'service'>([[LINE_ID.fair('sales'), 'sales'], [LINE_ID.fair('service'), 'service']]);
const SELLING_AT_FAIRS = 'exhibition';
type TypedIncome = Record<string, Partial<Record<'sales' | 'service', number>>>;

async function typedPerformanceIncome(sb: Sb, companyId: number): Promise<Read<{ byMonth: TypedIncome }>> {
  const { data, error } = await paginateAll<{ month: string; line: string; amount_sen: number | string | null }>((f, t) =>
    sb.from('acc_forecast_performance').select('month, line, amount_sen').eq('company_id', companyId).eq('department', SELLING_AT_FAIRS)
      .in('line', [...TYPED_INCOME.keys()]).order('month').order('line').order('department').range(f, t));
  if (error) return { ok: false, reason: `the Performance view's typed figures: ${error.message}` };
  const byMonth: TypedIncome = {};
  for (const r of data ?? []) {
    const key = TYPED_INCOME.get(r.line);
    if (!key || r.amount_sen === null) continue;
    const at = (byMonth[r.month] ??= {});
    at[key] = (at[key] ?? 0) + Number(r.amount_sen);
  }
  return { ok: true, byMonth };
}

/** Each month's new orders as the Performance view counts its sales: the fairs' Sales and Service charges, a typed one winning. */
export function performanceNewOrders(horizon: readonly string[], fairs: readonly FairMonth[], typed: TypedIncome): Record<string, number> {
  const byMonth = new Map(fairs.map((f) => [f.month, f]));
  return Object.fromEntries(horizon.map((m) => {
    const fair = byMonth.get(m)?.amounts ?? {};
    const own = typed[m] ?? {};
    return [m, Math.round((own.sales ?? fair.sales ?? 0) + (own.service ?? fair.service ?? 0))];
  }));
}

/** Each month's new orders at the window's monthly average. */
export function averageNewOrders(horizon: readonly string[], window: readonly string[], ordersByMonth: Readonly<Record<string, number>>): Record<string, number> {
  const avg = Math.round(window.reduce((s, m) => s + (ordersByMonth[m] ?? 0), 0) / Math.max(window.length, 1));
  return Object.fromEntries(horizon.map((m) => [m, avg]));
}

/** A company that sells in its showrooms: each month's new orders as the Performance view counts its sales, place by place,
    and the sales typed there alone (`typedSales`). A month with none typed for a place still open keeps `average`, the company's
    own; `placeAverages` (each open place's) is read only when some month has any. */
export async function placeNewOrders(p: {
  average: Readonly<Record<string, number>>; typed: TypedGrid; accounts: readonly ForecastAccount[];
  placeAverages: () => Promise<Read<{ averages: Record<string, Record<string, number>>; open: readonly string[] }>>;
}): Promise<Read<Pick<AutoInputs, 'newOrders' | 'typedSales'>>> {
  const anyTyped = (typed: TypedMonth | undefined): boolean => typedPlaces(typed, p.accounts).size > 0;
  const stored = Object.keys(p.average).filter((m) => anyTyped(p.typed[m]));
  if (stored.length === 0) return { ok: true, newOrders: { ...p.average }, typedSales: {} };
  const read = await p.placeAverages();
  if (!read.ok) return read;
  const open = new Set(read.open);
  const months = stored.map((m) => [m, typedForOpen(p.typed[m] ?? {}, open)] as const).filter(([, typed]) => anyTyped(typed));
  const soldIn = (typed: TypedMonth): number => [...placeSales({ typed, averages: read.averages, accounts: p.accounts, auto: true }).values()]
    .flatMap((at) => Object.values(at)).reduce((s, sen) => s + sen, 0);
  return {
    ok: true,
    newOrders: { ...p.average, ...Object.fromEntries(months.map(([m, typed]) => [m, soldIn(typed)] as const)) },
    typedSales: Object.fromEntries(months.map(([m, typed]) => [m, typedPlaceSales(typed, p.accounts)] as const)),
  };
}

const TTL_MS = 60_000;
const MAX_KEPT = 32;
const kept = new Map<string, { at: number; got: Promise<{ ok: boolean }> }>();
/** For the tests. */
export const clearAutoCache = (): void => { kept.clear(); };

/** A read kept a minute under its key; a failed one is not kept. */
export function keptFor<T extends { ok: boolean }>(key: string, read: () => Promise<T>): Promise<T> {
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.got as Promise<T>;
  const got = read().then((r) => {
    if (!r.ok) kept.delete(key);
    return r;
  });
  if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value as string);
  kept.set(key, { at: Date.now(), got });
  return got;
}

/** What the worked-out forecast is made from for the company on `today`: the books', the fairs', the places' orders' and the
    suppliers' rebates' reads are kept a minute, the setup and the Performance view's typed figures read each time. A failed
    read says why. */
export async function loadAutoInputs(env: Env, sb: Sb, companyId: number, accounts: ForecastAccount[], today: string): Promise<Read<{ inputs: AutoInputs }>> {
  try {
    const window = averageWindow(today);
    const current = today.slice(0, 7);
    const horizon = monthsFrom(current, AUTO_MONTHS);
    const salesCodes = accounts.filter(isSalesAccount).map((a) => a.code);
    const plCodes = accounts.filter((a) => blockOfSection(a.section) !== null).map((a) => a.code);
    const setupRead = loadFairSetup(sb, companyId);
    const [setup, read, rebates] = await Promise.all([
      setupRead,
      keptFor(`books|${companyId}|${today}|${plCodes.join(',')}|${salesCodes.join(',')}`, () => readAutoHistory(env, {
        companyId, window: window.months, current, today, asAt: null, windowTo: window.to, salesCodes, plCodes,
      })),
      setupRead.then((s) => (s.ok && s.rebateRules.length > 0
        ? keptFor(`rebates|${companyId}|${today}|${plCodes.join(',')}|${JSON.stringify([s.rebateRules, s.accessories])}`, () => rebatesOver(sb, companyId, s, accounts, window))
        : NO_REBATES)),
    ]);
    if (!setup.ok) return setup;
    if (!read.ok) return { ok: false, reason: `the books: ${read.reason}` };
    if (!rebates.ok) return rebates;
    let newOrders = averageNewOrders(horizon, window.months, read.history.ordersByMonth);
    let typedSales: AutoInputs['typedSales'] = {};
    if (setup.sellsAtFairs) {
      const [fairs, typed] = await Promise.all([
        keptFor(`fairs|${companyId}|${today}`, () => fairForecastByMonth(env, companyId, horizon[0]!, horizon[horizon.length - 1]!, today)),
        typedPerformanceIncome(sb, companyId),
      ]);
      if (!fairs.ok) return { ok: false, reason: `the fairs: ${fairs.reason}` };
      if (!typed.ok) return typed;
      newOrders = performanceNewOrders(horizon, fairs.months, typed.byMonth);
    }
    if (setup.sellsInShowrooms) {
      const typed = await loadTyped(sb, companyId);
      if (!typed.ok) return { ok: false, reason: `the Performance view's typed figures: ${typed.reason}` };
      const placed = await placeNewOrders({
        average: newOrders, typed: typed.months, accounts, placeAverages: () => placeAverages(env, sb, companyId, setup.groups, accounts, today),
      });
      if (!placed.ok) return placed;
      ({ newOrders, typedSales } = placed);
    }
    return { ok: true, inputs: inputsOf({ today, window: window.months, horizon, setup, read, rebates, newOrders, typedSales, accounts }) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

const salesCodesOf = (accounts: readonly ForecastAccount[]): string[] => accounts.filter(isSalesAccount).map((a) => a.code);
const placeAverages = (env: Env, sb: Sb, companyId: number, bound: Setup['groups'], accounts: ForecastAccount[], today: string): ReturnType<typeof readPlaceSales> =>
  keptFor(`places|${companyId}|${today}|${JSON.stringify(bound)}|${salesCodesOf(accounts).join(',')}`,
    () => readPlaceSales(env, sb, companyId, { bound, accounts, window: averageWindow(today) }));

async function placeBooks(env: Env, companyId: number, salesCodes: string[], today: string): Promise<Read<{ books: Record<string, PlaceBook> }>> {
  try {
    const show = await loadShowroomsOf(env, companyId);
    if (!show.ok) return { ok: false, reason: `the showrooms: ${show.reason}` };
    const { at } = show;
    if (!at) return { ok: true, books: {} };
    const ask = { companyId, salesCodes, window: averageWindow(today).months, current: today.slice(0, 7), today, asAt: null };
    return { ok: true, books: await orderBooksBy(getDb(env), ask, (o) => (o === null ? OTHERS : placeKey(at.placeOf(o)))) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** What the worked-out sales of a company that sells in its showrooms are told apart by, place by place, on `today`
    (forecast-place-sold.ts): the sales typed for each on the Performance view, read each time, its average of orders and its
    orders' books, kept a minute. A failed read says why. */
export async function loadPlacesSold(env: Env, sb: Sb, companyId: number, accounts: ForecastAccount[], today: string): Promise<Read<{ sold: PlacesSold }>> {
  const setup = await loadFairSetup(sb, companyId);
  if (!setup.ok) return setup;
  const salesCodes = salesCodesOf(accounts);
  const [typed, average, booked] = await Promise.all([
    loadTyped(sb, companyId),
    placeAverages(env, sb, companyId, setup.groups, accounts, today),
    keptFor(`place-books|${companyId}|${today}|${salesCodes.join(',')}`, () => placeBooks(env, companyId, salesCodes, today)),
  ]);
  if (!typed.ok) return { ok: false, reason: `the Performance view's typed figures: ${typed.reason}` };
  if (!average.ok) return average;
  if (!booked.ok) return { ok: false, reason: `the places' books: ${booked.reason}` };
  const salesLines = new Set(salesCodes.map(LINE_ID.account));
  const ofSales = Object.entries(typed.months).map(([m, lines]) => [m, only(lines, (line) => salesLines.has(line))] as const);
  return {
    ok: true,
    sold: { typed: Object.fromEntries(ofSales.filter(([m, lines]) => m >= today.slice(0, 7) && Object.keys(lines).length > 0)), averages: average.averages, books: booked.books },
  };
}

type Setup = Extract<Awaited<ReturnType<typeof loadFairSetup>>, { ok: true }>;
type History = Extract<Awaited<ReturnType<typeof readAutoHistory>>, { ok: true }>;
type Window = { from: string; to: string; months: string[] };

const NO_REBATES: Read<LineRebates> = { ok: true, rebates: [], drByAccount: {} };
async function rebatesOver(sb: Sb, companyId: number, setup: Setup, accounts: ForecastAccount[], window: Window): Promise<Read<LineRebates>> {
  const got = await loadLineRebates(sb, companyId, { rules: setup.rebateRules, accounts, accessories: setup.accessories, window });
  return got.ok ? got : { ok: false, reason: `the suppliers' rebates: ${got.reason}` };
}

const newOrdersFrom = (s: Setup): AutoInputs['newOrdersFrom'] => (s.sellsAtFairs ? 'performance' : s.sellsInShowrooms ? 'places' : 'average');
function inputsOf(p: {
  today: string; window: string[]; horizon: string[]; setup: Setup; read: History; rebates: LineRebates;
  newOrders: Record<string, number>; typedSales: AutoInputs['typedSales']; accounts: ForecastAccount[];
}): AutoInputs {
  const follows = new Set([...p.setup.pmsRows.filter((r) => r.pms_row === 'commission').map((r) => r.account_code), ...p.setup.merchandise]);
  const drByAccount = { ...p.read.drByAccount };
  for (const [code, sen] of Object.entries(p.rebates.drByAccount)) drByAccount[code] = (drByAccount[code] ?? 0) - sen;
  return {
    current: p.today.slice(0, 7), remainingFraction: remainingFraction(p.today), window: p.window, horizon: p.horizon, history: p.read.history,
    newOrders: p.newOrders, newOrdersFrom: newOrdersFrom(p.setup), typedSales: p.typedSales,
    profile: lineProfile({ accounts: p.accounts, months: p.window.length, drByAccount, follows, rebates: p.rebates.rebates }),
  };
}

/** What a month's worked-out forecast would have been made from on its 1st (owner 2026-12-22, his A: the months gone by
    rebuilt): the books and the orders as they stood that day, over `window` (its 3 finished months, none before the books
    start); a company selling at fairs takes the fairs starting in it at their last same fairs' sales. Nothing typed counts:
    the typed fairs and Performance figures came later. Only the month itself is worked out. An order's status and delivery
    date are today's (no history is kept of either), so one cancelled since that day is not in its open book. A failed read
    says why. */
export async function loadAutoInputsAsAt(
  env: Env, sb: Sb, companyId: number, accounts: ForecastAccount[], month: string, window: Window,
): Promise<Read<{ inputs: AutoInputs }>> {
  try {
    const asAt = `${month}-01`;
    const salesCodes = accounts.filter(isSalesAccount).map((a) => a.code);
    const plCodes = accounts.filter((a) => blockOfSection(a.section) !== null).map((a) => a.code);
    const setup = await loadFairSetup(sb, companyId);
    if (!setup.ok) return setup;
    const [read, rebates] = await Promise.all([
      readAutoHistory(env, { companyId, window: window.months, current: month, today: asAt, asAt, windowTo: window.to, salesCodes, plCodes }),
      rebatesOver(sb, companyId, setup, accounts, window),
    ]);
    if (!read.ok) return { ok: false, reason: `the books: ${read.reason}` };
    if (!rebates.ok) return rebates;
    let newOrders = averageNewOrders([month], window.months, read.history.ordersByMonth);
    if (setup.sellsAtFairs) {
      const fairs = await fairSalesAsAt(env, companyId, month, asAt);
      if (!fairs.ok) return { ok: false, reason: `the fairs: ${fairs.reason}` };
      newOrders = { [month]: fairs.sen };
    }
    return { ok: true, inputs: inputsOf({ today: asAt, window: window.months, horizon: [month], setup, read, rebates, newOrders, typedSales: {}, accounts }) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
