import { pagedListKey } from './paged-list-key';
import { writeFailed, writeFailedAs } from './mutation-error';

import { useMemo } from 'react';
import { useListMrpEnrichmentChunks } from './list-mrp-enrichment-chunks';
import type { ListMrpStatus } from '../../../lib/listMrpStatus';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { piListParams } from './pi-list-export';
import { idempotentInit } from '../../../lib/idempotency';
import { serviceNotify } from './dialog-service';
import { piLedgerGap, type PiLedgerOutcome } from './pi-ledger-outcome';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { applyPiListMrpEnrichment, type EnrichablePiRow, type PiListMrpEnrichment } from '../../../lib/piListEnrichment';

/** One supplier's open invoices, every one of them (the AP Payment's pickers; null = no
    supplier yet, nothing read). The unpaged list is the newest 500 of the whole company,
    so an older open bill was out of reach when the pickers read it (owner 2026-12-04). */
export const useSupplierOpenPurchaseInvoices = (supplierId: string | null) =>
  useQuery({
    queryKey: ['purchase-invoices', 'open-for', supplierId ?? ''],
    queryFn: () => authedFetch<{ purchaseInvoices: Array<Record<string, unknown>> }>(`/purchase-invoices?openFor=${encodeURIComponent(supplierId ?? '')}`),
    enabled: supplierId != null && supplierId !== '',
    staleTime: 30_000,
    retry: retryUnlessClientError,
    retryDelay: 800,
  });

/** The paged list's cache key: every parameter it sends. */
export const piPagedQueryKey = (usp: URLSearchParams): string[] => pagedListKey(['purchase-invoices-paged'], usp);

export function usePurchaseInvoicesPaged(params: { enabled?: boolean; from?: string; to?: string; page: number; pageSize: number; status?: string; q?: string; sort?: string; creditorNames?: string[]; creditorCodes?: string[]; currencies?: string[]; cols?: Record<string, string[]> }) {
  const { page, pageSize, status, q, sort, creditorNames, creditorCodes, currencies, from, to, cols } = params;
  const usp = piListParams({ status, q, sort, creditorNames, creditorCodes, currencies, from, to, cols });
  usp.set('page', String(page));
  usp.set('pageSize', String(pageSize));
  return useQuery({
    enabled: params.enabled ?? true,
    queryKey: piPagedQueryKey(usp),
    queryFn: ({ signal }) => authedFetch<{ purchaseInvoices: any[]; total: number; page: number; pageSize: number; statusCounts: { all: number; draft: number; posted: number; partial: number; paid: number; cancelled: number } & Partial<Record<'on_hold', number>> }>(`/purchase-invoices?${usp.toString()}`, { signal }),
    placeholderData: (prev: any) => prev,
    staleTime: 30_000,
    retry: retryUnlessClientError,
    retryDelay: 800,
  });
}

const ENRICH_CHUNK = 100;

export function usePiListMrpEnrichmentMap(
  piIds: string[],
  enabled: boolean,
): { byId: Map<string, PiListMrpEnrichment>; isFetching: boolean; mrp: ListMrpStatus } {
  const { byId, isFetching, mrp } = useListMrpEnrichmentChunks<PiListMrpEnrichment>({
    ids: piIds,
    enabled,
    queryKeyPrefix: 'purchase-invoices-list-mrp-enrichment',
    urlPrefix: '/purchase-invoices/list-mrp-enrichment?piIds=',
    chunkSize: ENRICH_CHUNK,
  });
  return { byId, isFetching, mrp };
}

