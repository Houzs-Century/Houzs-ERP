/* The Forecast P&L (owner 2026-09-21: 照 P&L 现在那棵树一行一个户口填; 填 %
   反推 amount, 填 amount 反推 %). One read — the grid and its supplier
   figures, the accounts a line may name, the P&L's layout tree and the
   company's suppliers — and one write, the whole grid with its supplier
   figures. The server half is backend/src/scm/routes/accounting-forecast.ts;
   the arithmetic both sides share is vendor/shared/forecast-pnl.ts. The
   Performance view (owner 2026-12-03) reads the fairs on its own, only when
   it is open: they are many reads on the server; so are its departments and
   3-month averages (owner 2026-12-11), the Department P&L over 3 months. What
   Finance types over that view (owner 2026-12-15) is read and saved on its own,
   a line of a month at a time (accounting-forecast-performance.ts); its sales are
   the worked-out Actual months' new orders (owner 2026-12-18), so a save there
   refreshes the grid and what reads it. Actual by department (owner 2026-12-21):
   what is typed for one department is in the grid's read and write; how the
   company's lines are split is a read of its own, the Department P&L's Actual
   over 3 months. */
import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import {
  FORECAST_MONTH_RE, nextMonth, typedOn,
  type DepartmentGrid, type FairForecast, type FairMonth, type FairStandIns, type ForecastAccount, type ForecastCell, type ForecastDepartments, type ForecastGrid,
  type ForecastTeam, type SupplierGrid, type SupplierPurchases, type TypedGrid, type TypedLine,
} from '../../shared/forecast-pnl';
import type { DepartmentShares } from '../../shared/forecast-departments';
import type { LayoutItem } from './report-layout';
import type { AutoInputs, DriverGrid } from '../../shared/forecast-auto';

/** A supplier of the active company: `recent` — the purchase accounts its bills landed on lately. */
export type ForecastSupplier = { id: string; code: string; name: string; active: boolean; recent: string[] };

/** What the worked-out months are made from (owner 2026-12-18), or why it could not be read. */
export type ForecastAuto = { ok: true; inputs: AutoInputs } | { ok: false; reason: string };

export type ForecastResponse = {
  months: ForecastGrid;
  suppliers?: SupplierGrid;
  departments?: DepartmentGrid;
  drivers?: DriverGrid;
  autoFill?: Record<string, boolean>;
  auto?: ForecastAuto;
  accounts: ForecastAccount[];
  layout: { stored: boolean; blocks: Record<string, LayoutItem[]> };
  supplierList?: ForecastSupplier[];
  purchases?: SupplierPurchases;
  sellsAtFairs?: boolean;
};

/** The Performance view's fairs: each month's by the month they start, each fair on its own, and the accounts each fairs'
    line stands in for. */
export type ForecastFairsResponse = { from: string; to: string; sellsAtFairs: boolean; standIns: FairStandIns; months: FairMonth[]; fairs?: FairForecast[] };

/** The Performance view's departments and 3-month averages; null for a company that does not sell at fairs. */
export type ForecastDepartmentsResponse = { departments: ForecastDepartments | null; teams?: ForecastTeam[] };

/** How Actual is split by department: the Department P&L's Actual over the last 3 whole months, and G&A's HQ teams' part of its payroll. */
export type ForecastActualDepartmentsResponse = { departments: DepartmentShares; teams?: ForecastTeam[] };

/** What Save sends: the whole grid, its supplier figures, what is typed for one department, its typed drivers and each month's switch. */
export type ForecastSave = { months: ForecastGrid; suppliers: SupplierGrid; departments: DepartmentGrid; drivers: DriverGrid; autoFill: Record<string, boolean> };

const KEY = 'forecast-pnl';

export const useForecast = (enabled: boolean) => useQuery({
  queryKey: [KEY],
  queryFn: () => authedFetch<ForecastResponse>('/accounting/forecast'),
  staleTime: 0,
  retry: retryUnlessClientError,
  enabled,
});

/** PUT the whole grid: every month sent is kept as sent, with its supplier and department figures; every month absent is removed. */
export const useSaveForecast = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ForecastSave) =>
      authedFetch<ForecastSave & { ok: boolean; removed: string[] }>('/accounting/forecast', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [KEY] });
      void qc.invalidateQueries({ queryKey: ['finance-dashboard'] });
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

/** The departments and the 3-month averages of the Performance view (GET /accounting/forecast/departments),
    read only while it is open. Not under the grid's key: a save does not change them. */
export const useForecastDepartments = (enabled: boolean) => useQuery({
  queryKey: ['forecast-pnl-departments'],
  queryFn: () => authedFetch<ForecastDepartmentsResponse>('/accounting/forecast/departments'),
  enabled,
  staleTime: 5 * 60_000,
  retry: retryUnlessClientError,
});

/** How Actual is split by department (GET /accounting/forecast/actual-departments), for either company, read while Actual
    is open. Not under the grid's key: a save does not change it. */
export const useForecastActualDepartments = (enabled: boolean) => useQuery({
  queryKey: ['forecast-pnl-actual-departments'],
  queryFn: () => authedFetch<ForecastActualDepartmentsResponse>('/accounting/forecast/actual-departments'),
  enabled,
  staleTime: 5 * 60_000,
  retry: retryUnlessClientError,
});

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
