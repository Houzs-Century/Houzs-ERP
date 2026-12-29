// ----------------------------------------------------------------------------
// forecast-kept — each month's forecast kept as it stood (owner 2026-12-22: Actual and
// the Forecast P&L are hard to compare month by month; his 「做」 to keeping each month's
// forecast and to rebuilding September to November, his A).
//
// The Forecast P&L works out a month only from the month it is in on, so a month gone by
// has no forecast left to compare its Actual with. A job keeps, once, each company's
// running month exactly as the Forecast P&L's Actual view shows it that day (on the 1st:
// the forecast the month started with), and rebuilds a month gone by that was never kept:
// what the forecast would have worked out on its 1st, from the books and the orders as
// they stood that day, with nothing typed (rebuilt). One month a run; a month kept is
// never changed. The Forecast P&L, the side-by-side P&L and the Dashboard read a month
// gone by at what was kept for it, with what Finance typed on it since (owner 2026-12-23,
// forecast-past.ts) in place of what it had.
// ----------------------------------------------------------------------------

import type { Env } from '../../types';
import { averageWindow } from './forecast-averages';
import { loadAutoInputs, loadAutoInputsAsAt } from './forecast-auto';
import { loadPast, onListed } from './forecast-past';
import {
  actualColumns, departmentSharesOf, placesSoldFor, loadBought, loadForecastAccounts, loadGrid, loadSupplierBills, loadSupplierMaster, supplierPurchases, type CountedForecast,
} from '../routes/accounting-forecast';
import { actualColumnsOver, tripChargesOver } from '../routes/acc-departments';
import { effectiveForecast, type AutoInputs, type AutoRevenueMonth, type DriverGrid } from '../shared/forecast-auto';
import { actualDepartmentMonth, withDepartments, type DepartmentShares } from '../shared/forecast-departments';
import { sharesByMonth } from '../shared/forecast-place-sold';
import { NO_SHARES, followsSales, pastMonth, pastMonthsTyped, pastTyped, type PastForecast } from '../shared/forecast-past';
import {
  NO_PURCHASES,
  type DepartmentGrid, type DepartmentMonth, type ForecastAccount, type ForecastGrid, type ForecastLines, type SupplierGrid, type SupplierPurchases,
} from '../shared/forecast-pnl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;
type Read<T> = ({ ok: true } & T) | { ok: false; reason: string };

/** The first month kept or rebuilt: the months before it were never compared. */
export const KEPT_FROM = '2026-09';

/** A month's forecast as kept: the company's and each department's figures as the Forecast P&L's Actual view showed them,
    how its sales were worked out (null where they were typed or not worked out), the day it was kept and whether it was
    rebuilt afterwards as at its 1st. */
export type KeptMonth = { month: string; keptOn: string; rebuilt: boolean; figures: DepartmentMonth; revenue: AutoRevenueMonth | null };

type Window = { from: string; to: string; months: string[] };

/** The 3 finished months before `month` a forecast rebuilt as at its 1st is worked out over, none before the books start;
    null when none is left (nothing to rebuild it from). */
export function rebuildWindow(month: string, booksStart: string | null): Window | null {
  const w = averageWindow(`${month}-01`);
  const start = booksStart ? booksStart.slice(0, 7) : '';
  const months = w.months.filter((m) => m >= start);
  return months.length === 0 ? null : { from: `${months[0]}-01`, to: w.to, months };
}

const jobContext = (env: Env, sb: Sb) => ({
  env,
  get: (key: string): unknown => (key === 'supabase' ? sb : undefined),
  json: (body: unknown, status = 200): Response => Response.json(body, { status }),
});
const reasonOf = async (res: Response): Promise<string> => {
  try {
    const b = (await res.json()) as { reason?: unknown; message?: unknown };
    return String(b.reason ?? b.message ?? `HTTP ${res.status}`);
  } catch {
    return `HTTP ${res.status}`;
  }
};

async function sharesOver(env: Env, sb: Sb, companyId: number, accounts: ForecastAccount[], w: Window, today: string | null): Promise<Read<{ shares: DepartmentShares }>> {
  const [cols, trips] = await Promise.all([actualColumnsOver(env, sb, companyId, w.from, w.to), tripChargesOver(jobContext(env, sb), companyId, w.from, w.to)]);
  if (!cols.ok) return { ok: false, reason: `the departments: ${cols.reason}` };
  if (!trips.ok) return { ok: false, reason: `the in-house trips: ${await reasonOf(trips.res)}` };
  const at = today === null ? { ok: true as const, sold: null } : await placesSoldFor(env, sb, companyId, accounts, today, cols.read.places);
  if (!at.ok) return { ok: false, reason: `the showrooms: ${at.reason}` };
  return { ok: true, shares: departmentSharesOf(cols.read, accounts, trips.rows, at.sold) };
}