export function useEnrichedPiListRows<T extends EnrichablePiRow>(
  rows: T[],
  enabled: boolean,
): { rows: T[]; mrp: ListMrpStatus } {
  const ids = useMemo(
    () => rows.map((r) => r.id).filter((x): x is string => !!x),
    [rows],
  );
  const { byId, mrp } = usePiListMrpEnrichmentMap(ids, enabled);
  const healed = useMemo(
    () => rows.map((r) => applyPiListMrpEnrichment(r, r.id ? byId.get(r.id) : undefined)),
    [rows, byId],
  );
  return { rows: healed, mrp };
}
export const usePurchaseInvoiceDetail = (id: string | null) => useQuery({
  queryKey: ['purchase-invoice-detail', id],
  queryFn: () => authedFetch<{ purchaseInvoice: any; items: any[]; customerDos?: Array<{ id: string; do_number: string }> }>(`/purchase-invoices/${id}`),
  enabled: Boolean(id), staleTime: 30_000, retry: retryUnlessClientError, retryDelay: 800,
});
/** Say it when the ledger does not have this invoice as it now stands; silent otherwise. */
export async function tellPiLedgerGap(title: string, ledger: PiLedgerOutcome | undefined): Promise<void> {
  const gap = piLedgerGap(ledger);
  if (gap) await serviceNotify({ title, body: gap.charAt(0).toUpperCase() + gap.slice(1), tone: 'error' });
}

export const PI_SAVED_NOT_IN_LEDGER = 'Saved, but the ledger does not show it yet';

export const usePostPurchaseInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ ledger?: PiLedgerOutcome }>(`/purchase-invoices/${id}/post`, { method: 'PATCH' }),
    onSuccess: async (res, id) => {
      qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
      qc.invalidateQueries({ queryKey: ['purchase-invoice-detail', id] });
      await tellPiLedgerGap('Invoice posted without its AP journal', res.ledger);
    },
    onError: writeFailedAs('Purchase invoice not posted'),
  });
};
export const useCancelPurchaseInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch(`/purchase-invoices/${id}/cancel`, { method: 'PATCH' }),
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
      qc.invalidateQueries({ queryKey: ['purchase-invoice-detail', id] });
    },
    onError: (err) => {
      serviceNotify({ title: 'Cancel invoice failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' });
    },
  });
};

export const useCreatePurchaseInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: { idempotencyKey?: string } & Record<string, unknown>) =>
      authedFetch<{ id: string; invoiceNumber: string }>(`/purchase-invoices`,
        idempotentInit(idempotencyKey, { method: 'POST', body: JSON.stringify(body) })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['purchase-invoices'] }),
  });
};

export const useUpdatePurchaseInvoiceHeader = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; supplierId?: string; supplierInvoiceRef?: string; invoiceDate?: string;
      dueDate?: string; currency?: string; notes?: string;
    }) => authedFetch<{ purchaseInvoice: any; ledger?: PiLedgerOutcome }>(`/purchase-invoices/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['purchase-invoice-detail', vars.id] });
      qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
    },
  });
};

export const useUpdatePurchaseInvoiceItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, itemId, ...body }: { id: string; itemId: string } & Record<string, unknown>) =>
      authedFetch<{ ok: true; ledger?: PiLedgerOutcome }>(`/purchase-invoices/${id}/items/${itemId}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['purchase-invoice-detail', vars.id] });
      qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
    },
  });
};

export const useDeletePurchaseInvoiceItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, itemId }: { id: string; itemId: string }) =>
      authedFetch<{ ok: true; ledger?: PiLedgerOutcome } | undefined>(`/purchase-invoices/${id}/items/${itemId}`, { method: 'DELETE' }),
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: ['purchase-invoice-detail', vars.id] });
      qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
      void tellPiLedgerGap(PI_SAVED_NOT_IN_LEDGER, res?.ledger);
    },
    onError: writeFailed,
  });
};

export const useAddPurchaseInvoiceItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) =>
      authedFetch<{ item: unknown; ledger?: PiLedgerOutcome }>(`/purchase-invoices/${id}/items`, {
        method: 'POST', body: JSON.stringify(body),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['purchase-invoice-detail', vars.id] });
      qc.invalidateQueries({ queryKey: ['purchase-invoices'] });
    },
  });
};
