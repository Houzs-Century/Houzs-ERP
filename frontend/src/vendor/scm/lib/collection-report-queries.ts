/* The Collection & merchant report's By salesman, Deposit and Balance views (owner 2026-12-07:
   Collection balance = Cash flow settlement amount, Collection Deposit = Cash flow deposit;
   by the sales order's method, then the detail, several levels; then in one view by
   salesman, then the method, then the detail, seen first). The order payments paid in
   the period, by the day paid, split as the Cash Flow splits them.
   Numbers come from GET /accounting/reports/collection; see accounting.md. */

import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

/** One payment; kind: the Cash Flow's Deposit or Balance. chargeSen: what the card money cost; null = card money not
 *  matched yet, 0 = money that costs nothing. orderPaidPct and under (deposits): the order's paid share at the period's
 *  end (null = not read for this payment), and whether it is under the line. salesSen: the value of the orders it paid,
 *  and salesPct its share of that; null for a refund and for money in no total. */
export type CollectionLine = {
  id: string; docNo: string; paidOn: string; salesperson: string; customer: string | null; kind: 'deposit' | 'balance';
  amountSen: number; chargeSen: number | null; chargePct: number | null; note: string;
  orderPaidPct: number | null; under: boolean;
  salesSen: number | null; salesPct: number | null;
};
/** A salesman, a method, a bank, a plan or a transfer type: its payments added up, then the level under it and its own
 *  payments. amountSen = depositSen + balanceSen. outside: listed in no total (a voucher, a move between orders,
 *  AutoCount money), so the level above leaves it out. under: the orders under the line, each once. depositSalesSen /
 *  balanceSalesSen: the value of the orders the deposits / balances came in on, each once whatever month it was taken in,
 *  and depositPct / balancePct the money over it (null = no such order). */
export type CollectionNode = {
  key: string; label: string; outside: boolean;
  payments: number; depositSen: number; balanceSen: number; amountSen: number;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  under: number;
  depositSalesSen: number; depositPct: number | null; balanceSalesSen: number; balancePct: number | null;
  children: CollectionNode[]; lines: CollectionLine[];
};
/** A view: the groups in its total, the total, and the groups listed but not in it (Deposit and Balance; By salesman
 *  keeps those under their salesman). */
export type CollectionView = { groups: CollectionNode[]; outside: CollectionNode[]; total: CollectionNode };
/** The three views of a period; salespeople is everyone with money in the period, whichever salesman is picked. */
export type CollectionReport = {
  from: string; to: string; thresholdPct: number;
  salespeople: Array<{ id: string; name: string }>;
  bySalesman: CollectionView; deposit: CollectionView; balance: CollectionView;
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
