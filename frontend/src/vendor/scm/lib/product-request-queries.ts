// ----------------------------------------------------------------------------
// product-request-queries — a request for new products or repacks (owner
// 2026-10-06: to request new product / repack product; 要审批, Purchaser 批;
// Sales 都能提; 然后这个会连接 purchase consignment order; 2026-10-15 方案 A: a
// header plus LINES, like a PC Order). Server:
// backend/src/scm/routes/product-requests.ts.
//
// The salesperson asks — each line an existing SKU or a new Model by name, in
// a fabric, seat size and leg size — for a use, delivered where and by when.
// The Purchaser approves or rejects the whole request, builds each new-Model
// line's Model + SKU, then raises ONE Purchase Consignment Order from it on PC
// Order New (?fromProductRequest=) — or ONE Purchase Order on PO New, same
// parameter, when the goods are bought outright (2990-0015). The desktop page,
// the phone screen and both order forms read and write through these hooks;
// the status words live here once.
// ----------------------------------------------------------------------------

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailedAs } from './mutation-error';
import { fetchDocFileBlobUrl, type PvFile, type PvFilePayload } from './payment-voucher-queries';

export type ProductRequestType = 'NEW_PRODUCT' | 'REPACK';
export type ProductRequestApplication = 'SHOWROOM' | 'CUSTOMER_ORDER' | 'SAMPLE' | 'FAIR_EXHIBITION';
export type ProductRequestStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'PCO_ISSUED' | 'PO_ISSUED' | 'CLOSED';

export type ProductRequestLine = {
  id: string;
  line_no: number;
  item_code: string | null;
  proposed_model_name: string | null;
  model_id: string | null;
  category: string;
  compartment: string | null;
  fabric_code: string | null;
  seat_size: string | null;
  leg_size: string | null;
  qty: number;
  /** The agreed unit price the requester named (owner 2026-10-08, 方案 C); the PC Order line is seeded from it. Optional. */
  unit_price_sen: number | null;
  remarks: string | null;
  model: { id: string; modelCode: string; name: string } | null;
};

export type ProductRequest = {
  id: string;
  request_no: string;
  request_type: ProductRequestType;
  application: ProductRequestApplication;
  requested_by: number;
  requested_by_name: string | null;
  special_remarks: string | null;
  delivery_location_id: string | null;
  expected_delivery_date: string | null;
  /** The supplier the requester named (方案 C); the PC Order's Creditor is seeded from it. Optional. */
  supplier_id: string | null;
  status: ProductRequestStatus;
  decision_note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  pco_id: string | null;
  po_id: string | null;
  created_at: string;
  updated_at: string;
  lines: ProductRequestLine[];
  pco: { id: string; pcNumber: string; status: string; expectedAt: string | null } | null;
  po: { id: string; poNumber: string; status: string; expectedAt: string | null } | null;
  deliveryLocation: { id: string; code: string; name: string } | null;
  supplier: { id: string; code: string; name: string } | null;
};

export type ProductRequestLineInput = {
  itemCode: string | null;
  proposedModelName: string | null;
  category: string;
  compartment: string | null;
  fabricCode: string | null;
  seatSize: string | null;
  legSize: string | null;
  qty: number;
  unitPriceSen: number | null;
  remarks: string | null;
};

export type ProductRequestInput = {
  requestType: ProductRequestType;
  application: ProductRequestApplication;
  specialRemarks: string | null;
  deliveryLocationId: string | null;
  expectedDeliveryDate: string | null;
  supplierId: string | null;
  lines: ProductRequestLineInput[];
};

/** An empty line, as the form starts one. */
export const emptyRequestLine = (): ProductRequestLineInput => ({
  itemCode: null, proposedModelName: null, category: 'SOFA', compartment: null, fabricCode: null, seatSize: null, legSize: null, qty: 1, unitPriceSen: null, remarks: null,
});

/** A stored line, back in the shape the form edits. */
export const lineToInput = (l: ProductRequestLine): ProductRequestLineInput => ({
  itemCode: l.item_code, proposedModelName: l.proposed_model_name, category: l.category, compartment: l.compartment,
  fabricCode: l.fabric_code, seatSize: l.seat_size, legSize: l.leg_size, qty: l.qty, unitPriceSen: l.unit_price_sen, remarks: l.remarks,
});

