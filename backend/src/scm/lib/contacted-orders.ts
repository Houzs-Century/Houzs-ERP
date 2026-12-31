import { DELIVERY_DATE_JUMP_DAYS, stockClaimKey, type StockClaimOrder } from '../shared';
import { TO_SEND_POSTAGE } from './message-status-values';

/** Delivery Statuses that still mean "the customer has not been messaged". */
export const NOT_YET_CONTACTED_STATUSES = ['To Send Delivery Date', 'Not Sent (D)', 'Not Sent (A)', 'Invalid Data'] as const;
const NOT_YET_CONTACTED = new Set<string>(NOT_YET_CONTACTED_STATUSES);

/** The Delivery Status an order counts as for the stock hold: one converted to postage holds like a messaged one. */
export function contactStatusOf(o: { delivery_message_status?: string | null; postage_converted_at?: string | null } | null | undefined): string | null {
  return o?.postage_converted_at ? 'Converted to postage' : o?.delivery_message_status ?? null;
}

function statusSaysContacted(deliveryMessageStatus: string | null, postageOn: boolean): boolean {
  const s = (deliveryMessageStatus ?? '').trim();
  if (postageOn && s === TO_SEND_POSTAGE) return false;
  return s !== '' && !NOT_YET_CONTACTED.has(s);
}

function dayOf(v: string | Date | null | undefined): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = (v ?? '').trim();
  return s.length >= 10 ? s.slice(0, 10) : null;
}

function minusDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) - n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** True when Delivery Planning has messaged the order's customer (its Delivery
 *  Status has moved past "To Send Delivery Date"). Both companies (owner
 *  2026-12-17); an order with no resolved company is never held. "To Send
 *  Postage": the system sets it before anything is sent while postage by SPX is
 *  on; while it is off only staff set it, and it counts as messaged. */
export function customerMessaged(companyId: number | null, deliveryMessageStatus: string | null, postageOn: boolean): boolean {
  if (companyId == null) return false;
  return statusSaysContacted(deliveryMessageStatus, postageOn);
}

/** Owner 2026-12-15 (HC-0295): an order is locked in Pending Schedule only once
 *  its customer was contacted: the Delivery Status list `customerMessaged`
 *  uses, or a confirmed (amended) delivery date. Every company. */
export function contactedForPendingSchedule(deliveryMessageStatus: string | null, amendedDeliveryDate: string | null, postageOn: boolean): boolean {
  return statusSaysContacted(deliveryMessageStatus, postageOn) || (amendedDeliveryDate ?? '').trim() !== '';
}

/** The date an order queues by: its Delivery Date, else its Sales Exemption
 *  (else the customer delivery date), as `stockClaimKey` ranks it. */
export function queueDateOf(o: StockClaimOrder | null | undefined): string | null {
  if (!o) return null;
  return dayOf(o.amended_delivery_date) ?? dayOf(o.sales_exemption_expiry) ?? dayOf(o.customer_delivery_date);
}

/** Owner 2026-12-04, narrowed 2026-12-17: a messaged order keeps the
 *  units it holds outright once its queue date is inside the 5-day window. */
export function contactedHoldsStock(
  companyId: number | null,
  deliveryMessageStatus: string | null,
  queueDate: string | null,
  jumpUntil: string,
  postageOn: boolean,
): boolean {
  if (!customerMessaged(companyId, deliveryMessageStatus, postageOn)) return false;
  return queueDate !== null && queueDate <= jumpUntil;
}

/** Owner 2026-12-17: a messaged order dated D, still outside the 5-day
 *  window, ranks at D minus 5 days, ahead of every order on that day. Only an
 *  order due before then (it ships before D enters the window) may take its
 *  units; one due between D-5 and D may not, so the units never swing back. */
export function contactedClaimKey(
  companyId: number | null,
  o: StockClaimOrder & { delivery_message_status?: string | null; postage_converted_at?: string | null },
  jumpUntil: string,
  onDraftDo: boolean,
  postageOn: boolean,
): string | null {
  const base = stockClaimKey(o, jumpUntil, onDraftDo);
  if (onDraftDo || !customerMessaged(companyId, contactStatusOf(o), postageOn)) return base;
  const d = queueDateOf(o);
  if (d === null || d <= jumpUntil) return base;
  const from = minusDays(d, DELIVERY_DATE_JUMP_DAYS);
  return `${from <= jumpUntil ? 1 : 2}|${from}|0|0000-00-00`;
}
