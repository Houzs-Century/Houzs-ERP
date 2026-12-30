
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { TRANSFERS_AWAITING_DELIVERY_KEY } from './stock-transfer-key';
import { idempotentInit } from '../../../lib/idempotency';
import { writeFailed, writeFailedAs, reportInBandFailure, type InBandFailure } from './mutation-error';
import { retryUnlessClientError } from '../../../lib/retryPolicy';


export type InventoryBalance = {
  warehouse_id: string;
  item_code: string;
  variant_key?: string;
  product_name: string | null;
  qty: number;
  last_movement_at: string | null;
  warehouse_code?: string;
  warehouse_name?: string;
  category?: 'ACCESSORY' | 'BEDFRAME' | 'SOFA' | 'MATTRESS' | 'SERVICE';
  size_label?: string | null;
  value_sen?: number;
  main_supplier_code?: string | null;
  main_supplier_name?: string | null;
};

export type InventoryMovement = {
  id: string;
  movement_type: 'IN' | 'OUT' | 'ADJUSTMENT' | 'TRANSFER';
  warehouse_id: string;
  item_code: string;
  product_name: string | null;
  qty: number;
  unit_cost_sen?: number;
  total_cost_sen?: number;
  source_doc_type: string | null;
  source_doc_id: string | null;
  source_doc_no: string | null;
  reason_code: string | null;
  notes: string | null;
  performed_by: string | null;
  created_at: string;
};

type InventoryBalancesResponse = { balances: InventoryBalance[] };

