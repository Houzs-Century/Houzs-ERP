// ----------------------------------------------------------------------------
// accounting-forecast — the Forecast P&L's doors (owner 2026-09-21: 我也需要这
// 个功能 — the Hookka Forecast P&L, trading edition; 做).
//
//   GET /accounting/forecast                       the grid, its supplier figures, the P&L accounts a
//                                                  line may name (active leaves, sectioned as the
//                                                  statement sections them, the purchase accounts
//                                                  marked), the P&L layout tree the page lays the
//                                                  rows on, the company's suppliers (each with
//                                                  the purchase accounts it billed lately) and what
//                                                  was bought from each, month by month, which the
//                                                  purchase lines are shared out to them by
//                                                  — and, since the owner's 2026-12-18 「我希望他是
//                                                  自动算的」, each month's typed drivers, its switch,
//                                                  and what the worked-out months are made from;
//                                                  since 2026-12-21, what is typed for one department;
//                                                  since 2026-12-23, `past`: what is typed on the
//                                                  months gone by, over the forecast kept for each
//   PUT /accounting/forecast  { months, suppliers, drivers, autoFill, departments, past }
//                                                  the WHOLE grid from this month on: validated cell
//                                                  by cell (the first bad cell is named, nothing is
//                                                  kept), months absent from the body are removed (one
//                                                  gone by stays as it was typed); a body without
//                                                  `suppliers` / `drivers` / `autoFill` /
//                                                  `departments` keeps each kept month's (a new
//                                                  month is switched on); `past` names the months gone
//                                                  by that changed, each whole, the others stay
//   GET /accounting/forecast/figures?from&to       each month's figures as they count (what is typed
//                                                  over the worked-out figures) — the Dashboard's
//                                                  forecast side, the same arithmetic the page shows
//   GET /accounting/forecast/fairs?from&to         the Performance view's fairs (owner 2026-12-03):
//                                                  each month's fairs by the month they start, and
//                                                  the accounts each fairs' line stands in for
//   GET /accounting/forecast/departments           the Performance view's departments (owner
//                                                  2026-12-11): the 3-month averages of what the
//                                                  fairs do not carry, by department, and the
//                                                  charges between departments; for a company that
//                                                  sells in its showrooms by place (owner
//                                                  2026-12-28)
//   GET /accounting/forecast/actual-departments    the Actual view's departments, either company's
//                                                  (owner 2026-12-21): the Department P&L's Actual
//                                                  over the last 3 whole months, a month's average
//                                                  by department, and the charges between them
//   GET, PUT /accounting/forecast/performance      what is typed over the Performance view:
//                                                  accounting-forecast-performance.ts
//
// scm.acc_forecast_pnl is a planning table, one row per month per company;
// nothing here posts. The rules — one of amount / percent, a sales line an
// amount, a purchase line with a supplier typed is its suppliers' sum, the
// blocks' totals — live in scm/shared/forecast-pnl.ts, vendored byte-identical
// to the page.
// Reading takes the statements' key, writing the vouchers' write key. Every
// read and write carries the active company's predicate — the accounts, the
// bindings, the grid, the suppliers and the ledger alike.
// ----------------------------------------------------------------------------

import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { defaultSectionFor } from '../lib/account-sections';
import { paginateAll, readAll } from '../lib/paginate-all';
import { todayMyt } from '../lib/my-time';
import { wholeRead } from '../../acc/ledger-reads';
import { countsInTheBooks } from '../../acc/reversal-pairs';
import { allowedIds, resolveLayout } from './accounting-report-layouts';
import { fairStandIns, loadFairSetup, loadHowItSells } from '../lib/forecast-fairs';
import { placeDepartments } from '../lib/forecast-place-averages';
import { fairForecastByMonth } from '../../services/fairForecastMonths';
import { averageWindow, forecastAverages, forecastBetween, rebatesOnCost, salesShares, teamAverages } from '../lib/forecast-averages';
import { actualColumnsOver, forecastColumns, performanceColumnsOver, placeColumnsOver, placeKeys, tripChargesOver, type ActualColumns } from './acc-departments';
import { OTHERS } from '../lib/department-showrooms';
import { keptFor, loadAutoInputs, loadPlacesSold } from '../lib/forecast-auto';
import { loadPast, onListed, savePast, validatePast } from '../lib/forecast-past';
import type { Env } from '../../types';
import {
  driversOf, effectiveForecast, validateAutoFill, validateDrivers,
  type AutoInputs, type DriverGrid, type ForecastDrivers, type MonthRebate, type TimedSales,
} from '../shared/forecast-auto';
import {
  FORECAST_MONTH_RE, NO_PURCHASES, blockOfSection, isPurchaseAccount, isPurchaseOfChart, isSalesAccount, monthFigures, ownOf, sortedMonths, standInCodes, validateDepartments, validateGrid,
  validateSuppliers,
  type DepartmentGrid, type DepartmentLines, type ForecastAccount, type ForecastDepartments, type ForecastGrid, type ForecastLines, type SupplierGrid, type SupplierLines, type SupplierPurchases,
} from '../shared/forecast-pnl';
import { withDepartments, type DepartmentShares } from '../shared/forecast-departments';
import type { PlacesSold } from '../shared/forecast-place-sold';
import { only, sumOf } from '../shared/forecast-places';
import type { PastForecast } from '../shared/forecast-past';

