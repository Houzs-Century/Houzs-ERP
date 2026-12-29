/* The Forecast P&L (owner 2026-09-21: 照 P&L 现在那棵树一行一个户口填; 填 %
   反推 amount, 填 amount 反推 %). One read — the grid and its supplier
   figures, the accounts a line may name, the P&L's layout tree and the
   company's suppliers — and one write, the whole grid with its supplier
   figures. The server half is backend/src/scm/routes/accounting-forecast.ts;
   the arithmetic both sides share is vendor/shared/forecast-pnl.ts. The
   Performance view (owner 2026-12-03) reads the fairs on its own, only when
   it is open: they are many reads on the server; so are its departments and
   3-month averages (owner 2026-12-11), the Department P&L over 3 months, place by
   place for a company that sells in its showrooms (owner 2026-12-28). What
   Finance types over that view (owner 2026-12-15) is read and saved on its own,
   a line of a month at a time (accounting-forecast-performance.ts); its sales are
   the worked-out Actual months' new orders (owner 2026-12-18), so a save there
   refreshes the grid and what reads it. Actual by department (owner 2026-12-21):
   what is typed for one department is in the grid's read and write; how the
   company's lines are split is a read of its own, the Department P&L's Actual
   over 3 months. Actual beside the forecast (owner 2026-12-22): each month's
   forecast as kept, what each supplier billed and the P&L month by month, read
   only while it shows; what is typed on a month gone by (owner 2026-12-23) is in
   the grid's read and write, the kept one stays as it was. */
import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import {
  FORECAST_MONTH_RE, nextMonth, typedOn,
  type DepartmentGrid, type FairForecast, type FairMonth, type FairStandIns, type ForecastAccount, type ForecastCell, type ForecastDepartments, type ForecastGrid,
  type DepartmentMonth, type ForecastTeam, type SupplierGrid, type SupplierPurchases, type TypedGrid, type TypedLine,
} from '../../shared/forecast-pnl';
import type { DepartmentShares } from '../../shared/forecast-departments';
import type { PastForecast } from '../../shared/forecast-past';
import type { LayoutItem } from './report-layout';
import type { AutoInputs, AutoRevenueMonth, DriverGrid } from '../../shared/forecast-auto';

/** A supplier of the active company: `recent` — the purchase accounts its bills landed on lately. */
export type ForecastSupplier = { id: string; code: string; name: string; active: boolean; recent: string[] };

/** What the worked-out months are made from (owner 2026-12-18), or why it could not be read. */
export type ForecastAuto = { ok: true; inputs: AutoInputs } | { ok: false; reason: string };

export type ForecastResponse = {
  months: ForecastGrid;
  suppliers?: SupplierGrid;
  departments?: DepartmentGrid;
  past?: PastForecast;
  drivers?: DriverGrid;
  autoFill?: Record<string, boolean>;
  auto?: ForecastAuto;
  accounts: ForecastAccount[];
  layout: { stored: boolean; asOf?: string; blocks: Record<string, LayoutItem[]> };
  supplierList?: ForecastSupplier[];
  purchases?: SupplierPurchases;
  sellsAtFairs?: boolean;
  sellsInShowrooms?: boolean;
};

/** The Performance view's fairs: each month's by the month they start, each fair on its own, and the accounts each fairs'
    line stands in for. */
export type ForecastFairsResponse = { from: string; to: string; sellsAtFairs: boolean; standIns: FairStandIns; months: FairMonth[]; fairs?: FairForecast[] };

/** The Performance view's departments and 3-month averages, the places of a company that sells in its showrooms among them
    (`places`); null for a company that sells in neither way, or in showrooms with no Showroom project yet. */
export type ForecastDepartmentsResponse = { departments: ForecastDepartments | null; teams?: ForecastTeam[] };

/** How Actual is split by department: the Department P&L's Actual over the last 3 whole months, and G&A's HQ teams' part of its payroll. */
export type ForecastActualDepartmentsResponse = { departments: DepartmentShares; teams?: ForecastTeam[] };

