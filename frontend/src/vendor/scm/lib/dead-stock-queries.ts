import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailed } from './mutation-error';

export type DsStatus = 'FREE' | 'PARTLY_MATCHED' | 'MATCHED' | 'SHIPPED' | 'VOID';

export type DsTag = {
  id: string; dsNo: string; itemCode: string; variantKey: string; productName: string | null; category: string | null;
  status: DsStatus; statusNote: string | null;
  warehouseId: string | null; warehouseCode: string | null; warehouseName: string | null;
  rackId: string | null; rackLabel: string | null; onHand: number; unitCostSen: number | null;
  sourceBatchNo: string | null; sourceDocType: string; sourceDocId: string; sourceDocNo: string;
  soDocNo: string | null; soItemId: string | null; matchedBy: 'allocator' | 'hand' | null;
  doNo: string | null; doId: string | null; printedAt: string | null; printCount: number; createdAt: string; voidReason: string | null;
  condition: DsCondition; returnPo: { id: string; poNo: string } | null; returnBlock: string | null;
  setSeq: number; setSize: number; setCodes: string[];
  /** Bulk DS (owner 2026-12-16): one number carrying `qty` pieces; orders take part of it. */
  bulk: boolean; qty: number; matchedQty: number; freeQty: number;
  /** Houzs: a free DS piece binds by queue on its own (owner 2026-12-16), so no inline Allocate. */
  dsFirst: boolean;
};

export const DS_CONDITIONS = ['GOOD', 'MINOR_DEFECT', 'DAMAGED'] as const;
export type DsCondition = (typeof DS_CONDITIONS)[number];
export const conditionLabel = (c: DsCondition): string => (c === 'MINOR_DEFECT' ? 'Minor defect' : c === 'DAMAGED' ? 'Damaged' : 'Good');

export type DsHistoryRow = {
  at: string; type: string; qty: number; warehouseCode: string | null;
  docType: string | null; docNo: string | null; docId: string | null; unitCostSen: number | null;
};

export type DsTagDetail = { tag: DsTag; set: DsTag[]; productMasterName: string | null; history: DsHistoryRow[] };

export type DeadPiece = {
  key: string; warehouseId: string; warehouseCode: string; itemCode: string; variantKey: string; productName: string | null; category: string | null;
  batchNo: string | null; qty: number; unitCostSen: number | null; receivedAt: string | null; idleDays: number | null;
  racks: string[]; consignment: boolean; acOpening: boolean; noVariant: boolean;
  /** Houzs: free stock binds to an order only once it has a DS number (owner 2026-12-16). */
  dsFirst: boolean;
  why: DeadWhy[]; firstSeen: string | null; wanted: WantedLine[];
};

/** A count with thousands separators, as the page shows lines and pieces. */
export const fmtCount = (n: number): string => n.toLocaleString('en-MY');

/** The Number column of a piece with no DS number yet. */
export const pieceNumberLabel = (p: Pick<DeadPiece, 'batchNo' | 'acOpening'>): string => p.batchNo ?? (p.acOpening ? 'AC opening' : 'No batch');

export type WhyDoc = { type: 'SO' | 'PO' | 'GRN' | 'DR' | 'ST' | 'SA' | 'STK'; no: string; id: string | null };
export type DeadWhy = { cause: string; docs: WhyDoc[] };
export type WantedLine = { soItemId: string; soDocNo: string; warehouseId: string | null; deliveryDate: string | null; qty: number };
export type DeadPiecesResult = { pieces: DeadPiece[]; ds: Record<string, { why: DeadWhy[]; wanted: WantedLine[] }> };

/** Query key root of every Dead & Extra Stock read: invalidate it after a write that numbers or moves pieces. */
export const DS_KEY = ['dead-stock'] as const;

/** Every DS number of the company, or one document's (`docId`). */
export function useDsTags(docId: string | null) {
  return useQuery({
    queryKey: [...DS_KEY, 'tags', docId ?? 'all'],
    queryFn: () => authedFetch<{ tags: DsTag[] }>(`/dead-stock/tags${docId ? `?doc=${encodeURIComponent(docId)}` : ''}`).then((r) => r.tags),
  });
}

export function useDsTag(dsNo: string | null, seq: number | null) {
  return useQuery({
    queryKey: [...DS_KEY, 'tag', dsNo, seq],
    enabled: !!dsNo,
    queryFn: () => authedFetch<DsTagDetail>(`/dead-stock/tags/${encodeURIComponent(dsNo ?? '')}${seq ? `?seq=${seq}` : ''}`),
  });
}

export function useDeadPieces() {
  return useQuery({
    queryKey: [...DS_KEY, 'pieces'],
    queryFn: () => authedFetch<DeadPiecesResult>('/dead-stock/pieces'),
  });
}

