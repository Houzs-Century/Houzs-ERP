import { mytDayOfValue } from './dates';
import { effectiveDelivery } from '../../shared/effective-delivery';

/** UI label of `customer_deliver_by_date` / `customerDeliverByDate`. */
export const DELIVER_BEFORE_LABEL = 'Deliver Before';

/** Hover text on a Deliver Before value shown in red. */
export const DELIVER_BEFORE_LATE_TITLE = 'The planned delivery date is after the date the customer needs it by';

/** True when the planned delivery day is strictly after Deliver Before. Same day,
 *  earlier, or either date missing is not late. Display only. */
export function isAfterDeliverBefore(planned: string | null | undefined, deliverBefore: string | null | undefined): boolean {
  const p = mytDayOfValue(planned ?? null);
  const d = mytDayOfValue(deliverBefore ?? null);
  return p != null && d != null && p > d;
}

export type PoHeaderDates = {
  expected_at?: string | null;
  supplier_delivery_date_2?: string | null;
  supplier_delivery_date_3?: string | null;
  supplier_delivery_date_4?: string | null;
  customer_deliver_by_date?: string | null;
};

export type PoLineDates = {
  delivery_date?: string | null;
  supplier_delivery_date_2?: string | null;
  supplier_delivery_date_3?: string | null;
  supplier_delivery_date_4?: string | null;
  so_deliver_by_date?: string | null;
};

/** A PO line's planned delivery: its own dates, else the header's (effectiveDelivery). */
export function poLinePlannedDelivery(line: PoLineDates, header: PoHeaderDates): string | null {
  return effectiveDelivery(line.delivery_date, line.supplier_delivery_date_2, line.supplier_delivery_date_3, line.supplier_delivery_date_4)
    ?? effectiveDelivery(header.expected_at, header.supplier_delivery_date_2, header.supplier_delivery_date_3, header.supplier_delivery_date_4);
}

/** A PO line's Deliver Before reads red when the line is planned after it. */
export function poLineDeliverBeforeLate(line: PoLineDates, header: PoHeaderDates): boolean {
  return isAfterDeliverBefore(poLinePlannedDelivery(line, header), line.so_deliver_by_date);
}

/** The PO header's Deliver Before reads red when any line is red, or the header
 *  date is after the earliest Deliver Before. */
export function poHeaderDeliverBeforeLate(header: PoHeaderDates, lines: readonly PoLineDates[]): boolean {
  const headerPlanned = effectiveDelivery(header.expected_at, header.supplier_delivery_date_2, header.supplier_delivery_date_3, header.supplier_delivery_date_4);
  return isAfterDeliverBefore(headerPlanned, header.customer_deliver_by_date)
    || lines.some((l) => poLineDeliverBeforeLate(l, header));
}
