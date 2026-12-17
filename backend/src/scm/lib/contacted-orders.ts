import { HARD_BOUND_COMPANY_ID } from './binding-mode';

/** Delivery Statuses that still mean "the customer has not been messaged". */
export const NOT_YET_CONTACTED_STATUSES = ['To Send Delivery Date', 'Not Sent (D)', 'Not Sent (A)', 'Invalid Data'] as const;
const NOT_YET_CONTACTED = new Set<string>(NOT_YET_CONTACTED_STATUSES);

function statusSaysContacted(deliveryMessageStatus: string | null): boolean {
  const s = (deliveryMessageStatus ?? '').trim();
  return s !== '' && !NOT_YET_CONTACTED.has(s);
}

/** Owner 2026-12-04: goods go by delivery date, except a Houzs order whose
 *  customer Delivery Planning has already messaged (its Delivery Status has
 *  moved past "To Send Delivery Date") keeps the units it holds. */
export function customerContacted(companyId: number | null, deliveryMessageStatus: string | null): boolean {
  if (companyId !== HARD_BOUND_COMPANY_ID) return false;
  return statusSaysContacted(deliveryMessageStatus);
}

/** Owner 2026-12-15 (HC-0295): an order is locked in Pending Schedule only once
 *  its customer was contacted: the Delivery Status list `customerContacted`
 *  uses, or a confirmed (amended) delivery date. Every company, not only Houzs. */
export function contactedForPendingSchedule(deliveryMessageStatus: string | null, amendedDeliveryDate: string | null): boolean {
  return statusSaysContacted(deliveryMessageStatus) || (amendedDeliveryDate ?? '').trim() !== '';
}
