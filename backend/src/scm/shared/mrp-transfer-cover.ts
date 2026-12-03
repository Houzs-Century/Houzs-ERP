// mrp-transfer-cover — how much of each short Sales-Order line an accepted MRP
// stock-transfer suggestion covers (owner 2026-12-03, 3A: units a transfer
// brings are taken out of Proceed PO; only the rest is ordered). The moved
// units serve the short lines in the order MRP serves demand: earliest
// delivery first, undated last, then SO number.
// The browser copy in frontend/src/vendor/shared must stay byte-identical.

export interface TransferCoverLine {
  soItemId: string;
  soDocNo: string;
  deliveryDate: string | null;
  shortageQty: number;
}

const byDelivery = (a: TransferCoverLine, b: TransferCoverLine): number => {
  if (a.deliveryDate !== b.deliveryDate) {
    if (a.deliveryDate === null) return 1;
    if (b.deliveryDate === null) return -1;
    return a.deliveryDate < b.deliveryDate ? -1 : 1;
  }
  return a.soDocNo.localeCompare(b.soDocNo) || a.soItemId.localeCompare(b.soItemId);
};

/** soItemId -> units of its shortage that `movedQty` covers. Lines not
 *  reached are absent. Never covers more than a line's shortage. */
export function coverShortLines(lines: readonly TransferCoverLine[], movedQty: number): Map<string, number> {
  const out = new Map<string, number>();
  let left = Math.max(0, Math.floor(movedQty));
  for (const l of [...lines].sort(byDelivery)) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, Math.floor(l.shortageQty)));
    if (take <= 0) continue;
    out.set(l.soItemId, (out.get(l.soItemId) ?? 0) + take);
    left -= take;
  }
  return out;
}

/** What Proceed PO still orders for a line once transfers cover `covered`. */
export function qtyLeftToOrder(shortageQty: number, covered: number): number {
  return Math.max(0, Math.floor(shortageQty) - Math.max(0, Math.floor(covered)));
}
