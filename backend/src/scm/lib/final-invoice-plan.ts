// ----------------------------------------------------------------------------
// final-invoice-plan — is an order's final invoice due, and what goes on it?
//
// The owner's rules (2026-12-21, on top of 「整张送完才开一张 sales invoice」):
//   - The invoice is due the day everything the order charges for has reached
//     the customer. A free pillow or protector still owed does not hold it: it
//     is on the invoice at RM 0, marked to follow, and its own delivery later
//     needs no invoice. A free mattress, bed frame or sofa is waited for.
//   - "Already invoiced" means no charged line is left. An order whose first
//     invoice was for its gift alone, or missed a line, gets the rest. Goods
//     sent again for ones that came back are charged again only once those are
//     credited.
//   - Every free piece delivered is on an invoice (「补开」, 2026-12-22): one that
//     reached the customer after the order was billed, and that no invoice
//     lists as to follow, gets an invoice of its own at RM 0. The pieces listed
//     cover a gift's delivery lines in the order of their ids, as
//     do-line-remaining.ts settles them.
//   - What left before the company's books start was AutoCount's sale.
//   - Where a person may have meant it, the order is left to that person: the
//     amounts disagree, an invoice was cancelled, or one is being drafted.
//
// loadOrderBilling reads, for any number of orders at once; finalInvoicePlan
// decides, and reads nothing. auto-final-invoice.ts raises the invoice.
// ----------------------------------------------------------------------------

