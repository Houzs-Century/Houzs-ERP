// ----------------------------------------------------------------------------
// The final invoice at delivery (owner 2026-09-12, the deposit-invoice design;
// docs/bugs/0830). When a company's deposit-invoice flow is ON, a fully
// delivered order is invoiced BY ITSELF the moment the delivery reconciler
// flips it to DELIVERED: one sales invoice off every delivered line not yet
// billed, SENT, its revenue posted per product group, its paid roll counting
// the deposits already taken. The deposit invoices that stood for those
// deposits are then closed by a credit note each (the next step of the
// design; `acc_deposit_invoices.credit_note_id` is the link).
//
// The invoice is dated the day the goods it charges for were delivered
// (deliveryBookDay, invoiceDayOf), not the day it is raised: an order whose
// status catches up a month late, or whose free gift goes out later, still
// puts its sale, and the release of its deposits' cost, in the month the goods
// left (owner 2026-12-21).
//
// The conversion is lib/si-from-do's core — the same rules, refusals and
// side effects the picker path has, with no request to hand. Everything here
// is best-effort at the hook: a delivery is never blocked by its invoice.
// ----------------------------------------------------------------------------

import { loadBooksOpening } from '../../acc/books-opening';
import { loadDepositInvoiceSettings } from '../../acc/deposit-invoices';
import { companyCodeById } from './doc-no';
import { docPrefixForCode } from './companyScope';
import { absorbsOrderDeposit } from './si-order-deposit';
import { doLineRemaining, siTransferRefusal } from './do-line-remaining';
import { createSalesInvoiceFromDoLines } from './si-from-do';
import { SO_DELIVERED_OR_BEYOND } from '../shared/so-deliverable-states';
import { soDisplayTotalSen, soPaidInputsOf } from '../shared/so-outstanding';
import { chunkIn, inList, paginateAll } from './paginate-all';
import { loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { flowActiveOn, invoiceDayOf } from './delivery-invoice-flow';
import { deliveredDayOf, runDeliveryInvoiceForOrder } from './delivery-invoice-run';
import { todayMyt } from './my-time';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DELIVERY_DAY_COLS = 'do_date, customer_delivery_date, delivered_at, customer_delivered_date';

/** A delivery's four dates, as `delivery_orders` carries them. */
export type DeliveryDates = {
  do_date: string | null; customer_delivery_date: string | null; delivered_at: string | null; customer_delivered_date: string | null;
};

/** The day a delivery counts on in the books: the day it was marked delivered;
    one nobody marked takes the later of its delivery-order date and the date
    promised to the customer. Never a day still to come. */
export const deliveryBookDay = (d: DeliveryDates, today: string): string | null => {
  const planned = [d.do_date, d.customer_delivery_date].map((v) => String(v ?? '').slice(0, 10)).filter((v) => DAY_RE.test(v)).sort();
  const day = deliveredDayOf(d) ?? planned.at(-1) ?? null;
  return day && day > today ? today : day;
};

export type AutoFinalInvoiceResult =
  | { ok: true; status: 'switched_off' | 'no_company' | 'already_invoiced' | 'nothing_to_invoice' | 'before_books' | 'delivery_flow_waiting' | 'invoice_cancelled' }
  | { ok: true; status: 'invoiced'; invoiceNumber: string; revenue: string; lines: number }
  | { ok: false; status: 'read_failed' | 'refused'; reason: string; body?: Record<string, unknown> };

/**
 * Invoice one delivered order off its delivered, not-yet-billed lines — when
 * the company's switch is on, the order has no live invoice yet, and there
 * is something left to bill — dated the day the last of the goods it charges
 * for was delivered. Idempotent: a second call finds the invoice. Goods delivered
 * before the company's books start were AutoCount's sale and are left alone.
 * With no user to name (the daily job) the invoice is the system's.
 */
export async function autoFinalInvoiceForOrder(
  sb: Db,
  p: { docNo: string; companyId: number | null; actorId: string | null },
): Promise<AutoFinalInvoiceResult> {
  if (p.companyId == null) return { ok: true, status: 'no_company' };
  /* Once a company's delivery-to-invoice flow runs (owner 2026-12-08), its
     rules decide instead: photo delivered, the whole order, no open Problem,
     dated the delivery day (delivery-invoice-flow.ts). Before its start day,
     and for a company that never switched it on, nothing here changes. */
  const today = todayMyt();
  const flow = await loadDeliveryInvoiceFlow(sb, p.companyId);
  if (!flow.ok) return { ok: false, status: 'read_failed', reason: `delivery flow: ${flow.reason}` };
  if (flowActiveOn(flow.settings, today)) {
    const run = await runDeliveryInvoiceForOrder(sb, { docNo: p.docNo, companyId: p.companyId, actorId: p.actorId });
    if (!run.ok) return { ok: false, status: run.status, reason: run.reason };
    if (run.status === 'invoiced') return { ok: true, status: 'invoiced', invoiceNumber: run.invoiceNumber, revenue: run.revenue, lines: run.lines };
    return { ok: true, status: run.status === 'invoice_cancelled' ? 'invoice_cancelled' : 'delivery_flow_waiting' };
  }
  const st = await loadDepositInvoiceSettings(sb, p.companyId);
  if (!st.ok) return { ok: false, status: 'read_failed', reason: `settings: ${st.reason}` };
  if (!st.settings.enabled) return { ok: true, status: 'switched_off' };

  const { data: sis, error: siErr } = await sb.from('sales_invoices')
    .select('id, status').eq('so_doc_no', p.docNo).eq('company_id', p.companyId);
  if (siErr) return { ok: false, status: 'read_failed', reason: `order invoices: ${siErr.message}` };
  if (((sis ?? []) as Array<{ status?: string | null }>).some((r) => absorbsOrderDeposit(r.status))) {
    return { ok: true, status: 'already_invoiced' };
  }

  const code = await companyCodeById(sb, p.companyId);
  if (!code) return { ok: false, status: 'read_failed', reason: `company ${p.companyId} has no code to number under` };

  const { data: dos, error: doErr } = await sb.from('delivery_orders')
    .select(`id, status, ${DELIVERY_DAY_COLS}`).eq('so_doc_no', p.docNo).eq('company_id', p.companyId);
  if (doErr) return { ok: false, status: 'read_failed', reason: `deliveries: ${doErr.message}` };
  const billable = ((dos ?? []) as Array<{ id: string; status: string | null } & DeliveryDates>)
    .filter((d) => siTransferRefusal(d.status) == null);
  if (billable.length === 0) return { ok: true, status: 'nothing_to_invoice' };
  const rem = await doLineRemaining(sb, billable.map((d) => d.id), 'invoiceable');
  if (!rem.ok) return { ok: false, status: 'read_failed', reason: `remaining: ${rem.reason}` };
  const left = [...rem.lines.values()].filter((l) => l.remaining > 0);
  if (left.length === 0) return { ok: true, status: 'nothing_to_invoice' };

  const billed = new Set(left.map((l) => l.deliveryOrderId));
  const charging = new Set(left.filter((l) => l.delivered * l.unitPriceSen > l.discountSen).map((l) => l.deliveryOrderId));
  const invoiceDate = invoiceDayOf(billable.filter((d) => billed.has(d.id))
    .map((d) => ({ day: deliveryBookDay(d, today), charged: charging.has(d.id) }))) ?? today;
  const books = await loadBooksOpening(sb, p.companyId);
  if (!books.ok) return { ok: false, status: 'read_failed', reason: books.reason };
  if (books.opening && invoiceDate < books.opening.booksStart) return { ok: true, status: 'before_books' };

  const r = await createSalesInvoiceFromDoLines(sb, {
    companyId: p.companyId,
    docPrefix: docPrefixForCode(code),
    picks: left.map((l) => ({ doItemId: l.doItemId, qty: l.remaining })),
    asDraft: false,
    createdBy: p.actorId ?? SCM_SYSTEM_STAFF_ID,
    actor: null,
    auditNote: `Auto: final invoice at delivery of ${p.docNo} (deposit-invoice flow)`,
    invoiceDate,
  });
  if (!r.ok) return { ok: false, status: 'refused', reason: String(r.body.error ?? r.status), body: r.body };
  return { ok: true, status: 'invoiced', invoiceNumber: r.body.invoiceNumber, revenue: r.body.revenue.status, lines: left.length };
}

/** The hook the delivery reconciler calls: never throws, never blocks. */
export async function autoFinalInvoiceBestEffort(
  sb: Db,
  p: { docNo: string; companyId: number | null; actorId: string | null },
): Promise<void> {
  try {
    const r = await autoFinalInvoiceForOrder(sb, p);
    if (!r.ok) {
      // eslint-disable-next-line no-console
      console.error('[auto-final-invoice] not raised for', p.docNo, r.status, r.reason, r.body ?? '');
    } else if (r.status === 'invoiced' && r.revenue !== 'posted') {
      // eslint-disable-next-line no-console
      console.error(`[auto-final-invoice] ${r.invoiceNumber} raised for ${p.docNo} but its revenue is ${r.revenue}`);
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[auto-final-invoice] hook threw for', p.docNo, e);
  }
}

/** `invoiceCancelled`: the order had a sales invoice and somebody cancelled it.
    `deliveredSen`: what its deliveries charge; `priceDiffers`: the order charges another amount. */
export type DeliveredUninvoiced = { docNo: string; deliveredOn: string | null; invoiceCancelled: boolean; deliveredSen: number; priceDiffers: boolean };

type DeliveryRow = { so_doc_no: string | null; status: string | null; migrated_no_stock: boolean | null; local_total_sen: number | null } & DeliveryDates;

/**
 * The company's delivered orders with no live sales invoice, oldest delivery
 * first (owner 2026-09-12: 已送货的根据程序走). Each carries the day its goods
 * were delivered (deliveryBookDay, invoiceDayOf), which is the day its invoice
 * will carry. Left out: an order with no delivery to bill, one
 * whose deliveries were all AutoCount's own (billed by hand, if at all), and
 * one delivered before the company's books start.
 */
export async function deliveredUninvoiced(
  sb: Db,
  companyId: number,
): Promise<{ ok: true; orders: DeliveredUninvoiced[] } | { ok: false; reason: string }> {
  const books = await loadBooksOpening(sb, companyId);
  if (!books.ok) return books;
  const so = await paginateAll<{ doc_no: string; total_revenue_sen: number | null; local_total_sen: number | null }>((from, to) => sb.from('mfg_sales_orders')
    .select('doc_no, status, total_revenue_sen, local_total_sen')
    .eq('company_id', companyId)
    .in('status', [...SO_DELIVERED_OR_BEYOND])
    .order('doc_no')
    .range(from, to));
  if (so.error) return { ok: false, reason: `orders: ${so.error.message}` };
  if (so.truncated) return { ok: false, reason: 'orders: more delivered orders than one read can take' };
  const orderSen = new Map((so.data ?? []).map((r) => [String(r.doc_no), soDisplayTotalSen(soPaidInputsOf(r, 0))]));
  const docNos = [...orderSen.keys()];
  if (docNos.length === 0) return { ok: true, orders: [] };

  const sis = await chunkIn<{ so_doc_no: string | null; status?: string | null }>(docNos, (part, from, to) =>
    sb.from('sales_invoices').select('so_doc_no, status').eq('company_id', companyId)
      .filter('so_doc_no', 'in', inList(part)).order('id').range(from, to));
  if (sis.error) return { ok: false, reason: `order invoices: ${sis.error.message}` };
  if (sis.truncated) return { ok: false, reason: 'order invoices: more rows than one read can take' };
  const invoiced = new Set<string>();
  const cancelled = new Set<string>();
  for (const r of sis.data) {
    if (!r.so_doc_no) continue;
    if (absorbsOrderDeposit(r.status)) invoiced.add(String(r.so_doc_no));
    else if (String(r.status ?? '').toUpperCase() === 'CANCELLED') cancelled.add(String(r.so_doc_no));
  }

  const waiting = docNos.filter((d) => !invoiced.has(d));
  const dos = await chunkIn<DeliveryRow>(waiting, (part, from, to) =>
    sb.from('delivery_orders').select(`so_doc_no, status, migrated_no_stock, local_total_sen, ${DELIVERY_DAY_COLS}`).eq('company_id', companyId)
      .filter('so_doc_no', 'in', inList(part)).order('id').range(from, to));
  if (dos.error) return { ok: false, reason: `deliveries: ${dos.error.message}` };
  if (dos.truncated) return { ok: false, reason: 'deliveries: more rows than one read can take' };
  const today = todayMyt();
  const deliveries = new Map<string, Array<{ day: string | null; charged: boolean }>>();
  const deliveredSen = new Map<string, number>();
  for (const d of dos.data) {
    if (!d.so_doc_no || siTransferRefusal(d.status) != null) continue;
    const docNo = String(d.so_doc_no);
    const sen = Number(d.local_total_sen ?? 0);
    deliveredSen.set(docNo, (deliveredSen.get(docNo) ?? 0) + sen);
    if (d.migrated_no_stock === true) continue;
    deliveries.set(docNo, [...(deliveries.get(docNo) ?? []), { day: deliveryBookDay(d, today), charged: sen > 0 }]);
  }

  const booksStart = books.opening?.booksStart ?? null;
  const orders = waiting
    .filter((docNo) => deliveries.has(docNo))
    .map((docNo) => ({
      docNo, deliveredOn: invoiceDayOf(deliveries.get(docNo)!), invoiceCancelled: cancelled.has(docNo),
      deliveredSen: deliveredSen.get(docNo) ?? 0, priceDiffers: deliveredSen.get(docNo) !== orderSen.get(docNo),
    }))
    .filter((o) => !(booksStart && o.deliveredOn && o.deliveredOn < booksStart))
    .sort((a, b) => (a.deliveredOn ?? '9999').localeCompare(b.deliveredOn ?? '9999') || a.docNo.localeCompare(b.docNo));
  return { ok: true, orders };
}

type NotRaised = { docNo: string; why: string };

/** How far one run may go: no new order is started once `stopAt` (epoch ms) has
    passed, nor once `orders` of them are done; the rest go in the next run. */
export type RunLimit = { stopAt: number; orders: number };

const REVENUE_BOOKED_OR_NOTHING_TO_BOOK = new Set(['posted', 'already_posted', 'zero_total', 'migrated_source']);

async function invoiceEach(
  sb: Db,
  companyId: number,
  orders: readonly DeliveredUninvoiced[],
  actorId: string | null,
  limit: RunLimit,
): Promise<{ raised: number; invoiced: string[]; notDue: NotRaised[]; failed: NotRaised[] }> {
  const out = { raised: 0, invoiced: [] as string[], notDue: [] as NotRaised[], failed: [] as NotRaised[] };
  for (const o of orders) {
    if (Date.now() >= limit.stopAt || out.raised >= limit.orders) break;
    if (o.priceDiffers) {
      out.notDue.push({ docNo: o.docNo, why: 'delivery_price_differs_from_order' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop -- one invoice at a time, so the numbers follow the delivery days
    const r = await autoFinalInvoiceForOrder(sb, { docNo: o.docNo, companyId, actorId });
    if (!r.ok) out.failed.push({ docNo: o.docNo, why: `${r.status}: ${r.reason}` });
    else if (r.status !== 'invoiced') out.notDue.push({ docNo: o.docNo, why: r.status });
    else {
      out.raised += 1;
      const stands = REVENUE_BOOKED_OR_NOTHING_TO_BOOK.has(r.revenue) && !(r.revenue === 'zero_total' && o.deliveredSen > 0);
      if (stands) out.invoiced.push(r.invoiceNumber);
      else out.failed.push({ docNo: o.docNo, why: `${r.invoiceNumber} is raised but not in the books: ${r.revenue}` });
    }
  }
  return out;
}

/** Invoice every delivered, uninvoiced order — each dated the day its goods
    were delivered — oldest delivery first. Each order answers for itself; one
    refusal does not stop the rest. The switch must be on (the per-order gate
    says so). An order whose deliveries charge another amount than it does is
    skipped: a person puts the price right, or bills it by hand. */
export async function invoiceDeliveredOrders(
  sb: Db,
  companyId: number,
  actorId: string | null,
): Promise<{ ok: true; invoiced: string[]; skipped: NotRaised[] } | { ok: false; reason: string }> {
  const backlog = await deliveredUninvoiced(sb, companyId);
  if (!backlog.ok) return backlog;
  const run = await invoiceEach(sb, companyId, backlog.orders, actorId, { stopAt: Infinity, orders: Infinity });
  return { ok: true, invoiced: run.invoiced, skipped: [...run.failed, ...run.notDue] };
}

/**
 * The daily catch-up, right after the delivered sweep (deliver-due-shipped.ts):
 * an order that turned DELIVERED and got no invoice — a run cut off between
 * the two, a refusal since put right, a status set by hand — is invoiced the
 * next morning. An order whose invoice a person cancelled is left to that
 * person, one whose deliveries charge another amount than it does to whoever
 * puts the price right, and a company on the delivery-to-invoice flow has its
 * own catch-up (sweepDeliveryInvoices). `limit` holds for the companies together:
 * its `orders` are the invoices one run raises, the rest go tomorrow.
 */
export async function sweepDeliveredInvoices(sb: Db, today: string, limit: RunLimit): Promise<{ companies: number; waiting: number; invoiced: string[]; failed: number }> {
  const { data, error } = await sb.from('acc_company_settings').select('company_id').eq('deposit_invoice_enabled', true).order('company_id');
  if (error) throw new Error(`settings: ${error.message}`);
  const out = { companies: 0, waiting: 0, invoiced: [] as string[], failed: 0 };
  let room = limit.orders;
  for (const row of (data ?? []) as Array<{ company_id: number }>) {
    const companyId = Number(row.company_id);
    const flow = await loadDeliveryInvoiceFlow(sb, companyId);
    if (!flow.ok) throw new Error(`delivery flow of company ${companyId}: ${flow.reason}`);
    if (flowActiveOn(flow.settings, today)) continue;
    const backlog = await deliveredUninvoiced(sb, companyId);
    if (!backlog.ok) throw new Error(`backlog of company ${companyId}: ${backlog.reason}`);
    const orders = backlog.orders.filter((o) => !o.invoiceCancelled);
    const run = await invoiceEach(sb, companyId, orders, null, { stopAt: limit.stopAt, orders: room });
    room -= run.raised;
    out.companies += 1;
    out.waiting += orders.length;
    out.invoiced.push(...run.invoiced);
    out.failed += run.failed.length;
    // eslint-disable-next-line no-console -- the daily job's log is the trail of what it could not invoice
    for (const f of [...run.failed, ...run.notDue]) console.error('[delivered-invoice] not raised for', f.docNo, f.why);
  }
  return out;
}
