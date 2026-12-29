// ----------------------------------------------------------------------------
// accounting-cashflow-rates — what the Cash Flow's P&L forecast brings the
// customers' money in and pays the fairs' costs by, from the current month on
// (owner 2026-12-22; the rules: acc/cashflow-collection.ts). Read here, used by
// accounting-cashflow-forecast.ts (the forecast, and the rates table's GET / PUT).
//
//   · The measured rates: the actual Cash Flow over the 3 complete months before
//     today (buildReceiptsPayments, the page's own report) — its Deposit and its
//     Settlement lines — over the orders taken in those months (loadDocTotals,
//     the Cash Flow's SO figure) and over the P&L's sales booked in them (the
//     worked-out forecast's own read of the books). Kept 10 minutes per company
//     and window: the months are closed, and the whole Cash Flow is a long read.
//   · The typed rates: scm.acc_cashflow_rates, one row per company and month.
//   · The deposit base: each month's new orders as the Forecast P&L works them
//     out (New orders typed on the Forecast page win); for a company without the
//     Forecast Performance, a month whose sales are typed stands on those sales.
//   · The fairs' costs, for a company selling at fairs: the fairs starting in each
//     month of the worked-out forecast's year (the same kept read as its sales),
//     with what Finance typed over the Performance view, on the accounts the fairs'
//     lines stand for.
// Every read carries the company's predicate.
// ----------------------------------------------------------------------------

import type { Env } from '../../types';
import { todayMyt } from '../lib/my-time';
import { keptFor } from '../lib/forecast-auto';
import { fairStandIns, loadFairSetup } from '../lib/forecast-fairs';
import { fairForecastByMonth } from '../../services/fairForecastMonths';
import { measuredWindow, monthsBetween, addMonthsYm } from '../../acc/cashflow-pnl-forecast';
import {
  FAIR_COST_KEYS, fairCostsOfMonth, measureCollection, ratesOf, typedSalesMonths,
  type CollectionPlan, type FairCostKey, type FairCostPlan, type MeasuredCollection, type TypedRates,
} from '../../acc/cashflow-collection';
import { newOrdersIn } from '../shared/forecast-auto';
import { isSalesAccount, ownOf } from '../shared/forecast-pnl';
import { buildReceiptsPayments, loadDocTotals, rpDbSources } from './accounting-rp';
import { loadTyped } from '../lib/forecast-typed';
import type { CountedForecast } from './accounting-forecast';

type Sb = Parameters<typeof loadDocTotals>[0];
type Fail = { ok: false; reason: string };
type Counted = Extract<CountedForecast, { ok: true }>;

export const RATES_TABLE = 'acc_cashflow_rates';
const failed = (e: unknown): string => String((e as { message?: string }).message ?? e);

/** The company's typed rates. */
export async function loadTypedRates(sb: Sb, companyId: number): Promise<{ ok: true; months: TypedRates } | Fail> {
  const { data, error } = await sb.from(RATES_TABLE).select('month, deposit_bp, settlement_bp').eq('company_id', companyId);
  if (error) return { ok: false, reason: `the typed collection rates: ${failed(error)}` };
  const months: TypedRates = {};
  const bp = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  for (const r of (data ?? []) as Array<{ month: string; deposit_bp: number | string | null; settlement_bp: number | string | null }>) {
    const got = { depositBp: bp(r.deposit_bp), settlementBp: bp(r.settlement_bp) };
    if (got.depositBp !== null || got.settlementBp !== null) months[String(r.month)] = got;
  }
  return { ok: true, months };
}

type Books = { ok: true; depositSen: number; settlementSen: number; ordersSen: number } | Fail;
const BOOKS_TTL_MS = 10 * 60_000;
const BOOKS_MAX = 16;
const books = new Map<string, { at: number; got: Promise<Books> }>();
/** For the tests. */
export const clearCollectionBooks = (): void => { books.clear(); };

function readBooks(sb: Sb, companyId: number, win: { from: string; to: string }, layoutIds: number[]): Promise<Books> {
  const key = `${companyId}|${win.from}|${win.to}`;
  const hit = books.get(key);
  if (hit && Date.now() - hit.at < BOOKS_TTL_MS) return hit.got;
  const got = (async (): Promise<Books> => {
    const [rp, docs] = await Promise.all([
      buildReceiptsPayments(companyId, { from: win.from, to: win.to, byParty: false, wanted: [] }, rpDbSources(sb, companyId, layoutIds)),
      loadDocTotals(sb, companyId, win.from, win.to),
    ]);
    if (!rp.ok) return { ok: false, reason: `the Cash Flow from ${win.from} to ${win.to}: ${rp.reason}` };
    if (!docs.ok) return { ok: false, reason: docs.reason };
    const line = (id: string): number => rp.report.receipts.filter((r) => r.group?.id === id).reduce((s, r) => s + r.totalSen, 0);
    return { ok: true, depositSen: line('DEP'), settlementSen: line('BAL'), ordersSen: docs.totals.soSen };
  })().then((r) => {
    if (!r.ok) books.delete(key);
    return r;
  });
  if (books.size >= BOOKS_MAX) books.delete(books.keys().next().value as string);
  books.set(key, { at: Date.now(), got });
  return got;
}