/** The supplier picker for a requester (a salesperson holds no procurement
    area, so /suppliers is closed to them): ACTIVE suppliers, id / code / name. */
export const useProductRequestSupplierOptions = () => useQuery({
  queryKey: ['product-request-supplier-options'],
  queryFn: () => authedFetch<{ suppliers: Array<{ id: string; code: string; name: string }> }>('/product-requests/supplier-options'),
  staleTime: 60_000,
});

/** Each status in words, and the colour it reads in — one home for desktop and phone. */
export const REQUEST_STATUS: Record<ProductRequestStatus, { label: string; tone: string }> = {
  REQUESTED: { label: 'Requested', tone: 'var(--c-orange)' },
  APPROVED: { label: 'Approved', tone: 'var(--c-green, #2f7d32)' },
  REJECTED: { label: 'Rejected', tone: 'var(--c-festive-b, #B8331F)' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'var(--fg-muted)' },
  PCO_ISSUED: { label: 'PC Order raised', tone: 'var(--c-secondary-a, #2F5D4F)' },
  PO_ISSUED: { label: 'PO raised', tone: 'var(--c-secondary-a, #2F5D4F)' },
  CLOSED: { label: 'Closed', tone: 'var(--fg-muted)' },
};
export const REQUEST_TYPE_LABEL: Record<ProductRequestType, string> = { NEW_PRODUCT: 'New product', REPACK: 'Repack' };
/* English only on screen (owner 2026-10-07: 只要英文); Fair Exhibition added the same day. */
export const APPLICATION_LABEL: Record<ProductRequestApplication, string> = { SHOWROOM: 'Showroom', CUSTOMER_ORDER: 'Customer order', SAMPLE: 'Sample', FAIR_EXHIBITION: 'Fair exhibition' };

/** The requester may still change it: nobody has decided, or it came back. */
export const requesterMayChange = (r: Pick<ProductRequest, 'status'>): boolean => r.status === 'REQUESTED' || r.status === 'REJECTED';
/** Waiting for the Purchaser. */
export const awaitsPurchaser = (r: Pick<ProductRequest, 'status'>): boolean => r.status === 'REQUESTED';
/** The lines still asking for a Model the catalogue has not got yet. */
export const linesNeedingModel = (r: Pick<ProductRequest, 'lines'>): ProductRequestLine[] => r.lines.filter((l) => !l.item_code);
/** Approved and some line asks for a Model the catalogue has not got yet — the Purchaser builds it first. */
export const needsModel = (r: Pick<ProductRequest, 'status' | 'lines'>): boolean => r.status === 'APPROVED' && linesNeedingModel(r).length > 0;
/** Approved, every line's SKU known — a PC Order, or a Purchase Order, may be raised from it. */
export const mayRaisePco = (r: Pick<ProductRequest, 'status' | 'lines'>): boolean => r.status === 'APPROVED' && r.lines.length > 0 && linesNeedingModel(r).length === 0;
/** The Purchaser may close it. */
export const mayClose = (r: Pick<ProductRequest, 'status'>): boolean => r.status === 'APPROVED' || r.status === 'PCO_ISSUED' || r.status === 'PO_ISSUED';
/** Closed by mistake: the Purchaser may open it again. */
export const mayReopen = (r: Pick<ProductRequest, 'status'>): boolean => r.status === 'CLOSED';
/** What the reopen question says: where the request goes back to. */
export const reopenText = (r: Pick<ProductRequest, 'pco' | 'po'>): string => {
  const order = [r.pco && { no: r.pco.pcNumber, status: r.pco.status }, r.po && { no: r.po.poNumber, status: r.po.status }].find((o) => o && o.status !== 'CANCELLED');
  return order
    ? `It goes back to being linked to ${order.no}. The order itself does not change.`
    : 'It goes back to Approved, so an order can be raised from it.';
};
/** An order — of either kind — has been raised from it. */
export const orderIssued = (r: Pick<ProductRequest, 'status'>): boolean => r.status === 'PCO_ISSUED' || r.status === 'PO_ISSUED';

