// ----------------------------------------------------------------------------
// cashflow-collection — how the Cash Flow's P&L forecast brings the customers'
// money in and pays the fairs' costs from the current month on (owner
// 2026-12-22: his model, 「照各自习惯」, then 「cash flow 的forecast空余做先？」).
//
//   · Deposit: the month's new orders (a company selling at fairs: the
//     Performance view's sales; else the last 3 months' average, and a month
//     whose sales are typed takes those, 「有的话就跟着手打这些」; New orders
//     typed on the Forecast page win) times the deposit rate — the Cash Flow's
//     Deposit line over the orders taken, the 3 complete months before today
//     added up.
//   · Settlement: the month's Forecast P&L sales times the settlement rate —
//     the Cash Flow's Settlement line over the P&L's sales in those months.
//   Both in the month itself. A rate typed for a month on the Cash Flow wins;
//   the measured rates move each month as the window does.
//   · The fairs' costs, for a company selling at fairs: the Performance view's
//     lines, each paid as Finance pays it — rental and event expenses in the
//     fair's month, commission and setup & dismantle transport a month later,
//     booth setup two months later; the accounts they stand for leave the
//     Forecast P&L's own lines, so nothing counts twice.
// Pure: no reads.
// ----------------------------------------------------------------------------

import {
  FAIR_LINES, LINE_ID, isAmountCell, ownOf, type DepartmentGrid, type FairLineKey, type ForecastGrid, type TypedMonth,
} from '../scm/shared/forecast-pnl';

const BP = 10_000;
/** The highest rate that may be typed: 200%. */
export const RATE_MAX_BP = 20_000;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export type CollectionRates = { depositBp: number | null; settlementBp: number | null };

/** The rates and what they were measured from: the window, the money and what it is over, in sen. */
export type MeasuredCollection = CollectionRates & {
  from: string; to: string; depositSen: number; ordersSen: number; settlementSen: number; salesSen: number;
};

/** A part of a whole in basis points; null when there is no whole to measure against. */
export const ratioBp = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * BP) : null);

export function measureCollection(m: Omit<MeasuredCollection, 'depositBp' | 'settlementBp'>): MeasuredCollection {
  return { ...m, depositBp: ratioBp(m.depositSen, m.ordersSen), settlementBp: ratioBp(m.settlementSen, m.salesSen) };
}

/** The rates typed on the Cash Flow: 'YYYY-MM' → each rate, null where it is not typed; a month with neither is absent. */
export type TypedRates = Record<string, CollectionRates>;
export type MonthRates = { depositBp: number | null; depositTyped: boolean; settlementBp: number | null; settlementTyped: boolean };

/** A month's rates: the typed one, else the measured one. */
export function ratesOf(month: string, typed: TypedRates, measured: CollectionRates | null): MonthRates {
  const t = ownOf(typed, month);
  const dep = t?.depositBp ?? null;
  const set = t?.settlementBp ?? null;
  return {
    depositBp: dep ?? measured?.depositBp ?? null, depositTyped: dep !== null,
    settlementBp: set ?? measured?.settlementBp ?? null, settlementTyped: set !== null,
  };
}

/** "6360" → "63.6%". */
export const pctText = (bp: number): string => `${(Math.round(bp / 10) / 10).toFixed(1)}%`;

type Checked = { ok: true; months: TypedRates } | { ok: false; cell: string; reason: string };

/** A table of typed rates as sent: months the table offers, each rate a whole number of basis points from 0 to
    RATE_MAX_BP or null; a month with neither is left out. The first bad cell is named. */
export function validateTypedRates(raw: unknown, offered: ReadonlySet<string>): Checked {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, cell: 'months', reason: 'a table of months' };
  const months: TypedRates = {};
  for (const [month, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!MONTH.test(month) || !offered.has(month)) return { ok: false, cell: month, reason: 'a month the table offers' };
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, cell: month, reason: 'a deposit and a settlement rate' };
    const got: CollectionRates = { depositBp: null, settlementBp: null };
    for (const [key, label] of [['depositBp', 'Deposit %'], ['settlementBp', 'Settlement %']] as const) {
      const x = (v as Record<string, unknown>)[key];
      if (x === undefined || x === null) continue;
      if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > RATE_MAX_BP) return { ok: false, cell: `${month} ${label}`, reason: 'a percentage from 0 to 200' };
      got[key] = x;
    }
    if (got.depositBp !== null || got.settlementBp !== null) months[month] = got;
  }
  return { ok: true, months };
}