export function useInventoryBalances(opts?: {
  warehouseId?: string;
  search?: string;
  category?: string;
  showAll?: boolean;
}) {
  return useQuery({
    queryKey: ['inventory', 'balances', opts ?? {}],
    queryFn: () => {
      const params = new URLSearchParams();
      if (opts?.warehouseId) params.set('warehouseId', opts.warehouseId);
      if (opts?.search) params.set('search', opts.search);
      if (opts?.category && opts.category !== 'all') params.set('category', opts.category);
      if (opts?.showAll) params.set('showAll', 'true');
      return authedFetch<{ balances: InventoryBalance[]; warehouses: unknown[] }>(
        `/inventory${params.toString() ? `?${params.toString()}` : ''}`,
      );
    },
    placeholderData: (prev) => prev,
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export function useInventoryProductBreakdown(itemCode: string | null) {
  return useQuery({
    queryKey: ['inventory', 'breakdown', itemCode],
    queryFn: () =>
      authedFetch<InventoryBalancesResponse>(
        `/inventory/breakdown/${encodeURIComponent(itemCode ?? '')}`,
      ),
    enabled: Boolean(itemCode),
    staleTime: 30_000,
  });
}

export function useInventoryMovements(opts?: {
  warehouseId?: string;
  itemCode?: string;
  docType?: string;
  dateFrom?: string;
  dateTo?: string;
}) {
  return useQuery({
    queryKey: ['inventory', 'movements', opts ?? {}],
    queryFn: () => {
      const params = new URLSearchParams();
      if (opts?.warehouseId) params.set('warehouseId', opts.warehouseId);
      if (opts?.itemCode) params.set('itemCode', opts.itemCode);
      if (opts?.docType) params.set('docType', opts.docType);
      if (opts?.dateFrom) params.set('dateFrom', opts.dateFrom);
      if (opts?.dateTo) params.set('dateTo', opts.dateTo);
      return authedFetch<{ movements: InventoryMovement[] }>(
        `/inventory/movements${params.toString() ? `?${params.toString()}` : ''}`,
      ).then((r) => r.movements);
    },
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export type StockAdjustmentLine = {
  id: string;
  line_no: number;
  item_code: string;
  product_name: string | null;
  item_group: string | null;
  variants: Record<string, unknown> | null;
  description2: string | null;
  variant_key: string;
  batch_no: string | null;
  qty: number;
  reason_code: string | null;
  notes: string | null;
  rack_id?: string | null;
};

export type StockAdjustmentDoc = {
  id: string;
  adjustment_no: string;
  warehouse_id: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  source_stock_take_id?: string | null;
  status?: 'POSTED' | 'CANCELLED';
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  cancel_reason?: string | null;
  lines: StockAdjustmentLine[];
};

/** One line as the create / edit body carries it. On an INCREASE the backend
    derives variant_key from `variants` unless `variantKey` is sent (an edited
    line that kept its variants sends the key it is stored under); on a
    DECREASE `variantKey` + `batchNo` name the bucket the stock comes out of. */
export type StockAdjustmentLineInput = {
  itemCode: string;
  productName?: string;
  qty: number;
  reasonCode: string;
  notes?: string;
  itemGroup?: string | null;
  variants?: Record<string, unknown> | null;
  batchNo?: string | null;
  variantKey?: string | null;
  unitCostSen?: number;
  rackId?: string | null;
  /** Bring every piece in under its own DS number (owner 2026-12-15). */
  giveDs?: boolean;
  /** Lines sharing a set group are one sofa set: one DS number per set (owner 2026-12-16). */
  setGroup?: string;
  /** The PO / PCO the goods came from; the DS tag keeps it as "was" (owner 2026-12-16). */
  sourceBatchNo?: string;
};

export function useStockAdjustments(opts?: { warehouseId?: string; dateFrom?: string; dateTo?: string }) {
  return useQuery({
    queryKey: ['inventory', 'adjustments', opts ?? {}],
    queryFn: () => {
      const params = new URLSearchParams();
      if (opts?.warehouseId) params.set('warehouseId', opts.warehouseId);
      if (opts?.dateFrom) params.set('dateFrom', opts.dateFrom);
      if (opts?.dateTo) params.set('dateTo', opts.dateTo);
      return authedFetch<{ adjustments: StockAdjustmentDoc[] }>(
        `/inventory/adjustments${params.toString() ? `?${params.toString()}` : ''}`,
      ).then((r) => r.adjustments);
    },
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export function useStockAdjustmentDoc(id: string | null) {
  return useQuery({
    queryKey: ['inventory', 'adjustments', 'one', id],
    queryFn: () => authedFetch<{ adjustment: StockAdjustmentDoc }>(`/inventory/adjustments/${id}`).then((r) => r.adjustment),
    enabled: Boolean(id),
    retry: retryUnlessClientError,
  });
}

export function useStockAdjustment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: { warehouseId: string; notes?: string; lines: StockAdjustmentLineInput[]; idempotencyKey?: string }) =>
      authedFetch<{ id: string; adjustmentNo: string; dsNumbers?: string[] } & InBandFailure>(`/inventory/adjustments`,
        idempotentInit(idempotencyKey, { method: 'POST', body: JSON.stringify(body) })),
    onSuccess: (data) => {
      reportInBandFailure('Adjustment saved, but the racks were not updated', data);
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      void qc.invalidateQueries({ queryKey: ['dead-stock'] });
    },
  });
}

export function useUpdateStockAdjustment(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { notes?: string | null; lines?: StockAdjustmentLineInput[]; expectedUpdatedAt: string }) =>
      authedFetch<{ adjustment: Omit<StockAdjustmentDoc, 'lines'>; movedBuckets: number } & InBandFailure>(`/inventory/adjustments/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      reportInBandFailure('Adjustment saved, but the racks were not updated', data);
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

export function isStaleAdjustmentError(err: unknown): boolean {
  const e = err as { status?: number; body?: string } | null;
  return e?.status === 409 && typeof e.body === 'string' && e.body.includes('"stale_document"');
}

export type AdjustmentCancelPreview = {
  warehouse: string;
  moves: Array<{ itemCode: string; batchNo: string | null; qty: number }>;
  soLosing: Array<{ soDocNo: string; itemCode: string; qty: number }>;
  refusal: string | null;
};

/** POST /inventory/adjustments/:id/cancel or /reopen with the typed reason. */
export function useAdjustmentStatusChange(action: 'cancel' | 'reopen') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      authedFetch<{ adjustment: { id: string; status: string } } & InBandFailure>(`/inventory/adjustments/${id}/${action}`, {
        method: 'POST', body: JSON.stringify({ reason }),
      }),
    onSuccess: (data) => {
      reportInBandFailure(action === 'cancel' ? 'Cancelled, but the racks were not updated' : 'Reopened, but the racks were not updated', data);
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      void qc.invalidateQueries({ queryKey: ['dead-stock'] });
    },
  });
}

export type InventoryBucket = {
  warehouse_id: string;
  variant_key: string;
  batch_no: string | null;
  product_name: string | null;
  qty: number;
};

export function useInventoryBuckets(itemCode: string | null, warehouseId: string | null) {
  return useQuery({
    queryKey: ['inventory', 'buckets', itemCode, warehouseId],
    queryFn: () => {
      const params = new URLSearchParams();
      if (warehouseId) params.set('warehouseId', warehouseId);
      return authedFetch<{ buckets: InventoryBucket[] }>(
        `/inventory/buckets/${encodeURIComponent(itemCode ?? '')}${params.toString() ? `?${params.toString()}` : ''}`,
      ).then((r) => r.buckets);
    },
    enabled: Boolean(itemCode && warehouseId),
    staleTime: 15_000,
    retry: retryUnlessClientError,
  });
}


export type StockTransferStatus = 'POSTED' | 'CANCELLED';

export type StockTransferWarehouse = {
  id: string;
  code: string;
  name: string;
};

export type StockTransferRow = {
  id: string;
  transfer_no: string;
  status: StockTransferStatus;
  from_warehouse_id: string;
  to_warehouse_id: string;
  transfer_date: string;
  notes: string | null;
  posted_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  created_by: string | null;
  ack_required?: boolean | null;
  acknowledged_at?: string | null;
  acknowledged_by_name?: string | null;
  needs_delivery?: boolean | null;
  line_count?: number;
  from_warehouse?: StockTransferWarehouse | null;
  to_warehouse?: StockTransferWarehouse | null;
};

export type StockTransferLine = {
  id: string;
  stock_transfer_id: string;
  item_code: string;
  product_name: string | null;
  variant_key: string | null;
  qty: number;
  notes: string | null;
  rack_id?: string | null;
  rack_label?: string | null;
  created_at: string;
};

export type StockTransferDetail = {
  transfer: StockTransferRow;
  lines: StockTransferLine[];
  stockNotBack?: boolean;
  deliveryJob?: { id: string; dp_no: string | null; status: string | null } | null;
};

export type StockTransferListFilters = {
  status?: StockTransferStatus;
  fromWarehouseId?: string;
  toWarehouseId?: string;
  dateFrom?: string;
  dateTo?: string;
  awaitingAck?: boolean;
};

/** Posted since the acknowledgement step exists, and nobody has confirmed the goods arrived. */
export function isAwaitingAcknowledgement(t: Pick<StockTransferRow, 'status' | 'ack_required' | 'acknowledged_at'>): boolean {
  return t.status === 'POSTED' && t.ack_required === true && !t.acknowledged_at;
}

export const TRANSFER_ACK_BADGE_KEY = ['scm', 'transfer-acknowledgements'] as const;

export function useStockTransfers(opts?: StockTransferListFilters) {
  return useQuery({
    queryKey: ['stock-transfers', opts ?? {}],
    queryFn: () => {
      const params = new URLSearchParams();
      if (opts?.status)          params.set('status', opts.status);
      if (opts?.fromWarehouseId) params.set('fromWarehouseId', opts.fromWarehouseId);
      if (opts?.toWarehouseId)   params.set('toWarehouseId',   opts.toWarehouseId);
      if (opts?.dateFrom)        params.set('dateFrom', opts.dateFrom);
      if (opts?.dateTo)          params.set('dateTo',   opts.dateTo);
      if (opts?.awaitingAck)     params.set('ack', 'pending');
      return authedFetch<{ transfers: StockTransferRow[] }>(
        `/stock-transfers${params.toString() ? `?${params.toString()}` : ''}`,
      ).then((r) => r.transfers);
    },
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export function useStockTransferDetail(id: string | null) {
  return useQuery({
    queryKey: ['stock-transfers', id],
    queryFn: () =>
      authedFetch<StockTransferDetail>(`/stock-transfers/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
    staleTime: 15_000,
    retry: retryUnlessClientError,
  });
}

export type StockTransferItemInput = {
  itemCode: string;
  productName?: string;
  // Variant bucket at the source warehouse this line moves. Keeps stock + MRP
  // accurate (the OUT/IN movements consume + re-open the matching FIFO bucket,
  // which is keyed on variant_key). '' = unclassified (legacy). Owner 2026-07-20.
  variantKey?: string;
  qty: number;
  notes?: string;
  rackId?: string | null;
  /** Give every piece of this line its own DS number (owner 2026-12-15). */
  giveDs?: boolean;
  /** Lines sharing a set group are one sofa set: one DS number per set (owner 2026-12-16). */
  setGroup?: string;
};

export type CreateStockTransferInput = {
  fromWarehouseId: string;
  toWarehouseId: string;
  transferDate?: string;
  notes?: string;
  needsDelivery: boolean;
  items: StockTransferItemInput[];
};

export function useCreateStockTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: CreateStockTransferInput & { idempotencyKey?: string }) =>
      authedFetch<{ id: string; transferNo: string; dsNumbers?: string[] } & InBandFailure>(`/stock-transfers`,
        idempotentInit(idempotencyKey, {
          method: 'POST', body: JSON.stringify(body),
        })),
    onSuccess: (data) => {
      reportInBandFailure('Transfer saved, but the racks were not updated', data);
      qc.invalidateQueries({ queryKey: ['stock-transfers'] });
      qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

export type UpdateStockTransferNotesInput = {
  id: string;
  notes?: string | null;
  items?: StockTransferItemInput[];
};

export function useUpdateStockTransferNotes() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateStockTransferNotesInput) =>
      authedFetch<{ transfer: StockTransferRow } & InBandFailure>(`/stock-transfers/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: (data, vars) => {
      reportInBandFailure('Transfer saved, but the racks were not updated', data);
      qc.invalidateQueries({ queryKey: ['stock-transfers'] });
      qc.invalidateQueries({ queryKey: ['stock-transfers', vars.id] });
    },
    onError: writeFailed,
  });
}

export function usePostStockTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ transfer: StockTransferRow; movementErrors?: string[] }>(
        `/stock-transfers/${id}/post`, { method: 'PATCH', body: '{}' },
      ),
    onSuccess: (_data, id) => {
      qc.invalidateQueries({ queryKey: ['stock-transfers'] });
      qc.invalidateQueries({ queryKey: ['stock-transfers', id] });
      qc.invalidateQueries({ queryKey: ['inventory'] });
    },
    onError: writeFailedAs('Stock transfer not posted'),
  });
}

export type TransferDeliveryState = 'not_asked' | 'not_needed' | 'waiting' | 'arranged';

/** Where a transfer stands on its lorry: a live Delivery Planning job tied to it means arranged. */
export function transferDeliveryState(
  t: Pick<StockTransferRow, 'status' | 'needs_delivery'>, hasLiveJob: boolean,
): TransferDeliveryState {
  if (hasLiveJob) return 'arranged';
  if (t.needs_delivery == null) return 'not_asked';
  if (!t.needs_delivery) return 'not_needed';
  return t.status === 'POSTED' ? 'waiting' : 'not_needed';
}

export type TransferAwaitingDelivery = {
  id: string; transferNo: string; transferDate: string | null; createdAt: string;
  notes: string | null; fromCode: string | null; toCode: string | null;
};

/** Posted transfers marked "Needs lorry" with no live Delivery Planning job, re-read every minute. */
export function useTransfersAwaitingDelivery(enabled: boolean) {
  return useQuery({
    queryKey: TRANSFERS_AWAITING_DELIVERY_KEY,
    queryFn: ({ signal }) =>
      authedFetch<{ transfers: TransferAwaitingDelivery[] }>(`/stock-transfers/awaiting-delivery`, { signal })
        .then((r) => r.transfers),
    enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export function useMarkTransferDeliveryNotNeeded() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ transfer: StockTransferRow; alreadyCleared?: boolean }>(
        `/stock-transfers/${encodeURIComponent(id)}/delivery-not-needed`, { method: 'POST', body: '{}' },
      ),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['stock-transfers'] }); },
    onError: writeFailedAs('Transfer not updated'),
  });
}

export function useAcknowledgeStockTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ transfer: StockTransferRow; alreadyAcknowledged?: boolean }>(
        `/stock-transfers/${encodeURIComponent(id)}/acknowledge`, { method: 'POST', body: '{}' },
      ),
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['stock-transfers'] });
      void qc.invalidateQueries({ queryKey: ['stock-transfers', id] });
      void qc.invalidateQueries({ queryKey: TRANSFER_ACK_BADGE_KEY });
    },
    onError: writeFailedAs('Stock transfer not acknowledged'),
  });
}

export function useCancelStockTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ transfer: StockTransferRow } & InBandFailure>(`/stock-transfers/${id}/cancel`, {
        method: 'PATCH', body: '{}',
      }),
    onSuccess: (data, id) => {
      reportInBandFailure('Transfer cancelled, but the stock was not moved back', data);
      qc.invalidateQueries({ queryKey: ['stock-transfers'] });
      qc.invalidateQueries({ queryKey: ['stock-transfers', id] });
      qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

export type TransferReopenShortage = { itemCode: string; variantKey: string; batchNo: string | null; requested: number; available: number };

/** PATCH /stock-transfers/:id/reopen. A refusal throws with the server's JSON in `body`; read it with transferReopenRefusal. */
export function useReopenStockTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      authedFetch<{ transfer: { id: string; status: string }; rackErrors?: string[] }>(`/stock-transfers/${id}/reopen`, {
        method: 'PATCH', body: JSON.stringify({ reason }),
      }),
    onSuccess: (_data, { id }) => {
      void qc.invalidateQueries({ queryKey: ['stock-transfers'] });
      void qc.invalidateQueries({ queryKey: ['stock-transfers', id] });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

/** The stock the sending warehouse is missing, when the server refused a reopen for it; null for any other failure. */
export function transferReopenRefusal(err: unknown): { warehouse: string; shortages: TransferReopenShortage[] } | null {
  const raw = (err as { body?: unknown } | null)?.body;
  if (typeof raw !== 'string') return null;
  try {
    const j = JSON.parse(raw) as { error?: string; warehouse?: string; shortages?: TransferReopenShortage[] };
    if (j.error !== 'insufficient_stock' || !Array.isArray(j.shortages)) return null;
    return { warehouse: j.warehouse ?? 'The sending warehouse', shortages: j.shortages };
  } catch { return null; }
}

export function useDeleteStockTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ ok: true }>(`/stock-transfers/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock-transfers'] }),
    onError: writeFailedAs('Stock transfer not deleted'),
  });
}


