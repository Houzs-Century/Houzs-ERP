import { pagedListKey, setColsParam } from './paged-list-key';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailed, writeFailedAs } from './mutation-error';
import { idempotentInit } from '../../../lib/idempotency';
import { serviceNotify } from './dialog-service';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { prepareImageForUpload } from '../../../lib/imagePipeline';

export const useConsignmentOrders = (status?: string) => useQuery({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  queryKey: ['consignment-order', 'list', status ?? 'all'],
  queryFn: () => authedFetch<{ salesOrders: any[] }>(
    `/consignment-orders${status ? `?status=${status}` : ''}`,
  ),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export type ConsignmentOrderAggregates = { revenueSen: number; outstandingSen: number; paidSen: number };
/** The paged Consignment Orders cache key: every parameter it sends. */
export const consignmentOrdersPagedQueryKey = (usp: URLSearchParams): string[] => pagedListKey(['consignment-order', 'list-paged'], usp);

export const useConsignmentOrdersPaged = (params: {
  page: number;
  pageSize: number;
  status?: string;
  q?: string;
  sort?: string;
  outstanding?: boolean;
  cols?: Record<string, string[]>;
}) => {
  const { page, pageSize, status, q, sort, outstanding, cols } = params;
  const usp = new URLSearchParams();
  usp.set('page', String(page));
  usp.set('pageSize', String(pageSize));
  if (status) usp.set('status', status);
  if (q && q.trim()) usp.set('q', q.trim());
  if (sort) usp.set('sort', sort);
  if (outstanding) usp.set('outstanding', '1');
  setColsParam(usp, cols);
  return useQuery<{ salesOrders: any[]; total: number; page: number; pageSize: number; aggregates?: ConsignmentOrderAggregates }>({
    queryKey: consignmentOrdersPagedQueryKey(usp),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    queryFn: ({ signal }) => authedFetch<{ salesOrders: any[]; total: number; page: number; pageSize: number; aggregates?: ConsignmentOrderAggregates }>(`/consignment-orders?${usp.toString()}`, { signal }),
    placeholderData: (prev: unknown) => prev as { salesOrders: unknown[]; total: number; page: number; pageSize: number; aggregates?: ConsignmentOrderAggregates } | undefined,
    staleTime: 30_000,
    retry: retryUnlessClientError,
    retryDelay: 800,
  });
};

export const useConsignmentOrderDetail = (docNo: string | null) => useQuery({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  queryKey: ['consignment-order-detail', docNo],
  queryFn: () => authedFetch<{ salesOrder: any; items: any[] }>(`/consignment-orders/${docNo}`),
  enabled: Boolean(docNo), staleTime: 30_000, retry: retryUnlessClientError, retryDelay: 800,
});

export const useCreateConsignmentOrder = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: { idempotencyKey?: string } & Record<string, unknown>) =>
      authedFetch<{ docNo: string }>(`/consignment-orders`,
        idempotentInit(idempotencyKey, { method: 'POST', body: JSON.stringify(body) })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['consignment-order'] }),
  });
};

