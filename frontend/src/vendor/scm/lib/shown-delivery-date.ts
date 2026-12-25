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

/** The two delivery dates of a Sales Order, kept apart: the date the customer asked for, and the
 *  date Delivery Planning scheduled (null until scheduled). The quick view and the phone card label
 *  both so a reader can tell 'asked for' from 'scheduled'; the list column still shows
 *  `shownDeliveryDate` (owner decision, PR 6299). */
export function splitDeliveryDates(row: {
  amended_delivery_date?: string | null;
  customer_delivery_date: string | null;
}): { customer: string | null; scheduled: string | null } {
  const amended = (row.amended_delivery_date ?? '').trim();
  return { customer: row.customer_delivery_date, scheduled: amended !== '' ? amended : null };
}