const monthsOf = (win: { from: string; to: string }): string[] => {
  const first = win.from.slice(0, 7);
  return Array.from({ length: monthsBetween(first, win.to.slice(0, 7)) + 1 }, (_, i) => addMonthsYm(first, i));
};

export type CollectionRead = {
  ok: true;
  plan: CollectionPlan | null;
  measured: MeasuredCollection | null;
  typed: TypedRates;
  fairs: boolean;
  reason: string | null;
};

/** The rates measured over the 3 complete months before `today`; null, and why, when the P&L's sales in them were not
    read (the Forecast P&L's worked-out figures are where they come from). */
export async function loadMeasured(sb: Sb, companyId: number, a: { today: string; layoutIds: number[]; counted: Counted }): Promise<
  { ok: true; measured: MeasuredCollection; reason: null } | { ok: true; measured: null; reason: string } | Fail
> {
  const win = measuredWindow(a.today);
  const auto = a.counted.auto;
  if (!auto.ok) return { ok: true, measured: null, reason: `the Forecast P&L's worked-out figures could not be read (${auto.reason})` };
  const window = monthsOf(win);
  if (!window.every((m) => auto.inputs.window.includes(m))) return { ok: true, measured: null, reason: 'the Forecast P&L was worked out over other months' };
  const got = await readBooks(sb, companyId, win, a.layoutIds);
  if (!got.ok) return got;
  const salesSen = auto.inputs.history.revenueByOrderMonth.filter((r) => window.includes(r.month)).reduce((s, r) => s + r.sen, 0);
  return {
    ok: true, reason: null,
    measured: measureCollection({ from: win.from, to: win.to, depositSen: got.depositSen, ordersSen: got.ordersSen, settlementSen: got.settlementSen, salesSen }),
  };
}

/** What the forecast of `today`'s month on brings the money in by. `counted`: the forecast as every report counts it. */
export async function loadCollectionPlan(env: Env | null, sb: Sb, companyId: number, a: {
  today: string; layoutIds: number[]; counted: Counted; nameOf: (code: string) => string;
}): Promise<CollectionRead | Fail> {
  const [typed, got] = await Promise.all([loadTypedRates(sb, companyId), loadMeasured(sb, companyId, a)]);
  if (!typed.ok) return typed;
  if (!got.ok) return got;
  const auto = a.counted.auto;
  if (got.measured === null || !auto.ok) return { ok: true, plan: null, measured: null, typed: typed.months, fairs: false, reason: got.reason ?? 'no worked-out figures' };
  const measured = got.measured;

  const performance = (m: string): number => newOrdersIn(auto.inputs, a.counted.stored.autoFill, m);
  const typedOrders = (m: string): number | null => ownOf(a.counted.stored.drivers, m)?.newOrdersSen ?? null;
  const newOrders = Object.fromEntries(auto.inputs.horizon.map((m) => [m, typedOrders(m) ?? performance(m)] as const));
  const salesAsOrders = auto.inputs.newOrdersFrom !== 'performance'
    ? typedSalesMonths({
      horizon: auto.inputs.horizon, typed: a.counted.stored.grid, departments: a.counted.stored.departments,
      salesCodes: new Set(a.counted.accounts.filter(isSalesAccount).map((x) => x.code)), newOrdersTyped: (m) => typedOrders(m) !== null || ownOf(auto.inputs.typedSales, m) !== undefined,
    })
    : new Set<string>();

  let fairs: FairCostPlan | null = null;
  const horizon = auto.inputs.horizon;
  if (auto.inputs.newOrdersFrom === 'performance' && env && horizon.length > 0) {
    const first = horizon[0]!;
    const last = horizon[horizon.length - 1]!;
    const today = todayMyt();
    const [read, setup, perf] = await Promise.all([
      keptFor(`fairs|${companyId}|${today}`, () => fairForecastByMonth(env, companyId, first, last, today)),
      loadFairSetup(sb, companyId),
      loadTyped(sb, companyId),
    ]);
    if (!read.ok) return { ok: false, reason: `the fairs: ${read.reason}` };
    if (!setup.ok) return setup;
    if (!perf.ok) return perf;
    const byMonth = new Map(read.months.map((f) => [f.month, f.amounts]));
    const standIns = fairStandIns(a.counted.accounts, setup);
    const accounts: Partial<Record<FairCostKey, Array<{ code: string; name: string }>>> = {};
    for (const key of FAIR_COST_KEYS) {
      const codes = standIns[key] ?? [];
      if (codes.length > 0) accounts[key] = codes.map((code) => ({ code, name: a.nameOf(code) }));
    }
    fairs = {
      through: last,
      months: Object.fromEntries(horizon.map((m) => [m, fairCostsOfMonth(byMonth.get(m) ?? {}, ownOf(perf.months, m) ?? {}, performance(m))] as const)),
      accounts,
    };
  }
  return {
    ok: true,
    plan: { from: a.today.slice(0, 7), newOrders, salesAsOrders, rates: (m) => ratesOf(m, typed.months, measured), fairs },
    measured, typed: typed.months, fairs: fairs !== null, reason: null,
  };
}
