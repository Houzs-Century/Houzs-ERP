// ----------------------------------------------------------------------------
// houzs-sofa-set-binding — which batch a company-1 (Houzs) sofa SET stands on.
// ONE decision shared by the stored allocator (so-stock-allocation.ts) and MRP
// (routes/mrp.ts), so the two engines cannot disagree about a set.
//
// Owner ruling 2026-12-02 (1A):
//   · one set comes from one batch (1 PO = 1 batch); a set is never split
//     across free batches;
//   · hard binding is the top rule: a set never takes a batch that is another
//     live order's own PO batch, and a set with a live PO of its own waits for
//     that PO instead of mixing in free stock;
//   · a blank variant never matches free goods;
//   · free batches (a cancelled / closed order's PO, a stock PO, a no-PO
//     stock-in carrying a batch) with a matching non-blank variant may cover a
//     whole set;
//   · a set already READY on a free batch keeps it while that batch still
//     covers it (sticky).
//
// Order of the walk, oldest set first (effective delivery date, doc no, key):
//   1. HARD — a set any of whose lines has a live PO (poQty > 0) or an own
//      received batch: each line takes the open lots of its own batches only
//      (canonical variant), exactly as bindHardBoundBatches' first tier. Its other
//      lines get nothing from free stock.
//   2. STICKY — a set with no PO, READY on one free batch carried by every line,
//      keeps that batch if it still covers the whole set.
//   3. FREE — every other set with no PO takes the FIFO-oldest free batch that
//      covers every line, or nothing.
// A free batch that is a company-1 PO number is pooled only up to that PO's
// free received qty (freeCap), so a live owner of the batch is never robbed.
// Un-batched lots never cover a set: they prove no dye lot.
// ----------------------------------------------------------------------------

import { docBatchKind } from './stock-source-doc';
import { canonicalVariantKey } from '../shared';
import { compareBindPriority, freeBatchKey, isBlankVariantKey, type BatchLot } from './hard-bound-batch-binding';

export type SofaSetBindLine = {
  id: string;
  itemCode: string;
  variantKey: string;
  need: number;
  ownBatches: readonly string[];
  currentBatch: string | null;
  heldQty: number;
  poQty: number;
};

export type SofaSetBindSet = {
  key: string;
  docNo: string;
  deliveryDate: string | null;
  warehouseId: string | null;
  lines: readonly SofaSetBindLine[];
};

export type SofaSetBind = { qtyReady: number; batchNo: string | null; via: 'own' | 'free' | null };

/** A set waits for its own PO (hard binding) when any line has units a live PO
 *  holds or an own received batch. */
export const setIsHardBound = (set: Pick<SofaSetBindSet, 'lines'>): boolean =>
  set.lines.some((l) => l.poQty > 0 || l.ownBatches.length > 0);

/** R8 (mrp.md): a set needs a batch that proves one dye lot. A stock adjustment's
 *  or stock take's own number (stamped on no-PO stock, owner 2026-12-02) proves none. */
export const provesNoDyeLot = (batch: string): boolean => docBatchKind(batch) != null;

/** The pure decision. `lots` must be company 1's open lots in SELLING
 *  warehouses; `freeCap` and `poBatches` as for bindHardBoundBatches. Every
 *  line of every set gets an entry. */
