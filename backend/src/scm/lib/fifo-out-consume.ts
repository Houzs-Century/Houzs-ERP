
import { lotFreeQty, type HoldGuard } from './hard-bound-lot-hold';

/** One open FIFO lot for a single (warehouse, product, variant) bucket. The
 *  caller has already filtered to the OUT's warehouse + item_code + variant_key
 *  (both consumers key on all three); batchNo is what the exact-batch pass keys on. */
export type OutLot = {
  lotId: string;
  receivedAt: string;
  qtyRemaining: number;
  unitCostSen: number;
  batchNo: string | null;
};

export type OutConsumeResult = {
  totalCostSen: number;
  unitCostSen: number;
  qtyShort: number;
  qtyConsumed: number;
  lotsAfter: OutLot[];
  usedFallback: boolean;
};

function fifo(a: OutLot, b: OutLot): number {
  if (a.receivedAt !== b.receivedAt) return a.receivedAt < b.receivedAt ? -1 : 1;
  return a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0;
}

/** The ship guard of a company-1 DO OUT (20261204T1200): its plain-FIFO pass
 *  takes a lot only up to lotFreeQty. `itemCode` is the bucket's. */
export type OutHoldGuard = HoldGuard & { itemCode: string };

function consume(lots: OutLot[], need: number, batchNo: string | null, guard: OutHoldGuard | null): { cost: number; taken: number } {
  let remaining = need;
  let cost = 0;
  let taken = 0;
  for (const lot of lots) {
    if (remaining <= 0) break;
    if (lot.qtyRemaining <= 0) continue;
    if (batchNo !== null && lot.batchNo !== batchNo) continue;
    const free = guard ? lotFreeQty(lot, lots, guard.itemCode, guard) : lot.qtyRemaining;
    const take = Math.min(free, remaining);
    if (take <= 0) continue;
    lot.qtyRemaining -= take;
    cost += take * lot.unitCostSen;
    taken += take;
    remaining -= take;
  }
  return { cost, taken };
}

/**
 * Model fn_inventory_movement_fifo's OUT branch for one OUT of `qty` units with an
 * optional dye-lot `batchNo`, against the bucket's open `lots`.
 *
 *   - batchNo != null → exact-batch consume (fn_consume_fifo_batch); if it shorts,
 *     the 0195 fallback consumes the residual via plain product+variant FIFO
 *     (fn_consume_fifo, any batch).
 *   - batchNo == null → plain product+variant FIFO only (unchanged pre/post 0195).
 *   - guard != null (a company-1 DO OUT, 20261204T1200): the plain pass is
 *     fn_consume_fifo_unheld: a lot another sales order's live hard binding holds
 *     gives only its free qty. The exact-batch pass is unchanged. null for every
 *     other OUT (company 2, non-DO).
 *
 * qty is a positive count (the OUT stores it positive; the trigger uses ABS()).
 */
export function planOutConsume(qty: number, batchNo: string | null, lots: OutLot[], guard: OutHoldGuard | null): OutConsumeResult {
  const absQty = Math.abs(qty);
  const lotsAfter = lots.map((l) => ({ ...l })).sort(fifo);

  let cost = 0;
  let short = absQty;
  let usedFallback = false;

  if (batchNo !== null) {
    const batchPass = consume(lotsAfter, absQty, batchNo, null);
    cost += batchPass.cost;
    short = absQty - batchPass.taken;
    if (short > 0) {
      usedFallback = true;
      const plainPass = consume(lotsAfter, short, null, guard);
      cost += plainPass.cost;
      short -= plainPass.taken;
    }
  } else {
    const plainPass = consume(lotsAfter, absQty, null, guard);
    cost += plainPass.cost;
    short = absQty - plainPass.taken;
  }

  const qtyConsumed = absQty - short;
  return {
    totalCostSen: cost,
    unitCostSen: absQty > 0 ? Math.trunc(cost / absQty) : 0,
    qtyShort: short,
    qtyConsumed,
    lotsAfter,
    usedFallback,
  };
}