/** The fairs' costs the Cash Flow pays from the Performance view. */
export type FairCostKey = 'rental' | 'others' | 'commission' | 'transport_setup_dismantle' | 'setup';
/** Months after the fair's own that each is paid (owner 2026-12-22 「照各自习惯」, as Oct-Dec's fairs were paid). */
export const FAIR_COST_LAG: Readonly<Record<FairCostKey, number>> = { rental: 0, others: 0, commission: 1, transport_setup_dismantle: 1, setup: 2 };
export const FAIR_COST_KEYS = Object.keys(FAIR_COST_LAG) as FairCostKey[];
export const fairCostLabel = (key: FairCostKey): string => FAIR_LINES.find((l) => l.key === key)?.label ?? key;

/** A month's fairs' costs as the Performance view counts them: Project Overview's lines of the fairs starting in it; an
    amount typed on a line is the line, a typed % is of the month's Performance sales (`salesSen`); a typed Sales moves the
    commission with it at the share it had (a month whose fairs sold nothing keeps its commission). Lines of nothing are
    left out. Every department's typed figure counts: a fairs' line is typed for its own department alone. */
export function fairCostsOfMonth(amounts: Partial<Record<FairLineKey, number>>, typed: TypedMonth, salesSen: number): Partial<Record<FairCostKey, number>> {
  const cellsOf = (key: FairLineKey) => Object.values(ownOf(typed, LINE_ID.fair(key)) ?? {});
  const typedSales = cellsOf('sales').filter(isAmountCell);
  const sold = amounts.sales ?? 0;
  const out: Partial<Record<FairCostKey, number>> = {};
  for (const key of FAIR_COST_KEYS) {
    let sen = Math.round(amounts[key] ?? 0);
    if (key === 'commission' && typedSales.length > 0 && sold !== 0) {
      sen = Math.round((sen * typedSales.reduce((s, c) => s + c.amtSen, 0)) / sold);
    }
    const cells = cellsOf(key);
    if (cells.length > 0) sen = cells.reduce((s, c) => s + (isAmountCell(c) ? c.amtSen : Math.round((salesSen * c.bp) / BP)), 0);
    if (sen !== 0) out[key] = sen;
  }
  return out;
}

/** The fairs' costs a forecast pays: by the month the fairs start in, through `through`; `accounts`: the Forecast P&L
    accounts each line stands for, in code order — they leave the Forecast P&L's own lines, and the line's money sits on
    the one that carries the most of the month (the first, when none does). */
export type FairCostPlan = {
  through: string;
  months: Readonly<Record<string, Partial<Record<FairCostKey, number>>>>;
  accounts: Partial<Record<FairCostKey, ReadonlyArray<{ code: string; name: string }>>>;
};

/** How the customers' money and the fairs' costs come in from `from` (the current month) on; before it the receipts mix
    and the Forecast P&L's own lines. `newOrders`: each month's deposit base; a month without one keeps the mix.
    `salesAsOrders`: the months whose deposits stand on their Forecast P&L sales instead (typedSalesMonths). */
export type CollectionPlan = {
  from: string;
  newOrders: Readonly<Record<string, number>>;
  salesAsOrders: ReadonlySet<string>;
  rates: (month: string) => MonthRates;
  fairs: FairCostPlan | null;
};

/** What a month's customers' money was made of, as the page explains it; `onTypedSales`: its new orders are its typed sales. */
export type CollectedMonth = {
  month: string;
  newOrdersSen: number; onTypedSales: boolean; depositBp: number; depositTyped: boolean; depositSen: number;
  salesSen: number; settlementBp: number; settlementTyped: boolean; settlementSen: number;
};

/** The months whose deposits stand on their own sales (owner 2026-12-22, 「有的话就跟着手打这些」), for a company that sells
    in its showrooms: each month of `horizon` with a sales line typed on Actual, for the company or for one department, and
    no new orders typed (`newOrdersTyped`: as New orders, or as the places' sales on Performance; those win). Its Forecast
    P&L sales then stand for its new orders. */
export function typedSalesMonths(p: {
  horizon: readonly string[]; typed: ForecastGrid; departments: DepartmentGrid; salesCodes: ReadonlySet<string>; newOrdersTyped: (month: string) => boolean;
}): Set<string> {
  const salesTypedIn = (m: string): boolean => {
    const own = ownOf(p.typed, m) ?? {};
    const byDepartment = ownOf(p.departments, m) ?? {};
    return [...p.salesCodes].some((code) => ownOf(own, code) !== undefined || Object.keys(ownOf(byDepartment, code) ?? {}).length > 0);
  };
  return new Set(p.horizon.filter((m) => !p.newOrdersTyped(m) && salesTypedIn(m)));
}