type Ctx = any;
type Sb = any;
type Row = Record<string, unknown>;

export const READ_PERM = 'scm.payment_voucher.post';
export const WRITE_PERM = 'scm.payment_voucher.write';
export const NO_READ = { error: "You don't have permission to read the forecast." };
export const NO_WRITE = { error: "You don't have permission to change the forecast." };
export const who = (c: Ctx): string => String((c.get('houzsUser') as { name?: string } | undefined)?.name ?? (c.get('user') as { id?: string } | undefined)?.id ?? '');

/** The P&L's own accounts a forecast line may name: active leaves of the five
    blocks, sectioned as the statement sections them (the stored section, else
    the default shelf for the type — the P&L's own rule). A PURCHASE account
    carries its `basis`: the sales accounts of the item groups bound to it
    (scm.acc_item_group_accounts — bedding's two groups both name 601-0001 →
    500-0001), so its percentage is of its own group's sales, not the month's
    whole (owner 2026-09-29). A bound sales account that is not itself a
    forecast line (inactive, a header) is left out; a binding with none left
    stamps nothing and the line stays on the whole sales. A purchase account
    (isPurchaseOfChart: bound to an item group as its purchase account, or
    named a purchase under Cost of Goods Sold) carries `purchase: true` — its
    month may be split by supplier. */
export async function loadForecastAccounts(sb: Sb, companyId: number): Promise<{ ok: true; accounts: ForecastAccount[] } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('accounts')
    .select('account_code, account_name, account_type, parent_code, section, is_active')
    .eq('company_id', companyId);
  if (error) return { ok: false, reason: String((error as { message?: string }).message ?? error) };
  const rows = (data ?? []) as Array<{ account_code: string; account_name: string | null; account_type: string; parent_code: string | null; section: string | null; is_active: boolean | null }>;
  const parents = new Set(rows.map((r) => r.parent_code).filter((p): p is string => p != null && p !== ''));
  const accounts = rows
    .filter((r) => r.is_active !== false && !parents.has(r.account_code))
    .map((r) => ({
      code: r.account_code,
      name: r.account_name ?? r.account_code,
      type: r.account_type,
      section: r.section ?? defaultSectionFor(r.account_type, r.account_code),
    }))
    .filter((a) => blockOfSection(a.section) !== null)
    .sort((a, b) => a.code.localeCompare(b.code));
  const { data: bound, error: bErr } = await sb.from('acc_item_group_accounts')
    .select('group_code, sales_account, purchase_account')
    .eq('company_id', companyId);
  if (bErr) return { ok: false, reason: String((bErr as { message?: string }).message ?? bErr) };
  const salesCodes = new Set(accounts.filter(isSalesAccount).map((a) => a.code));
  const basisOf = new Map<string, Set<string>>();
  const boundPurchase = new Set<string>();
  for (const b of (bound ?? []) as Array<{ sales_account: string | null; purchase_account: string | null }>) {
    const purchase = String(b.purchase_account ?? '').trim();
    const sales = String(b.sales_account ?? '').trim();
    if (purchase) boundPurchase.add(purchase);
    if (!purchase || !sales || !salesCodes.has(sales)) continue;
    const set = basisOf.get(purchase) ?? new Set<string>();
    set.add(sales);
    basisOf.set(purchase, set);
  }
  return {
    ok: true,
    accounts: accounts.map((a) => {
      const set = basisOf.get(a.code);
      const withBasis: ForecastAccount = set && set.size > 0 && !isSalesAccount(a) ? { ...a, basis: [...set].sort() } : a;
      return isPurchaseOfChart(a, boundPurchase.has(a.code)) ? { ...withBasis, purchase: true } : withBasis;
    }),
  };
}

export type StoredForecast = {
  ok: true; grid: ForecastGrid; suppliers: SupplierGrid; drivers: DriverGrid; autoFill: Record<string, boolean>; departments: DepartmentGrid;
} | { ok: false; reason: string };

/** The company's forecast as stored: each month's lines, its supplier
    figures where it has any (a month with none is absent from `suppliers`),
    its typed drivers where it has any, whether it takes the worked-out
    figures (a row from before the switch reads off), and what is typed for
    one department where it has any. */
