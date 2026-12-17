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
// The conversion is lib/si-from-do's core — the same rules, refusals and
// side effects the picker path has, with no request to hand. Everything here
// is best-effort at the hook: a delivery is never blocked by its invoice.
// ----------------------------------------------------------------------------

import { loadDepositInvoiceSettings } from '../../acc/deposit-invoices';
import { companyCodeById } from './doc-no';
import { docPrefixForCode } from './companyScope';
import { absorbsOrderDeposit } from './si-order-deposit';
import { doLineRemaining, siTransferRefusal } from './do-line-remaining';
import { createSalesInvoiceFromDoLines } from './si-from-do';
import { SO_DELIVERED_OR_BEYOND } from '../shared/so-deliverable-states';
import { chunkIn, inList, paginateAll } from './paginate-all';
import { loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import { flowActiveOn } from './delivery-invoice-flow';
import { runDeliveryInvoiceForOrder } from './delivery-invoice-run';
import { todayMyt } from './my-time';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

export type AutoFinalInvoiceResult =
  | { ok: true; status: 'switched_off' | 'no_company' | 'already_invoiced' | 'nothing_to_invoice' | 'delivery_flow_waiting' | 'invoice_cancelled' }
  | { ok: true; status: 'invoiced'; invoiceNumber: string; revenue: string; lines: number }
  | { ok: false; status: 'read_failed' | 'refused'; reason: string; body?: Record<string, unknown> };

/**
 * Invoice one delivered order off its delivered, not-yet-billed lines — when
 * the company's switch is on, the order has no live invoice yet, and there
 * is something left to bill. Idempotent: a second call finds the invoice.
 */
export async function autoFinalInvoiceForOrder(
  sb: Db,
  p: { docNo: string; companyId: number | null; actorId: string | null; invoiceDate?: string | null },
): Promise<AutoFinalInvoiceResult> {
  if (p.companyId == null) return { ok: true, status: 'no_company' };
  /* Once a company's delivery-to-invoice flow runs (owner 2026-12-08), its
     rules decide instead: photo delivered, the whole order, no open Problem,
     dated the delivery day (delivery-invoice-flow.ts). Before its start day,
     and for a company that never switched it on, nothing here changes. */
  const flow = await loadDeliveryInvoiceFlow(sb, p.companyId);
  if (!flow.ok) return { ok: false, status: 'read_failed', reason: `delivery flow: ${flow.reason}` };
  if (flowActiveOn(flow.settings, todayMyt())) {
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
    .select('id, status').eq('so_doc_no', p.docNo).eq('company_id', p.companyId);
  if (doErr) return { ok: false, status: 'read_failed', reason: `deliveries: ${doErr.message}` };
  const doIds = ((dos ?? []) as Array<{ id: string; status: string | null }>)
    .filter((d) => siTransferRefusal(d.status) == null)
    .map((d) => d.id);
  if (doIds.length === 0) return { ok: true, status: 'nothing_to_invoice' };
  const rem = await doLineRemaining(sb, doIds, 'invoiceable');
  if (!rem.ok) return { ok: false, status: 'read_failed', reason: `remaining: ${rem.reason}` };
  const picks = [...rem.lines.values()]
    .filter((l) => l.remaining > 0)
    .map((l) => ({ doItemId: l.doItemId, qty: l.remaining }));
  if (picks.length === 0) return { ok: true, status: 'nothing_to_invoice' };

  const r = await createSalesInvoiceFromDoLines(sb, {
    companyId: p.companyId,
    docPrefix: docPrefixForCode(code),
    picks,
    asDraft: false,
    createdBy: p.actorId,
    actor: null,
    auditNote: `Auto: final invoice at delivery of ${p.docNo} (deposit-invoice flow)`,
    invoiceDate: p.invoiceDate ?? null,
  });
  if (!r.ok) return { ok: false, status: 'refused', reason: String(r.body.error ?? r.status), body: r.body };
  return { ok: true, status: 'invoiced', invoiceNumber: r.body.invoiceNumber, revenue: r.body.revenue.status, lines: picks.length };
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



export type DeliveredUninvoiced = { docNo: string; deliveredOn: string | null };

/**
 * The company's delivered orders with no live sales invoice — what the switch
 * being turned on AFTER those deliveries left behind (owner 2026-09-12: 已送货的
 * 根据程序走). Each carries the day its goods left: the latest delivered_at of
 * its invoiceable deliveries, else the customer delivery date, else nothing
 * (the invoice is then dated today).
 */
export async function deliveredUninvoiced(
  sb: Db,
  companyId: number,
): Promise<{ ok: true; orders: DeliveredUninvoiced[] } | { ok: false; reason: string }> {
  const so = await paginateAll<{ doc_no: string }>((from, to) => sb.from('mfg_sales_orders')
    .select('doc_no, status')
    .eq('company_id', companyId)
    .in('status', [...SO_DELIVERED_OR_BEYOND])
    .order('doc_no')
    .range(from, to));
  if (so.error) return { ok: false, reason: `orders: ${so.error.message}` };
  if (so.truncated) return { ok: false, reason: 'orders: more delivered orders than one read can take' };
  const docNos = (so.data ?? []).map((r) => String(r.doc_no));
  if (docNos.length === 0) return { ok: true, orders: [] };

  const invoiced = new Set<string>();
  const deliveredOn = new Map<string, string>();
  const sis = await chunkIn<{ so_doc_no: string | null; status?: string | null }>(docNos, (part, from, to) =>
    sb.from('sales_invoices').select('so_doc_no, status').eq('company_id', companyId)
      .filter('so_doc_no', 'in', inList(part)).order('id').range(from, to));
  if (sis.error) return { ok: false, reason: `order invoices: ${sis.error.message}` };
  if (sis.truncated) return { ok: false, reason: 'order invoices: more rows than one read can take' };
  for (const r of sis.data) {
    if (r.so_doc_no && absorbsOrderDeposit(r.status)) invoiced.add(String(r.so_doc_no));
  }
  const dos = await chunkIn<{ so_doc_no: string | null; status: string | null; delivered_at?: string | null; customer_delivery_date?: string | null }>(docNos, (part, from, to) =>
    sb.from('delivery_orders').select('so_doc_no, status, delivered_at, customer_delivery_date').eq('company_id', companyId)
      .filter('so_doc_no', 'in', inList(part)).order('id').range(from, to));
  if (dos.error) return { ok: false, reason: `deliveries: ${dos.error.message}` };
  if (dos.truncated) return { ok: false, reason: 'deliveries: more rows than one read can take' };
  for (const d of dos.data) {
    if (!d.so_doc_no || siTransferRefusal(d.status) != null) continue;
    const day = String(d.delivered_at ?? d.customer_delivery_date ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const at = deliveredOn.get(String(d.so_doc_no));
    if (!at || day > at) deliveredOn.set(String(d.so_doc_no), day);
  }
  return {
    ok: true,
    orders: docNos.filter((d) => !invoiced.has(d)).map((docNo) => ({ docNo, deliveredOn: deliveredOn.get(docNo) ?? null })),
  };
}

/** Invoice every delivered, uninvoiced order — each dated the day its goods
    left — in order-number order. Each order answers for itself; one refusal
    does not stop the rest. The switch must be on (the per-order gate says so). */
export async function invoiceDeliveredOrders(
  sb: Db,
  companyId: number,
  actorId: string | null,
): Promise<{ ok: true; invoiced: string[]; skipped: Array<{ docNo: string; why: string }> } | { ok: false; reason: string }> {
  const backlog = await deliveredUninvoiced(sb, companyId);
  if (!backlog.ok) return backlog;
  const invoiced: string[] = [];
  const skipped: Array<{ docNo: string; why: string }> = [];
  for (const o of backlog.orders) {
    const r = await autoFinalInvoiceForOrder(sb, { docNo: o.docNo, companyId, actorId, invoiceDate: o.deliveredOn });
    if (!r.ok) skipped.push({ docNo: o.docNo, why: `${r.status}: ${r.reason}` });
    else if (r.status !== 'invoiced') skipped.push({ docNo: o.docNo, why: r.status });
    else invoiced.push(r.invoiceNumber);
  }
  return { ok: true, invoiced, skipped };
}
