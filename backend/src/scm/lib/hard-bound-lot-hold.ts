import { DINING_BOUND_COMPANY_ID, HARD_BOUND_COMPANY_ID } from './binding-mode';

/** One live hard-bound sales line holding a PO line's receipt. Pure mirror of
 *  scm.fn_hard_bound_held_qty (20261204T1200_scm_hard_bound_no_steal.sql,
 *  HC-SO-2610-175; company 2 from 20261217T1710_scm_c2_bound_no_steal.sql), pinned by
 *  tests/hardBoundNoStealLockstep.test.ts. The caller (or the SQL) has already kept
 *  only live lines (not cancelled, order not CANCELLED / CLOSED) that
 *  isBoundLineForCompany binds. */
export type BatchHolder = {
  batchNo: string;
  itemCode: string;
  poItemId: string;
  receivedQty: number;
  soDocNo: string;
  owedQty: number;
};

/** Units of `batchNo` / `itemCode` held by lines of orders other than `ownSoDocNos`. */
export function heldElsewhereQty(
  holders: ReadonlyArray<BatchHolder>,
  batchNo: string,
  itemCode: string,
  ownSoDocNos: ReadonlyArray<string>,
): number {
  const own = new Set(ownSoDocNos);
  const byPoLine = new Map<string, { received: number; held: number }>();
  for (const h of holders) {
    if (h.batchNo !== batchNo || h.itemCode !== itemCode || own.has(h.soDocNo)) continue;
    if (!(h.receivedQty > 0)) continue;
    const cur = byPoLine.get(h.poItemId) ?? { received: h.receivedQty, held: 0 };
    cur.received = Math.max(cur.received, h.receivedQty);
    cur.held += Math.max(0, h.owedQty);
    byPoLine.set(h.poItemId, cur);
  }
  let total = 0;
  for (const v of byPoLine.values()) total += Math.min(v.held, v.received);
  return total;
}

/** Companies whose batched lots the no-steal guard holds (owner 2026-12-17: 2990 too). */
export const GUARDED_COMPANIES: ReadonlySet<number> = new Set([HARD_BOUND_COMPANY_ID, DINING_BOUND_COMPANY_ID]);

export type HoldLot = { lotId: string; batchNo?: string | null; qtyRemaining: number };

/** The guard a consumer runs under: the lots' company, the live holders of the
 *  batches in play, and the sales orders of the document doing the taking. */
export type HoldGuard = {
  companyId: number | null;
  holders: ReadonlyArray<BatchHolder>;
  ownSoDocNos: ReadonlyArray<string>;
};

/** Pure mirror of scm.fn_hard_bound_lot_free_qty. What `lot` may give, given every open lot of its bucket (`bucketLots`, current
 *  balances, `lot` included). No guard, company other than 1 or 2, or no batch: all of it. */
export function lotFreeQty(
  lot: HoldLot,
  bucketLots: ReadonlyArray<HoldLot>,
  itemCode: string,
  guard: HoldGuard | null,
): number {
  const qty = Math.max(0, lot.qtyRemaining);
  if (qty <= 0) return 0;
  const batch = lot.batchNo || null;
  if (!guard || !GUARDED_COMPANIES.has(guard.companyId ?? 0) || !batch) return qty;
  const held = heldElsewhereQty(guard.holders, batch, itemCode, guard.ownSoDocNos);
  if (held <= 0) return qty;
  let onHand = 0;
  for (const l of bucketLots) if ((l.batchNo || null) === batch && l.qtyRemaining > 0) onHand += l.qtyRemaining;
  return Math.min(qty, Math.max(0, onHand - held));
}
