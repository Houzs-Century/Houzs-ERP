// ----------------------------------------------------------------------------
// The final invoice at delivery (owner 2026-09-12, the deposit-invoice design;
// docs/bugs/0830). When a company's deposit-invoice flow is ON, an order is
// invoiced BY ITSELF once everything it charges for has reached the customer:
// one sales invoice off every delivered line not yet billed, SENT, its revenue
// posted per product group, its paid roll counting the deposits already taken.
// A free pillow or protector still owed is on it as to follow (owner
// 2026-12-21; what is due, and what goes on it, is final-invoice-plan.ts), and
// free goods delivered after the order was billed get one of their own at RM 0
// (「补开」). The
// deposit invoices that stood for those deposits are then closed by a credit
// note each (the next step of the design; `acc_deposit_invoices.credit_note_id`
// is the link).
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

import { loadDepositInvoiceSettings } from '../../acc/deposit-invoices';
import { companyCodeById } from './doc-no';
import { docPrefixForCode } from './companyScope';
import { absorbsOrderDeposit } from './si-order-deposit';
import { doLineRemaining } from './do-line-remaining';
import { createSalesInvoiceFromDoLines } from './si-from-do';
import { finalInvoicePlan, loadOrderBilling, type LeftToPerson } from './final-invoice-plan';
import { DO_NOT_INVOICEABLE_IN_LIST } from '../shared/do-shipped-states';
import { chunkIn, inList, paginateAll } from './paginate-all';
import { loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { flowActiveOn } from './delivery-invoice-flow';
import { runDeliveryInvoiceForOrder } from './delivery-invoice-run';
import { todayMyt } from './my-time';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

export type AutoFinalInvoiceResult =
  | { ok: true; status: 'switched_off' | 'no_company' | 'already_invoiced' | 'nothing_to_invoice' | 'not_all_delivered' | 'left_to_person' | 'before_books' | 'delivery_flow_waiting' | LeftToPerson }
  | { ok: true; status: 'invoiced'; invoiceNumber: string; revenue: string; lines: number }
  | { ok: false; status: 'read_failed' | 'refused'; reason: string; body?: Record<string, unknown> };

/**
 * Invoice one order if its final invoice is due (final-invoice-plan.ts) and
 * the company's switch is on, dated the day the last of the goods it charges
 * for was delivered. Idempotent: a second call finds nothing charged left to
 * bill. Whoever calls, an order the plan leaves to a person is not invoiced.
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

  const read = await loadOrderBilling(sb, p.companyId, [p.docNo], today);
  if (!read.ok) return { ok: false, status: 'read_failed', reason: read.reason };
  const plan = read.orders[0] ? finalInvoicePlan(read.orders[0]) : null;
  if (!plan) return { ok: true, status: 'nothing_to_invoice' };
  if (!plan.due) return { ok: true, status: plan.why };
  if (plan.leftToPerson) return { ok: true, status: plan.leftToPerson };

  const code = await companyCodeById(sb, p.companyId);
  if (!code) return { ok: false, status: 'read_failed', reason: `company ${p.companyId} has no code to number under` };
  const rem = await doLineRemaining(sb, plan.deliveryIds, 'invoiceable');
  if (!rem.ok) return { ok: false, status: 'read_failed', reason: `remaining: ${rem.reason}` };
  const only = plan.doItemIds ? new Set(plan.doItemIds) : null;
  const left = [...rem.lines.values()].filter((l) => l.remaining > 0 && (!only || only.has(l.doItemId)));
  if (left.length === 0) return { ok: true, status: 'nothing_to_invoice' };

  const r = await createSalesInvoiceFromDoLines(sb, {
    companyId: p.companyId,
    docPrefix: docPrefixForCode(code),
    picks: left.map((l) => ({ doItemId: l.doItemId, qty: l.remaining })),
    toFollow: plan.gifts,
    asDraft: false,
    createdBy: p.actorId ?? SCM_SYSTEM_STAFF_ID,
    actor: null,
    auditNote: `Auto: final invoice at delivery of ${p.docNo} (deposit-invoice flow)`,
    invoiceDate: plan.day ?? today,
  });
  if (!r.ok) return { ok: false, status: 'refused', reason: String(r.body.error ?? r.status), body: r.body };
  return { ok: true, status: 'invoiced', invoiceNumber: r.body.invoiceNumber, revenue: r.body.revenue.status, lines: left.length + plan.gifts.length };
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
    } else if (r.status === 'invoiced' && !REVENUE_BOOKED_OR_NOTHING_TO_BOOK.has(r.revenue)) {
      // eslint-disable-next-line no-console
      console.error(`[auto-final-invoice] ${r.invoiceNumber} raised for ${p.docNo} but its revenue is ${r.revenue}`);
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[auto-final-invoice] hook threw for', p.docNo, e);
  }
}

/** `deliveredSen`: what the invoice will charge; `leftToPerson`: why no run raises it, null = it is raised. */
export type DeliveredUninvoiced = { docNo: string; deliveredOn: string | null; deliveredSen: number; leftToPerson: LeftToPerson | null };

/**
 * The company's orders whose final invoice is due (final-invoice-plan.ts),
 * those that charge money first, each group oldest delivery first (owner
 * 2026-09-12: 已送货的根据程序走; 2026-12-21: 主货送到就开，漏开的补开, and the
 * gifts on no invoice 补开 at RM 0). Each carries the day its invoice will carry.
 * Left out: an order whose deliveries were all AutoCount's own (billed by hand,
 * if at all), and one delivered before the company's books start. One whose
 * invoices already make what its deliveries charge is not looked at, unless
 * goods that came back were credited, or one of its deliveries charges nothing:
 * free goods sent on their own after the bill.
 */
export async function deliveredUninvoiced(
  sb: Db,
  companyId: number,
): Promise<{ ok: true; orders: DeliveredUninvoiced[] } | { ok: false; reason: string }> {
  const dos = await paginateAll<{ so_doc_no: string | null; migrated_no_stock: boolean | null; local_total_sen: number | null }>((from, to) => sb.from('delivery_orders')
    .select('so_doc_no, migrated_no_stock, local_total_sen')
    .eq('company_id', companyId)
    .not('status', 'in', DO_NOT_INVOICEABLE_IN_LIST)
    .order('id')
    .range(from, to));
  if (dos.error) return { ok: false, reason: `deliveries: ${dos.error.message}` };
  if (dos.truncated) return { ok: false, reason: 'deliveries: more rows than one read can take' };
  const deliveredSen = new Map<string, number>();
  const ours = new Set<string>();
  const freeDelivery = new Set<string>();
  for (const d of dos.data ?? []) {
    if (!d.so_doc_no) continue;
    deliveredSen.set(d.so_doc_no, (deliveredSen.get(d.so_doc_no) ?? 0) + Number(d.local_total_sen ?? 0));
    if (d.migrated_no_stock === true) continue;
    ours.add(d.so_doc_no);
    if (Number(d.local_total_sen ?? 0) <= 0) freeDelivery.add(d.so_doc_no);
  }

  const [sis, credits] = await Promise.all([
    chunkIn<{ so_doc_no: string; status: string | null; total_sen: number | null }>([...ours], (part, from, to) =>
      sb.from('sales_invoices').select('so_doc_no, status, total_sen').eq('company_id', companyId)
        .filter('so_doc_no', 'in', inList(part)).order('id').range(from, to)),
    paginateAll<{ so_doc_no: string | null }>((from, to) => sb.from('acc_credit_notes').select('so_doc_no')
      .eq('company_id', companyId).eq('status', 'POSTED').not('delivery_return_id', 'is', null).order('id').range(from, to)),
  ]);
  if (sis.error) return { ok: false, reason: `order invoices: ${sis.error.message}` };
  if (sis.truncated) return { ok: false, reason: 'order invoices: more rows than one read can take' };
  if (credits.error) return { ok: false, reason: `credit notes: ${credits.error.message}` };
  if (credits.truncated) return { ok: false, reason: 'credit notes: more rows than one read can take' };
  const billedSen = new Map<string, number>();
  for (const r of sis.data) {
    if (absorbsOrderDeposit(r.status)) billedSen.set(r.so_doc_no, (billedSen.get(r.so_doc_no) ?? 0) + Number(r.total_sen ?? 0));
  }
  const credited = new Set((credits.data ?? []).map((n) => n.so_doc_no));
  const allChargesInvoiced = (docNo: string): boolean => !credited.has(docNo) && !freeDelivery.has(docNo)
    && billedSen.has(docNo) && billedSen.get(docNo)! >= (deliveredSen.get(docNo) ?? 0);
  const read = await loadOrderBilling(sb, companyId, [...ours].filter((docNo) => !allChargesInvoiced(docNo)), todayMyt());
  if (!read.ok) return read;

  const orders = read.orders
    .flatMap((o): DeliveredUninvoiced[] => {
      const plan = finalInvoicePlan(o);
      if (!plan.due) return [];
      return [{ docNo: o.docNo, deliveredOn: plan.day, deliveredSen: plan.sen, leftToPerson: plan.leftToPerson }];
    })
    .sort((a, b) => Number(a.deliveredSen <= 0) - Number(b.deliveredSen <= 0)
      || (a.deliveredOn ?? '9999').localeCompare(b.deliveredOn ?? '9999') || a.docNo.localeCompare(b.docNo));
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
): Promise<{ raised: number; invoiced: string[]; notDue: NotRaised[]; failed: NotRaised[]; left: number }> {
  const out = { raised: 0, invoiced: [] as string[], notDue: [] as NotRaised[], failed: [] as NotRaised[], left: orders.length };
  for (const o of orders) {
    if (Date.now() >= limit.stopAt || out.raised >= limit.orders) break;
    out.left -= 1;
    if (o.leftToPerson) {
      out.notDue.push({ docNo: o.docNo, why: o.leftToPerson });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop -- one invoice at a time, so the numbers follow the delivery days
    const r = await autoFinalInvoiceForOrder(sb, { docNo: o.docNo, companyId, actorId });
    if (!r.ok) out.failed.push({ docNo: o.docNo, why: `${r.status}: ${r.reason}` });
    else if (r.status !== 'invoiced') out.notDue.push({ docNo: o.docNo, why: r.status });
    else {
      out.raised += 1;
      if (REVENUE_BOOKED_OR_NOTHING_TO_BOOK.has(r.revenue)) out.invoiced.push(r.invoiceNumber);
      else out.failed.push({ docNo: o.docNo, why: `${r.invoiceNumber} is raised but not in the books: ${r.revenue}` });
    }
  }
  return out;
}

/** Invoice every order whose final invoice is due — each dated the day its goods
    were delivered — oldest delivery first. Each order answers for itself; one
    refusal does not stop the rest. The switch must be on (the per-order gate
    says so). An order left to a person is skipped, with the reason. `left`: the
    orders the limit did not let it reach. */
export async function invoiceDeliveredOrders(
  sb: Db,
  companyId: number,
  actorId: string | null,
  limit: RunLimit,
): Promise<{ ok: true; invoiced: string[]; skipped: NotRaised[]; left: number } | { ok: false; reason: string }> {
  const backlog = await deliveredUninvoiced(sb, companyId);
  if (!backlog.ok) return backlog;
  const run = await invoiceEach(sb, companyId, backlog.orders, actorId, limit);
  return { ok: true, invoiced: run.invoiced, skipped: [...run.failed, ...run.notDue], left: run.left };
}

/**
 * The daily catch-up, right after the delivered sweep (deliver-due-shipped.ts):
 * an order that is due and has no invoice — only a gift is still owed, a charged
 * line was missed, a run was cut off, a refusal has been put right — is invoiced
 * the next morning. An order whose invoice a person cancelled does not count as
 * waiting here, the others left to a person are named in the log, and a company
 * on the delivery-to-invoice flow has its own catch-up (sweepDeliveryInvoices).
 * `limit` holds for the companies together: its `orders` are the invoices one
 * run raises, the rest go tomorrow.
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
    const orders = backlog.orders.filter((o) => o.leftToPerson !== 'invoice_cancelled');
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
