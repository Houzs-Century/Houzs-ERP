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