/** What Save sends: the whole grid from this month on, its supplier figures, what is typed for one department, its typed drivers
    and each month's switch; `past`, the months gone by that changed, each whole — left out where none did. */
export type ForecastSave = {
  months: ForecastGrid; suppliers: SupplierGrid; departments: DepartmentGrid; drivers: DriverGrid; autoFill: Record<string, boolean>; past?: PastForecast;
};

const KEY = 'forecast-pnl';

export const useForecast = (enabled: boolean) => useQuery({
  queryKey: [KEY],
  queryFn: () => authedFetch<ForecastResponse>('/accounting/forecast'),
  staleTime: 0,
  retry: retryUnlessClientError,
  enabled,
});

/** PUT the whole grid: every month sent is kept as sent, with its supplier and department figures; every month ahead that is
    absent is removed, one gone by stays. */
export const useSaveForecast = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ForecastSave) =>
      authedFetch<ForecastSave & { ok: boolean; removed: string[] }>('/accounting/forecast', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [KEY] });
      void qc.invalidateQueries({ queryKey: ['finance-dashboard'] });
      void qc.invalidateQueries({ queryKey: ['report-pnl-views'] });
      void qc.invalidateQueries({ queryKey: ['report-rp-forecast'] });
    },
  });
};

export const forecastFairsPath = (from: string, to: string): string =>
  `/accounting/forecast/fairs?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

/** The fairs for the Performance view, read only while it is open. Not under the grid's key: a save does not change them. */
export const useForecastFairs = (from: string, to: string, enabled: boolean) => useQuery({
  queryKey: ['forecast-pnl-fairs', from, to],
  queryFn: () => authedFetch<ForecastFairsResponse>(forecastFairsPath(from, to)),
  enabled,
  staleTime: 5 * 60_000,
  retry: retryUnlessClientError,
});

const DEPARTMENTS_KEY = 'forecast-pnl-departments';
const SPLIT_KEY = 'forecast-pnl-actual-departments';
/** The reads that stand on what is set on the Department P&L: its rates, its rebates, the accounts kept to a showroom. */
export const FORECAST_SPLITS = [[DEPARTMENTS_KEY], [SPLIT_KEY]] as const;
/** The departments and the 3-month averages of the Performance view (GET /accounting/forecast/departments),
    read only while it is open. Not under the grid's key: a save does not change them. */
export const useForecastDepartments = (enabled: boolean) => useQuery({
  queryKey: [DEPARTMENTS_KEY],
  queryFn: () => authedFetch<ForecastDepartmentsResponse>('/accounting/forecast/departments'),
  enabled,
  staleTime: 5 * 60_000,
  retry: retryUnlessClientError,
});

/** How Actual is split by department (GET /accounting/forecast/actual-departments), for either company, read while Actual
    is open. Not under the grid's key: a save does not change it; the sales typed for a showroom on Performance do. */
export const useForecastActualDepartments = (enabled: boolean) => useQuery({
  queryKey: [SPLIT_KEY],
  queryFn: () => authedFetch<ForecastActualDepartmentsResponse>('/accounting/forecast/actual-departments'),
  enabled,
  staleTime: 5 * 60_000,
  retry: retryUnlessClientError,
});

/** A month's forecast as kept (owner 2026-12-22): as Actual showed it the day it was kept, or rebuilt afterwards as at its
    1st from the books as they stood that day; `revenue`, how its sales were worked out, null where they were not. */
export type ForecastKeptMonth = { month: string; keptOn: string; rebuilt: boolean; figures: DepartmentMonth; revenue: AutoRevenueMonth | null };
/** The months kept from `from` to `to`, and the orders each month took (drafts and cancelled ones left out). */
export type ForecastKeptResponse = { from: string; to: string; months: ForecastKeptMonth[]; newOrders: Record<string, number> };
type PnlLine = { code: string; name: string; amountSen: number };
/** A month of the P&L as GET /accounting/reports/pnl reads it, estimates added in and listed. */
export type ActualPnl = {
  tradingIncome: PnlLine[]; costOfSales: PnlLine[]; otherIncome: PnlLine[]; expenses: PnlLine[]; taxation?: PnlLine[];
  totals: {
    tradingIncomeSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number; expensesSen: number;
    profitBeforeTaxSen?: number; taxationSen?: number; netProfitSen: number;
  };
  estimates?: Array<{ code: string; name: string; ym: string; sen: number; fromYm: string; partly: boolean; release: { standIn: string[] } | null }>;
};

const READ_AWHILE = { staleTime: 5 * 60_000, retry: retryUnlessClientError } as const;
/** Each month's forecast as kept, from `from` to `to` (GET /accounting/forecast/kept). */
export const useForecastKept = (from: string, to: string, enabled: boolean) => useQuery({
  queryKey: ['forecast-pnl-kept', from, to],
  queryFn: () => authedFetch<ForecastKeptResponse>(`/accounting/forecast/kept?from=${from}&to=${to}`),
  enabled, ...READ_AWHILE,
});
/** What each supplier billed each purchase line month by month, from `from` to `to` (GET /accounting/forecast/bought). */
export const useForecastBought = (from: string, to: string, enabled: boolean) => useQuery({
  queryKey: ['forecast-pnl-bought', from, to],
  queryFn: () => authedFetch<SupplierPurchases>(`/accounting/forecast/bought?from=${from}&to=${to}`),
  enabled, ...READ_AWHILE,
});
const lastDayOf = (m: string): string => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
};
/** The P&L of each month, a read each; `data` by month as they come in, `waiting` while any is still read. */
export function useActualPnlMonths(months: readonly string[], enabled: boolean) {
  const combine = useCallback((results: ReadonlyArray<{ data?: ActualPnl; isError: boolean; error: unknown; isPending: boolean }>) => ({
    data: Object.fromEntries(months.flatMap((m, i) => { const d = results[i]?.data; return d ? [[m, d] as const] : []; })) as Readonly<Partial<Record<string, ActualPnl>>>,
    waiting: enabled && results.some((r) => r.isPending),
    error: results.find((r) => r.isError)?.error ?? null,
  }), [months, enabled]);
  return useQueries({
    queries: months.map((m) => ({
      queryKey: ['forecast-pnl-actual', m],
      queryFn: () => authedFetch<ActualPnl>(`/accounting/reports/pnl?from=${m}-01&to=${lastDayOf(m)}`),
      enabled, ...READ_AWHILE,
    })),
    combine,
  });
}

/** One line of one month typed over, by department; null takes the typed figure off. */
export type ForecastTyping = { month: string; line: string; cells: Record<string, ForecastCell | null> };

/** The typed figures with a change in them; a line or a month left with none goes. */
export function withTyping(grid: TypedGrid, { month, line, cells }: ForecastTyping): TypedGrid {
  const { [month]: lines = {}, ...otherMonths } = grid;
  const { [line]: before = {}, ...otherLines } = lines;
  const kept = Object.fromEntries(Object.entries({ ...before, ...cells }).filter((e): e is [string, ForecastCell] => e[1] !== null));
  const now = Object.keys(kept).length > 0 ? { ...otherLines, [line]: kept } : otherLines;
  return Object.keys(now).length > 0 ? { ...otherMonths, [month]: now } : otherMonths;
}

const TYPED_KEY = 'forecast-pnl-typed';
type ForecastTypedResponse = { months: TypedGrid };

/** What is typed over the Performance view, read only while it is shown. Not under the grid's key: a save does not change it. */
export const useForecastTyped = (enabled: boolean) => useQuery({
  queryKey: [TYPED_KEY],
  queryFn: () => authedFetch<ForecastTypedResponse>('/accounting/forecast/performance'),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

/** Typing over the Performance view, on top of what is `saved`. A change is in `typed` at once and goes out of it again
    when it is refused (`type` rejects with why). Saved one at a time in the order typed, so the last one typed stays. */
export function useTypeForecast(saved: TypedGrid | undefined): { typed: TypedGrid | undefined; type: (change: ForecastTyping) => Promise<void> } {
  const qc = useQueryClient();
  const [unsaved, setUnsaved] = useState<readonly ForecastTyping[]>([]);
  const { mutateAsync } = useMutation({
    // silent-mutation-ok: `type` is the only way in and rejects with why; ForecastPerformance shows it (writeFailedAs).
    scope: { id: TYPED_KEY },
    mutationFn: (change: ForecastTyping) =>
      authedFetch<{ month: string; line: string; cells: TypedLine }>('/accounting/forecast/performance', { method: 'PUT', body: JSON.stringify(change) }),
    onSuccess: async ({ month, line, cells }) => {
      await qc.cancelQueries({ queryKey: [TYPED_KEY] });
      qc.setQueryData<ForecastTypedResponse>([TYPED_KEY], (d) => {
        if (!d) return d;
        const gone = Object.fromEntries(Object.keys(typedOn(d.months, month, line)).map((k) => [k, null] as const));
        return { months: withTyping(d.months, { month, line, cells: { ...gone, ...cells } }) };
      });
      void qc.invalidateQueries({ queryKey: [KEY] });
      if (qc.getQueryData<ForecastActualDepartmentsResponse>([SPLIT_KEY])?.departments.places) void qc.invalidateQueries({ queryKey: [SPLIT_KEY] });
      void qc.invalidateQueries({ queryKey: ['finance-dashboard'] });
      void qc.invalidateQueries({ queryKey: ['report-rp-forecast'] });
    },
  });
  const type = useCallback(async (change: ForecastTyping) => {
    setUnsaved((all) => [...all, change]);
    try { await mutateAsync(change); } finally { setUnsaved((all) => all.filter((x) => x !== change)); }
  }, [mutateAsync]);
  const typed = useMemo(() => saved && unsaved.reduce(withTyping, saved), [saved, unsaved]);
  return { typed, type };
}

/** The most months one fairs read takes (the server's FAIRS_MONTHS_MAX). */
export const FAIRS_MONTHS_MAX = 24;
/** A span of months (YYYY-MM) cut into reads of at most FAIRS_MONTHS_MAX months, in order. */
export function fairsReads(from: string, to: string): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  if (!FORECAST_MONTH_RE.test(from) || !FORECAST_MONTH_RE.test(to)) return out;
  let start = from;
  while (start <= to) {
    let end = start;
    for (let n = 1; n < FAIRS_MONTHS_MAX && end < to; n += 1) end = nextMonth(end);
    out.push({ from: start, to: end });
    start = nextMonth(end);
  }
  return out;
}

type FairsOver = Pick<ForecastFairsResponse, 'sellsAtFairs' | 'standIns' | 'months'>;
const combineFairs = (results: ReadonlyArray<{ data?: ForecastFairsResponse; isError: boolean; error: unknown }>): { data: FairsOver | undefined; error: unknown } => {
  const got = results.map((r) => r.data);
  const all = got.length > 0 && got.every((d) => d !== undefined) ? (got as ForecastFairsResponse[]) : null;
  return {
    data: all ? { sellsAtFairs: all.every((d) => d.sellsAtFairs), standIns: all[0]!.standIns, months: all.flatMap((d) => d.months) } : undefined,
    error: results.find((r) => r.isError)?.error ?? null,
  };
};
/** The fairs over any span of months (the side-by-side table's): a read per 24 months, put
    together — undefined until every read is in. */
export function useForecastFairsOver(from: string, to: string, enabled: boolean) {
  return useQueries({
    queries: fairsReads(from, to).map((r) => ({
      queryKey: ['forecast-pnl-fairs', r.from, r.to],
      queryFn: () => authedFetch<ForecastFairsResponse>(forecastFairsPath(r.from, r.to)),
      enabled,
      staleTime: 5 * 60_000,
      retry: retryUnlessClientError,
    })),
    combine: combineFairs,
  });
}
