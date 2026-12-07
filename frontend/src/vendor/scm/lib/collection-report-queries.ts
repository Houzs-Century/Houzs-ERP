/* The Collection & merchant report's Deposit and Balance views (owner 2026-12-07:
   Collection balance = Cash flow settlement amount, Collection Deposit = Cash flow
   deposit; by the sales order's method, then the detail, several levels). The order
   payments paid in the period, by the day paid, split as the Cash Flow splits them.
   Numbers come from GET /accounting/reports/collection; see accounting.md. */

import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

/** One payment. chargeSen: what the card money cost; null = card money not matched yet, 0 = money that costs nothing.
 *  orderPaidPct and under (Deposit view): the order's paid share at the period's end (null = not read for this payment), and whether it is under the line. */
export type CollectionLine = {
  id: string; docNo: string; paidOn: string; salesperson: string; customer: string | null;
  amountSen: number; chargeSen: number | null; chargePct: number | null; note: string;
  orderPaidPct: number | null; under: boolean;
};
/** A method, a bank, a plan or a transfer type: its payments added up, then the level under it and its own payments.
 *  under: the orders under the line (Deposit view), each once. */
export type CollectionNode = {
  key: string; label: string;
  payments: number; amountSen: number; chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  under: number;
  children: CollectionNode[]; lines: CollectionLine[];
};
/** A view: the groups in its total, the total, and the groups listed but not in it (vouchers, moves between orders, AutoCount money). */
export type CollectionView = { groups: CollectionNode[]; outside: CollectionNode[]; total: CollectionNode };
/** Both views of a period; salespeople is everyone with money in the period, whichever salesman is picked. */
export type CollectionReport = {
  from: string; to: string; thresholdPct: number;
  salespeople: Array<{ id: string; name: string }>;
  deposit: CollectionView; balance: CollectionView;
};

export const collectionReportPath = (from: string, to: string, thresholdPct: number, salespersonId: string | null): string =>
  `/accounting/reports/collection?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&threshold=${encodeURIComponent(String(thresholdPct))}`
  + (salespersonId ? `&salesperson=${encodeURIComponent(salespersonId)}` : '');

export const useCollectionReport = (from: string, to: string, thresholdPct: number, salespersonId: string | null) => useQuery({
  queryKey: ['report-collection-money', from, to, thresholdPct, salespersonId],
  queryFn: () => authedFetch<CollectionReport>(collectionReportPath(from, to, thresholdPct, salespersonId)),
  enabled: Boolean(from && to),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

/* The By salesman view (owner 2026-12-04: 按收钱日期; it was Methods & charges): per
   salesman, the money paid in the period by the day paid, by method, and what the
   card money cost. GET /accounting/reports/collection-methods; see accounting.md. */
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
