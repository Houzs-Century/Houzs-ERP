/** The delivery date a Sales Order list shows: the date Delivery Planning scheduled
 *  (amended_delivery_date), else the customer's original date. Same rule as the
 *  board's effective date (amended ?? customer); the customer date is never overwritten. */
export function shownDeliveryDate(row: {
  amended_delivery_date?: string | null;
  customer_delivery_date: string | null;
}): string | null {
  const amended = (row.amended_delivery_date ?? '').trim();
  return amended !== '' ? amended : row.customer_delivery_date;
}
