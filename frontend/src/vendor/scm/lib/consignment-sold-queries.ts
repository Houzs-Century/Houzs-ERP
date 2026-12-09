import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailedAs } from './mutation-error';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

export type ConsignmentSoldStatus = 'TO_BILL' | 'INVOICED' | 'RETURNED';

export type ConsignmentSoldRow = {
  key: string;
  deliveryOrderId: string;
  doNumber: string | null;
  doStatus: string | null;
  soDocNo: string | null;
  customerName: string | null;
  shippedAt: string | null;
  itemCode: string;
  variantKey: string;
  variantLabel: string | null;
  qtyShipped: number;
  qtyReturned: number;
  qtySold: number;
  qtyBilled: number;
  qtyToBill: number;
  receiveId: string | null;
  receiveNumber: string | null;
  receiveItemId: string | null;
  pcOrderId: string | null;
  pcOrderNo: string | null;
  pcOrderItemId: string | null;
  supplierId: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  status: ConsignmentSoldStatus;
  supplierInvoiceNo: string | null;
  invoicedAt: string | null;
};

export type ConsignmentSoldLine = {
  itemCode: string;
  received: number;
  sold: number;
  returnedToSupplier: number;
  withUs: number;
  billed?: number;
  toBill?: number;
  billable?: number;
  receiveItemId?: string;
  pcOrderItemId: string | null;
};

export type ConsignmentSourceLine = {
  deliveryOrderId: string;
  doNumber: string | null;
  itemCode: string;
  variantKey: string;
  qtyShipped: number;
  qtyReturned: number;
  qtySold: number;
  supplierName: string | null;
  receiveId: string | null;
  receiveNumber: string | null;
  pcOrderId: string | null;
  pcOrderNo: string | null;
  status: ConsignmentSoldStatus;
};

/** How each sold-row status reads and is coloured: one definition for every screen. */
export const CONSIGNMENT_SOLD_STATUS: Record<ConsignmentSoldStatus, { label: string; tone: 'pending' | 'success' | 'neutral' }> = {
  TO_BILL: { label: 'To bill', tone: 'pending' },
  INVOICED: { label: 'Supplier invoiced', tone: 'success' },
  RETURNED: { label: 'Returned', tone: 'neutral' },
};

export const CONSIGNMENT_SOLD_STATUS_LABEL = Object.fromEntries(
  Object.entries(CONSIGNMENT_SOLD_STATUS).map(([k, v]) => [k, v.label]),
) as Record<ConsignmentSoldStatus, string>;

/** Every sold row of the active company, for the per-receive Sold / To bill columns. */
export const useConsignmentSoldRows = (enabled: boolean) => useQuery({
  queryKey: ['consignment-sold', 'list'],
  queryFn: () => authedFetch<{ rows: ConsignmentSoldRow[] }>('/consignment-sold?status=ALL'),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export const usePcDocSold = (kind: 'order' | 'receive', id: string | null) => useQuery({
  queryKey: ['consignment-sold', kind, id],
  queryFn: () => authedFetch<{ lines: ConsignmentSoldLine[]; soldTo: ConsignmentSoldRow[] }>(
    `/${kind === 'order' ? 'purchase-consignment-orders' : 'purchase-consignment-receives'}/${id}/sold`,
  ),
  enabled: Boolean(id),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export type PcReceiveAssignment = { receiveItemId: string; soDocNo: string; soItemId: string; qty: number };

/** The sales orders a receive's goods would go to if their DOs posted now (the SO line Source rule). */
export const usePcReceiveAssigned = (id: string | null) => useQuery({
  queryKey: ['consignment-sold', 'assigned', id],
  queryFn: () => authedFetch<{ assigned: PcReceiveAssignment[] }>(`/purchase-consignment-receives/${id}/assigned`),
  enabled: Boolean(id),
  staleTime: 60_000,
  retry: retryUnlessClientError,
});

export type PcOrderAssignment = { pcOrderItemId: string; soDocNo: string; soItemId: string; qty: number };

/** The same assignment for every live receive of one PC Order, per PC Order line. */
export const usePcOrderAssigned = (id: string | null) => useQuery({
  queryKey: ['consignment-sold', 'assigned-order', id],
  queryFn: () => authedFetch<{ assigned: PcOrderAssignment[] }>(`/purchase-consignment-orders/${id}/assigned`),
  enabled: Boolean(id),
  staleTime: 60_000,
  retry: retryUnlessClientError,
});

/** The Sold To cell of one line, every PC screen: the sales orders a DO shipped it to,
 *  then each sales order it is assigned to but not yet shipped, as "SO (assigned)". */
export function soldToWithAssigned(soldTo: readonly string[], assigned: ReadonlyArray<{ soDocNo: string }>): string[] {
  const pending = [...new Set(assigned.map((a) => a.soDocNo))].filter((so) => !soldTo.includes(so)).sort();
  return [...soldTo, ...pending.map((so) => `${so} (assigned)`)];
}

/** "Assigned to SO-2612-005": what the Sold To cell says before the DO posts. */
export function assignedText(rows: readonly PcReceiveAssignment[]): string {
  const docs = [...new Set(rows.map((r) => r.soDocNo))].sort();
  return docs.length > 0 ? `Assigned to ${docs.join(', ')}` : '';
}

export const useConsignmentSource = (kind: 'do' | 'so', id: string | null) => useQuery({
  queryKey: ['consignment-sold', 'source', kind, id],
  queryFn: () => authedFetch<{ lines: ConsignmentSourceLine[] }>(
    kind === 'do' ? `/delivery-orders-mfg/${id}/consignment-source` : `/mfg-sales-orders/${encodeURIComponent(id ?? '')}/consignment-source`,
  ),
  enabled: Boolean(id),
  staleTime: 60_000,
  retry: false,
});

/** Convert sold "To bill" rows of one supplier into a draft Purchase Invoice (like GRN -> PI). */
export const useConvertSoldToPi = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (keys: string[]) => authedFetch<{ id: string; invoiceNumber: string; rows: number }>(
      '/purchase-invoices/from-consignment-sold', { method: 'POST', body: JSON.stringify({ keys }) },
    ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['consignment-sold'] }),
    onError: writeFailedAs('Purchase invoice not created'),
  });
};