export async function loadGrid(sb: Sb, companyId: number): Promise<StoredForecast> {
  const { data, error } = await sb.from('acc_forecast_pnl').select('month, lines, suppliers, drivers, auto_fill, departments').eq('company_id', companyId);
  if (error) return { ok: false, reason: String((error as { message?: string }).message ?? error) };
  const grid: ForecastGrid = {};
  const suppliers: SupplierGrid = {};
  const drivers: DriverGrid = {};
  const autoFill: Record<string, boolean> = {};
  const departments: DepartmentGrid = {};
  for (const r of (data ?? []) as Array<{
    month: string; lines: ForecastLines | null; suppliers: SupplierLines | null; drivers?: unknown; auto_fill?: boolean | null; departments?: DepartmentLines | null;
  }>) {
    const month = String(r.month);
    grid[month] = (r.lines ?? {}) as ForecastLines;
    if (r.suppliers && Object.keys(r.suppliers).length > 0) suppliers[month] = r.suppliers;
    const d = driversOf(r.drivers);
    if (d.newOrdersSen !== null || d.depositBp !== null || d.undatedBp !== null) drivers[month] = d;
    autoFill[month] = r.auto_fill === true;
    if (r.departments && Object.keys(r.departments).length > 0) departments[month] = r.departments;
  }
  return { ok: true, grid, suppliers, drivers, autoFill, departments };
}

/** The worked-out forecast's inputs as read, or why they could not be. */
export type AutoRead = { ok: true; inputs: AutoInputs } | { ok: false; reason: string };

type ForecastRead = { ok: true; accounts: ForecastAccount[]; stored: Extract<StoredForecast, { ok: true }>; auto: AutoRead };
async function readForecast(env: Env | null, sb: Sb, companyId: number, today: string): Promise<ForecastRead | { ok: false; reason: string }> {
  const [accs, stored] = await Promise.all([loadForecastAccounts(sb, companyId), loadGrid(sb, companyId)]);
  if (!accs.ok) return { ok: false, reason: `forecast accounts: ${accs.reason}` };
  if (!stored.ok) return { ok: false, reason: `forecast: ${stored.reason}` };
  const auto: AutoRead = env ? await loadAutoInputs(env, sb, companyId, accs.accounts, today) : { ok: false, reason: 'not read here' };
  return { ok: true, accounts: accs.accounts, stored, auto };
}

/** The Department P&L's Actual over the 3 whole months before `today`'s, read at most once a minute. */
export const actualColumns = (env: Env | null, sb: Sb, companyId: number, today: string): ReturnType<typeof actualColumnsOver> => {
  const window = averageWindow(today);
  return keptFor(`departments|${companyId}|${today}`, () => actualColumnsOver(env, sb, companyId, window.from, window.to));
};
/** What a company's places' worked-out sales are made from on `today`; null for one not told apart by place. */
export const placesSoldFor = async (
  env: Env | null, sb: Sb, companyId: number, accounts: ForecastAccount[], today: string, at: ActualColumns['places'],
): Promise<{ ok: true; sold: PlacesSold | null } | { ok: false; reason: string }> =>
  (env && at ? loadPlacesSold(env, sb, companyId, accounts, today) : { ok: true, sold: null });
const NOTHING: ReadonlySet<string> = new Set();
type Trips = Parameters<typeof forecastBetween>[1];
const averagesIn = (lines: ForecastDepartments['lines'], keep: (column: string) => boolean): ForecastDepartments['lines'] =>
  Object.fromEntries(Object.entries(lines).map(([code, at]) => [code, only(at, keep)] as const).filter(([, at]) => Object.keys(at).length > 0));
/** How Actual is split by department, from the Department P&L's Actual over the last 3 whole months; `trips`: the in-house
    setup and dismantle trips month by month, which move no company figure. Where the selling department is told apart by
    place its average is its places' added up, and `sold` is what their worked-out sales are made from (placesSoldFor), null
    where no month is worked out. */
export function departmentSharesOf(p: ActualColumns, accounts: ForecastAccount[], trips: Trips, sold: PlacesSold | null): DepartmentShares {
  const { lines } = forecastAverages({
    months: p.months, columns: p.columns.map((x) => ({ ...x, skip: NOTHING })), carried: new Set(accounts.map((a) => a.code)), replaced: NOTHING,
  });
  const { places } = p;
  const inside = new Set(places?.columns.map((x) => x.key));
  const ofPlaces = averagesIn(lines, (key) => inside.has(key));
  const asOne = Object.fromEntries(Object.entries(ofPlaces).map(([code, at]) => [code, { [p.selling]: sumOf(at) }] as const));
  const rest = averagesIn(lines, (key) => !inside.has(key));
  return {
    months: p.months, columns: p.labels, selling: p.selling,
    lines: Object.fromEntries(Object.keys(lines).map((code) => [code, { ...ownOf(asOne, code), ...ownOf(rest, code) }] as const)),
    homes: Object.fromEntries(accounts.flatMap((a) => {
      const block = blockOfSection(a.section);
      return block ? [[a.code, p.homeOf(a.code, block)] as const] : [];
    })),
    between: forecastBetween(p.rated, trips, p.months),
    service: p.service,
    places: places && {
      sell: places.sell, fairs: 'exhibition', others: OTHERS, department: p.selling, columns: places.columns, lines: ofPlaces, sold,
      homes: Object.fromEntries(accounts.flatMap((a) => { const at = places.keptTo(a.code); return at === null ? [] : [[a.code, at] as const]; })),
    },
  };
}

