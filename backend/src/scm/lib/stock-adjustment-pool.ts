import { docBatchKind } from './stock-source-doc';

export type PoolLot = { batch_no: string | null; qty_remaining: number | null; received_at?: string | null; id?: string | null };
export type PoolDraw = { batch_no: string | null; qty: number };

/** ownDocNo: the adjustment being edited. Its own stamped batch is that
    document's increase, not pool stock, so it never counts here. */
export function inDocPool(batch: string | null | undefined, ownDocNo: string | null): boolean {
  const b = (batch ?? '').trim();
  if (!b) return true;
  return docBatchKind(b) != null && b !== ownDocNo;
}

export function poolOpenQty(lots: readonly PoolLot[], ownDocNo: string | null): number {
  return lots.reduce((s, l) => (inDocPool(l.batch_no, ownDocNo) ? s + Number(l.qty_remaining ?? 0) : s), 0);
}

const lotOrder = (a: PoolLot, b: PoolLot): number =>
  String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? ''));

/** Company 1 stamps no-PO stock-in with its own SA / STK number, so a
    write-off with no batch draws ONE pool: un-batched lots plus SA / STK
    document batches, oldest first. PO and typed batches stay separate buckets.
    Splits a pooled write-off of `qty` (positive) into one draw per batch, so
    each document batch is consumed exactly; un-batched lots and any shortfall
    become one null-batch draw. */
export function splitPoolDraw(lots: readonly PoolLot[], qty: number, ownDocNo: string | null): PoolDraw[] {
  const byBatch = new Map<string | null, number>();
  let left = qty;
  for (const l of [...lots].filter((x) => inDocPool(x.batch_no, ownDocNo)).sort(lotOrder)) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, Number(l.qty_remaining ?? 0)));
    if (take <= 0) continue;
    const key = (l.batch_no ?? '').trim() || null;
    byBatch.set(key, (byBatch.get(key) ?? 0) + take);
    left -= take;
  }
  if (left > 0) byBatch.set(null, (byBatch.get(null) ?? 0) + left);
  return [...byBatch].map(([batch_no, q]) => ({ batch_no, qty: q }));
}

/** A past pool draw, and a row putting one back, were written against the
    document batch drawn from; for the document's own bucket arithmetic they
    belong to the null-batch line. */
export function asPoolBuckets<T extends { batch_no: string | null; qty: number; reverses_movement_id?: string | null }>(moved: readonly T[], ownDocNo: string | null): T[] {
  return moved.map((m) => ((Number(m.qty) < 0 || m.reverses_movement_id) && m.batch_no != null && inDocPool(m.batch_no, ownDocNo) ? { ...m, batch_no: null } : m));
}
