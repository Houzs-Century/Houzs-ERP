import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { invalidateSoLists } from './sales-order-queries';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import type { FairDetailResponse } from './fair-report-queries';

/** Where a line's cost comes from: typed by Finance, the product's cost %, the fixed cost it took before its product
 *  had a %, or nothing. */
export type OrderCostSource = 'typed' | 'pct' | 'fixed' | 'none';
/** The page's three parts (owner 2026-12-17, 「分开列出来」): products on a cost %, sold with no cost, free with no cost. */
export type OrderCostPart = 'pct' | 'sold' | 'free';
/** The supplier's price for the line: 0 = ordered with no price yet. Several numbers = ordered more than once. */
export type OrderCostPo = { priceSen: number; currency: string; numbers: string[] };
/** Marked "No cost needed": when, and by whom. */
export type OrderCostMark = { at: string; by: string | null };
export type OrderCostRow = {
  itemId: string; docNo: string; soDate: string; itemCode: string; name: string; remark: string | null; qty: number;
  sellingSen: number; costSen: number; pctBp: number | null; part: OrderCostPart; source: OrderCostSource;
  marked: OrderCostMark | null; po: OrderCostPo | null;
};
export type OrderCostsData = {
  products: Array<{ code: string; name: string; pctBp: number }>;
  rows: OrderCostRow[];
};
type Saved = { itemId: string; costSen: number; pctBp: number | null; source: OrderCostSource; marked: null };

const KEY = 'order-costs';

/** The order lines of every product that costs a % (owner 2026-12-16), newest order first; empty dates = every date, null = not asked yet. */
export const useOrderCosts = (range: { from: string; to: string } | null) => useQuery({
  queryKey: [KEY, range?.from ?? '', range?.to ?? ''],
  queryFn: () => authedFetch<OrderCostsData>(
    `/accounting/order-costs?from=${encodeURIComponent(range?.from ?? '')}&to=${encodeURIComponent(range?.to ?? '')}`,
  ),
  enabled: range !== null,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

const afterLineSaved = (qc: ReturnType<typeof useQueryClient>, itemId: string, docNo: string, patch: Partial<OrderCostRow>) => {
  qc.setQueriesData<OrderCostsData>({ queryKey: [KEY] }, (d) => d && {
    ...d, rows: d.rows.map((r) => (r.itemId === itemId ? { ...r, ...patch } : r)),
  });
  invalidateSoLists(qc);
  for (const queryKey of [
    ['mfg-sales-order-detail', docNo], ['mfg-sales-order-audit-log', docNo], ['order-cost-order', docNo], ['reports', 'fair-report-detail', docNo],
    ['product-profit'], ['product-changes'], ['acc-events', 'departments'],
  ]) {
    void qc.invalidateQueries({ queryKey });
  }
};

/** Saves one line's cost; null clears it: a line on a % goes back to its %, a line with no cost to none. One at a
 *  time, so the last one pressed is the one that stays. */
export const useSaveOrderCost = () => {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: KEY },
    mutationFn: ({ itemId, costSen }: { itemId: string; docNo: string; costSen: number | null }) =>
      authedFetch<Saved>(`/accounting/order-costs/${encodeURIComponent(itemId)}`, { method: 'PUT', body: JSON.stringify({ costSen }) }),
    onSuccess: ({ itemId, costSen, pctBp, source, marked }, { docNo }) => afterLineSaved(qc, itemId, docNo, { costSen, pctBp, source, marked }),
  });
};

/** Marks one line with no cost "No cost needed" (owner 2026-12-17), or takes the mark back (Undo). */
export const useMarkNoCost = () => {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: KEY },
    mutationFn: ({ itemId, marked }: { itemId: string; docNo: string; marked: boolean }) =>
      authedFetch<{ itemId: string; marked: OrderCostMark | null }>(
        `/accounting/order-costs/${encodeURIComponent(itemId)}/no-cost`, { method: 'PUT', body: JSON.stringify({ marked }) },
      ),
    onSuccess: ({ itemId, marked }, { docNo }) => afterLineSaved(qc, itemId, docNo, { marked }),
  });
};

/** The order beside Order costs, as the Sales report's side panel shows it (owner 2026-12-17), read under Finance's
 *  own key so everyone who may open Order costs sees it. null = no order open. */
export const useOrderCostOrder = (docNo: string | null) => useQuery({
  queryKey: ['order-cost-order', docNo],
  queryFn: () => authedFetch<FairDetailResponse>(`/accounting/order-costs/orders/${encodeURIComponent(docNo ?? '')}`),
  enabled: docNo !== null,
  staleTime: 30_000,
  retry: retryUnlessClientError,
});
