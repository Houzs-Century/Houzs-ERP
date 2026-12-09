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
//     priced line is delivered; a free (RM 0) line does not hold it.
//   - 「到时候我确定几时启动才启动」: the whole flow is off per company until
//     it is switched on with a start date. Off = the old trigger, unchanged.
//
// Pure rules only: the reads and the invoice write live in
// delivery-invoice-run.ts, so every rule here is tested without a database.
// ----------------------------------------------------------------------------

import { doHasArrived } from '../shared/do-shipped-states';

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

/** One delivery order of the order, as the invoice rule reads it. */
export type DoForInvoice = {
  id: string;
  status: string | null;
  /** Proof-of-delivery photos on the DO. */
  photoCount: number;
  /** The day the goods reached the customer (customer_delivered_date, else the
   *  MYT day of delivered_at). */
  deliveredDay: string | null;
  /** An unresolved Problem holds this delivery. */
  openHold: boolean;
  /** Operation's latest settling of a Problem on this DO, if any. */
  settledBy: HoldResolution | null;
  /** The day of that settling (the service case's close day for case_closed). */
  settledDay: string | null;
  /** Already on a live sales invoice. */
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

export type SoLineForInvoice = { id: string; qty: number; totalSen: number; cancelled: boolean };
export type DoLineForInvoice = { doId: string; soItemId: string | null; qty: number };
export type ReturnLineForInvoice = { soItemId: string | null; qty: number };

/** Every priced, live order line is covered by deliveries that count, net of
 *  what came back. RM 0 lines (gifts) never hold the order. An order that is
 *  free throughout (a replacement at RM 0) needs every line delivered. */
export function orderReadyToInvoice(
  soLines: readonly SoLineForInvoice[],
  doLines: readonly DoLineForInvoice[],
  returnLines: readonly ReturnLineForInvoice[],
  readyDoIds: ReadonlySet<string>,
): boolean {
  const live = soLines.filter((l) => !l.cancelled && l.qty > 0);
  const priced = live.some((l) => l.totalSen > 0) ? live.filter((l) => l.totalSen > 0) : live;
  if (priced.length === 0) return false;
  const net = new Map<string, number>();
  for (const d of doLines) {
    if (!d.soItemId || !readyDoIds.has(d.doId)) continue;
    net.set(d.soItemId, (net.get(d.soItemId) ?? 0) + (Number(d.qty) || 0));
  }
  for (const r of returnLines) {
    if (!r.soItemId) continue;
    net.set(r.soItemId, (net.get(r.soItemId) ?? 0) - (Number(r.qty) || 0));
  }
  return priced.every((l) => (net.get(l.id) ?? 0) >= l.qty);
}

export type InvoicePlan =
  | { invoice: true; doIds: string[]; invoiceDate: string }
  | { invoice: false; why: 'flow_off' | 'nothing_new' | 'not_all_delivered' | 'held' };

/** The whole decision for one order: which deliveries go on its invoice and
 *  the invoice's date (the latest day among them). Deliveries already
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
  const days = fresh.map((d) => ready.get(d.id) as string);
  const invoiceDate = days.reduce((a, b) => (b > a ? b : a));
  if (!flowActiveOn(p.settings, invoiceDate)) return { invoice: false, why: 'flow_off' };
  if (p.dos.some((d) => d.openHold)) return { invoice: false, why: 'held' };
  if (!orderReadyToInvoice(p.soLines, p.doLines, p.returnLines, new Set(ready.keys()))) {
    return { invoice: false, why: 'not_all_delivered' };
  }
  return { invoice: true, doIds: fresh.map((d) => d.id), invoiceDate };
}
