// ----------------------------------------------------------------------------
// delivery-invoice-flow — when a delivered order becomes its sales invoice
// (owner 2026-12-08, "DO auto to sales invoice").
//
// His rules, in his words:
//   - 「如果他们按 delivered 完成了，就开 sales invoice」: the driver's Delivered,
//     with at least one photo, is the sale.
//   - 「如果说有问题就不 sales invoice」 / 「丢给 operation 的人决定」: a Problem
//     does not deliver; the order's invoice waits until Operation counts it
//     delivered, or the service case opened for it is closed.
//   - 「整张送完才开一张 sales invoice」: one invoice per order, once every
//     priced line is delivered. A free pillow or protector does not hold it and
//     goes on it as to follow; a free mattress, bed frame or sofa is waited for
//     (owner 2026-12-21).
//   - 「到时候我确定几时启动才启动」: the whole flow is off per company until
//     it is switched on with a start date. Off = the old trigger, unchanged.
//   - An invoice a person cancelled is not raised again by itself
//     (owner 2026-12-16): Finance bills it again, or the goods are delivered again.
//
// Pure rules only: the reads and the invoice write live in
// delivery-invoice-run.ts, so every rule here is tested without a database.
// ----------------------------------------------------------------------------

import { doHasArrived } from '../shared/do-shipped-states';
import { isServiceLine } from '../shared/service-sku';
import { normCategory } from './so-readiness';

/** The per-company switch (scm.acc_company_settings). */
export type DeliveryInvoiceFlowSettings = { enabled: boolean; fromDate: string | null };

/** Is the flow on for a delivery that happened on `day` (YYYY-MM-DD)? A switch
 *  with no start date is not on: the start date is what he picks. */
export function flowActiveOn(settings: DeliveryInvoiceFlowSettings | null, day: string | null): boolean {
  if (!settings || !settings.enabled || !settings.fromDate || !day) return false;
  return day >= settings.fromDate;
}

/** Is the flow on for the company at all (any day)? */
export function flowSwitchedOn(settings: DeliveryInvoiceFlowSettings | null): boolean {
  return !!settings && settings.enabled && !!settings.fromDate;
}

/** How Operation closed a held delivery. */
export type HoldResolution = 'counted' | 'rescheduled' | 'case_closed';

/** One delivery order of the order, as the invoice rule reads it.
 *  `photoCount`: proof-of-delivery photos. `deliveredDay`: the day the goods
 *  reached the customer (customer_delivered_date, else the MYT day of
 *  delivered_at). `openHold`: an unresolved Problem holds it. `settledBy` /
 *  `settledDay`: Operation's latest settling of a Problem on it and that day
 *  (the service case's close day for case_closed). `invoiced`: already on a
 *  live sales invoice. */
export type DoForInvoice = {
  id: string;
  status: string | null;
  photoCount: number;
  deliveredDay: string | null;
  openHold: boolean;
  settledBy: HoldResolution | null;
  settledDay: string | null;
  invoiced: boolean;
};

/** The day this delivery counts toward the order's invoice, or null when it
 *  does not count (not delivered, held, or delivered with no photo and never
 *  counted by Operation). A case-closed delivery counts from the close day. */
export function doReadyDay(d: DoForInvoice): string | null {
  if (!doHasArrived(d.status)) return null;
  if (d.openHold) return null;
  const settled = d.settledBy === 'counted' || d.settledBy === 'case_closed';
  if (d.photoCount <= 0 && !settled) return null;
  if (d.settledBy === 'case_closed') return d.settledDay ?? d.deliveredDay;
  return d.deliveredDay;
}

export type SoLineForInvoice = {
  id: string; qty: number; totalSen: number; cancelled: boolean; itemGroup: string | null; itemCode: string | null;
};

const liveLines = (soLines: readonly SoLineForInvoice[]): SoLineForInvoice[] => soLines.filter((l) => !l.cancelled && l.qty > 0);

/** The order lines an invoice is for: the priced ones, or every live line when
 *  the order is free throughout. */
export function linesToBill(soLines: readonly SoLineForInvoice[]): SoLineForInvoice[] {
  const live = liveLines(soLines);
  return live.some((l) => l.totalSen > 0) ? live.filter((l) => l.totalSen > 0) : live;
}

/** A pillow, a protector: goods small enough to follow the invoice. */
export const isSmallGoods = (l: Pick<SoLineForInvoice, 'itemGroup' | 'itemCode'>): boolean =>
  !isServiceLine(l) && normCategory(l.itemGroup) === 'ACCESSORY';

const isSmallGift = (l: SoLineForInvoice): boolean => l.totalSen <= 0 && isSmallGoods(l);

/** The order lines whose delivery the invoice waits for: the ones it is for,
 *  and any free goods that are not small. */
export function linesToWaitFor(soLines: readonly SoLineForInvoice[]): SoLineForInvoice[] {
  const billed = new Set(linesToBill(soLines));
  return liveLines(soLines).filter((l) => billed.has(l) || !(isServiceLine(l) || isSmallGift(l)));
}

/** A free gift the invoice lists before it is delivered: the order line, and how many are still owed. */
export type GiftToFollow = { soItemId: string; qty: number };

/** The small gifts the order still owes once its invoice is raised. `listed`:
 *  pieces of each order line the invoice's deliveries carry, or an earlier
 *  invoice already does. */
