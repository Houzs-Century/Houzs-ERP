import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { invalidateSoLists } from './sales-order-queries';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

/** Where a line's cost comes from: typed by Finance, the product's cost %, or the fixed cost it took before its product had a %. */
export type OrderCostSource = 'typed' | 'pct' | 'fixed';
/** The supplier's price for the line: 0 = ordered with no price yet. Several numbers = ordered more than once. */
export type OrderCostPo = { priceSen: number; currency: string; numbers: string[] };
export type OrderCostRow = {
  itemId: string; docNo: string; soDate: string; itemCode: string; name: string; remark: string | null; qty: number;
  sellingSen: number; costSen: number; pctBp: number; source: OrderCostSource; po: OrderCostPo | null;
};
export type OrderCostsData = {
  products: Array<{ code: string; name: string; pctBp: number }>;
  rows: OrderCostRow[];
};
type Saved = { itemId: string; costSen: number; pctBp: number; source: OrderCostSource };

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

/** Saves one line's cost; null puts it back on the product's cost %. One at a time, so the last one pressed is the one that stays. */
export const useSaveOrderCost = () => {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: KEY },
    mutationFn: ({ itemId, costSen }: { itemId: string; docNo: string; costSen: number | null }) =>
      authedFetch<Saved>(`/accounting/order-costs/${encodeURIComponent(itemId)}`, { method: 'PUT', body: JSON.stringify({ costSen }) }),
    onSuccess: ({ itemId, costSen, pctBp, source }, { docNo }) => {
      qc.setQueriesData<OrderCostsData>({ queryKey: [KEY] }, (d) => d && {
        ...d, rows: d.rows.map((r) => (r.itemId === itemId ? { ...r, costSen, pctBp, source } : r)),
      });
      invalidateSoLists(qc);
      for (const queryKey of [['mfg-sales-order-detail', docNo], ['mfg-sales-order-audit-log', docNo], ['product-profit'], ['product-changes'], ['acc-events', 'departments']]) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
};