/** One line's product, in a word: the SKU code, or the proposed Model name marked new. */
export const lineProductText = (l: Pick<ProductRequestLine, 'item_code' | 'proposed_model_name'>): string =>
  l.item_code ? l.item_code : `${l.proposed_model_name ?? '—'} (new)`;

/** The request's products, in one line: the first product, then how many more. */
export const productText = (r: Pick<ProductRequest, 'lines'>): string => {
  if (r.lines.length === 0) return '—';
  const first = lineProductText(r.lines[0]);
  return r.lines.length === 1 ? first : `${first} +${r.lines.length - 1} more`;
};

/** The one search rule for desktop and phone (2990-0091): the PDR no., the status in words, the PC Order or PO no., and the products, people and places the list shows. */
export const requestMatchesSearch = (r: ProductRequest, term: string): boolean => {
  const q = term.trim().toLowerCase();
  if (!q) return true;
  return [
    r.request_no, REQUEST_STATUS[r.status].label, r.pco?.pcNumber, r.po?.poNumber,
    ...r.lines.map(lineProductText), r.requested_by_name, r.supplier?.name, r.deliveryLocation?.name,
    REQUEST_TYPE_LABEL[r.request_type], APPLICATION_LABEL[r.application],
  ].some((v) => (v ?? '').toLowerCase().includes(q));
};

/** Every unit on the request. */
export const totalQty = (r: Pick<ProductRequest, 'lines'>): number => r.lines.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);

/** One line's spec: fabric · seat · leg. The stored compartment (owner 2026-10-15: remove
    compartment from the form) is kept on the row but no longer shown or asked. */
export const specText = (l: Pick<ProductRequestLine, 'fabric_code' | 'seat_size' | 'leg_size'>): string =>
  [l.fabric_code, l.seat_size ? `seat ${l.seat_size}` : null, l.leg_size ? `leg ${l.leg_size}` : null].filter(Boolean).join(' · ') || '—';

type ListAnswer = { requests: ProductRequest[]; approver: boolean; mayRequest: boolean };

export const useProductRequests = (mine = false) => useQuery({
  queryKey: ['product-requests', mine ? 'mine' : 'all'],
  queryFn: () => authedFetch<ListAnswer>(`/product-requests${mine ? '?mine=1' : ''}`),
  staleTime: 15_000,
});

export const useProductRequest = (id: string | null) => useQuery({
  queryKey: ['product-request', id],
  queryFn: () => authedFetch<{ request: ProductRequest; approver: boolean; mayRequest: boolean }>(`/product-requests/${id}`),
  enabled: !!id,
});

const invalidate = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: ['product-requests'] });
  void qc.invalidateQueries({ queryKey: ['product-request'] });
};

export const useCreateProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProductRequestInput) => authedFetch<{ ok: true; request: ProductRequest }>('/product-requests', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not sent'),
  });
};

/** A change to the header, and — when `lines` is sent — the whole set of lines replaced. */
export const useUpdateProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & Partial<ProductRequestInput>) =>
      authedFetch<{ ok: true; request: ProductRequest }>(`/product-requests/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not changed'),
  });
};

export const useWithdrawProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch<{ ok: true }>(`/product-requests/${id}/withdraw`, { method: 'POST', body: '{}' }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not withdrawn'),
  });
};

export const useApproveProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string | null }) =>
      authedFetch<{ ok: true; needsModel: boolean; pendingModels: number }>(`/product-requests/${id}/approve`, { method: 'POST', body: JSON.stringify({ note: note ?? null }) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not approved'),
  });
};

/** What a bulk approve did: each request is approved on its own, so one refusal never stops the rest. */
export type BulkApproveOutcome = {
  approved: string[];
  failed: Array<{ requestNo: string; message: string }>;
  pendingModels: number;
};

/** Approves the requests one after another through `approveOne`, collecting every refusal instead of stopping at the first. */
export async function approveEach(
  requests: ReadonlyArray<{ id: string; request_no: string }>,
  approveOne: (id: string) => Promise<{ pendingModels: number }>,
): Promise<BulkApproveOutcome> {
  const out: BulkApproveOutcome = { approved: [], failed: [], pendingModels: 0 };
  for (const r of requests) {
    try {
      const res = await approveOne(r.id);
      out.approved.push(r.request_no);
      out.pendingModels += Number(res.pendingModels) || 0;
    } catch (e) {
      out.failed.push({ requestNo: r.request_no, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** The Purchaser approves several waiting requests at once; each goes through the same approve route as a single one. */
export const useBulkApproveProductRequests = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (requests: ReadonlyArray<{ id: string; request_no: string }>) => approveEach(requests, (id) =>
      authedFetch<{ ok: true; needsModel: boolean; pendingModels: number }>(`/product-requests/${id}/approve`, { method: 'POST', body: JSON.stringify({ note: null }) })),
    onSettled: () => invalidate(qc),
  });
};

export const useRejectProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) =>
      authedFetch<{ ok: true }>(`/product-requests/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not rejected'),
  });
};

