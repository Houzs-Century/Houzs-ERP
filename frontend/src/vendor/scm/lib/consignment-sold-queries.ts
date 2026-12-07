import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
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

export const CONSIGNMENT_SOLD_STATUS_LABEL: Record<ConsignmentSoldStatus, string> = {
  TO_BILL: 'To bill',
  INVOICED: 'Supplier invoiced',
  RETURNED: 'Returned',
};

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