export function giftsToFollow(soLines: readonly SoLineForInvoice[], listed: ReadonlyMap<string, number>): GiftToFollow[] {
  return liveLines(soLines).filter(isSmallGift)
    .map((l) => ({ soItemId: l.id, qty: l.qty - (listed.get(l.id) ?? 0) }))
    .filter((g) => g.qty > 0);
}

export type DoLineForInvoice = { doId: string; soItemId: string | null; qty: number };
export type ReturnLineForInvoice = { soItemId: string | null; qty: number };

/** Every order line the invoice waits for (linesToWaitFor) is covered by
 *  deliveries that count, net of what came back. An order that is free
 *  throughout (a replacement at RM 0) needs every line delivered. */
export function orderReadyToInvoice(
  soLines: readonly SoLineForInvoice[],
  doLines: readonly DoLineForInvoice[],
  returnLines: readonly ReturnLineForInvoice[],
  readyDoIds: ReadonlySet<string>,
): boolean {
  const awaited = linesToWaitFor(soLines);
  if (awaited.length === 0) return false;
  const net = new Map<string, number>();
  for (const d of doLines) {
    if (!d.soItemId || !readyDoIds.has(d.doId)) continue;
    net.set(d.soItemId, (net.get(d.soItemId) ?? 0) + (Number(d.qty) || 0));
  }
  for (const r of returnLines) {
    if (!r.soItemId) continue;
    net.set(r.soItemId, (net.get(r.soItemId) ?? 0) - (Number(r.qty) || 0));
  }
  return awaited.every((l) => (net.get(l.id) ?? 0) >= l.qty);
}

/** The day an order's invoice carries: the day the last of the goods it
 *  charges for was delivered. A free gift sent later does not move the sale
 *  (owner 2026-12-21); with nothing charged, the last day of them all. */
export function invoiceDayOf(deliveries: ReadonlyArray<{ day: string | null; charged: boolean }>): string | null {
  const charged = deliveries.filter((d) => d.charged);
  return (charged.length > 0 ? charged : deliveries)
    .reduce<string | null>((last, d) => (d.day && (!last || d.day > last) ? d.day : last), null);
}

export type InvoicePlan =
  | { invoice: true; doIds: string[]; invoiceDate: string }
  | { invoice: false; why: 'flow_off' | 'nothing_new' | 'not_all_delivered' | 'held' };

/** The whole decision for one order: which deliveries go on its invoice and
 *  the invoice's date (invoiceDayOf). Deliveries already
 *  invoiced are not billed again; a delivery that does not count yet (an
 *  undelivered gift DO) stays off the invoice. */
export function planOrderInvoice(p: {
  settings: DeliveryInvoiceFlowSettings | null;
  dos: readonly DoForInvoice[];
  soLines: readonly SoLineForInvoice[];
  doLines: readonly DoLineForInvoice[];
  returnLines: readonly ReturnLineForInvoice[];
}): InvoicePlan {
  const ready = new Map<string, string>();
  for (const d of p.dos) {
    const day = doReadyDay(d);
    if (day) ready.set(d.id, day);
  }
  const fresh = p.dos.filter((d) => !d.invoiced && ready.has(d.id));
  if (fresh.length === 0) {
    return { invoice: false, why: p.dos.some((d) => d.openHold) ? 'held' : 'nothing_new' };
  }
  const toBill = new Set(linesToBill(p.soLines).map((l) => l.id));
  const charging = new Set(p.doLines.filter((l) => l.soItemId && toBill.has(l.soItemId)).map((l) => l.doId));
  const invoiceDate = invoiceDayOf(fresh.map((d) => ({ day: ready.get(d.id) ?? null, charged: charging.has(d.id) })));
  if (!invoiceDate || !flowActiveOn(p.settings, invoiceDate)) return { invoice: false, why: 'flow_off' };
  if (p.dos.some((d) => d.openHold)) return { invoice: false, why: 'held' };
  if (!orderReadyToInvoice(p.soLines, p.doLines, p.returnLines, new Set(ready.keys()))) {
    return { invoice: false, why: 'not_all_delivered' };
  }
  return { invoice: true, doIds: fresh.map((d) => d.id), invoiceDate };
}

/** One delivery the plan is about to bill. `countedAt`: the moment it last
 *  came to count (delivered, or Operation's later settling of its Problem).
 *  `cancelledAt`: when a sales invoice carrying it was last cancelled, null =
 *  never. `bringsPriced`: a line the invoice is for is still to bill on it. */
export type DeliveryToBill = { countedAt: string | null; cancelledAt: string | null; bringsPriced: boolean };

/** Is this invoice Finance's to raise? Yes when a person cancelled the invoice
 *  of one of its deliveries after the goods arrived, and nothing was delivered
 *  since: no cancelled delivery was undone and delivered again, and no other
 *  delivery brings a priced line. A free gift sent later does not bring the
 *  cancelled invoice back. */
export function leftToFinance(deliveries: readonly DeliveryToBill[]): boolean {
  const takenBack = (d: DeliveryToBill): boolean =>
    d.cancelledAt != null && !(d.countedAt != null && Date.parse(d.cancelledAt) < Date.parse(d.countedAt));
  return deliveries.some(takenBack) && !deliveries.some((d) => d.bringsPriced && !takenBack(d));
}