/** DS number -> rack + warehouse + status, for screens that show DS numbers on order lines. */
export function useDsLookup(dsNos: readonly string[]) {
  const nos = [...new Set(dsNos.filter(Boolean))].sort();
  return useQuery({
    queryKey: [...DS_KEY, 'lookup', nos.join(',')],
    enabled: nos.length > 0,
    queryFn: () => authedFetch<{ tags: Record<string, { rackLabel: string | null; warehouseCode: string | null; status: DsStatus }> }>(
      `/dead-stock/lookup?ds=${encodeURIComponent(nos.join(','))}`).then((r) => r.tags),
  });
}

export async function fetchLastCost(itemCode: string, variantKey: string): Promise<{ unitCostSen: number | null; basis: 'variant' | 'item' | null }> {
  return authedFetch(`/dead-stock/last-cost?item=${encodeURIComponent(itemCode)}&variant=${encodeURIComponent(variantKey)}`);
}

function useDsWrite<V>(path: (v: V) => string, body: (v: V) => unknown) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => authedFetch<{ ok: true; rackError?: string }>(path(v), { method: 'POST', body: JSON.stringify(body(v)) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: DS_KEY });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    },
    onError: writeFailed,
  });
}

/** The API path of one DS piece; `seq` picks the compartment of a sofa set (1 for a single piece). */
export const dsTagPath = (dsNo: string, seq: number, action: string): string => `/dead-stock/tags/${encodeURIComponent(dsNo)}${action ? `/${action}` : ''}${seq > 1 ? `?seq=${seq}` : ''}`;

type TagRef = { dsNo: string; seq: number };
export const useDsChangeRack = () => useDsWrite<TagRef & { rackId: string | null }>((v) => dsTagPath(v.dsNo, v.seq, 'rack'), (v) => ({ rackId: v.rackId }));
export const useDsEditValue = () => useDsWrite<TagRef & { unitCostSen: number; reason: string }>((v) => dsTagPath(v.dsNo, v.seq, 'value'), (v) => ({ unitCostSen: v.unitCostSen, reason: v.reason }));
export const useDsAllocate = () => useDsWrite<TagRef & { soItemId: string; split: boolean; qty: number | null }>((v) => dsTagPath(v.dsNo, v.seq, 'allocate'), (v) => ({ soItemId: v.soItemId, split: v.split, qty: v.qty }));
export const useDsRelease = () => useDsWrite<TagRef>((v) => dsTagPath(v.dsNo, v.seq, 'release'), () => ({}));
export const useDsCondition = () => useDsWrite<TagRef & { condition: DsCondition; note: string }>((v) => dsTagPath(v.dsNo, v.seq, 'condition'), (v) => ({ condition: v.condition, note: v.note }));
export const useDsMarkPrinted = () => useDsWrite<{ dsNos: string[] }>(() => '/dead-stock/tags/printed', (v) => ({ dsNos: v.dsNos }));

/** The page of one DS number; the sticker QR carries this full URL. */
export const dsPath = (dsNo: string): string => `/scm/ds/${encodeURIComponent(dsNo)}`;
export const dsUrl = (dsNo: string): string => `${window.location.origin}${dsPath(dsNo)}`;

export type DsCandidate = {
  soItemId: string; soDocNo: string; debtorName: string | null; description: string | null; qty: number;
  stockStatus: string | null; readyQty: number; deliveryDate: string | null; processingDate: string | null;
};

/** Order lines a FREE DS piece can be allocated to (same item and variant, live, Processing Date set). */
export function useDsCandidates(ref: TagRef | null) {
  return useQuery({
    queryKey: [...DS_KEY, 'candidates', ref?.dsNo, ref?.seq],
    enabled: !!ref,
    queryFn: () => authedFetch<{ candidates: DsCandidate[] }>(dsTagPath(ref?.dsNo ?? '', ref?.seq ?? 1, 'candidates')).then((r) => r.candidates),
  });
}

export const fmtSen = (sen: number | null | undefined): string =>
  sen == null ? '-' : `RM ${(sen / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A DS batch number (`HC-DS001`, `2990-DS014`); mirrors backend lib/dead-stock-tags.ts isDsBatch. */
export const isDsBatch = (b: string | null | undefined): boolean => /(?:^|-)DS(\d{3,})$/i.test((b ?? '').trim());

/** Take the DS number off a piece (back to its PO batch) so the purchase return can draw it. */
export function useDsReturnToSupplier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: TagRef) => authedFetch<{ ok: true; poId: string; poNo: string }>(dsTagPath(v.dsNo, v.seq, 'return-to-supplier'), { method: 'POST', body: '{}' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: DS_KEY });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    },
    onError: writeFailed,
  });
}