/** One PC Receive line the "Bill a Consignment Receive" picker can bill. */
export type OutstandingPcReceiveItem = {
  receiveItemId: string;
  receiveId: string;
  receiveNumber: string;
  pcOrderNo: string | null;
  supplierId: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  receivedAt: string | null;
  currency: string;
  itemCode: string;
  description: string | null;
  itemGroup: string | null;
  variants: Record<string, unknown> | null;
  unitPriceSen: number;
  received: number;
  returnedToSupplier: number;
  sold: number;
  billed: number;
  toBill: number;
  billable: number;
  soldTo: string[];
  soldDates: string[];
};

export const useOutstandingPcReceiveItems = () => useQuery({
  queryKey: ['consignment-sold', 'outstanding-pc-receive-items'],
  queryFn: () => authedFetch<{ items: OutstandingPcReceiveItem[] }>('/purchase-invoices/outstanding-pc-receive-items'),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

/** Transfer picked PC Receive lines of one supplier into a draft Purchase Invoice (like GRN -> PI). */
export const useCreatePiFromPcReceiveItems = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { picks: Array<{ receiveItemId: string; qty: number }>; supplierInvoiceRef: string | null }) =>
      authedFetch<{ id: string; invoiceNumber: string; lines: number }>(
        '/purchase-invoices/from-pc-receive-items', { method: 'POST', body: JSON.stringify(body) },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['consignment-sold'] });
      void qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
    },
    onError: writeFailedAs('Purchase invoice not created'),
  });
};

/** Per PC Receive: units sold, still to bill, the Sales Orders they were sold on and the delivery dates. */
export type ReceiveSoldSummary = { sold: number; toBill: number; soldTo: string[]; soldDates: string[] };

export function soldSummaryBy(rows: readonly ConsignmentSoldRow[], keyOf: (r: ConsignmentSoldRow) => string | null): Map<string, ReceiveSoldSummary> {
  const m = new Map<string, ReceiveSoldSummary>();
  for (const r of rows) {
    const k = keyOf(r);
    if (!k || r.qtySold <= 0) continue;
    const cur = m.get(k) ?? { sold: 0, toBill: 0, soldTo: [], soldDates: [] };
    cur.sold += r.qtySold;
    cur.toBill += r.qtyToBill;
    if (r.soDocNo && !cur.soldTo.includes(r.soDocNo)) cur.soldTo.push(r.soDocNo);
    if (r.shippedAt && !cur.soldDates.includes(r.shippedAt)) cur.soldDates.push(r.shippedAt);
    m.set(k, cur);
  }
  for (const v of m.values()) { v.soldTo.sort(); v.soldDates.sort(); }
  return m;
}

/** "SO-1, SO-2 +3": every value, the first `shown` spelled out, like the other multi-value columns. */
export const chipsText = (xs: readonly string[], shown = 2): string =>
  xs.length === 0 ? '' : xs.length <= shown ? xs.join(', ') : `${xs.slice(0, shown).join(', ')} +${xs.length - shown}`;
