// ----------------------------------------------------------------------------
// bucket-cost-allocation — split a bucket's ACTUAL booked cost across the lines
// that drew from it, so the lines sum back to what was booked.
//
// THE RULE THIS IMPLEMENTS (owner, 2026-08-14): money is carried to the sen, and
// anything finer rounds to the nearest sen. A unit cost is therefore a DERIVED
// figure — the total is the authority, not the other way round. That is also
// ordinary ERP practice: a receipt's landed cost is a total, and the per-unit
// number is what you get when you divide it.
//
// WHAT WENT WRONG WITHOUT IT. `delivery-orders-mfg` restamped each line as
// `round(bucket_cost / bucket_qty) * line_qty`. Rounding to the sen is correct;
// multiplying the ROUNDED figure back out is not, and it is the same defect the
// ledger recorded as B5:
//
//     bucket: 50 sen booked over 100 units
//     unit  : round(50 / 100) = round(0.5) = 1 sen        <- correct so far
//     line  : 1 sen x 100 units = 100 sen                 <- 50 sen invented
//
// The other direction is worse and quieter: 0.4 sen a unit rounds to 0, and the
// whole cost disappears. Both only bite when the per-unit cost is SUB-SEN, which
// is exactly what a small freight allocation or a partly-uncosted batch looks
// like.
//
// The remainder goes to the LAST line, matching `landed-allocation.ts:133` —
// this repo already had one house pattern for "make the column sum exactly" and
// a second one would just be a second thing to keep in step.
// ----------------------------------------------------------------------------

export interface BucketLine {
  id: string;
  qty: number;
}

export interface AllocatedCost {
  lineCostSen: number;
  unitCostSen: number;
}

/**
 * Split `netCostSen` across `lines` in proportion to qty.
 *
 * Guarantees, in this order of priority:
 *   1. the shares sum EXACTLY to `netCostSen` — never more, never less;
 *   2. every share is a whole number of sen;
 *   3. each share is as close to its proportional value as (1) and (2) allow.
 *
 * A bucket with no positive quantity allocates nothing: there is no basis to
 * split on, and inventing one would put cost on a line that took no stock.
 */
export function allocateBucketCost(
  lines: readonly BucketLine[],
  netCostSen: number,
): Map<string, AllocatedCost> {
  const out = new Map<string, AllocatedCost>();
  const positive = lines.filter((l) => Number(l.qty) > 0);
  const totalQty = positive.reduce((s, l) => s + Number(l.qty), 0);

  if (totalQty <= 0) {
    for (const l of lines) out.set(l.id, { lineCostSen: 0, unitCostSen: 0 });
    return out;
  }

  let allocated = 0;
  const lastId = positive[positive.length - 1]!.id;
  for (const l of positive) {
    const qty = Number(l.qty);
    const share = l.id === lastId
      ? netCostSen - allocated
      : Math.round((netCostSen * qty) / totalQty);
    if (l.id !== lastId) allocated += share;
    out.set(l.id, { lineCostSen: share, unitCostSen: Math.round(share / qty) });
  }
  for (const l of lines) {
    if (!out.has(l.id)) out.set(l.id, { lineCostSen: 0, unitCostSen: 0 });
  }
  return out;
}

/**
 * Group `items` by bucket and allocate each bucket's booked cost across them.
 *
 * A line whose bucket has no booked outflow is ABSENT from the result, not zero
 * — the caller leaves those alone rather than restamping them to nothing, which
 * is the behaviour the DO restamp loop already had and must keep.
 */
export function allocateAcrossBuckets<T extends { id: string; qty?: unknown }>(
  items: readonly T[],
  buckets: ReadonlyMap<string, { net_qty: number; net_cost: number }>,
  keyOf: (item: T) => string,
): Map<string, AllocatedCost> {
  const byBucket = new Map<string, BucketLine[]>();
  for (const it of items) {
    const b = buckets.get(keyOf(it));
    if (!b || b.net_qty <= 0) continue;
    const list = byBucket.get(keyOf(it)) ?? [];
    list.push({ id: it.id, qty: Number(it.qty ?? 0) });
    byBucket.set(keyOf(it), list);
  }
  const out = new Map<string, AllocatedCost>();
  for (const [key, lines] of byBucket) {
    for (const [id, v] of allocateBucketCost(lines, buckets.get(key)!.net_cost)) out.set(id, v);
  }
  return out;
}

/**
 * Find a bucket for lines whose own key matches no booked outflow, when the
 * answer is unambiguous.
 *
 * A DO line's bucket key is rebuilt from the line's CURRENT spec. If the spec
 * was edited after the ship, or the variant-key spelling changed since, the key
 * no longer matches the OUT movement and the line keeps a stale (often zero)
 * cost while the DO's movements carry the real one (HC-DO-2609-045, -056,
 * -170). Keys are `warehouse::item::variant::batch`. Within one
 * warehouse+item, when exactly one line is unmatched and exactly one bucket is
 * unclaimed, with the same positive quantity, that bucket is the line's.
 * Anything less certain is left unmatched, as before.
 *
 * Returns line id -> rescued bucket key, for the rescued lines only.
 */
export function rescueUnmatchedLines<T extends { id: string; qty?: unknown }>(
  items: readonly T[],
  buckets: ReadonlyMap<string, { net_qty: number; net_cost: number }>,
  keyOf: (item: T) => string,
): Map<string, string> {
  const head = (key: string) => key.split('::').slice(0, 2).join('::');
  const claimed = new Set<string>();
  const unmatched = new Map<string, T[]>();
  for (const it of items) {
    const k = keyOf(it);
    if (buckets.has(k)) { claimed.add(k); continue; }
    const list = unmatched.get(head(k)) ?? [];
    list.push(it);
    unmatched.set(head(k), list);
  }
  const free = new Map<string, string[]>();
  for (const [k, b] of buckets) {
    if (claimed.has(k) || b.net_qty <= 0) continue;
    const list = free.get(head(k)) ?? [];
    list.push(k);
    free.set(head(k), list);
  }
  const out = new Map<string, string>();
  for (const [h, lines] of unmatched) {
    const keys = free.get(h) ?? [];
    if (lines.length !== 1 || keys.length !== 1) continue;
    if (Number(lines[0]!.qty ?? 0) !== buckets.get(keys[0]!)!.net_qty) continue;
    out.set(lines[0]!.id, keys[0]!);
  }
  return out;
}