async function boughtOver(sb: Sb, companyId: number, accounts: ForecastAccount[], w: Window, upTo: string | null): Promise<Read<{ purchases: SupplierPurchases }>> {
  const [master, bills] = await Promise.all([loadSupplierMaster(sb, companyId), loadSupplierBills(sb, companyId, w.from, upTo)]);
  if (!master.ok) return master;
  if (!bills.ok) return bills;
  return { ok: true, purchases: supplierPurchases(master.rows, bills.rows, accounts, w.months) };
}

type Typed = { grid: ForecastGrid; suppliers: SupplierGrid; drivers: DriverGrid; autoFill: Record<string, boolean>; departments: DepartmentGrid };
const NOTHING_TYPED: Typed = { grid: {}, suppliers: {}, drivers: {}, autoFill: {}, departments: {} };

/** One month as the Forecast P&L's Actual view shows it (the page's actualByDepartment, the same arithmetic). */
export function monthAsShown(
  month: string, accounts: ForecastAccount[], typed: Typed, inputs: AutoInputs | null, shares: DepartmentShares, purchases: SupplierPurchases,
): Pick<KeptMonth, 'figures' | 'revenue'> {
  const base = effectiveForecast(typed.grid, typed.autoFill, typed.drivers, inputs, accounts, typed.suppliers, purchases);
  const counted = withDepartments(base, typed.grid, typed.departments, typed.suppliers, inputs, accounts, purchases, shares);
  const figures = actualDepartmentMonth(
    counted.grid[month] ?? {}, typed.suppliers[month] ?? {}, typed.departments[month] ?? {}, counted.usual[month] ?? {}, accounts, purchases,
    sharesByMonth(shares, base, inputs, accounts)(month),
  );
  const worked = [...base.autoMonths, ...base.salesOnly].includes(month);
  const revenue = worked ? base.revenue?.months.find((r) => r.month === month) ?? null : null;
  return { figures, revenue };
}

/** The running month of `today` as the Forecast P&L shows it now: what is typed over the worked-out figures. */
export async function monthNow(env: Env, sb: Sb, companyId: number, today: string): Promise<Read<Pick<KeptMonth, 'figures' | 'revenue'>>> {
  const [accs, stored] = await Promise.all([loadForecastAccounts(sb, companyId), loadGrid(sb, companyId)]);
  if (!accs.ok) return { ok: false, reason: `the forecast's accounts: ${accs.reason}` };
  if (!stored.ok) return { ok: false, reason: `the forecast: ${stored.reason}` };
  const w = averageWindow(today);
  const [auto, shares, bought] = await Promise.all([
    loadAutoInputs(env, sb, companyId, accs.accounts, today), sharesOver(env, sb, companyId, accs.accounts, w, today), boughtOver(sb, companyId, accs.accounts, w, null),
  ]);
  if (!auto.ok) return { ok: false, reason: `the worked-out figures: ${auto.reason}` };
  if (!shares.ok) return shares;
  if (!bought.ok) return { ok: false, reason: `what was bought: ${bought.reason}` };
  return { ok: true, ...monthAsShown(today.slice(0, 7), accs.accounts, stored, auto.inputs, shares.shares, bought.purchases) };
}

/** A month gone by as the forecast would have worked it out on its 1st, over `w` (rebuildWindow), nothing typed. */
export async function monthRebuilt(env: Env, sb: Sb, companyId: number, month: string, w: Window): Promise<Read<Pick<KeptMonth, 'figures' | 'revenue'>>> {
  const accs = await loadForecastAccounts(sb, companyId);
  if (!accs.ok) return { ok: false, reason: `the forecast's accounts: ${accs.reason}` };
  const [auto, shares, bought] = await Promise.all([
    loadAutoInputsAsAt(env, sb, companyId, accs.accounts, month, w), sharesOver(env, sb, companyId, accs.accounts, w, null), boughtOver(sb, companyId, accs.accounts, w, w.to),
  ]);
  if (!auto.ok) return { ok: false, reason: `the worked-out figures: ${auto.reason}` };
  if (!shares.ok) return shares;
  if (!bought.ok) return { ok: false, reason: `what was bought: ${bought.reason}` };
  return { ok: true, ...monthAsShown(month, accs.accounts, NOTHING_TYPED, auto.inputs, shares.shares, bought.purchases) };
}