/** The forecast as every report counts it (owner 2026-12-18): what is typed, over the worked-out figures in the
    months that take them; for a month whose sales are worked out, its deposits and the rest; and the suppliers'
    rebates in each worked-out month. With no `env` (or when the worked-out figures cannot be read) it is what is
    typed, and `auto` says why. What is typed for one department is in it (owner 2026-12-21), so every report
    follows a department's page; how a line is split is read only when something is, and the forecast is not
    counted without it. */
export type CountedForecast = {
  ok: true; accounts: ForecastAccount[]; stored: Extract<StoredForecast, { ok: true }>; auto: AutoRead;
  grid: ForecastGrid; suppliers: SupplierGrid; purchases: SupplierPurchases; soFar: SupplierPurchases; timedSales: Record<string, TimedSales>;
  rebates: Record<string, MonthRebate[]>;
} | { ok: false; reason: string };

/** What a reader wants of the purchase lines' suppliers: each one's part, or the lines' totals alone, which a part moves only
    while a supplier is typed or gives a rebate (with neither, nothing is read). `at`: the parts are by what was bought over
    the 3 whole months before this day's month (`purchases`); `soFar`: what was bought in that month up to the day. */
export type SuppliersAsked = { at: string; need: 'parts' | 'totals' };

export async function loadCountedForecast(env: Env | null, sb: Sb, companyId: number, today: string, asked: SuppliersAsked): Promise<CountedForecast> {
  const [read, early] = await Promise.all([readForecast(env, sb, companyId, today), asked.need === 'parts' ? loadBought(sb, companyId, asked.at) : null]);
  if (!read.ok) return read;
  const { accounts, stored, auto } = read;
  const inputs = auto.ok ? auto.inputs : null;
  const byPart = Object.keys(stored.suppliers).length > 0 || (inputs?.profile.rebates.length ?? 0) > 0;
  const bought = early ?? (byPart ? await loadBought(sb, companyId, asked.at) : null);
  if (bought && !bought.ok) return { ok: false, reason: `forecast by supplier: ${bought.reason}` };
  const boughtOver = (months: string[]): SupplierPurchases => (bought ? supplierPurchases(bought.master, bought.bills, accounts, months) : NO_PURCHASES);
  const purchases = boughtOver(averageWindow(asked.at).months);
  let counted = effectiveForecast(stored.grid, stored.autoFill, stored.drivers, inputs, accounts, stored.suppliers, purchases);
  if (Object.keys(stored.departments).length > 0) {
    const cols = await actualColumns(env, sb, companyId, today);
    if (!cols.ok) return { ok: false, reason: `forecast by department: ${cols.reason}` };
    const at = await placesSoldFor(env, sb, companyId, accounts, today, cols.read.places);
    if (!at.ok) return { ok: false, reason: `forecast by showroom: ${at.reason}` };
    counted = withDepartments(counted, stored.grid, stored.departments, stored.suppliers, inputs, accounts, purchases, departmentSharesOf(cols.read, accounts, [], at.sold));
  }
  return {
    ok: true, accounts, stored, auto, grid: counted.grid, suppliers: stored.suppliers, timedSales: counted.timedSales, rebates: counted.rebates,
    purchases, soFar: boughtOver([asked.at.slice(0, 7)]),
  };
}

const driversRow = (d: ForecastDrivers | undefined): Record<string, number> =>
  Object.fromEntries(Object.entries(d ?? {}).filter((e): e is [string, number] => typeof e[1] === 'number'));
const departmentsIn = (g: DepartmentGrid): string[] => Object.values(g).flatMap((lines) => Object.values(lines).flatMap((cells) => Object.keys(cells)));

/** A supplier of the company as the page offers it: `recent` — the purchase
    accounts its bills (purchase invoices, AP invoices) landed on lately. */
export type ForecastSupplier = { id: string; code: string; name: string; active: boolean; recent: string[] };

/** "Lately": from the first day of the month three months before this one
    (the window the Hookka page lists a material's suppliers from) — on
    2026-11-24, from 2026-08-01. */
