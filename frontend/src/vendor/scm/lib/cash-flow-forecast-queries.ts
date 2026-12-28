import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import type { RpReport } from './rp-report-queries';

export type CashFlowForecast = {
  from: string; to: string; currentMonth: string;
  months: Array<{ month: string; future: boolean; report: RpReport }>;
  measured: { from: string; to: string };
  receiptMix: Array<{ kind: 'DEP' | 'BAL'; months: number; pct: number }>;
  flagged: Array<{ id: string; code: string; name: string }>;
  nonCash: Array<{ code: string; name: string }>;
  /** The suppliers whose rebates, other income of the Forecast P&L, come off what they are paid (owner 2026-12-28). */
  rebated: string[];
  docs: {
    months: Array<{ month: string; future: boolean; report: RpReport }>;
    asAt: string;
    undated: Array<{ year: string; orders: number; sen: number }>;
    beyond: { orders: number; orderSen: number; bills: number; billSen: number };
    flagged: string[];
  } | null;
  tf: {
    facilities: Array<{ code: string; lender: string; tenorDays: number; rateBp: number; owedNowSen: number; suppliers: string[] }>;
    interestLeftOut: Array<{ code: string; name: string }>;
  } | null;
  books: {
    asAt: string; bills: number; billSen: number;
    payrollMonth: string; payrollSen: number;
    instalments: number; instalmentSen: number;
  } | null;
  collection: CashFlowCollection | null;
  /** The running month (owner 2026-12-28 「做」): the bank as it stands on `asAt`, what is still to come before the month
      ends, and the open orders left out for a delivery date gone by. Null when the range ends before the month (and from
      a server without it, the minutes a release takes). */
  current: { month: string; asAt: string; balanceSen: number; upcoming: RpReport; passed: { orders: number; sen: number } } | null;
};

/** From `from` (the current month) on: the customers' money by the collection rates, the fairs' costs by the Forecast
    Performance. `months` empty: every month as the receipts mix, `reason` says why. The forecast's `collection` is null
    from a server without the rates (the minutes a release takes). */
export type CashFlowCollection = {
  from: string;
  measured: MeasuredCollection | null;
  months: CollectedMonth[];
  fairs: boolean;
  reason: string | null;
};

/** Basis points (6360 = 63.6%); null: none typed, or nothing to measure against. */
export type CollectionRates = { depositBp: number | null; settlementBp: number | null };
/** The rates and the money they were measured from, over the 3 complete months before today. */
export type MeasuredCollection = CollectionRates & {
  from: string; to: string; depositSen: number; ordersSen: number; settlementSen: number; salesSen: number;
};
/** One month's customers' money as the forecast counts it; `onTypedSales`: its new orders are its typed sales (a company
    without the Forecast Performance). */
export type CollectedMonth = {
  month: string;
  newOrdersSen: number; onTypedSales: boolean; depositBp: number; depositTyped: boolean; depositSen: number;
  salesSen: number; settlementBp: number; settlementTyped: boolean; settlementSen: number;
};

export const cashFlowForecastPath = (from: string, to: string, byParty: boolean): string =>
  `/accounting/reports/cash-flow-forecast?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${byParty ? '&party=1' : ''}`;

/** The months from..to (YYYY-MM), by account or by debtor / creditor; off while either month is blank. */
export const useCashFlowForecast = (from: string, to: string, byParty: boolean) => useQuery({
  queryKey: ['report-rp-forecast', from, to, byParty],
  queryFn: () => authedFetch<CashFlowForecast>(cashFlowForecastPath(from, to, byParty)),
  enabled: Boolean(from && to),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});


/** 'YYYY-MM' → account code → whole sen, + money in, − money out. */
export type KeyedInputs = Record<string, Record<string, number>>;
export type KeyableAccount = { code: string; name: string; group: { id: string; label: string } };
export type ForecastInputs = {
  currentMonth: string;
  shown: string[];
  months: KeyedInputs;
  accounts: KeyableAccount[];
  notOffered: Array<{ code: string; name: string }>;
  defaults: Record<string, number>;
  measured: { from: string; to: string };
};

