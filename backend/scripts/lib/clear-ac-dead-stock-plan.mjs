/**
 * The planner behind clear-ac-dead-stock.mjs. Pure: no database, no clock.
 *
 * One bucket = one (warehouse, item, variant_key). The write is a stock
 * adjustment OUT of N units in that bucket, and the FIFO trigger consumes the
 * bucket's open lots by received_at, id. So the plan clears a bucket only when
 * the first N units in that order all sit in AutoCount opening lots
 * (AC_CUTOVER) that carry no DS number and no order pin, and that are on the approved list
 * (the owner approved lots, not just counts). Anything else is SKIP
 * for manual review, never a partial clear.
 *
 * @param {{ lots: Array<{ id: string, qtyRemaining: number, receivedAt: string, isAc: boolean, isDs: boolean, pinned: boolean }>,
 *           approved: Array<{ lotId: string, clear: number }>,
 *           alreadyCleared: boolean }} bucket
 *   lots: every open lot of the bucket, any order.
 * @returns {{ status: 'CLEAR' | 'NOTHING' | 'SKIP', n: number, slices: Array<{ lotId: string, qty: number }>, reasons: string[] }}
 */
export function planClearBucket(bucket) {
  const none = (status, reasons) => ({ status, n: 0, slices: [], reasons });
  if (bucket.alreadyCleared) return none('NOTHING', ['already cleared by an earlier run']);
  const byId = new Map(bucket.lots.map((l) => [l.id, l]));
  const reasons = [];
  let n = 0;
  for (const a of bucket.approved) {
    const live = byId.get(a.lotId)?.qtyRemaining ?? 0;
    if (live < a.clear) reasons.push(`lot ${a.lotId} now holds ${live}, approved to clear ${a.clear}`);
    n += a.clear;
  }
  if (reasons.length) return none('SKIP', reasons);
  if (n <= 0) return none('NOTHING', []);
  const slices = fifoSlices(bucket.lots, n);
  const taken = slices.reduce((t, s) => t + s.qty, 0);
  if (taken < n) return none('SKIP', [`bucket holds ${taken} open units, plan needs ${n}`]);
  for (const s of slices) {
    const l = byId.get(s.lotId);
    const ok = bucket.approved.find((a) => a.lotId === s.lotId);
    if (!l.isAc) reasons.push(`FIFO would take ${s.qty} from non-opening lot ${s.lotId}`);
    else if (!ok || s.qty > ok.clear) reasons.push(`FIFO would take ${s.qty} from lot ${s.lotId}, approved ${ok ? ok.clear : 0}`);
    else if (l.isDs) reasons.push(`FIFO would take ${s.qty} from DS-numbered lot ${s.lotId}`);
    else if (l.pinned) reasons.push(`FIFO would take ${s.qty} from lot ${s.lotId} pinned to a live order`);
  }
  if (reasons.length) return none('SKIP', reasons);
  return { status: 'CLEAR', n, slices, reasons: [] };
}

/** The units the FIFO trigger takes for an OUT of n: received_at, then id. */
export function fifoSlices(lots, n) {
  const open = lots.filter((l) => l.qtyRemaining > 0)
    .sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out = [];
  let left = n;
  for (const l of open) {
    if (left <= 0) break;
    const q = Math.min(l.qtyRemaining, left);
    out.push({ lotId: l.id, qty: q });
    left -= q;
  }
  return out;
}
