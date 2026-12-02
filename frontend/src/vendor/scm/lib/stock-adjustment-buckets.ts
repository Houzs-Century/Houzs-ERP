
export type AdjustBucket = {
  variant_key: string;
  batch_no: string | null;
};

/** The picker's placeholder value — "no bucket chosen". No real bucket produces
 *  it, so `pickedKey === NO_BUCKET_PICKED` is the honest "nothing selected" test
 *  (which `!variant_key && !batch_no` was not, for the all-empty bucket). */
export const NO_BUCKET_PICKED = '';

/** Stable, non-empty identity for one open bucket, safe as a <select> value.
 *  JSON so a variant-only bucket ("A", null) and a batch-only bucket ("", "A")
 *  never collide, and the all-empty bucket still yields a non-empty key. */
export function bucketKey(b: AdjustBucket): string {
  return JSON.stringify([b.variant_key, b.batch_no ?? null]);
}

const SA_OR_STK_DOC_BATCH = /(?:^|-)(?:SA|STK)-\d{4}-\d+$/i;

/** A batch that is a stock adjustment's or stock take's own number (company 1, owner 2026-12-02). */
export const isDocBatch = (batch: string | null | undefined): boolean => SA_OR_STK_DOC_BATCH.test((batch ?? '').trim());

/** Company 1: a write-off with no batch draws SA / STK document batches and
 *  un-batched stock as ONE pool, oldest first (backend stock-adjustment-pool.ts),
 *  so the picker shows them as one "No batch" bucket per variant. PO and typed
 *  batches stay their own buckets. */
export function poolDocBatches<T extends AdjustBucket & { qty: number }>(buckets: readonly T[], pools: boolean): T[] {
  if (!pools) return [...buckets];
  const out: T[] = [];
  const poolByVariant = new Map<string, T>();
  for (const b of buckets) {
    if (b.batch_no != null && !isDocBatch(b.batch_no)) { out.push(b); continue; }
    const cur = poolByVariant.get(b.variant_key);
    if (cur) { cur.qty += b.qty; continue; }
    const pooled = { ...b, batch_no: null };
    poolByVariant.set(b.variant_key, pooled);
    out.push(pooled);
  }
  return out;
}
