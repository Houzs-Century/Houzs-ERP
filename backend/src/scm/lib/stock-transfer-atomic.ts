
/** One line as accepted by scm.fn_stock_transfer_apply's p_lines JSONB. */
export type TransferLinePayload = {
  item_code: string;
  product_name: string | null;
  variant_key: string;
  qty: number;
  batch_no: string | null;
  strict_batch?: true;
  relabel_to?: string;
};

type RawLine = {
  item_code: string;
  product_name: string | null;
  variant_key: string | null;
  qty: number;
  batch_no?: string | null;
  strict_batch?: boolean | null;
  relabel_batch_no?: string | null;
};

/**
 * Build the p_lines payload for scm.fn_stock_transfer_apply from the stored
 * transfer lines + the per-bucket resolved batch map (key `code::variant`).
 *
 * Pure. Mirrors the old JS loop's per-line decisions so behaviour is unchanged
 * except for where the OUT/IN now execute (atomically, in the DB):
 *   - drops qty <= 0 lines (a zero line moved nothing before either),
 *   - normalises variant_key null -> '' (the bucket key the FIFO layer uses),
 *   - carries the batch only when the source bucket resolved to a SINGLE batch
 *     (batchByBucket already collapses multi-batch/plain to null),
 *   - except a line that stored its own batch (an MRP transfer suggestion):
 *     that batch is carried and marked strict, so the OUT may not fall back
 *     to another batch (a sofa set must arrive from one dye lot),
 *   - and a line stored strict with no batch: it is sent strict with a null
 *     batch, so the OUT may draw only unbatched lots,
 *   - a line stored with relabel_batch_no (a DS number) carries it as
 *     relabel_to: its units arrive under that batch,
 *   - strict batched lines go first, then strict unbatched, then the rest, so
 *     no FIFO line can drain a batch a strict line on the same transfer needs.
 */
export function buildTransferPayload(
  lines: RawLine[],
  batchByBucket: Map<string, string | null>,
): TransferLinePayload[] {
  const out: TransferLinePayload[] = [];
  for (const ln of lines) {
    const qty = Math.floor(Number(ln.qty ?? 0));
    if (qty <= 0) continue;
    const variantKey = ln.variant_key ?? '';
    const own = ln.batch_no ? ln.batch_no : null;
    const strictNull = !own && ln.strict_batch === true;
    const batchNo = own ?? (strictNull ? null : batchByBucket.get(`${ln.item_code}::${variantKey}`) ?? null);
    out.push({
      item_code: ln.item_code,
      product_name: ln.product_name ?? null,
      variant_key: variantKey,
      qty,
      batch_no: batchNo,
      ...(own || strictNull ? { strict_batch: true as const } : {}),
      ...(ln.relabel_batch_no ? { relabel_to: ln.relabel_batch_no } : {}),
    });
  }
  const rank = (p: TransferLinePayload): number => (p.strict_batch ? (p.batch_no ? 0 : 1) : 2);
  return out.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}
