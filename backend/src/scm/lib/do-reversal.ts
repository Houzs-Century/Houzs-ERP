import type { DoUnitReturn } from './do-resync-return';

export interface DoReversalMovement {
  movement_type: string;
  warehouse_id: string;
  item_code: string;
  variant_key: string | null;
  batch_no?: string | null;
  qty: number;
  correction_seq?: number | null;
}

export interface DoReversalContext {
  dropshipBatchedHandled: boolean;
  nonDropshipHandled: boolean;
}

/**
 * The buckets a cancelled DO still has to give back, as exact-lot returns
 * (fn_return_do_units_at_cost refills the very lots each unit was drawn from).
 * One per (warehouse, product, variant, batch) whose net out (OUT minus this
 * DO's own IN) is positive.
 *
 * Empty when the authoritative SQL fn already handled the DO:
 *   - nonDropshipHandled  -> fn_reverse_do_out reversed ALL buckets;
 *   - dropshipBatchedHandled -> fn_reverse_dropship_do_out reversed the BATCHED
 *     buckets, so only the plain buckets are returned here.
 *
 * correction_seq: uq_inv_mov_do_source_v2 keys a DO row on (product, variant,
 * correction_seq) without the batch, so each returned bucket takes the next
 * free number of its (product, variant).
 */
export function doCancelReturns(movs: readonly DoReversalMovement[], ctx: DoReversalContext): DoUnitReturn[] {
  if (ctx.nonDropshipHandled) return [];
  const byBucket = new Map<string, DoUnitReturn>();
  const maxSeq = new Map<string, number>();
  for (const m of movs) {
    if (m.movement_type !== 'IN' && m.movement_type !== 'OUT') continue;
    const variant_key = m.variant_key ?? '';
    const batch_no = m.batch_no ?? null;
    const seqKey = `${m.item_code}::${variant_key}`;
    maxSeq.set(seqKey, Math.max(maxSeq.get(seqKey) ?? 0, Number(m.correction_seq ?? 0)));
    const k = `${m.warehouse_id}::${seqKey}::${batch_no ?? ''}`;
    let b = byBucket.get(k);
    if (!b) {
      b = { warehouse_id: m.warehouse_id, item_code: m.item_code, variant_key, batch_no, qty: 0, correction_seq: 0 };
      byBucket.set(k, b);
    }
    b.qty += m.movement_type === 'OUT' ? Number(m.qty) : -Number(m.qty);
  }
  return [...byBucket.values()]
    .filter((b) => b.qty > 0)
    .filter((b) => !(ctx.dropshipBatchedHandled && b.batch_no))
    .map((b) => {
      const seqKey = `${b.item_code}::${b.variant_key}`;
      const seq = (maxSeq.get(seqKey) ?? 0) + 1;
      maxSeq.set(seqKey, seq);
      return { ...b, correction_seq: seq };
    });
}
