import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { getActiveCompanyId } from '../../../lib/activeCompany';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { authedFetch } from '../../../vendor/scm/lib/authed-fetch';
import { dashboardPath, type DashboardPayload, type DashboardPeriod } from '../../../vendor/scm/lib/dashboard-queries';
import type { AgingReportData, AgingSide } from '../../../vendor/scm/lib/aging-queries';
import { collectionReportPath, type CollectionReport } from '../../../vendor/scm/lib/collection-report-queries';
import type { FairSoResponse } from '../../../vendor/scm/lib/fair-report-queries';
import { onTimeUrl, type OnTimeData } from '../../../vendor/scm/lib/on-time-queries';
import { monthBefore, monthEnd, monthStartOf, type balanceSheetLines, type pnlLines } from '../../../vendor/scm/lib/report-monthly';
import type { PeriodTotals } from '../LogisticPeriodSection';
import type { Reading } from './boardReportModel';

export type BoardPnl = Parameters<typeof pnlLines>[0] & { from: string; to: string; stock?: { closingProvisional: boolean }; estimates?: unknown[] };
export type BoardBalance = Parameters<typeof balanceSheetLines>[0] & { asOf: string };
export type BoardCompany = { id: number; name: string };
type PurchasingGroup = {
  key: string;
  raised: { pos: number; sen: number };
  receivedSen: number;
  open: { sen: number; late: number; lateSen: number };
  supplierLead: { receipts: number; onTimePct: number | null; avgDays: number | null };
};
export type BoardPurchasing = {
  from: string; to: string; asOf: string;
  total: PurchasingGroup; bySupplier: PurchasingGroup[];
  billed: { totalSen: number; count: number };
};
export type BoardDelivery = { period: Pick<PeriodTotals, 'from' | 'to' | 'doCount' | 'doAmountSen' | 'podClosed' | 'byRegion'>; moneyScope?: 'own' };
export type BoardService = {
  from: string; to: string; opened: number; closed: number;
  trend: Array<{ month: string; opened: number; closed: number; backlog: number; avgDaysToClose: number | null }>;
};

const COLLECTION_THRESHOLD = 50;

let lastTurn: Promise<unknown> = Promise.resolve();

/** Runs a read when every read asked for before it has settled: the board report reads its endpoints one after another, never
    side by side. A read nobody waits for any more (`signal`) gives its turn up without asking the server. */
export function inTurn<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  const myTurn = () => {
    if (signal.aborted) throw new Error('This read is no longer needed.');
    return read();
  };
  const mine = lastTurn.then(myTurn, myTurn);
  lastTurn = mine;
  return mine;
}

/** An answer for another period is not this month's figure. */
export function samePeriod(name: string, asked: Array<string | null>, got: Array<string | null | undefined>): void {
  if (asked.some((x, i) => x !== got[i])) throw new Error(`${name} answered for another period, so it is not shown.`);
}

type CompaniesAnswer = { companies: Array<{ id: number; name: string }>; activeCompanyId: number | null };

async function readCompany(): Promise<BoardCompany> {
  const r = await api.get<CompaniesAnswer>('/api/companies');
  const company = r.companies.find((c) => c.id === r.activeCompanyId);
  if (!company) throw new Error('The company this report is for could not be told.');
  return { id: company.id, name: company.name };
}

const readPnl = async (month: string, signal: AbortSignal): Promise<BoardPnl> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const r = await authedFetch<BoardPnl>(`/accounting/reports/pnl?from=${from}&to=${to}`, { signal });
  samePeriod('The P&L', [from, to], [r.from, r.to]);
  return r;
};

const readBalance = async (month: string, signal: AbortSignal): Promise<BoardBalance> => {
  const asOf = monthEnd(month);
  const r = await authedFetch<BoardBalance>(`/accounting/reports/balance-sheet?asOf=${asOf}`, { signal });
  samePeriod('The Balance sheet', [asOf], [r.asOf]);
  return r;
};

const readSales = async (month: string, signal: AbortSignal): Promise<FairSoResponse> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const r = await authedFetch<FairSoResponse>(`/reports/fair-report?stage=so&date_from=${from}&date_to=${to}`, { signal });
  samePeriod('The Sales report', [from, to], [r.filters.date_from, r.filters.date_to]);
  if (r.meta.access_tier === 'none') throw new Error('Your account may not open the Sales report.');
  return r;
};

const readAging = async (side: AgingSide, month: string, signal: AbortSignal): Promise<AgingReportData> => {
  const asOf = monthEnd(month);
  const r = await authedFetch<AgingReportData>(`/accounting/${side}-aging?asOf=${asOf}&basis=invoice&buckets=month&control=all`, { signal });
  samePeriod(side === 'ar' ? 'The AR aging' : 'The AP aging', [asOf], [r.asOf]);
  return r;
};