const INPUTS_KEY = 'cash-flow-forecast-inputs';
export const useForecastInputs = (enabled: boolean) => useQuery({
  queryKey: [INPUTS_KEY],
  queryFn: () => authedFetch<ForecastInputs>('/accounting/reports/cash-flow-forecast/inputs'),
  enabled,
  staleTime: 0,
  retry: retryUnlessClientError,
});

/** PUT the whole table: every month sent is kept as sent, everything else is cleared. */
export const useSaveForecastInputs = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (months: KeyedInputs) =>
      authedFetch<{ ok: boolean; months: KeyedInputs }>('/accounting/reports/cash-flow-forecast/inputs', { method: 'PUT', body: JSON.stringify({ months }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [INPUTS_KEY] });
      void qc.invalidateQueries({ queryKey: ['report-rp-forecast'] });
    },
  });
};


/** 'YYYY-MM' → the rates typed for that month. */
export type TypedRates = Record<string, CollectionRates>;
export type CollectionRatesTable = {
  currentMonth: string;
  shown: string[];
  months: TypedRates;
  measured: MeasuredCollection | null;
  reason: string | null;
};

const RATES_KEY = 'cash-flow-forecast-rates';
export const useCollectionRates = (enabled: boolean) => useQuery({
  queryKey: [RATES_KEY],
  queryFn: () => authedFetch<CollectionRatesTable>('/accounting/reports/cash-flow-forecast/rates'),
  enabled,
  staleTime: 0,
  retry: retryUnlessClientError,
});

/** PUT the shown months' rates: a month sent is kept as sent, a shown month left out goes back to the measured rates. */
export const useSaveCollectionRates = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (months: TypedRates) =>
      authedFetch<{ ok: boolean; months: TypedRates }>('/accounting/reports/cash-flow-forecast/rates', { method: 'PUT', body: JSON.stringify({ months }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [RATES_KEY] });
      void qc.invalidateQueries({ queryKey: ['report-rp-forecast'] });
    },
  });
};


/** What a chosen supplier is due in a month: from bills the books owe, and from the Forecast P&L. */
export type TfDue = { billSen: number; forecastSen: number };
/** Month → supplier ids unticked by hand. */
export type TfOff = Record<string, string[]>;
export type TfMonth = { ym: string; drawSen: number; repaySen: number; interestSen: number; owedSen: number };
/** A draw still owed; `due` = the due date and interest typed on the voucher it paid, null = no date typed. */
export type TfDraw = { date: string; sen: number; due: { date: string; interestSen: number | null; pvNumber: string } | null };
export type TfFacility = {
  code: string; name: string; lender: string;
  tenorSet: number | null; rateSet: number | null;
  tenorDays: number; rateBp: number; defaultRateBp: number;
  interest: { code: string; name: string } | null;
  owedNowSen: number;
  open: TfDraw[];
  suppliers: string[];
  off: TfOff;
  dues: Record<string, Record<string, TfDue>>;
  schedule: TfMonth[];
};
export type TradeFinance = {
  currentMonth: string;
  shown: string[];
  facilities: TfFacility[];
  suppliers: Array<{ id: string; code: string; name: string; term: string | null }>;
};
/** Account code → the plan to keep. */
export type TfPlans = Record<string, { tenorDays: number | null; rateBp: number | null; suppliers: string[]; off: TfOff }>;

const TF_KEY = 'cash-flow-forecast-tf';
export const useTradeFinance = (enabled: boolean) => useQuery({
  queryKey: [TF_KEY],
  queryFn: () => authedFetch<TradeFinance>('/accounting/reports/cash-flow-forecast/tf'),
  enabled,
  staleTime: 0,
  retry: retryUnlessClientError,
});

/** PUT each facility's plan; the table and the forecast are read again. */
export const useSaveTradeFinance = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (facilities: TfPlans) =>
      authedFetch<{ ok: boolean }>('/accounting/reports/cash-flow-forecast/tf', { method: 'PUT', body: JSON.stringify({ facilities }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [TF_KEY] });
      void qc.invalidateQueries({ queryKey: ['report-rp-forecast'] });
    },
  });
};