export function recentFrom(today: string): string {
  const [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
  const back = y * 12 + (m - 1) - 3;
  return `${Math.floor(back / 12)}-${String((back % 12) + 1).padStart(2, '0')}-01`;
}

export type SupplierBillLine = {
  je_no: string; entry_date: string; account_code: string; debit_sen: number | null; credit_sen: number | null;
  party_type: string | null; party_code: string | null;
  posted: boolean | null; reversed?: boolean | null; reversed_by_je?: string | null;
};

const net = (byMonth: Record<string, number>): number => Object.values(byMonth).reduce((n, sen) => n + sen, 0);

/** What each supplier billed each purchase account, month by month: the bills'
    ledger lines (one journal per bill, its supplier on the AP line), debit less
    credit on the purchase accounts; a reversed bill and its contra count nowhere
    (the books' own rule), and what nets to nothing or less over them all is not
    a purchase. supplier code → account code → 'YYYY-MM' → sen. */
export function billedBySupplier(rows: SupplierBillLine[], purchaseCodes: ReadonlySet<string>): Map<string, Map<string, Record<string, number>>> {
  const counted = rows.filter((r) => countsInTheBooks(r));
  const supplierOf = new Map<string, string>();
  for (const r of counted) if (r.party_type === 'SUPPLIER' && r.party_code) supplierOf.set(r.je_no, r.party_code);
  const all = new Map<string, Map<string, Record<string, number>>>();
  for (const r of counted) {
    const supplier = supplierOf.get(r.je_no);
    if (!supplier || !purchaseCodes.has(r.account_code)) continue;
    const by = all.get(supplier) ?? new Map<string, Record<string, number>>();
    const months = by.get(r.account_code) ?? {};
    const month = String(r.entry_date).slice(0, 7);
    months[month] = (months[month] ?? 0) + Number(r.debit_sen ?? 0) - Number(r.credit_sen ?? 0);
    by.set(r.account_code, months);
    all.set(supplier, by);
  }
  return new Map([...all].flatMap(([supplier, by]) => {
    const kept = [...by].filter(([, months]) => net(months) > 0);
    return kept.length > 0 ? [[supplier, new Map(kept)] as const] : [];
  }));
}

const purchaseCodes = (accounts: readonly ForecastAccount[]): Set<string> => new Set(accounts.filter(isPurchaseAccount).map((a) => a.code));

export type SupplierMasterRow = { id: string; code: string; name: string | null; status: string | null; payment_terms: string | null };
const failed = (e: unknown): string => String((e as { message?: string }).message ?? e);

/** The active company's suppliers, any status (a keyed one must keep its name), with their payment terms. */
export async function loadSupplierMaster(sb: Sb, companyId: number): Promise<{ ok: true; rows: SupplierMasterRow[] } | { ok: false; reason: string }> {
  const { data, error } = await readAll((from, to) => sb.from('suppliers').select('id, code, name, status, payment_terms').eq('company_id', companyId).order('id').range(from, to));
  if (error) return { ok: false, reason: `suppliers: ${failed(error)}` };
  return { ok: true, rows: (data ?? []) as SupplierMasterRow[] };
}

/** The active company's supplier bills dated from `from` (and up to `to`, when one is named), as ledger lines. */
export async function loadSupplierBills(sb: Sb, companyId: number, from: string, to: string | null): Promise<{ ok: true; rows: SupplierBillLine[] } | { ok: false; reason: string }> {
  const { data, error } = await wholeRead(paginateAll<SupplierBillLine>((f: number, t: number) => {
    const q = sb.from('v_gl_entries')
      .select('je_no, entry_date, account_code, debit_sen, credit_sen, party_type, party_code, posted, reversed, reversed_by_je')
      .eq('company_id', companyId)
      .in('source_type', ['PI', 'API'])
      .gte('entry_date', from);
    return (to ? q.lte('entry_date', to) : q).order('line_id').range(f, t);
  }));
  if (error) return { ok: false, reason: `supplier bills: ${failed(error)}` };
  return { ok: true, rows: (data ?? []) as SupplierBillLine[] };
}

/** What each purchase account was bought from each active supplier over `months` (owner 2026-12-21: 「要，自动填」: a purchase
    line is shared out to its suppliers by it). */
export function supplierPurchases(master: SupplierMasterRow[], bills: SupplierBillLine[], accounts: ForecastAccount[], months: string[]): SupplierPurchases {
  const billed = billedBySupplier(bills.filter((r) => months.includes(String(r.entry_date).slice(0, 7))), purchaseCodes(accounts));
  const lines: SupplierPurchases['lines'] = {};
  for (const s of master) {
    if (s.status !== 'ACTIVE') continue;
    for (const [code, byMonth] of billed.get(String(s.code)) ?? []) (lines[code] ??= {})[String(s.id)] = byMonth;
  }
  return { months, lines };
}

type Bought = { ok: true; master: SupplierMasterRow[]; bills: SupplierBillLine[] };
/** The suppliers and their bills over the 3 whole months before `day`'s and up to it. */
export async function loadBought(sb: Sb, companyId: number, day: string): Promise<Bought | { ok: false; reason: string }> {
  const [master, bills] = await Promise.all([loadSupplierMaster(sb, companyId), loadSupplierBills(sb, companyId, averageWindow(day).from, day)]);
  if (!master.ok) return master;
  if (!bills.ok) return bills;
  return { ok: true, master: master.rows, bills: bills.rows };
}

/** The suppliers as the page offers them, by name: each with the purchase accounts it billed lately. */
export function forecastSuppliersOf(master: SupplierMasterRow[], bills: SupplierBillLine[], accounts: ForecastAccount[]): ForecastSupplier[] {
  const billed = billedBySupplier(bills, purchaseCodes(accounts));
  return master
    .map((s) => ({
      id: String(s.id),
      code: String(s.code),
      name: String(s.name ?? s.code),
      active: s.status === 'ACTIVE',
      recent: [...(billed.get(String(s.code))?.keys() ?? [])].sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.code.localeCompare(b.code));
}

export const forecastGetHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const today = todayMyt();
  const [read, laid, master, bills, sells, typedPast] = await Promise.all([
    readForecast(c.env, sb, co.companyId, today),
    resolveLayout(sb, allowedIds(c), 'pnl'),
    loadSupplierMaster(sb, co.companyId),
    loadSupplierBills(sb, co.companyId, recentFrom(today), null),
    loadHowItSells(sb, co.companyId),
    loadPast(sb, co.companyId),
  ]);
  if (!read.ok) return c.json({ error: 'load_failed', reason: read.reason }, 500);
  if (!laid.ok) return c.json({ error: 'load_failed', reason: laid.reason }, 500);
  if (!master.ok) return c.json({ error: 'load_failed', reason: master.reason }, 500);
  if (!bills.ok) return c.json({ error: 'load_failed', reason: bills.reason }, 500);
  if (!sells.ok) return c.json({ error: 'load_failed', reason: sells.reason }, 500);
  if (!typedPast.ok) return c.json({ error: 'load_failed', reason: typedPast.reason }, 500);
  return c.json({
    months: read.stored.grid,
    suppliers: read.stored.suppliers,
    drivers: read.stored.drivers,
    autoFill: read.stored.autoFill,
    departments: read.stored.departments,
    past: onListed(typedPast.past, read.accounts),
    auto: read.auto,
    accounts: read.accounts,
    layout: { stored: laid.stored, asOf: laid.asOf, blocks: laid.layout.blocks },
    supplierList: forecastSuppliersOf(master.rows, bills.rows, read.accounts),
    purchases: supplierPurchases(master.rows, bills.rows, read.accounts, averageWindow(today).months),
    sellsAtFairs: sells.sellsAtFairs,
    sellsInShowrooms: sells.sellsInShowrooms,
  });
};

export const forecastPutHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, WRITE_PERM)) return c.json(NO_WRITE, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const body = (raw !== null && typeof raw === 'object' ? raw : {}) as {
    months?: unknown; suppliers?: unknown; drivers?: unknown; autoFill?: unknown; departments?: unknown; past?: { departments?: unknown } | null;
  };
  const sb = c.get('supabase');
  const accs = await loadForecastAccounts(sb, co.companyId);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  const checked = validateGrid(body.months, accs.accounts);
  if (!checked.ok) return c.json({ error: 'bad_cell', cell: checked.cell, message: `${checked.cell}: ${checked.reason}` }, 400);
  const supplierIds = new Set<string>();
  if (body.suppliers !== undefined || body.past !== undefined) {
    const master = await loadSupplierMaster(sb, co.companyId);
    if (!master.ok) return c.json({ error: 'load_failed', reason: master.reason }, 500);
    for (const s of master.rows) supplierIds.add(String(s.id));
  }
  let suppliers: SupplierGrid | null = null;
  if (body.suppliers !== undefined) {
    const sup = validateSuppliers(body.suppliers, checked.grid, accs.accounts, supplierIds);
    if (!sup.ok) return c.json({ error: 'bad_cell', cell: sup.cell, message: `${sup.cell}: ${sup.reason}` }, 400);
    suppliers = sup.suppliers;
  }
  let drivers: DriverGrid | null = null;
  if (body.drivers !== undefined) {
    const d = validateDrivers(body.drivers, checked.grid);
    if (!d.ok) return c.json({ error: 'bad_cell', cell: d.cell, message: `${d.cell}: ${d.reason}` }, 400);
    drivers = d.drivers;
  }
  let autoFill: Record<string, boolean> | null = null;
  if (body.autoFill !== undefined) {
    const a = validateAutoFill(body.autoFill, checked.grid);
    if (!a.ok) return c.json({ error: 'bad_cell', cell: a.cell, message: `${a.cell}: ${a.reason}` }, 400);
    autoFill = a.autoFill;
  }
  const [current, storedPast] = await Promise.all([loadGrid(sb, co.companyId), body.past === undefined ? null : loadPast(sb, co.companyId)]);
  if (!current.ok) return c.json({ error: 'load_failed', reason: current.reason }, 500);
  if (storedPast && !storedPast.ok) return c.json({ error: 'load_failed', reason: storedPast.reason }, 500);
  const known = new Set([...departmentsIn(current.departments), ...departmentsIn(storedPast?.past.departments ?? {})]);
  if ([body.departments, body.past?.departments].some((d) => Object.keys(d ?? {}).length > 0)) {
    const [cols, at] = await Promise.all([forecastColumns(sb, co.companyId), placeKeys(c, co.companyId)]);
    if (!cols.ok) return c.json({ error: 'load_failed', reason: cols.reason }, 500);
    if (!at.ok) return c.json({ error: 'load_failed', reason: at.reason }, 500);
    for (const key of [...cols.keys, ...(at.places?.keys ?? [])]) known.add(key);
  }
  let departments: DepartmentGrid | null = null;
  if (body.departments !== undefined) {
    const d = validateDepartments(body.departments, checked.grid, accs.accounts, known);
    if (!d.ok) return c.json({ error: 'bad_cell', cell: d.cell, message: `${d.cell}: ${d.reason}` }, 400);
    departments = d.departments;
  }
  const thisMonth = todayMyt().slice(0, 7);
  let past: PastForecast | null = null;
  if (body.past !== undefined) {
    const p = validatePast(body.past, thisMonth, accs.accounts, supplierIds, known);
    if (!p.ok) return c.json({ error: 'bad_cell', cell: p.cell, message: `${p.cell}: ${p.reason}` }, 400);
    past = p.past;
  }
  const months = sortedMonths(checked.grid);
  const stillRuns = (m: string): boolean => m >= thisMonth;
  const removed = Object.keys(current.grid).filter((m) => !(m in checked.grid) && stillRuns(m)).sort();
  if (removed.length > 0) {
    const { error } = await sb.from('acc_forecast_pnl').delete().eq('company_id', co.companyId).in('month', removed);
    if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  }
  const onGrid = <T,>(stored: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(stored).filter(([m]) => m in checked.grid));
  const keptDrivers: DriverGrid = drivers ?? onGrid(current.drivers);
  const switchOf = (m: string): boolean =>
    autoFill && Object.prototype.hasOwnProperty.call(autoFill, m) ? autoFill[m]! : Object.prototype.hasOwnProperty.call(current.autoFill, m) ? current.autoFill[m]! : true;
  if (months.length > 0) {
    const at = new Date().toISOString();
    const rows: Row[] = months.map((m) => ({
      company_id: co.companyId, month: m, lines: checked.grid[m],
      ...(suppliers ? { suppliers: suppliers[m] ?? {} } : {}),
      ...(departments ? { departments: departments[m] ?? {} } : {}),
      drivers: driversRow(keptDrivers[m]), auto_fill: switchOf(m),
      updated_at: at, updated_by: who(c),
    }));
    const { error } = await sb.from('acc_forecast_pnl').upsert(rows, { onConflict: 'company_id,month' });
    if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  }
  if (past) {
    const saved = await savePast(sb, co.companyId, past, who(c));
    if (!saved.ok) return c.json({ error: 'save_failed', reason: saved.reason }, 500);
  }
  return c.json({
    ok: true, months: checked.grid, suppliers: suppliers ?? onGrid(current.suppliers), drivers: keptDrivers,
    autoFill: Object.fromEntries(months.map((m) => [m, switchOf(m)])), departments: departments ?? onGrid(current.departments), ...(past ? { past } : {}), removed,
  });
};

