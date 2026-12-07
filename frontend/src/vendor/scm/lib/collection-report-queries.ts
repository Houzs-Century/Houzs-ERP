/* The Collection report (owner 2026-09-12): per salesman, deposit collected
   against order value for the orders opened in a period, and the balance
   collected on the delivered ones. Numbers come from
   GET /accounting/reports/collection; see accounting.md (docs/bugs/0825). */

import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

export type CollectionOrder = {
  docNo: string; soDate: string; status: string; customer: string | null;
  totalSen: number; depositSen: number; balancePaidSen: number; collectedSen: number; outstandingSen: number;
  depositPct: number; balanceDueSen: number; balancePct: number; delivered: boolean; belowThreshold: boolean;
  invoiceNumber: string | null; billedSen: number;
};
export type CollectionDelivered = {
  orders: number; totalSen: number; billedSen: number; depositSen: number; balanceDueSen: number; balancePaidSen: number; balancePct: number; outstandingSen: number;
};
/** An order under one method: its part of the deposit paid that way, what that part cost (null = card money not matched yet), and the other methods the deposit came by. */
export type DepositMethodOrder = {
  docNo: string; depositSen: number; depositPct: number;
  chargeSen: number | null; chargePct: number | null; notMatched: number; how: string; alsoBy: string[];
};
/** One method a salesman's deposits came in by, or his orders with no deposit yet (method `none`). */
export type DepositMethodRow = {
  method: string; label: string;
  orders: number; totalSen: number; depositSen: number; depositPct: number; belowCount: number;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  sos: DepositMethodOrder[];
};
export type CollectionRow = {
  salespersonId: string | null; salesperson: string;
  orders: number; totalSen: number; depositSen: number; depositPct: number; belowCount: number;
  delivered: CollectionDelivered;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  methods: DepositMethodRow[];
  sos: CollectionOrder[];
};
export type CollectionReport = { from: string; to: string; thresholdPct: number; rows: CollectionRow[]; totals: CollectionRow };

export const collectionReportPath = (from: string, to: string, thresholdPct: number, salespersonId: string | null): string =>
  `/accounting/reports/collection?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&threshold=${encodeURIComponent(String(thresholdPct))}`
  + (salespersonId ? `&salesperson=${encodeURIComponent(salespersonId)}` : '');

export const useCollectionReport = (from: string, to: string, thresholdPct: number, salespersonId: string | null) => useQuery({
  queryKey: ['report-collection', from, to, thresholdPct, salespersonId],
  queryFn: () => authedFetch<CollectionReport>(collectionReportPath(from, to, thresholdPct, salespersonId)),
  enabled: Boolean(from && to),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

/* The Methods & charges view (owner 2026-12-04: 按收钱日期): per salesman, the
   money paid in the period by the day paid, by method, and what the card money
   cost. GET /accounting/reports/collection-methods; see accounting.md. */
export type MethodChannel = 'online' | 'card' | 'cash';
export type MethodPayment = {
  id: string; docNo: string; paidOn: string; channel: MethodChannel; how: string;
  amountSen: number; chargeSen: number | null; orderCancelled: boolean;
};
export type MethodRow = {
  salespersonId: string | null; salesperson: string;
  payments: number; collectedSen: number; onlineSen: number; cardSen: number; cashSen: number;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  list: MethodPayment[];
};
export type MethodReport = { from: string; to: string; rows: MethodRow[]; totals: MethodRow };

export const collectionMethodsPath = (from: string, to: string, salespersonId: string | null): string =>
  `/accounting/reports/collection-methods?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  + (salespersonId ? `&salesperson=${encodeURIComponent(salespersonId)}` : '');

export const useCollectionMethods = (from: string, to: string, salespersonId: string | null) => useQuery({
  queryKey: ['report-collection-methods', from, to, salespersonId],
  queryFn: () => authedFetch<MethodReport>(collectionMethodsPath(from, to, salespersonId)),
  enabled: Boolean(from && to),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});