import { loadBooksOpening } from '../../acc/books-opening';
import { chunkIn, inList } from './paginate-all';
import {
  deliveredDayOf, deliveriesWithDriver, deliveryBookDay, isLocalDeliveryGeography, isShippedOrderDeliveredNow, markedDelivered, plannedDayOf,
  type DeliveryDates,
} from './delivery-arrival';
import {
  giftsToFollow, invoiceDayOf, isSmallGoods, leftToFinance, linesToWaitFor, type GiftToFollow, type SoLineForInvoice,
} from './delivery-invoice-flow';
import { creditedForReturns } from './cn-from-return';
import { cancelTimesOf, latestOf } from './delivery-invoice-run';
import { doLineConsumed, siTransferRefusal } from './do-line-remaining';
import { toFollowOnInvoices } from './gifts-to-follow';
import { absorbsOrderDeposit } from './si-order-deposit';
import { isServiceLine } from '../shared/service-sku';
import { lineDiscountShare } from '../shared/line-discount-share';
import { SO_DELIVERED_OR_BEYOND, SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { soDisplayTotalSen, soPaidInputsOf } from '../shared/so-outstanding';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

/** One live delivery. `ours`: made in the ERP, not carried over from AutoCount.
 *  `dayPassed`: the day it was planned for is over. `countedAt`: the moment it
 *  came to count, when it was marked or its day began; null = not known, or that
 *  day is still to come. `day`: the day it counts on in the books.
 *  `beforeBooks`: that day is before the company's books start. */
export type BillingDelivery = {
  id: string; ours: boolean; arrived: boolean; dayPassed: boolean; countedAt: string | null; day: string | null; beforeBooks: boolean;
};

/** One line of a live delivery. `charged`: it, or its order line, costs money.
 *  `service`: a service, not goods. `left`: pieces on no invoice and not
 *  returned; `leftSen`: what those charge.
 *  `sold`: pieces billed and not credited, whether or not they came back: those
 *  on an invoice, or all of a delivery from before the books start; `soldSen`:
 *  what those charge; `creditedSen`: what credit notes gave back for those that
 *  came back. `cancelledAt`: when an invoice it was on, or one typed for the
 *  order without a delivery, was last cancelled, null = never. */
export type BillingLine = {
  doItemId: string; deliveryId: string; soItemId: string | null; charged: boolean; service: boolean; qty: number; invoiced: number; returned: number;
  left: number; leftSen: number; sold: number; soldSen: number; creditedSen: number; cancelledAt: string | null;
};

/** An order as its invoice sees it. `toFollow`: pieces of each order line an
 *  issued invoice lists as to follow. */
export type OrderBilling = {
  docNo: string;
  status: string;
  orderSen: number;
  soLines: SoLineForInvoice[];
  deliveries: BillingDelivery[];
  lines: BillingLine[];
  invoices: Array<{ status: string | null; sen: number }>;
  toFollow: ReadonlyMap<string, number>;
};

/** Why a due invoice is a person's to raise: one of the order is still a draft,
 *  somebody cancelled the one these goods were on, the amounts disagree, or
 *  nobody marked one of its deliveries. */
export type LeftToPerson = 'invoice_drafted' | 'invoice_cancelled' | 'delivery_price_differs_from_order' | 'delivery_not_marked';

/** `sen`: what the invoice will charge. `doItemIds`: the delivery lines it is
 *  for, null = every line left on `deliveryIds`. */
export type FinalInvoicePlan =
  | { due: false; why: 'already_invoiced' | 'before_books' | 'nothing_to_invoice' | 'not_all_delivered' | 'left_to_person' }
  | {
      due: true;
      deliveryIds: string[];
      doItemIds: string[] | null;
      gifts: GiftToFollow[];
      day: string | null;
      sen: number;
      leftToPerson: LeftToPerson | null;
    };

const sum = (ns: readonly number[]): number => ns.reduce((a, b) => a + b, 0);
const add = (m: Map<string, number>, key: string, n: number): void => { m.set(key, (m.get(key) ?? 0) + n); };
const grouped = <T>(rows: readonly T[], keyOf: (r: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(keyOf(r), [...(out.get(keyOf(r)) ?? []), r]);
  return out;
};

function piecesKept(o: OrderBilling, counting: 'arrived' | 'arrived or invoiced'): Map<string, number> {
  const arrived = new Set(o.deliveries.filter((d) => d.arrived).map((d) => d.id));
  const pieces = new Map<string, number>();
  for (const l of o.lines) {
    const kept = l.qty - l.returned;
    if (l.soItemId) add(pieces, l.soItemId, arrived.has(l.deliveryId) ? kept : counting === 'arrived' ? 0 : Math.min(kept, l.invoiced));
  }
  return pieces;
}

function orderLinesBeingReplaced(o: OrderBilling, chargedLeft: readonly BillingLine[]): Map<string, 'all of it' | 'part of it'> {
  const ordered = new Map(o.soLines.map((l) => [l.id, l.qty]));
  const kept = piecesKept(o, 'arrived or invoiced');
  const sold = new Map<string, number>();
  const atAPrice = new Map<string, number>();
  for (const l of o.lines) if (l.soItemId) add(sold, l.soItemId, l.sold);
  for (const l of chargedLeft) if (l.soItemId) add(atAPrice, l.soItemId, l.leftSen > 0 ? l.left : 0);
  const out = new Map<string, 'all of it' | 'part of it'>();
  for (const [id, pieces] of atAPrice) {
    const soldPieces = sold.get(id) ?? 0;
    const stillToSell = Math.min(ordered.get(id) ?? 0, kept.get(id) ?? 0) - soldPieces;
    if (soldPieces > 0 && stillToSell <= 0) out.set(id, 'all of it');
    else if (soldPieces > 0 && pieces > stillToSell) out.set(id, 'part of it');
  }
  return out;
}

function freeGoodsOnNoInvoice(o: OrderBilling, left: readonly BillingLine[]): BillingLine[] {
  const listed = new Map(o.toFollow);
  return [...left].sort((a, b) => a.doItemId.localeCompare(b.doItemId)).filter((l) => {
    if (l.charged || l.service || !l.soItemId) return false;
    const covered = Math.min(l.left, listed.get(l.soItemId) ?? 0);
    listed.set(l.soItemId, (listed.get(l.soItemId) ?? 0) - covered);
    return l.left > covered;
  });
}

/**
 * What is billed is counted on the lines: an invoice under another order's
 * number may carry this order's goods. AutoCount's deliveries are billed with
 * ours while nothing is billed yet; once something is, by hand.
 *
 * A replacement for goods that came back and were not credited is never charged
 * by itself. What an order line can still be charged is what the customer holds
 * of it, up to what was ordered, less what was sold and not credited. With
 * nothing left to charge, and the order's total billed, the order is done.
 * Otherwise what is billed and not credited, and what this invoice charges,
 * must make that total. They do not when a delivery charges another price, nor
 * when goods came back before their invoice and were sent again at RM 0.
 *
 * An order whose goods have arrived while its invoice is still a draft is due,
 * and left to the person drafting it, so that a forgotten draft is seen. So is
 * a DELIVERED order that only waits for a delivery nobody marked, once the day
 * that one was planned for is over: no run looks at it again.
 */
export function finalInvoicePlan(o: OrderBilling): FinalInvoicePlan {
  const plan = planByWhatArrived(o);
  if (plan.due || !SO_DELIVERED_OR_BEYOND.has(o.status) || !o.deliveries.some((d) => d.dayPassed && !d.arrived)) return plan;
  const hadTheyArrived = planByWhatArrived({ ...o, deliveries: o.deliveries.map((d) => ({ ...d, arrived: d.arrived || d.dayPassed })) });
  return hadTheyArrived.due ? { ...hadTheyArrived, leftToPerson: hadTheyArrived.leftToPerson ?? 'delivery_not_marked' } : plan;
}

function planByWhatArrived(o: OrderBilling): FinalInvoicePlan {
  const delivered = SO_DELIVERED_OR_BEYOND.has(o.status);
  const issued = o.invoices.filter((i) => absorbsOrderDeposit(i.status));
  const issuedSen = sum(issued.map((i) => i.sen)) - sum(o.lines.map((l) => l.creditedSen));
  const drafted = o.invoices.some((i) => i.status === 'DRAFT');
  const billedBefore = issued.length > 0 || o.lines.some((l) => l.charged && l.invoiced > 0);
  const billable = o.deliveries.filter((d) => d.arrived && !d.beforeBooks && (d.ours || !billedBefore));
  const billableIds = new Set(billable.map((d) => d.id));
  const left = o.lines.filter((l) => billableIds.has(l.deliveryId) && l.left > 0);
  const chargedLeft = left.filter((l) => l.charged);
  const replaced = orderLinesBeingReplaced(o, chargedLeft);
  const leftSen = sum(left.map((l) => l.leftSen));
  const soldSen = sum(o.lines.map((l) => l.soldSen));

  const unmatched = o.lines.some((l) => !l.soItemId);
  const waitedFor = linesToWaitFor(o.soLines);
  const allOf = (pieces: ReadonlyMap<string, number>): boolean => !unmatched && waitedFor.every((l) => (pieces.get(l.id) ?? 0) >= l.qty);
  const awaitsItsDraft = drafted && issuedSen < o.orderSen && (delivered || (waitedFor.length > 0 && allOf(piecesKept(o, 'arrived'))));
  const nothingToCharge = chargedLeft.length === 0 || (soldSen >= o.orderSen && chargedLeft.every((l) => replaced.get(l.soItemId ?? '') === 'all of it'));
  if (!awaitsItsDraft && nothingToCharge) {
    if (billedBefore) return freeGoodsPlan(o, billable, freeGoodsOnNoInvoice(o, left), drafted);
    const soldBefore = new Set(o.deliveries.filter((d) => d.beforeBooks).map((d) => d.id));
    if (o.lines.some((l) => l.charged && soldBefore.has(l.deliveryId))) return { due: false, why: 'before_books' };
    if (!delivered || left.length === 0) return { due: false, why: 'nothing_to_invoice' };
  }
  if (SO_NOT_AN_ORDER.has(o.status) || (drafted && !awaitsItsDraft)) return { due: false, why: 'left_to_person' };

  const have = piecesKept(o, 'arrived or invoiced');
  if (!(delivered && o.deliveries.every((d) => d.arrived)) && !allOf(have)) return { due: false, why: 'not_all_delivered' };

  const listed = new Map(o.toFollow);
  for (const [soItemId, pieces] of have) add(listed, soItemId, pieces);
  const leftOf = grouped(left, (l) => l.deliveryId);
  const toBill = billable.filter((d) => leftOf.has(d.id)).map((d) => {
    const lines = leftOf.get(d.id)!;
    const charged = lines.some((l) => l.charged);
    return { day: d.day, charged, bringsPriced: charged, countedAt: d.countedAt, cancelledAt: latestOf(...lines.map((l) => l.cancelledAt)) };
  });
  const amountsDiffer = chargedLeft.some((l) => l.leftSen > 0 && replaced.has(l.soItemId ?? '')) || soldSen + leftSen !== o.orderSen || issuedSen + leftSen > o.orderSen;
  return {
    due: true,
    deliveryIds: billable.map((d) => d.id),
    doItemIds: null,
    gifts: o.status === 'CLOSED' || unmatched ? [] : giftsToFollow(o.soLines, listed),
    day: invoiceDayOf(toBill),
    sen: leftSen,
    leftToPerson: drafted ? 'invoice_drafted'
      : leftToFinance(toBill) ? 'invoice_cancelled'
        : amountsDiffer ? 'delivery_price_differs_from_order' : null,
  };
}

function freeGoodsPlan(o: OrderBilling, billable: readonly BillingDelivery[], free: readonly BillingLine[], drafted: boolean): FinalInvoicePlan {
  if (free.length === 0) return { due: false, why: 'already_invoiced' };
  if (SO_NOT_AN_ORDER.has(o.status)) return { due: false, why: 'left_to_person' };
  const freeOf = grouped(free, (l) => l.deliveryId);
  const toBill = billable.filter((d) => freeOf.has(d.id)).map((d) => ({
    day: d.day, charged: false, bringsPriced: false, countedAt: d.countedAt, cancelledAt: latestOf(...freeOf.get(d.id)!.map((l) => l.cancelledAt)),
  }));
  return {
    due: true,
    deliveryIds: billable.filter((d) => freeOf.has(d.id)).map((d) => d.id),
    doItemIds: free.map((l) => l.doItemId),
    gifts: [],
    day: invoiceDayOf(toBill),
    sen: 0,
    leftToPerson: drafted ? 'invoice_drafted' : leftToFinance(toBill) ? 'invoice_cancelled' : null,
  };
}

type OrderRow = {
  doc_no: string; status: string | null; customer_state: string | null; customer_country: string | null;
  total_revenue_sen: number | null; local_total_sen: number | null;
};
type SoLineRow = {
  id: string; doc_no: string; item_group: string | null; item_code: string | null;
  qty: number | null; total_sen: number | null; cancelled: boolean | null;
};
type DeliveryRow = DeliveryDates & {
  id: string; so_doc_no: string; status: string | null; driver_id: string | null;
  migrated_no_stock: boolean | null;
};
type DeliveryLineRow = {
  id: string; delivery_order_id: string; so_item_id: string | null; item_group: string | null; item_code: string | null;
  qty: number | null; unit_price_sen: number | null; discount_sen: number | null;
};
type InvoiceRow = { id: string; so_doc_no: string; status: string | null; total_sen: number | null };

const upper = (v: string | null | undefined): string => String(v ?? '').trim().toUpperCase();

const failedRead = (reads: Record<string, { error: { message: string } | null; truncated: boolean }>): { ok: false; reason: string } | null => {
  for (const [what, r] of Object.entries(reads)) {
    if (r.error) return { ok: false, reason: `${what}: ${r.error.message}` };
    if (r.truncated) return { ok: false, reason: `${what}: more rows than one read can take` };
  }
  return null;
};

async function invoicesNamingNoDelivery(sb: Db, companyId: number, invoiceIds: string[]): Promise<{ ok: true; ids: Set<string> } | { ok: false; reason: string }> {
  const lines = await chunkIn<{ sales_invoice_id: string; do_item_id: string | null }>(invoiceIds, (part, from, to) => sb.from('sales_invoice_items')
    .select('sales_invoice_id, do_item_id').eq('company_id', companyId).in('sales_invoice_id', part).order('id').range(from, to));
  const failed = failedRead({ 'cancelled invoice lines': lines });
  if (failed) return failed;
  const linked = new Set(lines.data.filter((l) => l.do_item_id).map((l) => l.sales_invoice_id));
  return { ok: true, ids: new Set(invoiceIds.filter((id) => !linked.has(id))) };
}

/**
 * Read what finalInvoicePlan needs for these orders of the company. The lines
 * are read only for orders with a delivery that may have arrived; the others
 * come back with none, which is "nothing to invoice".
 *
 * A delivery has arrived when somebody marked it, when it is AutoCount's own
 * (delivered before the cutover), or when it is a local one whose planned day
 * has passed with a driver on it. Nobody drives a transport charge, and the
 * office puts no driver on a delivery of free pillows: for those the day passing
 * is enough, and so it is for every delivery of an order that is itself
 * delivered. One planned for today or later is still to come. And when one of
 * the order's deliveries was marked, the order's own status says nothing about
 * the others: that mark is what turned it DELIVERED (so-delivery-sync.ts).
 */
export async function loadOrderBilling(
  sb: Db,
  companyId: number,
  docNos: readonly string[],
  today: string,
): Promise<{ ok: true; orders: OrderBilling[] } | { ok: false; reason: string }> {
  const [books, orders, dos] = await Promise.all([
    loadBooksOpening(sb, companyId),
    chunkIn<OrderRow>(docNos, (part, from, to) => sb.from('mfg_sales_orders')
      .select('doc_no, status, customer_state, customer_country, total_revenue_sen, local_total_sen')
      .eq('company_id', companyId).filter('doc_no', 'in', inList(part)).order('doc_no').range(from, to)),
    chunkIn<DeliveryRow>(docNos, (part, from, to) => sb.from('delivery_orders')
      .select('id, so_doc_no, status, driver_id, migrated_no_stock, do_date, customer_delivery_date, delivered_at, customer_delivered_date')
      .eq('company_id', companyId).filter('so_doc_no', 'in', inList(part)).order('id').range(from, to)),
  ]);
  if (!books.ok) return books;
  const headFailed = failedRead({ orders, deliveries: dos });
  if (headFailed) return headFailed;

  const orderByNo = new Map(orders.data.map((o) => [o.doc_no, o]));
  const live = dos.data.filter((d) => orderByNo.has(d.so_doc_no) && siTransferRefusal(d.status) == null);
  const ofDeliveredOrder = (d: DeliveryRow): boolean => SO_DELIVERED_OR_BEYOND.has(upper(orderByNo.get(d.so_doc_no)!.status));
  const arrivedByItsHeader = (d: DeliveryRow): boolean => markedDelivered(d) || d.migrated_no_stock === true;
  const localDayPassed = (d: DeliveryRow): boolean => {
    const o = orderByNo.get(d.so_doc_no)!;
    return isLocalDeliveryGeography(o.customer_state, o.customer_country)
      && isShippedOrderDeliveredNow({ plannedDay: plannedDayOf(d), today, hasDriver: true });
  };
  const oneMarked = new Set(live.filter(markedDelivered).map((d) => d.so_doc_no));
  const orderSaysDelivered = (d: DeliveryRow): boolean => ofDeliveredOrder(d) && !oneMarked.has(d.so_doc_no);
  const reached = new Set(live
    .filter((d) => ofDeliveredOrder(d) || arrivedByItsHeader(d) || localDayPassed(d))
    .map((d) => d.so_doc_no));
  const reachedNos = [...reached];
  const reachedDos = live.filter((d) => reached.has(d.so_doc_no));

  const [soLines, doLines, invoices, driven] = await Promise.all([
    chunkIn<SoLineRow>(reachedNos, (part, from, to) => sb.from('mfg_sales_order_items')
      .select('id, doc_no, item_group, item_code, qty, total_sen, cancelled')
      .eq('company_id', companyId).filter('doc_no', 'in', inList(part)).order('id').range(from, to)),
    chunkIn<DeliveryLineRow>(reachedDos.map((d) => d.id), (part, from, to) => sb.from('delivery_order_items')
      .select('id, delivery_order_id, so_item_id, item_group, item_code, qty, unit_price_sen, discount_sen')
      .eq('company_id', companyId).in('delivery_order_id', part).order('id').range(from, to)),
    chunkIn<InvoiceRow>(reachedNos, (part, from, to) => sb.from('sales_invoices')
      .select('id, so_doc_no, status, total_sen')
      .eq('company_id', companyId).filter('so_doc_no', 'in', inList(part)).order('id').range(from, to)),
    deliveriesWithDriver(sb, companyId, reachedDos.filter((d) => !orderSaysDelivered(d) && !arrivedByItsHeader(d) && localDayPassed(d))),
  ]);
  const lineFailed = failedRead({ 'order lines': soLines, 'delivery lines': doLines, 'order invoices': invoices });
  if (lineFailed) return lineFailed;
  if (!driven.ok) return driven;
  const [used, listed] = await Promise.all([
    doLineConsumed(sb, doLines.data.map((l) => l.id)),
    toFollowOnInvoices(sb, companyId, soLines.data.filter((l) => Number(l.total_sen ?? 0) <= 0).map((l) => l.id)),
  ]);
  if (!used.ok) return used;
  if (!listed.ok) return listed;
  const leftOnLine = (l: DeliveryLineRow): number => Number(l.qty ?? 0) - (used.invoiced.get(l.id) ?? 0) - (used.returned.get(l.id) ?? 0);
  const onDeliveryLines = new Set([...used.cancelledInvoiceIds.values()].flat());
  const [credits, typed] = await Promise.all([
    creditedForReturns(sb, companyId, doLines.data.filter((l) => used.invoiced.has(l.id) && used.returned.has(l.id)).map((l) => l.id)),
    invoicesNamingNoDelivery(sb, companyId, invoices.data.filter((i) => upper(i.status) === 'CANCELLED' && !onDeliveryLines.has(i.id)).map((i) => i.id)),
  ]);
  if (!credits.ok) return credits;
  if (!typed.ok) return typed;
  const typedOf = grouped(invoices.data.filter((i) => typed.ids.has(i.id)), (i) => i.so_doc_no);
  const orderOfDelivery = new Map(live.map((d) => [d.id, d.so_doc_no]));
  const cancelledFor = (l: DeliveryLineRow): string[] => (leftOnLine(l) <= 0 ? [] : [
    ...(used.cancelledInvoiceIds.get(l.id) ?? []),
    ...(typedOf.get(orderOfDelivery.get(l.delivery_order_id)!) ?? []).map((i) => i.id),
  ]);
  const cancels = await cancelTimesOf(sb, companyId, [...new Set(doLines.data.flatMap(cancelledFor))]);
  if (!cancels.ok) return { ok: false, reason: `cancelled invoices: ${cancels.reason}` };

  const booksStart = books.opening?.booksStart ?? null;
  const dayOf = new Map(live.map((d) => [d.id, deliveryBookDay(d, today)]));
  const beforeBooks = (deliveryId: string): boolean => {
    const day = dayOf.get(deliveryId);
    return booksStart != null && day != null && day < booksStart;
  };
  const orderLineSen = new Map(soLines.data.map((l) => [l.id, Number(l.total_sen ?? 0)]));
  const billingLine = (l: DeliveryLineRow): BillingLine & Pick<DeliveryLineRow, 'item_group' | 'item_code'> => {
    const qty = Number(l.qty ?? 0);
    const price = Number(l.unit_price_sen ?? 0);
    const discount = Number(l.discount_sen ?? 0);
    const invoiced = used.invoiced.get(l.id) ?? 0;
    const returned = used.returned.get(l.id) ?? 0;
    const left = leftOnLine(l);
    const credited = credits.byDoItem.get(l.id) ?? { pieces: 0, sen: 0 };
    const sold = Math.max(0, (beforeBooks(l.delivery_order_id) ? Math.max(invoiced, qty) : invoiced) - credited.pieces);
    const senOf = (pieces: number, before: number): number =>
      (pieces > 0 ? Math.max(0, pieces * price - lineDiscountShare(discount, qty, before, pieces)) : 0);
    return {
      doItemId: l.id, deliveryId: l.delivery_order_id, soItemId: l.so_item_id ?? null, item_group: l.item_group, item_code: l.item_code,
      charged: qty * price > discount || (orderLineSen.get(l.so_item_id ?? '') ?? 0) > 0,
      service: isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code }),
      qty, invoiced, returned, left,
      leftSen: senOf(left, qty - left),
      sold,
      soldSen: senOf(sold, 0),
      creditedSen: credited.sen,
      cancelledAt: latestOf(...cancelledFor(l).map((id) => cancels.at.get(id))),
    };
  };
  const linesByDelivery = grouped(doLines.data.map(billingLine), (l) => l.deliveryId);
  const needsDriver = (d: DeliveryRow): boolean => (linesByDelivery.get(d.id) ?? []).some((l) => {
    const goods = { itemGroup: l.item_group, itemCode: l.item_code };
    return !isServiceLine(goods) && (l.charged || !isSmallGoods(goods));
  });
  const stillToCome = (d: DeliveryRow): boolean => (plannedDayOf(d) ?? '') >= today;
  const cameToCount = (d: DeliveryRow): string | null => {
    const day = deliveredDayOf(d) ?? plannedDayOf(d);
    return d.delivered_at ?? (day && day <= today ? `${day}T00:00:00+08:00` : null);
  };
  const hasArrived = (d: DeliveryRow): boolean => arrivedByItsHeader(d)
    || (orderSaysDelivered(d) || (ofDeliveredOrder(d) && !needsDriver(d))
      ? !stillToCome(d)
      : localDayPassed(d) && (driven.ids.has(d.id) || !needsDriver(d)));

  const soLinesByOrder = grouped(soLines.data, (l) => l.doc_no);
  const dosByOrder = grouped(live, (d) => d.so_doc_no);
  const invoicesByOrder = grouped(invoices.data, (i) => i.so_doc_no);
  return {
    ok: true,
    orders: orders.data.map((o): OrderBilling => {
      const own = dosByOrder.get(o.doc_no) ?? [];
      return {
        docNo: o.doc_no,
        status: upper(o.status),
        orderSen: soDisplayTotalSen(soPaidInputsOf(o, 0)),
        soLines: (soLinesByOrder.get(o.doc_no) ?? []).map((l) => ({
          id: l.id, qty: Number(l.qty ?? 0), totalSen: Number(l.total_sen ?? 0), cancelled: l.cancelled === true,
          itemGroup: l.item_group, itemCode: l.item_code,
        })),
        deliveries: own.map((d) => ({
          id: d.id, ours: d.migrated_no_stock !== true, arrived: hasArrived(d), dayPassed: !stillToCome(d),
          countedAt: cameToCount(d), day: dayOf.get(d.id) ?? null, beforeBooks: beforeBooks(d.id),
        })),
        lines: own.flatMap((d) => linesByDelivery.get(d.id) ?? []),
        invoices: (invoicesByOrder.get(o.doc_no) ?? []).map((i) => ({ status: upper(i.status), sen: Number(i.total_sen ?? 0) })),
        toFollow: listed.qty,
      };
    }),
  };
}