export const forecastFiguresHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!FORECAST_MONTH_RE.test(from) || !FORECAST_MONTH_RE.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM, from on or before to.' }, 400);
  }
  const today = todayMyt();
  const counted = await loadCountedForecast(c.env, c.get('supabase'), co.companyId, today, { at: today, need: 'parts' });
  if (!counted.ok) return c.json({ error: 'load_failed', reason: counted.reason }, 500);
  const months = sortedMonths(counted.grid).filter((m) => m >= from && m <= to);
  return c.json({ from, to, months: months.map((m) => ({ month: m, ...monthFigures(counted.grid[m] ?? {}, counted.suppliers[m] ?? {}, counted.accounts, counted.purchases) })) });
};

/** The most months the fairs are read for at once. */
export const FAIRS_MONTHS_MAX = 24;
const monthIndex = (m: string): number => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;

export const forecastFairsHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!FORECAST_MONTH_RE.test(from) || !FORECAST_MONTH_RE.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM, from on or before to.' }, 400);
  }
  if (monthIndex(to) - monthIndex(from) + 1 > FAIRS_MONTHS_MAX) {
    return c.json({ error: 'bad_range', message: `At most ${FAIRS_MONTHS_MAX} months.` }, 400);
  }
  const sb = c.get('supabase');
  const setup = await loadFairSetup(sb, co.companyId);
  if (!setup.ok) return c.json({ error: 'load_failed', reason: setup.reason }, 500);
  if (!setup.sellsAtFairs) return c.json({ from, to, sellsAtFairs: false, standIns: {}, months: [] });
  const [accs, fairs] = await Promise.all([
    loadForecastAccounts(sb, co.companyId),
    fairForecastByMonth(c.env, co.companyId, from, to, todayMyt()),
  ]);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  if (!fairs.ok) return c.json({ error: 'load_failed', reason: fairs.reason }, 500);
  return c.json({ from, to, sellsAtFairs: true, standIns: fairStandIns(accs.accounts, setup), months: fairs.months, fairs: fairs.fairs });
};

