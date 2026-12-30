/** Why a quantity typed on a goods receipt line cannot be saved, or null. `left` is what the PO line still has to receive. */
export function receiveQtyProblem(qty: number, left: number | null): string | null {
  if (!Number.isInteger(qty)) return 'Whole numbers only: a goods receipt counts pieces.';
  if (left != null && qty > left) return `Only ${left} left to receive on this PO.`;
  return null;
}

/** Why a quantity typed to bill a goods-receipt line cannot be saved, or null. */
export function billQtyProblem(qty: number, left: number | null): string | null {
  if (!Number.isInteger(qty)) return 'Whole numbers only: an invoice line counts pieces.';
  if (left != null && qty > left) return `Only ${left} left to bill on this line.`;
  return null;
}