export type StockTakeStatus = 'OPEN' | 'PENDING_APPROVAL' | 'POSTED' | 'CANCELLED';
export type StockTakeScopeType = 'ALL' | 'CATEGORY' | 'CODE_PREFIX' | 'NONZERO';

export type StockTakeWarehouse = {
  id: string;
  code: string;
  name: string;
};

export type StockTakeRow = {
  id: string;
  take_no: string;
  status: StockTakeStatus;
  warehouse_id: string;
  scope_type: StockTakeScopeType;
  scope_value: string | null;
  take_date: string;
  notes: string | null;
  posted_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  created_by: string | null;
  /* Approval lane (owner 2026-11-20): who sent an over-limit count for approval
     and when. Set while PENDING_APPROVAL; cleared when a supervisor returns it. */
  submitted_at?: string | null;
  submitted_by?: string | null;
  assignee_staff_id?: string | null;
  assignee_staff_ids?: string[] | null;
  nonzero_only?: boolean;
  blind?: boolean;
  line_count?: number;
  variance_total?: number | null;
  warehouse?: StockTakeWarehouse | null;
};

export type StockTakeLine = {
  id: string;
  stock_take_id: string;
  item_code: string;
  product_name: string | null;
  variant_key: string;
  variant_label: string | null;
  system_qty: number | null;
  counted_qty: number | null;
  variance: number | null;
  notes: string | null;
  created_at: string;
  counted_by?: string | null;
  counted_at?: string | null;
  added_on_count?: boolean;
  rack_id?: string | null;
  est_unit_cost_sen?: number | null;
  entered_unit_cost_sen?: number | null;
  /* HC-0158: the PO(s) behind this bucket's open lots, qty per PO; empty when
     none traces (AC opening / adjustment stock, a negative bucket, blind). */
  source_pos?: Array<{ po: string; qty: number }>;
};