/** The Purchaser builds one line's new Model and its first SKU from an
    approved request. The SKU code defaults on the server to
    the model code (the Purchaser may type another). */
export const useCreateModelFromRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lineId, modelCode, skuCode, name }: { id: string; lineId: string; modelCode: string; skuCode?: string | null; name?: string | null }) =>
      authedFetch<{ ok: true; model: { id: string; modelCode: string; created: boolean }; sku: { id: string; code: string }; lineId: string; request: ProductRequest }>(
        `/product-requests/${id}/lines/${lineId}/create-model`, { method: 'POST', body: JSON.stringify({ modelCode, skuCode: skuCode ?? null, name: name ?? null }) },
      ),
    onSuccess: () => {
      invalidate(qc);
      void qc.invalidateQueries({ queryKey: ['mfg-products'] });
      void qc.invalidateQueries({ queryKey: ['product-models'] });
    },
    onError: writeFailedAs('The Model was not created'),
  });
};

/** A new-Model line takes a SKU the catalogue already has (2990-0025: the SKU
    was imported before the request was approved), instead of building one. */
export const useLinkSkuToRequestLine = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lineId, itemCode }: { id: string; lineId: string; itemCode: string }) =>
      authedFetch<{ ok: true; sku: { id: string; code: string }; lineId: string; request: ProductRequest }>(
        `/product-requests/${id}/lines/${lineId}/link-sku`, { method: 'POST', body: JSON.stringify({ itemCode }) },
      ),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The SKU was not put on the line'),
  });
};

/** PO New, once the Purchase Order stands: the PO claims the request
    (PO_ISSUED). A refusal leaves the PO standing, unlinked. */
export const useLinkProductRequestPo = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, poId }: { id: string; poId: string }) =>
      authedFetch<{ ok: true; poNumber: string }>(`/product-requests/${id}/link-po`, { method: 'POST', body: JSON.stringify({ poId }) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The Purchase Order was not linked to the product request'),
  });
};

export const useCloseProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string | null }) =>
      authedFetch<{ ok: true }>(`/product-requests/${id}/close`, { method: 'POST', body: JSON.stringify({ note: note ?? null }) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not closed'),
  });
};

export const useReopenProductRequest = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string }) =>
      authedFetch<{ ok: true; status: ProductRequestStatus }>(`/product-requests/${id}/reopen`, { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => invalidate(qc),
    onError: writeFailedAs('The request was not reopened'),
  });
};

/** One line of an amendment: a kept line names its id; an added line names its SKU. */
export type AmendLineInput = { id: string | null; itemCode: string | null; qty: number; unitPriceSen: number | null; remarks: string | null };
export type AmendmentLine = { id: string | null; line_no: number | null; item_code: string | null; qty: number; unit_price_sen: number | null; remarks: string | null };
export type ProductRequestAmendmentStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
export type ProductRequestAmendment = {
  id: string;
  amendment_no: string;
  status: ProductRequestAmendmentStatus;
  reason: string | null;
  old_lines: AmendmentLine[];
  new_lines: AmendmentLine[];
  requested_by: number;
  requested_by_name: string | null;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  po_amendment_no: string | null;
};

/** Ticket 2990-0080: an approved request, or one with its order, is changed by an amendment. */
export const mayAmend = (r: Pick<ProductRequest, 'status'>, amendments: readonly Pick<ProductRequestAmendment, 'status'>[]): boolean =>
  (r.status === 'APPROVED' || orderIssued(r)) && !amendments.some((a) => a.status === 'REQUESTED');