export const useUpdateConsignmentOrderHeader = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, ...body }: { docNo: string } & Record<string, unknown>) =>
      authedFetch<{ ok: boolean }>(`/consignment-orders/${docNo}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order'] });
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
    },
  });
};

export const useUpdateConsignmentOrderStatus = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, status }: { docNo: string; status: string }) =>
      authedFetch<{ salesOrder: unknown }>(`/consignment-orders/${docNo}/status`, {
        method: 'PATCH', body: JSON.stringify({ status }),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order'] });
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
    },
    onError: (err) => {
      serviceNotify({ title: 'Status update failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' });
    },
  });
};

export const useAddConsignmentOrderItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, ...item }: { docNo: string } & Record<string, unknown>) =>
      authedFetch<{ item: unknown }>(`/consignment-orders/${docNo}/items`, {
        method: 'POST', body: JSON.stringify(item),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
      qc.invalidateQueries({ queryKey: ['consignment-order'] });
    },
  });
};

export const useUpdateConsignmentOrderItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, itemId, ...item }: { docNo: string; itemId: string } & Record<string, unknown>) =>
      authedFetch<{ ok: boolean }>(`/consignment-orders/${docNo}/items/${itemId}`, {
        method: 'PATCH', body: JSON.stringify(item),
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
      qc.invalidateQueries({ queryKey: ['consignment-order'] });
    },
  });
};

export const useDeleteConsignmentOrderItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, itemId }: { docNo: string; itemId: string }) =>
      authedFetch<void>(`/consignment-orders/${docNo}/items/${itemId}`, { method: 'DELETE' }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
      qc.invalidateQueries({ queryKey: ['consignment-order'] });
    },
    onError: writeFailed,
  });
};

export type UploadConsignmentItemPhotoResult = {
  photoKey: string;
  photoUrl: string;
  thumbUrl?: string;
  expiresAt?: string;
};

export const useUploadConsignmentItemPhoto = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ docNo, itemId, file }: {
      docNo: string; itemId: string; file: File;
    }): Promise<UploadConsignmentItemPhotoResult> => {
      const prepared = await prepareImageForUpload(file);
      const fd = new FormData();
      fd.append('file', prepared.file);
      if (prepared.thumb) fd.append('thumb', prepared.thumb);
      return authedFetch<UploadConsignmentItemPhotoResult>(
        `/consignment-orders/${docNo}/items/${itemId}/photos`,
        { method: 'POST', body: fd },
      );
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order', vars.docNo] });
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
    },
  });
};

export type SignedConsignmentPhotoUrlResponse = {
  signedUrl: string;
  thumbUrl?: string;
  expiresAt: string;
};

export async function fetchConsignmentItemPhotoSignedUrl(
  docNo: string,
  itemId: string,
  photoKey: string,
): Promise<SignedConsignmentPhotoUrlResponse> {
  return authedFetch<SignedConsignmentPhotoUrlResponse>(
    `/consignment-orders/${docNo}/items/${itemId}/photos/${encodeURIComponent(photoKey)}/signed`,
  );
}

export const useDeleteConsignmentItemPhoto = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, itemId, photoKey }: {
      docNo: string; itemId: string; photoKey: string;
    }) =>
      authedFetch<{ ok: boolean }>(
        `/consignment-orders/${docNo}/items/${itemId}/photos/${encodeURIComponent(photoKey)}`,
        { method: 'DELETE' },
      ),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order', vars.docNo] });
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
    },
    onError: writeFailedAs('Photo not deleted'),
  });
};

export const useOverrideConsignmentLinePrice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ docNo, itemId, overridePriceSen, reason }: {
      docNo: string; itemId: string; overridePriceSen: number; reason?: string;
    }) =>
      authedFetch<{ ok: boolean; itemId: string; newPrice: number }>(
        `/consignment-orders/${docNo}/items/${itemId}/override`,
        { method: 'POST', body: JSON.stringify({ overridePriceSen, reason }) },
      ),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['consignment-order-detail', vars.docNo] });
    },
    onError: writeFailedAs('Price override not saved'),
  });
};

export type DebtorSuggestion = {
  debtor_code: string | null;
  debtor_name: string | null;
  phone: string | null;
  address1: string | null;
  address2: string | null;
  address3: string | null;
  address4: string | null;
};
export const useConsignmentDebtorSearch = (q: string) => useQuery({
  queryKey: ['consignment-order', 'debtors', q],
  queryFn: ({ signal }) => authedFetch<{ debtors: DebtorSuggestion[] }>(
    `/consignment-orders/debtors/search${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    { signal },
  ),
  enabled: q.trim().length >= 2,
  staleTime: 5 * 60_000,
  retry: retryUnlessClientError,
});
