import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailedAs } from './mutation-error';

/* MRP transfer suggestions (owner 2026-12-03, Houzs only). The server answers
   `enabled: false` for any other company, and the page then shows nothing. */

export type TransferSourceKind = 'warehouse' | 'display';

export type TransferSource = {
  warehouseId: string;
  warehouseCode: string | null;
  warehouseName: string | null;
  kind: TransferSourceKind;
  onHand: number;
  neededThere: number;
  free: number;
  dead: number;
  buffer: number;
  suggestedQty: number;
  heldFor: string[];
  stock: TransferStockRow[];
};

export type TransferStockRow = {
  label: string;
  poNumber: string | null;
  batchNo: string | null;
  sourceDocType: string | null;
  sourceDocNo: string | null;
  racks: string[];
  rackGuess: boolean;
  onHand: number;
  free: number;
  heldFor: string[];
  via?: string[];
};

export type TransferShortLine = { soItemId: string; soDocNo: string; deliveryDate: string | null; shortageQty: number };

export type SkuTransferSuggestion = {
  id: string;
  kind: 'sku';
  toWarehouseId: string;
  toWarehouseCode: string | null;
  toWarehouseName: string | null;
  itemCode: string;
  variantKey: string;
  description: string | null;
  variantLabel: string | null;
  shortage: number;
  suggestedQty: number;
  lines: TransferShortLine[];
  sources: TransferSource[];
};

export type SofaModuleMove = { fromWarehouseId: string; fromWarehouseCode: string | null; fromKind: TransferSourceKind | null; qty: number };

export type SofaTransferSuggestion = {
  id: string;
  kind: 'sofa';
  toWarehouseId: string;
  toWarehouseCode: string | null;
  toWarehouseName: string | null;
  soDocNo: string;
  description: string | null;
  variantLabel: string | null;
  anchorBatch: string | null;
  shortage: number;
  ok: boolean;
  reason: string | null;
  batchNo: string | null;
  modules: Array<{ soItemId: string; itemCode: string; variantKey: string; shortageQty: number; moves: SofaModuleMove[] }>;
};

export type TransferSuggestions = {
  enabled: boolean;
  skus: SkuTransferSuggestion[];
  sofaSets: SofaTransferSuggestion[];
  computedAt?: string;
};

export type ApproveTransfersBody = {
  moves: Array<{ suggestionId: string; fromWarehouseId: string; qty: number }>;
  sofaSets: Array<{ suggestionId: string; batchNo: string }>;
  notes: string | null;
  transferDate: string | null;
};

export type ApproveTransfersResult = {
  created: Array<{ id: string; transferNo: string; fromWarehouseId: string; toWarehouseId: string; units: number }>;
  failed: Array<{ fromWarehouseId: string; toWarehouseId: string; error: string }>;
};

export function useMrpTransferSuggestions(includeUndated: boolean) {
  return useQuery({
    queryKey: ['mrp-transfers', includeUndated],
    queryFn: () => authedFetch<TransferSuggestions>(`/mrp/transfer-suggestions?includeUndated=${includeUndated ? 'true' : 'false'}`),
    staleTime: 60_000,
  });
}

/** A refusal (409) names what changed since the plan was read; the message
 *  is shown as is and the page re-reads the plan. */
export function useApproveMrpTransfers() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ApproveTransfersBody) =>
      authedFetch<ApproveTransfersResult>(`/mrp/transfer-suggestions/approve`, { method: 'POST', body: JSON.stringify(body) }),
    onError: writeFailedAs('Transfers were not created'),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['mrp-transfers'] });
      void qc.invalidateQueries({ queryKey: ['mrp'] });
    },
  });
}
