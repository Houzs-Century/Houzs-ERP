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

export const CONSIGNMENT_SOLD_STATUS_LABEL: Record<ConsignmentSoldStatus, string> = {
  TO_BILL: 'To bill',
  INVOICED: 'Supplier invoiced',
  RETURNED: 'Returned',
};

export type ConsignmentSoldFilters = { status: string; supplierId: string; from: string; to: string };

export const useConsignmentSold = (f: ConsignmentSoldFilters) => useQuery({
  queryKey: ['consignment-sold', 'list', f],
  queryFn: () => {
    const p = new URLSearchParams();
    if (f.status) p.set('status', f.status);
    if (f.supplierId) p.set('supplierId', f.supplierId);
    if (f.from) p.set('from', f.from);
    if (f.to) p.set('to', f.to);
    const qs = p.toString();
    return authedFetch<{ rows: ConsignmentSoldRow[]; totals: { toBill: number; invoiced: number }; suppliers: Array<{ id: string; name: string }> }>(
      `/consignment-sold${qs ? `?${qs}` : ''}`,
    );
  },
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export const useMarkSupplierInvoiced = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { keys: string[]; supplierInvoiceNo: string }) =>
      authedFetch<{ ok: true; count: number }>('/consignment-sold/invoice', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['consignment-sold'] }),
    onError: writeFailedAs('Supplier invoice not saved'),
  });
};

export const useClearSupplierInvoiced = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { keys: string[] }) =>
      authedFetch<{ ok: true; count: number }>('/consignment-sold/invoice/clear', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['consignment-sold'] }),
    onError: writeFailedAs('Supplier invoice not cleared'),
  });
};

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