export const AMENDMENT_STATUS: Record<ProductRequestAmendmentStatus, { label: string; tone: string }> = {
  REQUESTED: { label: 'Waiting for approval', tone: 'var(--c-orange)' },
  APPROVED: { label: 'Approved', tone: 'var(--c-green, #2f7d32)' },
  REJECTED: { label: 'Rejected', tone: 'var(--c-festive-b, #B8331F)' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'var(--fg-muted)' },
};

/** The lines of an amendment, in one line: each SKU and its qty. */
export const amendLinesText = (lines: readonly AmendmentLine[]): string => lines.map((l) => `${l.item_code ?? '?'} x${l.qty}`).join('; ');

export const useProductRequestAmendments = (requestId: string | null) => useQuery({
  queryKey: ['product-request-amendments', requestId],
  queryFn: () => authedFetch<{ amendments: ProductRequestAmendment[] }>(`/product-requests/amendments?requestId=${encodeURIComponent(requestId ?? '')}`),
  enabled: !!requestId,
});

const invalidateAmendments = (qc: ReturnType<typeof useQueryClient>) => {
  invalidate(qc);
  void qc.invalidateQueries({ queryKey: ['product-request-amendments'] });
};

export const useRaiseProductRequestAmendment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { requestId: string; reason: string | null; lines: AmendLineInput[] }) =>
      authedFetch<{ ok: true; amendment: ProductRequestAmendment }>('/product-requests/amendments', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => invalidateAmendments(qc),
    onError: writeFailedAs('The amendment was not sent'),
  });
};

export const useDecideProductRequestAmendment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: 'approve' | 'reject' | 'withdraw'; note: string | null }) =>
      authedFetch<{ ok: true; poAmendmentNo?: string | null }>(`/product-requests/amendments/${id}/${action}`, { method: 'PATCH', body: JSON.stringify({ note }) }),
    onSuccess: () => {
      invalidateAmendments(qc);
      void qc.invalidateQueries({ queryKey: ['po-amendments'] });
    },
    onError: writeFailedAs('The amendment was not changed'),
  });
};

/* The request's files (owner 2026-10-15: 需要可以 attach 文件功能) — the same
   factory the payment request's bill rides (doc-files.ts): quotation, photos,
   a drawing. Attach on the request after it exists; the form uploads what was
   picked once the request is created. */
export const useProductRequestFiles = (id: string | null) => useQuery({
  queryKey: ['product-request-files', id],
  queryFn: () => authedFetch<{ files: PvFile[] }>(`/product-requests/${id}/files`),
  enabled: !!id,
});

export const useUploadProductRequestFile = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, file }: { id: string; file: PvFilePayload }) =>
      authedFetch<{ ok: true; file: PvFile }>(`/product-requests/${id}/files`, {
        method: 'POST', body: JSON.stringify({ fileName: file.name, mime: file.mime, dataBase64: file.dataBase64 }),
      }),
    onSuccess: (_d, vars) => { void qc.invalidateQueries({ queryKey: ['product-request-files', vars.id] }); },
    onError: writeFailedAs('The file was not attached'),
  });
};

export const useDeleteProductRequestFile = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, fileId }: { id: string; fileId: string }) =>
      authedFetch<{ ok: true }>(`/product-requests/${id}/files/${fileId}`, { method: 'DELETE' }),
    onSuccess: (_d, vars) => { void qc.invalidateQueries({ queryKey: ['product-request-files', vars.id] }); },
    onError: writeFailedAs('The file was not removed'),
  });
};

export const fetchProductRequestFileBlobUrl = (id: string, fileId: string): Promise<{ url: string; contentType: string }> =>
  fetchDocFileBlobUrl(`/product-requests/${id}/files/${fileId}`);

/** Where the Purchaser raises the PC Order from a request: PC Order New,
    prefilled from it. One home, so the desktop and the phone land on the same door. */
export const pcoNewFromRequestPath = (id: string): string => `/scm/purchase-consignment-orders/new?fromProductRequest=${encodeURIComponent(id)}`;
/** Where the Purchaser raises a Purchase Order from a request instead (2990-0015). */
export const poNewFromRequestPath = (id: string): string => `/scm/purchase-orders/new?fromProductRequest=${encodeURIComponent(id)}`;
