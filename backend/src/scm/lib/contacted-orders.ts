import { HARD_BOUND_COMPANY_ID } from './binding-mode';

const NOT_YET_CONTACTED = new Set(['To Send Delivery Date', 'Not Sent (D)', 'Not Sent (A)', 'Invalid Data']);

/** Owner 2026-12-04: goods go by delivery date, except a Houzs order whose
 *  customer Delivery Planning has already messaged (its Delivery Status has
 *  moved past "To Send Delivery Date") keeps the units it holds. */
export function customerContacted(companyId: number | null, deliveryMessageStatus: string | null): boolean {
  if (companyId !== HARD_BOUND_COMPANY_ID) return false;
  const s = (deliveryMessageStatus ?? '').trim();
  return s !== '' && !NOT_YET_CONTACTED.has(s);
}
