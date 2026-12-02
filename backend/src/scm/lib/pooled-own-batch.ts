// ----------------------------------------------------------------------------
// pooled-own-batch — the units a company-2 (2990) linked line claims from its
// OWN purchase order's batch, ahead of the pooled FIFO walk. Shared by the
// stored allocator (so-stock-allocation.ts) and MRP (routes/mrp.ts).
//
// Owner ruling 2026-12-02 (3A): 2990 is pooled by warehouse + item + variant on
// goods actually ON HAND in selling warehouses, as company 1 got on 2026-12-01.
// A line linked to a PO no longer lights from that PO's received_qty: it stands
// on open lots of its own batch (batch_no = its PO number) first, then on the
// pool like any other line, so a partial receipt is topped up from the pool and
// a received unit moved to a showroom no longer lights it.
//
// The claim is a PRIORITY only: callers still draw the units from the same
// pooled bucket (inventory_balances), so nothing is counted twice and the claim
// can never exceed what the bucket holds.
// ----------------------------------------------------------------------------

import { canonicalVariantKey } from '../shared';
import { compareBindPriority } from './hard-bound-batch-binding';
import { sofaStockKey, type SofaBatchStock } from './sofa-set-coverage';

export type OwnBatchLine = {
  id: string;
  docNo: string;
  deliveryDate: string | null;
  warehouseId: string | null;
  itemCode: string;
  variantKey: string;
  need: number;
  ownBatches: readonly string[];
};

const PO_NOT_LIVE = new Set(['CANCELLED', 'DRAFT']);

/** A linked PO whose batch counts as the line's own: any status but CANCELLED
 *  or DRAFT (MRP's PO_DEAD), with goods received. */
export const isOwnBatchPo = (status: string | null | undefined, receivedQty: number | null | undefined): boolean =>
  !PO_NOT_LIVE.has(String(status ?? '').toUpperCase()) && Number(receivedQty ?? 0) > 0;

/** soItemId -> units of its own batches on hand in its warehouse under the same
 *  canonical variant, oldest order first, one lot unit per line. `lots` is the
 *  open batched lots (loadSofaBatchStock), not mutated. */
export function ownBatchClaims(lines: readonly OwnBatchLine[], lots: SofaBatchStock): Map<string, number> {
  const byCanon = new Map<string, number>();
  for (const [k, qty] of lots.remaining) {
    const parts = k.split('|');
    const ck = sofaStockKey(parts.slice(0, 1).join(''), parts.slice(1, 2).join(''), parts.slice(2, 3).join(''), canonicalVariantKey(parts.slice(3).join('|')));
    byCanon.set(ck, (byCanon.get(ck) ?? 0) + Math.max(0, qty));
  }
  const out = new Map<string, number>();
  for (const l of [...lines].sort(compareBindPriority)) {
    if (!l.warehouseId || !(l.need > 0)) continue;
    let got = 0;
    for (const b of [...new Set(l.ownBatches)].sort()) {
      if (got >= l.need) break;
      const k = sofaStockKey(l.warehouseId, b, l.itemCode, canonicalVariantKey(l.variantKey));
      const have = byCanon.get(k) ?? 0;
      const take = Math.min(have, l.need - got);
      if (take <= 0) continue;
      byCanon.set(k, have - take);
      got += take;
    }
    if (got > 0) out.set(l.id, got);
  }
  return out;
}