export type StockTakeViewer = {
  isAssignee: boolean;
  canSupervise: boolean;
  blindActive: boolean;
};

/* One ADJUSTMENT movement a POSTED take booked (owner 2026-11-20): the SKU, its
   signed qty change, and the unit cost the +variance lot took (0 for a negative
   variance, which the trigger costs FIFO). Each links to the SKU's stock card. */
export type StockTakeAdjustment = {
  item_code: string;
  product_name: string | null;
  variant_key: string | null;
  qty: number;
  unit_cost_sen: number | null;
};

export type StockTakeDetail = {
  take: StockTakeRow;
  lines: StockTakeLine[];
  adjustments?: StockTakeAdjustment[];
  /* The formal Stock Adjustment document this take booked (owner 2026-11-20) â€”
     the take links to it instead of a stock card. Null for a take posted before
     this feature (or until a backfill mints one). */
  adjustment?: { id: string; adjustment_no: string } | null;
  viewer?: StockTakeViewer;
};

export type StockTakeListFilters = {
  status?: StockTakeStatus;
  warehouseId?: string;
  dateFrom?: string;
  dateTo?: string;
  submitted?: boolean;
};

export function useStockTakes(opts?: StockTakeListFilters) {
  return useQuery({
    queryKey: ['stock-takes', opts ?? {}],
    queryFn: () => {
      const params = new URLSearchParams();
      if (opts?.status)      params.set('status', opts.status);
      if (opts?.submitted)   params.set('submitted', 'true');
      if (opts?.warehouseId) params.set('warehouseId', opts.warehouseId);
      if (opts?.dateFrom)    params.set('dateFrom', opts.dateFrom);
      if (opts?.dateTo)      params.set('dateTo',   opts.dateTo);
      return authedFetch<{ takes: StockTakeRow[] }>(
        `/stock-takes${params.toString() ? `?${params.toString()}` : ''}`,
      ).then((r) => r.takes);
    },
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export function useStockTakeDetail(id: string | null) {
  return useQuery({
    queryKey: ['stock-takes', id],
    queryFn: () =>
      authedFetch<StockTakeDetail>(`/stock-takes/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
    staleTime: 15_000,
    retry: retryUnlessClientError,
  });
}

export type CreateStockTakeInput = {
  warehouseId: string;
  assigneeStaffIds: string[];
  nonzeroOnly?: boolean;
  takeDate?: string;
  scopeType: StockTakeScopeType;
  scopeValue?: string | null;
  notes?: string;
  blind?: boolean;
};

export function useCreateStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...body }: CreateStockTakeInput & { idempotencyKey?: string }) =>
      authedFetch<{ id: string; takeNo: string; lineCount: number }>(`/stock-takes`,
        idempotentInit(idempotencyKey, {
          method: 'POST', body: JSON.stringify(body),
        })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['stock-takes'] });
    },
  });
}

export type StockTakeLineUpdate = {
  id: string;
  countedQty?: number | null;
  notes?: string | null;
  rackId?: string | null;
  enteredUnitCostSen?: number | null;
};

export function useUpdateStockTakeLines() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lines }: { id: string; lines: StockTakeLineUpdate[] }) =>
      authedFetch<{ ok: true; updated: number }>(
        `/stock-takes/${id}/lines`,
        { method: 'PATCH', body: JSON.stringify({ lines }) },
      ),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['stock-takes'] });
      qc.invalidateQueries({ queryKey: ['stock-takes', vars.id] });
    },
  });
}

/* Post result. A within-limit count (or any supervisor post) books immediately
   and carries `movementsWritten`. A non-supervisor's over-limit count instead
   comes back with `pendingApproval: true` and the breached `itemCodes` â€” no
   stock moved; a supervisor must /approve it (owner 2026-11-20). */
export type PostStockTakeResult = {
  take: StockTakeRow;
  movementsWritten?: number;
  movementErrors?: string[];
  racksMoved?: number;
  racksSkipped?: string[];
  rackError?: string;
  pendingApproval?: boolean;
  itemCodes?: string[];
  message?: string;
  /* The Stock Adjustment document this post booked (owner 2026-11-20). */
  adjustmentId?: string;
  adjustmentNo?: string;
};

/** Post or approve a take: its id, or with acceptMoved once the person was shown what moved after the count and says the
 *  counted figure is still right. */
export type BookStockTake = string | { id: string; acceptMoved: true };
const bookingOf = (v: BookStockTake) => (typeof v === 'string' ? { id: v, body: '{}' } : { id: v.id, body: '{"acceptMoved":true}' });

export function usePostStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: BookStockTake) =>
      authedFetch<PostStockTakeResult>(`/stock-takes/${bookingOf(v).id}/post`, { method: 'PATCH', body: bookingOf(v).body }),
    onSuccess: (_data, v) => {
      const { id } = bookingOf(v);
      qc.invalidateQueries({ queryKey: ['stock-takes'] });
      qc.invalidateQueries({ queryKey: ['stock-takes', id] });
      qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

export function useApproveStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: BookStockTake) =>
      authedFetch<PostStockTakeResult>(`/stock-takes/${bookingOf(v).id}/approve`, { method: 'PATCH', body: bookingOf(v).body }),
    onSuccess: (_data, v) => {
      const { id } = bookingOf(v);
      void qc.invalidateQueries({ queryKey: ['stock-takes'] });
      void qc.invalidateQueries({ queryKey: ['stock-takes', id] });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      void qc.invalidateQueries({ queryKey: ['scm', 'stock-take-approvals'] });
    },
  });
}

export function useRejectStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ take: StockTakeRow }>(`/stock-takes/${id}/reject`, { method: 'PATCH', body: '{}' }),
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['stock-takes'] });
      void qc.invalidateQueries({ queryKey: ['stock-takes', id] });
      void qc.invalidateQueries({ queryKey: ['scm', 'stock-take-approvals'] });
    },
  });
}

export function useReverseStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{
        take: StockTakeRow;
        movementsReversed: number;
        movementErrors?: string[];
      }>(`/stock-takes/${id}/reverse`, { method: 'PATCH', body: '{}' }),
    onSuccess: (_data, id) => {
      qc.invalidateQueries({ queryKey: ['stock-takes'] });
      qc.invalidateQueries({ queryKey: ['stock-takes', id] });
      qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

export function useCancelStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ take: StockTakeRow }>(`/stock-takes/${id}/cancel`, {
        method: 'PATCH', body: '{}',
      }),
    onSuccess: (_data, id) => {
      qc.invalidateQueries({ queryKey: ['stock-takes'] });
      qc.invalidateQueries({ queryKey: ['stock-takes', id] });
    },
  });
}

/* Reopen a CANCELLED take â†’ OPEN, re-snapshotting its lines to current stock
   (owner 2026-11-23). `lineCount` is how many lines the fresh snapshot holds. */
export function useReopenStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ take: StockTakeRow; lineCount: number }>(`/stock-takes/${id}/reopen`, {
        method: 'PATCH', body: '{}',
      }),
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['stock-takes'] });
      void qc.invalidateQueries({ queryKey: ['stock-takes', id] });
    },
  });
}

export function useDeleteStockTake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ ok: true }>(`/stock-takes/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock-takes'] }),
  });
}

export const stockTakeAssignees = (t: Pick<StockTakeRow, 'assignee_staff_id' | 'assignee_staff_ids'>): string[] =>
  t.assignee_staff_ids && t.assignee_staff_ids.length > 0
    ? t.assignee_staff_ids
    : t.assignee_staff_id ? [t.assignee_staff_id] : [];

export function useUpdateStockTakeHeader() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; assigneeStaffIds?: string[]; notes?: string | null }) =>
      authedFetch<{ take: StockTakeRow }>(`/stock-takes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['stock-takes'] });
      void qc.invalidateQueries({ queryKey: ['stock-takes', vars.id] });
    },
  });
}

export type StockTakeBucketOption = { variantKey: string; variantLabel: string | null; qtyHere: number };

export function useStockTakeBucketOptions(takeId: string | null, itemCode: string) {
  const code = itemCode.trim();
  return useQuery({
    queryKey: ['stock-takes', takeId, 'bucket-options', code],
    queryFn: () => authedFetch<{ options: StockTakeBucketOption[] }>(
      `/stock-takes/${encodeURIComponent(takeId ?? '')}/bucket-options?itemCode=${encodeURIComponent(code)}`,
    ).then((r) => r.options),
    enabled: Boolean(takeId && code),
    staleTime: 30_000,
    retry: retryUnlessClientError,
  });
}

export function useAddStockTakeLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; itemCode: string; variantKey: string; countedQty: number }) =>
      authedFetch<{ line: StockTakeLine }>(`/stock-takes/${id}/lines`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['stock-takes', vars.id] });
    },
  });
}

/* HC-0140: remove a line added during the count (the server refuses a sheet line). */
export function useDeleteStockTakeLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lineId }: { id: string; lineId: string }) =>
      authedFetch<{ ok: true }>(`/stock-takes/${id}/lines/${lineId}`, { method: 'DELETE' }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['stock-takes', vars.id] });
    },
  });
}

export function useStockTakeRacks(takeId: string | null) {
  return useQuery({
    queryKey: ['stock-takes', takeId, 'racks'],
    queryFn: () => authedFetch<{ racks: Array<{ id: string; rack: string; zone: string | null }> }>(
      `/stock-takes/${encodeURIComponent(takeId ?? '')}/racks`,
    ).then((r) => r.racks),
    enabled: Boolean(takeId),
    staleTime: 60_000,
    retry: retryUnlessClientError,
  });
}

export type SheetProposal = {
  lineId: string; no: number | null; itemCode: string; variantLabel: string | null;
  counted: number | null; rackText: string | null; rackId: string | null; unclear: boolean;
};
export type SheetUnmatched = {
  no: number | null; itemCode: string | null; counted: number | null; rackText: string | null;
  reason: 'not_on_sheet' | 'ambiguous_code' | 'duplicate_row' | 'no_code';
};
export type SheetRead = {
  takeNoRead: string | null; takeNoMatches: boolean | null;
  proposals: SheetProposal[]; unmatched: SheetUnmatched[];
};

export const readStockTakeSheet = (takeId: string, file: { name: string; mime: string; dataBase64: string }) =>
  authedFetch<SheetRead>(`/stock-takes/${encodeURIComponent(takeId)}/read-sheet`, {
    method: 'POST', body: JSON.stringify({ files: [file] }),
  });
