/** The share of a PO line's discount that belongs to the pieces being received. */
export const poDiscountForQty = (line: { qty: number; discountSen: number }, receiveQty: number): number =>
  line.qty > 0 ? Math.round((line.discountSen * Math.min(receiveQty, line.qty)) / line.qty) : 0;