/** The Performance view's departments (owner 2026-12-11: 「是不是可以用这数据算回forecast performance
    的每个department的pnl？」, his A, then 「做」): the Department P&L's Performance over the 3 whole
    months before this one (MYT), each department's month-average of every line the fairs do not
    carry, where a keyed line with no average goes, the suppliers' rebates against the mattress and
    sofa cost, and the charges between departments (lib/forecast-averages.ts), and G&A's HQ teams at
    theirs. A company that sells in its showrooms (owner 2026-12-28) has its places in their stead,
    the orders on their products' accounts (lib/forecast-place-averages.ts). One that sells neither
    way, or has no Showroom project yet, has no Performance view: null. */
export const forecastDepartmentsHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const setup = await loadFairSetup(sb, co.companyId);
  if (!setup.ok) return c.json({ error: 'load_failed', reason: setup.reason }, 500);
  if (!setup.sellsAtFairs && !setup.sellsInShowrooms) return c.json({ departments: null });
  const accs = await loadForecastAccounts(sb, co.companyId);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  const window = averageWindow(todayMyt());
  if (setup.sellsInShowrooms) {
    const places = await placeColumnsOver(c, co.companyId, window.from, window.to);
    if (!places.ok) return places.res;
    if (!places.read) return c.json({ departments: null });
    return c.json({ departments: placeDepartments(places.read, setup.groups, accs.accounts), teams: teamAverages(places.read.teams, places.read.months) });
  }
  const read = await performanceColumnsOver(c, co.companyId, window.from, window.to);
  if (!read.ok) return read.res;
  const p = read.read;
  const replaced = standInCodes(fairStandIns(accs.accounts, setup));
  const selling = p.columns.find((x) => x.key === p.selling);
  const avg = forecastAverages({ months: p.months, columns: p.columns, carried: new Set(accs.accounts.map((a) => a.code)), replaced });
  const rebates = selling ? rebatesOnCost(p.months, selling, p.rebates) : [];
  const rebated = new Set(rebates.flatMap((r) => r.lines.map((l) => l.id)));
  const departments: ForecastDepartments = {
    months: p.months,
    columns: p.labels,
    selling: p.selling,
    setupDismantle: p.setupDismantle ? 'setupDismantle' : null,
    lines: avg.lines,
    homes: Object.fromEntries(accs.accounts.filter((a) => !replaced.has(a.code)).map((a) => [a.code, p.homeOf(a.code)] as const)),
    figures: avg.figures.filter((x) => !rebated.has(x.id)),
    between: forecastBetween(p.rated, p.between, p.months),
    salesShares: selling ? salesShares(p.months, selling) : {},
    rebates,
    places: null,
  };
  return c.json({ departments, teams: teamAverages(p.teams, p.months) });
};