const addMonth = (ym: string, n: number): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

/** A month the job still has to keep: the running one (now) or one gone by (rebuilt over `window`). */
export type KeptToDo = { companyId: number; month: string } & ({ rebuilt: false } | { rebuilt: true; window: Window });

/** What the job has left, the running months first (each is kept as it stands that day), then every company's months
    gone by since KEPT_FROM, oldest first; one with no window month on or after the books' start is left alone. */
export function keptToDo(today: string, companies: ReadonlyArray<{ companyId: number; booksStart: string | null; kept: ReadonlySet<string> }>): KeptToDo[] {
  const current = today.slice(0, 7);
  const now: KeptToDo[] = companies.filter((c) => !c.kept.has(current)).map((c) => ({ companyId: c.companyId, month: current, rebuilt: false }));
  const gone: KeptToDo[] = companies.flatMap((c) => {
    const out: KeptToDo[] = [];
    for (let m = KEPT_FROM; m < current; m = addMonth(m, 1)) {
      if (c.kept.has(m)) continue;
      const window = rebuildWindow(m, c.booksStart);
      if (window) out.push({ companyId: c.companyId, month: m, rebuilt: true, window });
    }
    return out;
  });
  return [...now, ...gone];
}

/** One run of the job: the first month keptToDo names worked out and kept (never over one already kept). `kept`: which
    (company/month), null when nothing was left; `left`: what the next runs still have. A failed read throws. */
export async function keepNextForecast(env: Env, sb: Sb, today: string): Promise<{ kept: string | null; left: number }> {
  const cos = await sb.schema('public').from('companies').select('id').order('id');
  if (cos.error) throw new Error(`companies: ${cos.error.message}`);
  const companies: Array<{ companyId: number; booksStart: string | null; kept: ReadonlySet<string> }> = [];
  for (const id of ((cos.data ?? []) as Array<{ id: number | string }>).map((r) => Number(r.id))) {
    const [settings, kept] = await Promise.all([
      sb.from('acc_company_settings').select('books_start_date').eq('company_id', id).maybeSingle(),
      sb.from('acc_forecast_kept').select('month').eq('company_id', id),
    ]);
    if (settings.error) throw new Error(`company ${id} settings: ${settings.error.message}`);
    if (kept.error) throw new Error(`company ${id} kept forecasts: ${kept.error.message}`);
    const booksStart = (settings.data as { books_start_date?: string | null } | null)?.books_start_date ?? null;
    companies.push({ companyId: id, booksStart, kept: new Set(((kept.data ?? []) as Array<{ month: string }>).map((r) => r.month)) });
  }
  const todo = keptToDo(today, companies);
  const next = todo.at(0);
  if (!next) return { kept: null, left: 0 };
  const got = next.rebuilt ? await monthRebuilt(env, sb, next.companyId, next.month, next.window) : await monthNow(env, sb, next.companyId, today);
  if (!got.ok) throw new Error(`company ${next.companyId} ${next.month}: ${got.reason}`);
  const { error } = await sb.from('acc_forecast_kept').upsert({
    company_id: next.companyId, month: next.month, kept_on: today, rebuilt: next.rebuilt, figures: got.figures, revenue: got.revenue, taken_by: 'forecast-kept job',
  }, { onConflict: 'company_id,month', ignoreDuplicates: true });
  if (error) throw new Error(`company ${next.companyId} ${next.month}: ${error.message}`);
  return { kept: `${next.companyId}/${next.month}`, left: todo.length - 1 };
}

/** The company's kept months from `from` to `to` (YYYY-MM, both included), in order. */
export async function loadKept(sb: Sb, companyId: number, from: string, to: string): Promise<Read<{ months: KeptMonth[] }>> {
  const { data, error } = await sb.from('acc_forecast_kept').select('month, kept_on, rebuilt, figures, revenue')
    .eq('company_id', companyId).gte('month', from).lte('month', to).order('month');
  if (error) return { ok: false, reason: `the kept forecasts: ${error.message}` };
  return {
    ok: true,
    months: ((data ?? []) as Array<{ month: string; kept_on: string; rebuilt: boolean; figures: DepartmentMonth; revenue: AutoRevenueMonth | null }>)
      .map((r) => ({ month: String(r.month), keptOn: String(r.kept_on).slice(0, 10), rebuilt: r.rebuilt === true, figures: r.figures, revenue: r.revenue ?? null })),
  };
}