const readDashboard = async (month: string, signal: AbortSignal): Promise<DashboardPeriod[]> => {
  const from = monthBefore(month, 12);
  const r = await authedFetch<DashboardPayload>(dashboardPath({ granularity: 'month', from, to: month }), { signal });
  samePeriod('The Dashboard', [from, month], [r.window.from.slice(0, 7), r.window.to.slice(0, 7)]);
  return r.periods;
};

const readCollection = async (month: string, signal: AbortSignal): Promise<CollectionReport> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const r = await authedFetch<CollectionReport>(collectionReportPath(from, to, COLLECTION_THRESHOLD, null), { signal });
  samePeriod('The Collection report', [from, to], [r.from, r.to]);
  return r;
};

const readPurchasing = async (month: string, signal: AbortSignal): Promise<BoardPurchasing> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const r = await authedFetch<BoardPurchasing>(`/procurement-overview?from=${from}&to=${to}&dueTo=${to}&basis=original&scope=all`, { signal });
  samePeriod('The Procurement overview', [from, to, to], [r.from, r.to, r.asOf]);
  return r;
};

const readDelivery = async (month: string, signal: AbortSignal): Promise<BoardDelivery> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const r = await authedFetch<BoardDelivery>(`/logistic-overview?from=${from}&to=${to}`, { signal });
  samePeriod('The Logistic overview', [from, to], [r.period.from, r.period.to]);
  return r;
};

const readOnTime = async (month: string, signal: AbortSignal): Promise<OnTimeData> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const r = await authedFetch<OnTimeData>(onTimeUrl(from, to, null), { signal });
  samePeriod('The on-time report', [from, to], [r.from, r.to]);
  return r;
};

/* Service cases list every company unless one is asked for (owner 2026-07-19), so this read always names the company. */
const readService = async (month: string, signal: AbortSignal): Promise<BoardService> => {
  const [from, to] = [monthStartOf(month), monthEnd(month)];
  const { id } = await readCompany();
  const r = await api.get<BoardService>(`/api/assr/quality-overview?from=${from}&to=${to}&fCompany=${id}`, { signal });
  samePeriod('The service case report', [from, to], [r.from, r.to]);
  return r;
};

const SCOPE = 'board-report';

const reasonOf = (e: Error): string => {
  const status = 'status' in e ? e.status : null;
  if (status === 403) return 'Your account may not open the report this comes from.';
  return e.message === '' ? 'The server did not answer.' : e.message;
};

function useSource<T>(name: string, month: string, read: (month: string, signal: AbortSignal) => Promise<T>): Reading<T> {
  const q = useQuery({
    queryKey: [SCOPE, getActiveCompanyId() ?? 0, month, name],
    queryFn: ({ signal }) => inTurn(signal, () => read(month, signal)),
    staleTime: 5 * 60_000,
    networkMode: 'always',
    retry: retryUnlessClientError,
  });
  if (q.isError) return q.isFetching ? { state: 'waiting' } : { state: 'failed', reason: reasonOf(q.error) };
  return q.data === undefined ? { state: 'waiting' } : { state: 'ready', data: q.data };
}

/** Every read behind the report, in the order the pages need them. */
export function useBoardSources(month: string) {
  const before = monthBefore(month, 1);
  const lastYear = monthBefore(month, 12);
  return {
    company: useSource('company', month, readCompany),
    dashboard: useSource('dashboard', month, readDashboard),
    pnl: useSource('pnl', month, readPnl),
    pnlBefore: useSource('pnl-before', month, (_, signal) => readPnl(before, signal)),
    pnlLastYear: useSource('pnl-last-year', month, (_, signal) => readPnl(lastYear, signal)),
    balance: useSource('balance', month, readBalance),
    balanceBefore: useSource('balance-before', month, (_, signal) => readBalance(before, signal)),
    collection: useSource('collection', month, readCollection),
    sales: useSource('sales', month, readSales),
    salesBefore: useSource('sales-before', month, (_, signal) => readSales(before, signal)),
    owedToUs: useSource('ar', month, (m, signal) => readAging('ar', m, signal)),
    weOwe: useSource('ap', month, (m, signal) => readAging('ap', m, signal)),
    purchasing: useSource('purchasing', month, readPurchasing),
    delivery: useSource('delivery', month, readDelivery),
    onTime: useSource('on-time', month, readOnTime),
    service: useSource('service', month, readService),
  };
}

export type BoardSources = ReturnType<typeof useBoardSources>;

/** How many of the reads have settled, and how many were not read. */
export const boardProgress = (s: BoardSources): { settled: number; failed: number; of: number } => {
  const all = Object.values(s);
  return {
    settled: all.filter((r) => r.state !== 'waiting').length,
    failed: all.filter((r) => r.state === 'failed').length,
    of: all.length,
  };
};

/** Reads again what could not be read, still one after another. The top bar's Refresh reads everything again. */
export function useReadAgain(): () => void {
  const client = useQueryClient();
  return () => {
    void client.refetchQueries({ queryKey: [SCOPE], type: 'active', predicate: (q) => q.state.status === 'error' });
  };
}
