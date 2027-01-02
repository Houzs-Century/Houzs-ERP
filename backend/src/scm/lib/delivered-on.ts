// ----------------------------------------------------------------------------
// delivered-on — the day a delivery reached the customer, given by the office
// together with Delivered (owner 2027-01-02, the list of deliveries whose day
// passed with nobody pressing Delivered).
//
// A press on its own says "today", right for a driver at the door. Pressed days
// later by the office it dated the delivery, and the sales invoice that follows
// it, on the day of the press: a December delivery became January's sale. So
// the office's Delivered button asks for the day, and the day goes in with the
// same write, before the invoice is raised.
// ----------------------------------------------------------------------------

import { effectiveDelivery } from '../shared/effective-delivery';
import { fmtDate } from '../shared/format';
import { loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { isRealDate } from './my-time';

/** A delivery order's dates, and the date its sales order was moved to. */
export type DueDates = {
  do_date: string | null;
  customer_delivery_date: string | null;
  amended_delivery_date: string | null;
  so_amended_delivery_date: string | null;
};

/** The day a delivery is due: its own date when it was moved by itself, else the
 *  latest of the day it was opened, the day promised to the customer and the day
 *  its sales order was moved to. */
export const dueDayOf = (d: DueDates): string | null =>
  d.amended_delivery_date ?? effectiveDelivery(d.do_date, d.customer_delivery_date, d.so_amended_delivery_date);

/** The office's "Delivered on" box: the day it opens with (null = the day it was
 *  due has passed, so a person has to say), the first and last day it takes (no
 *  first day for a delivery order opened ahead, dated after today), and the day
 *  the delivery-to-invoice flow started, null when the flow is off: no invoice
 *  follows a delivery before it. */
export type DeliveredOnBox = { day: string | null; min: string | null; max: string; invoiceFrom: string | null };

const firstDay = (doDate: string | null, today: string): string | null => (doDate && doDate <= today ? doDate : null);

export function deliveredOnBox(
  d: DueDates & { customer_delivered_date: string | null }, invoiceFrom: string | null, today: string,
): DeliveredOnBox {
  const due = dueDayOf(d);
  const late = due !== null && due < today;
  return { day: d.customer_delivered_date ?? (late ? null : today), min: firstDay(d.do_date, today), max: today, invoiceFrom };
}

/** The day sent along with Delivered, checked. `day: null` = none was sent: the
 *  delivery keeps the day it has, or takes today. */
export function readDeliveredOn(
  sent: unknown, p: { doDate: string | null; today: string; ownJobsOnly: boolean },
): { ok: true; day: string | null } | { ok: false; status: 400 | 403; error: string; reason: string } {
  if (sent == null) return { ok: true, day: null };
  if (p.ownJobsOnly) return { ok: false, status: 403, error: 'office_only', reason: 'Only the office can give the day a delivery was delivered.' };
  const refuse = (reason: string) => ({ ok: false as const, status: 400 as const, error: 'invalid_delivered_on', reason });
  if (typeof sent !== 'string' || !isRealDate(sent)) return refuse('Pick the day it was delivered.');
  if (sent > p.today) return refuse('The day it was delivered cannot be after today.');
  const min = firstDay(p.doDate, p.today);
  if (min && sent < min) return refuse(`This delivery order is dated ${fmtDate(min)}, so it cannot have been delivered before that.`);
  return { ok: true, day: sent };
}

/** The box for one delivery order: its order's moved date and the company's
 *  flow start day are read here. */
export async function loadDeliveredOnBox(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its caller
  sb: any,
  d: Omit<DueDates, 'so_amended_delivery_date'> & { customer_delivered_date: string | null; so_doc_no: string | null; company_id: number | null },
  today: string,
): Promise<{ ok: true; box: DeliveredOnBox } | { ok: false; reason: string }> {
  if (d.company_id == null) return { ok: true, box: deliveredOnBox({ ...d, so_amended_delivery_date: null }, null, today) };
  const [so, flow] = await Promise.all([
    sb.from('mfg_sales_orders').select('amended_delivery_date').eq('doc_no', d.so_doc_no ?? '').eq('company_id', d.company_id).maybeSingle(),
    loadDeliveryInvoiceFlow(sb, d.company_id),
  ]);
  if (so.error) return { ok: false, reason: so.error.message };
  if (!flow.ok) return flow;
  const moved = (so.data as { amended_delivery_date: string | null } | null)?.amended_delivery_date ?? null;
  return { ok: true, box: deliveredOnBox({ ...d, so_amended_delivery_date: moved }, flow.settings.enabled ? flow.settings.fromDate : null, today) };
}