/** A month gone by's company lines, all the side-by-side P&L and the Dashboard read of it. */
export type KeptTotals = { month: string; lines: ReadonlyArray<{ code: string; amountSen: number }> };

/** Its lines as the grid holds a month: each line at its amount. */
export const keptLines = (k: KeptTotals): ForecastLines => Object.fromEntries(k.lines.map((l) => [l.code, { amtSen: Number(l.amountSen) }]));

/** The forecast as the side-by-side P&L and the Dashboard count it: each month before `current` that was kept, at what was
    kept for it (owner 2026-12-22), whatever is typed for it now. */
export function withKept(counted: Extract<CountedForecast, { ok: true }>, kept: readonly KeptTotals[], current: string): Extract<CountedForecast, { ok: true }> {
  const gone = kept.filter((k) => k.month < current);
  if (gone.length === 0) return counted;
  const grid = { ...counted.grid };
  const suppliers = { ...counted.suppliers };
  for (const k of gone) {
    grid[k.month] = keptLines(k);
    delete suppliers[k.month];
  }
  return { ...counted, grid, suppliers };
}

/** The months gone by before `current` as stored, for the side-by-side P&L and the Dashboard: the company lines of every one
    kept (from KEPT_FROM) and what is typed on any. */
export type PastStored = { kept: KeptTotals[]; typed: PastForecast };
export async function loadPastStored(sb: Sb, companyId: number, current: string): Promise<Read<PastStored>> {
  const [kept, typed] = await Promise.all([
    sb.from('acc_forecast_kept').select('month, lines:figures->total->lines').eq('company_id', companyId).gte('month', KEPT_FROM).lt('month', current).order('month'),
    loadPast(sb, companyId),
  ]);
  if (kept.error) return { ok: false, reason: `the kept forecasts: ${kept.error.message}` };
  if (!typed.ok) return typed;
  return {
    ok: true,
    kept: ((kept.data ?? []) as Array<{ month: string; lines: Array<{ code: string; amountSen: number }> | null }>)
      .map((r) => ({ month: String(r.month), lines: (r.lines ?? []).map((l) => ({ code: String(l.code), amountSen: Number(l.amountSen) })) })),
    typed: typed.past,
  };
}

/** The forecast with every month gone by at its own: as kept, and what is typed on it over that (owner 2026-12-23), as the
    Forecast P&L shows it. The kept months are read whole, and how a line is split read, only for what is typed. */
export async function withPast(
  env: Env | null, sb: Sb, companyId: number, today: string, counted: Extract<CountedForecast, { ok: true }>, stored: PastStored,
): Promise<CountedForecast> {
  const current = today.slice(0, 7);
  const listed = onListed(stored.typed, counted.accounts);
  const months = pastMonthsTyped(listed).filter((m) => m < current);
  if (months.length === 0) return withKept(counted, stored.kept, current);
  const typed = months.map((m) => pastTyped(listed, m));
  const any = (what: 'departments' | 'suppliers'): boolean => typed.some((t) => Object.keys(t[what]).length > 0);
  const [kept, cols, bought] = await Promise.all([
    loadKept(sb, companyId, months[0]!, months.at(-1)!),
    any('departments') ? actualColumns(env, sb, companyId, today) : null,
    any('suppliers') ? loadBought(sb, companyId, today) : null,
  ]);
  if (!kept.ok) return kept;
  if (cols && !cols.ok) return { ok: false, reason: `the months gone by, by department: ${cols.reason}` };
  if (bought && !bought.ok) return { ok: false, reason: `the months gone by, by supplier: ${bought.reason}` };
  const { accounts, auto } = counted;
  const at = {
    accounts, follows: followsSales(auto.ok ? auto.inputs : null),
    shares: cols ? departmentSharesOf(cols.read, accounts, [], null) : NO_SHARES,
    purchases: bought ? supplierPurchases(bought.master, bought.bills, accounts, averageWindow(today).months) : NO_PURCHASES,
  };
  const now = months.map((month, i): KeptTotals => ({ month, lines: pastMonth(kept.months.find((k) => k.month === month)?.figures ?? null, typed[i]!, at).total.lines }));
  return withKept(counted, [...stored.kept.filter((k) => !months.includes(k.month)), ...now], current);
}
