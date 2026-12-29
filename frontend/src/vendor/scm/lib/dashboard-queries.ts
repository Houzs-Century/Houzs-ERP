/* The Financial Dashboard (owner 2026-09-21): one read of the periods the
   cards draw — the statements' actuals beside the forecast, per month or
   quarter. The server half is backend/src/scm/routes/accounting-dashboard.ts;
   every actual figure there is the report's own builder, so a card can never
   disagree with its report. */
import { useQueries, useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import type { LaidNode } from './report-layout';

export type Granularity = 'month' | 'quarter';

/** The P&L's totals as the Income Statement card reads them; staff cost = the layout's Salary & related group among the
    expenses, `baseSen` the sales every % is of, whatever the layout has among the income. */
export type DashboardFigures = {
  baseSen?: number;
  salesSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number;
  expensesSen: number; staffCostSen: number; otherExpensesSen: number;
  profitBeforeTaxSen: number; taxationSen: number; netProfitSen: number;
};
/** What a figure's % is of; an answer without it is one from before a line could stand in another block. */
export const pctBaseOf = (f: DashboardFigures): number => f.baseSen ?? f.salesSen;
export type DashboardPerformance = {
  groups: Array<{ key: string; label: string; salesSen: number; cogsSen: number; gpSen: number; gpPct: number | null }>;
  salesSen: number; cogsSen: number; gpSen: number; totalGpPct: number | null;
};
export type CostStructureGroup = { key: string; label: string; spendSen: number; purchaseSen: number; closingStockSen: number };
/** Performance vs forecast per product group (owner 2026-09-22): the ledger's actual through the group's sales accounts, the Performance P&L's sales and cost by SO date, the forecast through the same accounts — a side the period lacks is null, never 0. */
export type CompareTotals = {
  actualSalesSen: number | null;
  performanceSalesSen: number | null; performanceCostSen: number | null; performanceGpSen: number | null; performanceGpPct: number | null;
  forecastSalesSen: number | null; forecastCostSen: number | null; forecastGpSen: number | null; forecastGpPct: number | null;
};
export type CompareGroup = CompareTotals & { key: string; label: string };
export type DashboardCompare = { groups: CompareGroup[]; totals: CompareTotals };
export type DashboardChartCashFlow = { inSen: number; outSen: number; netSen: number; openingSen: number; closingSen: number };
export type DashboardCashFlow = DashboardChartCashFlow & { tree: LaidNode[] };
export type BalanceSummary = {
  assetsSen: number; liabilitiesSen: number; equitySen: number; earningsSen: number;
  currentAssetsSen: number; currentLiabilitiesSen: number; inventorySen: number;
  debtToAssetPct: number | null; checkSen: number;
};
export type Ratios = {
  grossMarginPct: number | null; netMarginPct: number | null;
  currentRatio: number | null; quickRatio: number | null;
  roePct: number | null; roaPct: number | null;
};
export type DashboardPeriod = {
  key: string; label: string; from: string; to: string; months: string[];
  partial: boolean;
  actual: DashboardFigures | null;
  forecast: DashboardFigures | null;
  performance: DashboardPerformance | null;
  compare: DashboardCompare | null;
  costStructure: { groups: CostStructureGroup[] } | null;
  cashFlow: DashboardCashFlow | null;
  balanceSheet: BalanceSummary | null;
  ratios: Ratios;
  forecastBalanceSheet: BalanceSummary | null;
  forecastRatios: Ratios | null;
  stock: { closingProvisional: boolean };
};
export type DashboardPayload = {
  granularity: Granularity;
  today: string;
  window: { from: string; to: string };
  forecastMonths: string[];
  groups: { performance: Array<{ key: string; label: string }>; compare: Array<{ key: string; label: string }>; costStructure: Array<{ key: string; label: string }> };
  periods: DashboardPeriod[];
  cached?: boolean;
};

export type DashboardParams = { granularity: Granularity; periods?: number | null; from?: string | null; to?: string | null };

export const dashboardPath = (p: DashboardParams): string => {
  const q = new URLSearchParams();
  q.set('granularity', p.granularity);
  if (p.periods) q.set('periods', String(p.periods));
  if (p.from && p.to) { q.set('from', p.from); q.set('to', p.to); }
  return `/accounting/dashboard?${q.toString()}`;
};

export const useFinanceDashboard = (p: DashboardParams) => useQuery({
  queryKey: ['finance-dashboard', p.granularity, p.periods ?? null, p.from ?? null, p.to ?? null],
  queryFn: () => authedFetch<DashboardPayload>(dashboardPath(p)),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export type ChartSeries = 'pnl' | 'cash';
export type DashboardChartPeriod = { key: string; actual: DashboardFigures | null; cashFlow: DashboardChartCashFlow | null };
export type DashboardChartPayload = { today: string; periods: DashboardChartPeriod[] };
export type DashboardChartParams = { series: ChartSeries; from: string; to: string };

export const dashboardChartPath = (p: DashboardChartParams): string =>
  `/accounting/dashboard/chart?${new URLSearchParams(p).toString()}`;

/** The report charts' months: one series of the dashboard's actuals, YYYY-MM to YYYY-MM. */
export const useDashboardChart = (p: DashboardChartParams) => useQuery({
  queryKey: ['finance-dashboard', 'chart', p.series, p.from, p.to],
  queryFn: () => authedFetch<DashboardChartPayload>(dashboardChartPath(p)),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});


export type DashboardForecastMonth = { month: string; balanceSheet: BalanceSummary | null; ratios: Ratios | null };

/** Each month's back-calculated forecast, one read a month (the server keeps each 60 s). */
export const useDashboardForecastMonths = (months: readonly string[]) => useQueries({
  queries: months.map((month) => ({
    queryKey: ['finance-dashboard-forecast-month', month],
    queryFn: () => authedFetch<DashboardForecastMonth>(`/accounting/dashboard/forecast-month?month=${encodeURIComponent(month)}`),
    staleTime: 60_000,
    retry: retryUnlessClientError,
  })),
});
