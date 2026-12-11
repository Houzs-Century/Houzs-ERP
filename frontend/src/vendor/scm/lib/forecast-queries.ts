/* The Forecast P&L (owner 2026-09-21: 照 P&L 现在那棵树一行一个户口填; 填 %
   反推 amount, 填 amount 反推 %). One read — the grid and its supplier
   figures, the accounts a line may name, the P&L's layout tree and the
   company's suppliers — and one write, the whole grid with its supplier
   figures. The server half is backend/src/scm/routes/accounting-forecast.ts;
   the arithmetic both sides share is vendor/shared/forecast-pnl.ts. The
   Performance view (owner 2026-12-03) reads the fairs on its own, only when
   it is open: they are many reads on the server; so are its departments and
   3-month averages (owner 2026-12-11), the Department P&L over 3 months. */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { FORECAST_MONTH_RE, nextMonth, type FairMonth, type FairStandIns, type ForecastAccount, type ForecastDepartments, type ForecastGrid, type SupplierGrid } from '../../shared/forecast-pnl';
import type { LayoutItem } from './report-layout';

/** A supplier of the active company: `recent` — the purchase accounts its bills landed on lately. */
export type ForecastSupplier = { id: string; code: string; name: string; active: boolean; recent: string[] };

export type ForecastResponse = {
  months: ForecastGrid;
  suppliers?: SupplierGrid;
  accounts: ForecastAccount[];
  layout: { stored: boolean; blocks: Record<string, LayoutItem[]> };
  supplierList?: ForecastSupplier[];
  sellsAtFairs?: boolean;
};

/** The Performance view's fairs: each month's fairs by the month they start, and the accounts each fairs' line stands in for. */
export type ForecastFairsResponse = { from: string; to: string; sellsAtFairs: boolean; standIns: FairStandIns; months: FairMonth[] };

/** The Performance view's departments and 3-month averages; null for a company that does not sell at fairs. */
export type ForecastDepartmentsResponse = { departments: ForecastDepartments | null };

/** What Save sends: the whole grid and its supplier figures. */
export type ForecastSave = { months: ForecastGrid; suppliers: SupplierGrid };

const KEY = 'forecast-pnl';

export const useForecast = (enabled: boolean) => useQuery({
  queryKey: [KEY],
  queryFn: () => authedFetch<ForecastResponse>('/accounting/forecast'),
  staleTime: 0,
  retry: retryUnlessClientError,
  enabled,
});

/** PUT the whole grid: every month sent is kept as sent, with its supplier figures; every month absent is removed. */
export const useSaveForecast = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ForecastSave) =>
      authedFetch<{ ok: boolean; months: ForecastGrid; suppliers: SupplierGrid; removed: string[] }>('/accounting/forecast', { method: 'PUT', body: JSON.stringify(body) }),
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