export function bindHouzsSofaSets(input: {
  sets: readonly SofaSetBindSet[];
  lots: readonly BatchLot[];
  freeCap: ReadonlyMap<string, number>;
  poBatches: ReadonlySet<string>;
}): Map<string, SofaSetBind> {
  const exactKey = (wh: string, batch: string, code: string, vk: string): string => `${wh}|${batch}|${code}|${vk}`;
  const poolKey = (wh: string, batch: string, code: string, vk: string): string => `${wh}|${batch}|${code}|${canonicalVariantKey(vk)}`;
  const exact = new Map<string, number>();
  const pool = new Map<string, string[]>();
  const ownByCanonical = new Map<string, string[]>();
  const receivedAt = new Map<string, string>();
  for (const l of input.lots) {
    if (!(l.qty > 0) || !l.batchNo) continue;
    const ek = exactKey(l.warehouseId, l.batchNo, l.itemCode, l.variantKey);
    exact.set(ek, (exact.get(ek) ?? 0) + l.qty);
    const ok = poolKey(l.warehouseId, l.batchNo, l.itemCode, l.variantKey);
    const ownKeys = ownByCanonical.get(ok) ?? [];
    if (!ownKeys.includes(ek)) ownKeys.push(ek);
    ownByCanonical.set(ok, ownKeys);
    const prev = receivedAt.get(l.batchNo);
    if (prev === undefined || (l.receivedAt && l.receivedAt < prev)) receivedAt.set(l.batchNo, l.receivedAt);
    if (isBlankVariantKey(l.variantKey)) continue;
    const pk = poolKey(l.warehouseId, l.batchNo, l.itemCode, l.variantKey);
    const keys = pool.get(pk) ?? [];
    if (!keys.includes(ek)) keys.push(ek);
    pool.set(pk, keys);
  }
  const cap = new Map(input.freeCap);
  const out = new Map<string, SofaSetBind>();
  const ordered = [...input.sets].sort((a, b) =>
    compareBindPriority({ deliveryDate: a.deliveryDate, docNo: a.docNo, id: a.key }, { deliveryDate: b.deliveryDate, docNo: b.docNo, id: b.key }));
  for (const s of ordered) for (const l of s.lines) out.set(l.id, { qtyReady: 0, batchNo: null, via: null });

  const onHand = (pk: string): number => (pool.get(pk) ?? []).reduce((t, k) => t + Math.max(0, exact.get(k) ?? 0), 0);
  const covers = (set: SofaSetBindSet, batch: string): boolean => {
    const wh = set.warehouseId;
    if (!wh || set.lines.length === 0) return false;
    if (provesNoDyeLot(batch)) return false;
    const byPool = new Map<string, number>();
    const byCode = new Map<string, number>();
    for (const l of set.lines) {
      if (isBlankVariantKey(l.variantKey)) return false;
      const pk = poolKey(wh, batch, l.itemCode, l.variantKey);
      byPool.set(pk, (byPool.get(pk) ?? 0) + l.need);
      byCode.set(l.itemCode, (byCode.get(l.itemCode) ?? 0) + l.need);
    }
    for (const [pk, need] of byPool) if (onHand(pk) < need) return false;
    if (input.poBatches.has(batch)) {
      for (const [code, need] of byCode) if ((cap.get(freeBatchKey(batch, code)) ?? 0) < need) return false;
    }
    return true;
  };
  const claim = (set: SofaSetBindSet, batch: string): void => {
    const wh = set.warehouseId!;
    for (const l of set.lines) {
      let left = l.need;
      for (const k of pool.get(poolKey(wh, batch, l.itemCode, l.variantKey)) ?? []) {
        if (left <= 0) break;
        const have = exact.get(k) ?? 0;
        const t = Math.min(have, left);
        if (t <= 0) continue;
        exact.set(k, have - t);
        left -= t;
      }
      if (input.poBatches.has(batch)) {
        const ck = freeBatchKey(batch, l.itemCode);
        cap.set(ck, (cap.get(ck) ?? 0) - l.need);
      }
      out.set(l.id, { qtyReady: l.need, batchNo: batch, via: 'free' });
    }
  };

  const hard = new Set(ordered.filter(setIsHardBound).map((s) => s.key));
  for (const set of ordered) {
    if (!hard.has(set.key) || !set.warehouseId) continue;
    for (const l of set.lines) {
      let got = 0;
      let first: string | null = null;
      const ownBatches = [...new Set(l.ownBatches)].sort((a, b) =>
        (a === l.currentBatch ? -1 : b === l.currentBatch ? 1 : a.localeCompare(b, undefined, { numeric: true })));
      for (const b of ownBatches) {
        for (const k of ownByCanonical.get(poolKey(set.warehouseId, b, l.itemCode, l.variantKey)) ?? []) {
          if (got >= l.need) break;
          const have = exact.get(k) ?? 0;
          const take = Math.min(have, l.need - got);
          if (take <= 0) continue;
          exact.set(k, have - take);
          got += take;
          first ??= b;
        }
      }
      out.set(l.id, { qtyReady: got, batchNo: first, via: got > 0 ? 'own' : null });
    }
  }
  const done = new Set<string>(hard);
  for (const set of ordered) {
    if (done.has(set.key)) continue;
    const b = set.lines[0]?.currentBatch ?? null;
    if (!b || set.lines.some((l) => l.currentBatch !== b || l.heldQty < l.need)) continue;
    if (!covers(set, b)) continue;
    claim(set, b);
    done.add(set.key);
  }
  const batches = [...receivedAt.keys()].sort((a, b) =>
    (receivedAt.get(a) ?? '').localeCompare(receivedAt.get(b) ?? '') || a.localeCompare(b, undefined, { numeric: true }));
  for (const set of ordered) {
    if (done.has(set.key)) continue;
    const b = batches.find((x) => covers(set, x));
    if (b) claim(set, b);
    done.add(set.key);
  }
  return out;
}
