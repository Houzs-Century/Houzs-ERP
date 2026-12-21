// ----------------------------------------------------------------------------
// delivery-arrival — has a delivery reached the customer, and on which day?
//
// Somebody marked it (SIGNED / DELIVERED, or a customer delivered date), or it
// is a LOCAL one whose day has passed with a driver on it (owner 2026-10-27:
// 到日子 + 有 DO + 有司机 = 已送达). The one-day lag (a delivery on day D reads
// delivered from D+1) is intended: "今天以前的日期 = 已送货".
//
// East Malaysia (Sabah / Sarawak / Labuan) and Singapore count only when marked:
// their do_date is a ship-out date and their real delivered signal is the HC
// Delivery sheet ("Done Delivered"), synced separately.
//
// Read by the daily delivered sweep (deliver-due-shipped.ts), which moves the
// order, and by the final invoice (final-invoice-plan.ts), which bills it.
// ----------------------------------------------------------------------------

import { doHasArrived } from '../shared/do-shipped-states';
import { mytDateOf } from './my-time';
import { chunkIn } from './paginate-all';

/** East Malaysia + Singapore are excluded: do_date is their ship-out date, not a
 *  delivery; their delivered signal is the HC Delivery sheet. Everything else is
 *  LOCAL and read on the date + driver rule. */
export function isLocalDeliveryGeography(state: string | null, country: string | null): boolean {
  if ((country ?? '').trim().toLowerCase() === 'singapore') return false;
  const s = (state ?? '').trim().toLowerCase();
  return !(s === 'sabah' || s === 'sarawak' || s === 'labuan');
}

/** A SHIPPED order is DELIVERED once its DO's delivery date has PASSED (strictly
 *  before today, Malaysia) AND a driver is on it — 到日子 + 有司机. */
export function isShippedOrderDeliveredNow(input: {
  doDate: string | null;
  today: string;
  hasDriver: boolean;
}): boolean {
  const d = (input.doDate ?? '').slice(0, 10);
  return !!d && d < input.today && input.hasDriver;
}

/** Did somebody mark this delivery delivered: the driver, the office, or the sheet? */
export const markedDelivered = (d: { status: string | null; customer_delivered_date: string | null }): boolean =>
  doHasArrived(d.status) || !!d.customer_delivered_date;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A delivery's four dates, as `delivery_orders` carries them. */
export type DeliveryDates = {
  do_date: string | null; customer_delivery_date: string | null; delivered_at: string | null; customer_delivered_date: string | null;
};

/** The day a delivery was marked delivered: the day its driver or the office gave, else the day it was marked. */
export const deliveredDayOf = (d: Pick<DeliveryDates, 'delivered_at' | 'customer_delivered_date'>): string | null => {
  const day = (d.customer_delivered_date ?? '').slice(0, 10);
  if (DAY_RE.test(day)) return day;
  return d.delivered_at ? mytDateOf(d.delivered_at) : null;
};

/** The day a delivery counts on in the books: the day it was marked delivered;
    one nobody marked takes the later of its delivery-order date and the date
    promised to the customer. Never a day still to come. */
export const deliveryBookDay = (d: DeliveryDates, today: string): string | null => {
  const planned = [d.do_date, d.customer_delivery_date].map((v) => String(v ?? '').slice(0, 10)).filter((v) => DAY_RE.test(v)).sort();
  const day = deliveredDayOf(d) ?? planned.at(-1) ?? null;
  return day && day > today ? today : day;
};

type CrewRow = { do_id: string; driver_1_id: string | null; driver_2_id: string | null; driver_1_name: string | null; driver_2_name: string | null };

const crewHasDriver = (c: CrewRow): boolean =>
  !!(c.driver_1_id || c.driver_2_id || (c.driver_1_name ?? '').trim() || (c.driver_2_name ?? '').trim());

/** Which of these deliveries have a driver: on the delivery itself, or on its crew. */
export async function deliveriesWithDriver(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its two callers
  sb: any,
  companyId: number,
  dos: ReadonlyArray<{ id: string; driver_id: string | null }>,
): Promise<{ ok: true; ids: Set<string> } | { ok: false; reason: string }> {
  const crew = await chunkIn<CrewRow>(dos.filter((d) => !d.driver_id).map((d) => d.id), (part, from, to) => sb
    .from('delivery_order_crew')
    .select('do_id, driver_1_id, driver_2_id, driver_1_name, driver_2_name')
    .eq('company_id', companyId)
    .in('do_id', part)
    .order('do_id')
    .range(from, to));
  if (crew.error) return { ok: false, reason: `crew of company ${companyId}: ${crew.error.message}` };
  return { ok: true, ids: new Set([...dos.filter((d) => d.driver_id).map((d) => d.id), ...crew.data.filter(crewHasDriver).map((c) => c.do_id)]) };
}
