import type { Env } from '../../types';
import { averageWindow } from './forecast-averages';
import { loadFairSetup } from './forecast-fairs';
import { paginateAll } from './paginate-all';
import { readAutoHistory } from './forecast-auto-read';
import { fairForecastByMonth } from '../../services/fairForecastMonths';
import { lineProfile, monthsFrom, type AutoInputs } from '../shared/forecast-auto';
import { LINE_ID, blockOfSection, isSalesAccount, type FairMonth, type ForecastAccount } from '../shared/forecast-pnl';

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
      .in('line', [...TYPED_INCOME.keys()]).order('month').order('line').range(f, t));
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

/** What the worked-out forecast is made from for the company on `today`: the books' and the fairs' reads are kept a
    minute, the setup and the Performance view's typed figures read each time. A failed read says why. */
export async function loadAutoInputs(env: Env, sb: Sb, companyId: number, accounts: ForecastAccount[], today: string): Promise<Read<{ inputs: AutoInputs }>> {
  try {
    const window = averageWindow(today);
    const current = today.slice(0, 7);
    const horizon = monthsFrom(current, AUTO_MONTHS);
    const salesCodes = accounts.filter(isSalesAccount).map((a) => a.code);
    const plCodes = accounts.filter((a) => blockOfSection(a.section) !== null).map((a) => a.code);
    const [setup, read] = await Promise.all([
      loadFairSetup(sb, companyId),
      keptFor(`books|${companyId}|${today}|${plCodes.join(',')}|${salesCodes.join(',')}`, () => readAutoHistory(env, {
        companyId, window: window.months, current, today, windowTo: window.to, salesCodes, plCodes,
      })),
    ]);
    if (!setup.ok) return setup;
    if (!read.ok) return { ok: false, reason: `the books: ${read.reason}` };
    let newOrders = averageNewOrders(horizon, window.months, read.history.ordersByMonth);
    if (setup.sellsAtFairs) {
      const [fairs, typed] = await Promise.all([
        keptFor(`fairs|${companyId}|${today}`, () => fairForecastByMonth(env, companyId, horizon[0]!, horizon[horizon.length - 1]!, today)),
        typedPerformanceIncome(sb, companyId),
      ]);
      if (!fairs.ok) return { ok: false, reason: `the fairs: ${fairs.reason}` };
      if (!typed.ok) return typed;
      newOrders = performanceNewOrders(horizon, fairs.months, typed.byMonth);
    }
    const follows = new Set([...setup.pmsRows.filter((r) => r.pms_row === 'commission').map((r) => r.account_code), ...setup.merchandise]);
    return {
      ok: true,
      inputs: {
        current, remainingFraction: remainingFraction(today), window: window.months, horizon, history: read.history,
        newOrders, newOrdersFrom: setup.sellsAtFairs ? 'performance' : 'average',
        profile: lineProfile({ accounts, months: window.months.length, drByAccount: read.drByAccount, follows }),
      },
    };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
