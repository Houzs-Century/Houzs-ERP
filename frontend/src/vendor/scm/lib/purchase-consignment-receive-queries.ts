
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { serviceNotify } from './dialog-service';
import { authedFetch } from './authed-fetch';
import { reportInBandFailure, writeFailed, writeFailedAs, type InBandFailure } from './mutation-error';
import { idempotentInit } from '../../../lib/idempotency';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const usePurchaseConsignmentReceives = (status?: string) => useQuery({
  queryKey: ['pc-receive', 'list', status ?? 'all'],
  queryFn: () => authedFetch<{ grns: any[] }>(`/purchase-consignment-receives${status ? `?status=${status}` : ''}`),
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

export const usePurchaseConsignmentReceiveDetail = (id: string | null) => useQuery({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  queryKey: ['pc-receive-detail', id],
  queryFn: () => authedFetch<{ grn: any; items: any[] }>(`/purchase-consignment-receives/${id}`),
  enabled: Boolean(id), staleTime: 30_000, retry: retryUnlessClientError, retryDelay: 800,
});

export type OutstandingPcOrderLine = {
  orderItemId: string;
  purchaseConsignmentOrderId: string;
  pcNumber: string;
  supplierId: string | null;
  supplierName: string | null;
  materialKind: string;
  itemCode: string;
  materialName: string;
  supplierSku: string | null;
  itemGroup: string | null;
  description: string | null;
  uom: string | null;
  ordered: number;
  received: number;
  outstanding: number;
  unitPriceSen: number;
  variants: unknown;
};

export const useOutstandingPcOrderLines = () => useQuery({
  queryKey: ['pc-receive', 'outstanding-order-lines'],
  queryFn: () => authedFetch<{ lines: OutstandingPcOrderLine[] }>(
    `/purchase-consignment-receives/outstanding-order-lines`,
  ).then((r) => r.lines),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export const useCreatePurchaseConsignmentReceive = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: { idempotencyKey?: string } & Record<string, unknown>) =>
      authedFetch<{ id: string; grnNumber: string }>(`/purchase-consignment-receives`,
        idempotentInit(idempotencyKey, { method: 'POST', body: JSON.stringify(body) })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pc-receive'] }),
  });
};

export const usePostPurchaseConsignmentReceive = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch(`/purchase-consignment-receives/${id}/post`, { method: 'PATCH' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pc-receive'] }),
  });
};

export const useUpdatePurchaseConsignmentReceiveHeader = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; supplierId?: string; receivedAt?: string; deliveryNoteRef?: string;
      warehouseId?: string; notes?: string; currency?: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) => authedFetch<{ grn: any }>(`/purchase-consignment-receives/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['pc-receive-detail', vars.id] });
      qc.invalidateQueries({ queryKey: ['pc-receive'] });
    },
  });
};

export const useAddPurchaseConsignmentReceiveItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ grnId, ...body }: { grnId: string } & Record<string, unknown>) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      authedFetch<{ item: any }>(`/purchase-consignment-receives/${grnId}/items`, {
        method: 'POST', body: JSON.stringify(body),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['pc-receive-detail', vars.grnId] });
      qc.invalidateQueries({ queryKey: ['pc-receive'] });
    },
    onError: writeFailedAs('Line not added'),
  });
};

export type PcoAppendPick = { pcOrderItemId: string; qty: number };

/** Append picked PC Order lines to a posted receive in one server transaction (lines, PC Order recount, stock IN). */
export const useAppendPcoLinesToReceive = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ receiveId, lines }: { receiveId: string; lines: PcoAppendPick[] }) =>
      authedFetch<{ added: number }>(`/purchase-consignment-receives/${receiveId}/items/from-pco`, {
        method: 'POST', body: JSON.stringify({ lines }),
      }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['pc-receive-detail', vars.receiveId] });
      void qc.invalidateQueries({ queryKey: ['pc-receive'] });
      void qc.invalidateQueries({ queryKey: ['pc-order'] });
      void qc.invalidateQueries({ queryKey: ['pc-order-detail'] });
    },
  });
};

export const useUpdatePurchaseConsignmentReceiveItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ grnId, itemId, ...body }: { grnId: string; itemId: string } & Record<string, unknown>) =>
      authedFetch<{ ok: true }>(`/purchase-consignment-receives/${grnId}/items/${itemId}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['pc-receive-detail', vars.grnId] });
      qc.invalidateQueries({ queryKey: ['pc-receive'] });
    },
  });
};

export const useDeletePurchaseConsignmentReceiveItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ grnId, itemId }: { grnId: string; itemId: string }) =>
      authedFetch<void>(`/purchase-consignment-receives/${grnId}/items/${itemId}`, { method: 'DELETE' }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['pc-receive-detail', vars.grnId] });
      qc.invalidateQueries({ queryKey: ['pc-receive'] });
    },
    onError: writeFailed,
  });
};

export type PcReceiveCancelCheck = { ok: true } | { ok: false; error: string; message: string };

export const checkPcReceiveCancel = (id: string): Promise<PcReceiveCancelCheck> =>
  authedFetch<PcReceiveCancelCheck>(`/purchase-consignment-receives/${id}/cancel-check`);

export const useCancelPurchaseConsignmentReceive = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      authedFetch<InBandFailure>(`/purchase-consignment-receives/${id}/cancel`, { method: 'PATCH', body: JSON.stringify({ cancel_reason: reason }) }),
    onSuccess: (res, { id }) => {
      reportInBandFailure('PC Receive cancelled, one step did not finish', res);
      qc.invalidateQueries({ queryKey: ['pc-receive-detail', id] });
      qc.invalidateQueries({ queryKey: ['pc-receive'] });
    },
    onError: (err) => {
      serviceNotify({ title: 'Cancel receive failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' });
    },
  });
};