/** The Actual view's departments (owner 2026-12-21: 「然后actual P&L 也要有department P&L」), either company's: how each line
    is split, from the Department P&L's Actual over the 3 whole months before this one (MYT), and the charges between
    departments, the in-house trips at their average, and G&A's HQ teams at theirs. For a company that sells in its showrooms
    also where it sells (owner 2026-12-29: 「Actual forecast 没有each showroom」), and what each place's sales are made from. */
export const forecastActualDepartmentsHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const today = todayMyt();
  const window = averageWindow(today);
  const [accs, cols, trips] = await Promise.all([
    loadForecastAccounts(sb, co.companyId),
    actualColumns(c.env, sb, co.companyId, today),
    tripChargesOver(c, co.companyId, window.from, window.to),
  ]);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  if (!cols.ok) return c.json({ error: 'load_failed', reason: cols.reason }, 500);
  if (!trips.ok) return trips.res;
  const at = await placesSoldFor(c.env, sb, co.companyId, accs.accounts, today, cols.read.places);
  if (!at.ok) return c.json({ error: 'load_failed', reason: at.reason }, 500);
  return c.json({ departments: departmentSharesOf(cols.read, accs.accounts, trips.rows, at.sold), teams: teamAverages(cols.read.teams, cols.read.months) });
};
