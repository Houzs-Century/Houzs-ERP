import { companiesWithFlowOn, loadDeliveryInvoiceFlow } from './delivery-invoice-settings';
import {
  flowSwitchedOn, giftsToFollow, leftToFinance, linesToBill, planOrderInvoice,
  type DoForInvoice, type DoLineForInvoice, type HoldResolution, type ReturnLineForInvoice, type SoLineForInvoice,
} from './delivery-invoice-flow';
import { deliveredDayOf } from './delivery-arrival';
import { doLineRemaining } from './do-line-remaining';
import { toFollowOnInvoices } from './gifts-to-follow';
import { createSalesInvoiceFromDoLines } from './si-from-do';
import { absorbsOrderDeposit } from './si-order-deposit';
import { companyCodeById } from './doc-no';
import { docPrefixForCode } from './companyScope';
import { mytDateOf } from './my-time';
import { chunkIn, readAllIn } from './paginate-all';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';
import { DO_ARRIVED_STATES, doCountsAsInvoiceable } from '../shared/do-shipped-states';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

export type DeliveryInvoiceRunResult =
  | { ok: true; status: 'flow_off' | 'no_order' | 'nothing_new' | 'not_all_delivered' | 'held' | 'free_only' | 'invoice_cancelled' }
  | { ok: true; status: 'invoiced'; invoiceNumber: string; invoiceDate: string; doIds: string[]; lines: number; revenue: string }
  | { ok: false; status: 'read_failed' | 'refused'; reason: string };

type DoRow = {
  id: string; status: string | null; delivered_at: string | null; customer_delivered_date: string | null;
  pod_r2_key: string | null; pod_photo_keys: unknown;
};
type IssueRow = {
  delivery_order_id: string | null; holds_invoice: boolean | null; resolution: string | null; resolved_at: string | null;
};

const photoCountOf = (d: DoRow): number => {
  const keys = Array.isArray(d.pod_photo_keys) ? d.pod_photo_keys.filter((k) => typeof k === 'string' && k) : [];
  if (keys.length > 0) return keys.length;
  return d.pod_r2_key ? 1 : 0;
};

const lastSettledOf = (issues: readonly IssueRow[]): IssueRow | null => issues
  .filter((i) => i.holds_invoice === true && (i.resolution === 'counted' || i.resolution === 'case_closed') && i.resolved_at)
  .sort((a, b) => String(b.resolved_at).localeCompare(String(a.resolved_at)))[0] ?? null;

/** One delivery's holds, as the rule reads them: any unsettled Problem holds
 *  it; the latest settling (counted / case closed) says how it counts. */
export function holdStateOf(issues: readonly IssueRow[]): { openHold: boolean; settledBy: HoldResolution | null; settledDay: string | null } {
  const openHold = issues.some((i) => i.holds_invoice === true && i.resolution == null);
  const last = lastSettledOf(issues);
  if (!last) return { openHold, settledBy: null, settledDay: null };
  return { openHold, settledBy: last.resolution as HoldResolution, settledDay: mytDateOf(String(last.resolved_at)) };
}

/** The latest of these moments; the ones that are missing do not count. */
export const latestOf = (...times: Array<string | null | undefined>): string | null =>
  times.filter((t): t is string => !!t).reduce<string | null>((a, b) => (a == null || Date.parse(b) > Date.parse(a) ? b : a), null);

/** When each of these cancelled sales invoices of the company was cancelled. */
export async function cancelTimesOf(sb: Db, companyId: number, invoiceIds: string[]):
  Promise<{ ok: true; at: Map<string, string> } | { ok: false; reason: string }> {
  const [sis, audit] = await Promise.all([
    chunkIn<{ id: string; updated_at: string }>(invoiceIds, (part, from, to) => sb.from('sales_invoices')
      .select('id, updated_at').eq('company_id', companyId).in('id', part).order('id').range(from, to)),
    chunkIn<{ entity_id: string; created_at: string }>(invoiceIds, (part, from, to) => sb.from('entity_audit_log')
      .select('entity_id, created_at').eq('entity_type', 'SALES_INVOICE').eq('action', 'CANCEL')
      .eq('company_id', companyId).in('entity_id', part).order('id').range(from, to)),
  ]);
  if (sis.error) return { ok: false, reason: sis.error.message };
  if (audit.error) return { ok: false, reason: audit.error.message };
  const cancelled = new Map<string, string>();
  for (const a of audit.data) cancelled.set(a.entity_id, latestOf(cancelled.get(a.entity_id), a.created_at) as string);
  // shortcut: updated_at also moves with any later recompute, so it only stands in for a cancel whose history row was not written; a cancelled_at column on sales_invoices would replace both reads.
  const at = new Map(sis.data.map((s) => [s.id, cancelled.get(s.id) ?? s.updated_at]));
  if (at.size < invoiceIds.length) return { ok: false, reason: 'one of them could not be found' };
  return { ok: true, at };
}

/**
 * Raise the order's invoice if the flow says it is due (rules:
 * delivery-invoice-flow.ts). Reads the order's live deliveries, their lines,
 * returns and Problem reports; the invoice carries only the deliveries that
 * count and are not yet billed, dated the latest of their days. Run after
 * every event that can complete an order (Delivered, photos added later,
 * Count as delivered, a service case completed, the order turning DELIVERED,
 * the daily catch-up). Idempotent: a delivery already on an invoice is never
 * billed twice, so any caller may run it again.
 */
export async function runDeliveryInvoiceForOrder(
  sb: Db,
  p: { docNo: string; companyId: number; actorId: string | null },
): Promise<DeliveryInvoiceRunResult> {
  const flow = await loadDeliveryInvoiceFlow(sb, p.companyId);
  if (!flow.ok) return { ok: false, status: 'read_failed', reason: `settings: ${flow.reason}` };
  if (!flowSwitchedOn(flow.settings)) return { ok: true, status: 'flow_off' };

  const { data: so, error: soErr } = await sb.from('mfg_sales_orders')
    .select('doc_no, status').eq('doc_no', p.docNo).eq('company_id', p.companyId).maybeSingle();
  if (soErr) return { ok: false, status: 'read_failed', reason: `order: ${soErr.message}` };
  if (!so) return { ok: true, status: 'no_order' };

  const { data: soItems, error: soItemsErr } = await sb.from('mfg_sales_order_items')
    .select('id, item_group, item_code, qty, total_sen, cancelled').eq('doc_no', p.docNo).eq('company_id', p.companyId);
  if (soItemsErr) return { ok: false, status: 'read_failed', reason: `order lines: ${soItemsErr.message}` };
  const soLines: SoLineForInvoice[] = ((soItems ?? []) as Array<{ id: string; item_group: string | null; item_code: string | null; qty: number | null; total_sen: number | null; cancelled: boolean | null }>)
    .map((l) => ({ id: l.id, itemGroup: l.item_group, itemCode: l.item_code, qty: Number(l.qty) || 0, totalSen: Number(l.total_sen) || 0, cancelled: l.cancelled === true }));

  const { data: doRows, error: doErr } = await sb.from('delivery_orders')
    .select('id, status, delivered_at, customer_delivered_date, pod_r2_key, pod_photo_keys')
    .eq('so_doc_no', p.docNo).eq('company_id', p.companyId);
  if (doErr) return { ok: false, status: 'read_failed', reason: `deliveries: ${doErr.message}` };
  const dos = ((doRows ?? []) as DoRow[]).filter((d) => doCountsAsInvoiceable(d.status));
  if (dos.length === 0) return { ok: true, status: 'nothing_new' };
  const doIds = dos.map((d) => d.id);

  const { data: doItems, error: doItemsErr } = await readAllIn(doIds, (batch, from, to) => sb.from('delivery_order_items')
    .select('id, delivery_order_id, so_item_id, qty').eq('company_id', p.companyId).in('delivery_order_id', batch).order('created_at').order('id').range(from, to));
  if (doItemsErr) return { ok: false, status: 'read_failed', reason: `delivery lines: ${doItemsErr.message}` };
  const doItemRows = (doItems ?? []) as Array<{ id: string; delivery_order_id: string; so_item_id: string | null; qty: number | null }>;
  const doLines: DoLineForInvoice[] = doItemRows.map((l) => ({ doId: l.delivery_order_id, soItemId: l.so_item_id, qty: Number(l.qty) || 0 }));
  const soItemOfDoItem = new Map(doItemRows.map((l) => [l.id, l.so_item_id]));

  const returnLines: ReturnLineForInvoice[] = [];
  if (doItemRows.length > 0) {
    const { data: drItems, error: drErr } = await readAllIn(doItemRows.map((l) => l.id), (batch, from, to) => sb.from('delivery_return_items')
      .select('do_item_id, qty_returned, delivery_returns!inner(status)')
      .eq('company_id', p.companyId).in('do_item_id', batch)
      .neq('delivery_returns.status', 'CANCELLED').order('created_at').order('id').range(from, to));
    if (drErr) return { ok: false, status: 'read_failed', reason: `returns: ${drErr.message}` };
    for (const r of (drItems ?? []) as Array<{ do_item_id: string | null; qty_returned: number | null }>) {
      if (!r.do_item_id) continue;
      returnLines.push({ soItemId: soItemOfDoItem.get(r.do_item_id) ?? null, qty: Number(r.qty_returned) || 0 });
    }
  }

  const { data: issueRows, error: issueErr } = await readAllIn(doIds, (batch, from, to) => sb.from('delivery_issues')
    .select('delivery_order_id, holds_invoice, resolution, resolved_at')
    .eq('company_id', p.companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (issueErr) return { ok: false, status: 'read_failed', reason: `problem reports: ${issueErr.message}` };
  const issuesByDo = new Map<string, IssueRow[]>();
  for (const i of (issueRows ?? []) as IssueRow[]) {
    if (!i.delivery_order_id) continue;
    issuesByDo.set(i.delivery_order_id, [...(issuesByDo.get(i.delivery_order_id) ?? []), i]);
  }

  const rem = await doLineRemaining(sb, doIds, 'invoiceable');
  if (!rem.ok) return { ok: false, status: 'read_failed', reason: `remaining: ${rem.reason}` };
  const remainingByDo = new Map<string, Array<{ doItemId: string; qty: number; cancelledInvoiceIds: string[] }>>();
  for (const l of rem.lines.values()) {
    if (l.remaining <= 0) continue;
    remainingByDo.set(l.deliveryOrderId, [...(remainingByDo.get(l.deliveryOrderId) ?? []),
      { doItemId: l.doItemId, qty: l.remaining, cancelledInvoiceIds: l.cancelledInvoiceIds }]);
  }

  const forInvoice: DoForInvoice[] = dos.map((d) => ({
    id: d.id,
    status: d.status,
    photoCount: photoCountOf(d),
    deliveredDay: deliveredDayOf(d),
    ...holdStateOf(issuesByDo.get(d.id) ?? []),
    invoiced: !remainingByDo.has(d.id),
  }));
  const plan = planOrderInvoice({ settings: flow.settings, dos: forInvoice, soLines, doLines, returnLines });
  if (!plan.invoice) return { ok: true, status: plan.why };

  const billing = plan.doIds.map((id) => ({ doId: id, lines: remainingByDo.get(id) ?? [] }));
  const picks = billing.flatMap((b) => b.lines.map((l) => ({ doItemId: l.doItemId, qty: l.qty })));
  if (picks.length === 0) return { ok: true, status: 'nothing_new' };

  const cancelledIds = [...new Set(billing.flatMap((b) => b.lines.flatMap((l) => l.cancelledInvoiceIds)))];
  if (cancelledIds.length > 0) {
    const cancels = await cancelTimesOf(sb, p.companyId, cancelledIds);
    if (!cancels.ok) return { ok: false, status: 'read_failed', reason: `cancelled invoices: ${cancels.reason}` };
    const toBill = new Set(linesToBill(soLines).map((l) => l.id));
    const left = leftToFinance(billing.map((b) => ({
      countedAt: latestOf(dos.find((d) => d.id === b.doId)?.delivered_at, lastSettledOf(issuesByDo.get(b.doId) ?? [])?.resolved_at),
      cancelledAt: latestOf(...b.lines.flatMap((l) => l.cancelledInvoiceIds.map((id) => cancels.at.get(id)))),
      bringsPriced: b.lines.some((l) => toBill.has(soItemOfDoItem.get(l.doItemId) ?? '')),
    })));
    if (left) return { ok: true, status: 'invoice_cancelled' };
  }

  const priced = new Set(soLines.filter((l) => !l.cancelled && l.totalSen > 0).map((l) => l.id));
  const anyPriced = picks.some((k) => priced.has(soItemOfDoItem.get(k.doItemId) ?? ''));
  if (!anyPriced) {
    const { data: sis, error: siErr } = await sb.from('sales_invoices')
      .select('status').eq('so_doc_no', p.docNo).eq('company_id', p.companyId);
    if (siErr) return { ok: false, status: 'read_failed', reason: `order invoices: ${siErr.message}` };
    if (((sis ?? []) as Array<{ status?: string | null }>).some((r) => absorbsOrderDeposit(r.status))) {
      return { ok: true, status: 'free_only' };
    }
  }

  const earlier = await toFollowOnInvoices(sb, p.companyId, soLines.map((l) => l.id));
  if (!earlier.ok) return { ok: false, status: 'read_failed', reason: `gifts to follow: ${earlier.reason}` };
  const listed = new Map(earlier.qty);
  const pickedQty = new Map(picks.map((k) => [k.doItemId, k.qty]));
  for (const l of rem.lines.values()) {
    const soItemId = soItemOfDoItem.get(l.doItemId);
    if (soItemId) listed.set(soItemId, (listed.get(soItemId) ?? 0) + l.invoiced + (pickedQty.get(l.doItemId) ?? 0));
  }
  const gifts = (so as { status?: string | null }).status === 'CLOSED' ? [] : giftsToFollow(soLines, listed);

  const code = await companyCodeById(sb, p.companyId);
  if (!code) return { ok: false, status: 'read_failed', reason: `company ${p.companyId} has no code to number under` };
  const r = await createSalesInvoiceFromDoLines(sb, {
    companyId: p.companyId,
    docPrefix: docPrefixForCode(code),
    picks,
    toFollow: gifts,
    asDraft: false,
    createdBy: p.actorId ?? SCM_SYSTEM_STAFF_ID,
    actor: null,
    auditNote: `Auto: sales invoice at delivery of ${p.docNo} (delivery to invoice flow)`,
    invoiceDate: plan.invoiceDate,
  });
  if (!r.ok) return { ok: false, status: 'refused', reason: String(r.body.error ?? r.status) };
  return {
    ok: true, status: 'invoiced', invoiceNumber: r.body.invoiceNumber, invoiceDate: plan.invoiceDate, doIds: plan.doIds,
    lines: picks.length + gifts.length, revenue: r.body.revenue.status,
  };
}

/** The hook form: never throws, never blocks the delivery that called it. */
export async function runDeliveryInvoiceBestEffort(
  sb: Db,
  p: { docNo: string | null | undefined; companyId: number | null | undefined; actorId: string | null },
): Promise<DeliveryInvoiceRunResult | null> {
  if (!p.docNo || p.companyId == null) return null;
  try {
    const r = await runDeliveryInvoiceForOrder(sb, { docNo: p.docNo, companyId: p.companyId, actorId: p.actorId });
    if (!r.ok) {
      // eslint-disable-next-line no-console -- best-effort hook: the log is the trail
      console.error('[delivery-invoice] not raised for', p.docNo, r.status, r.reason);
    }
    return r;
  } catch (e) {
    // eslint-disable-next-line no-console -- best-effort hook: the log is the trail
    console.error('[delivery-invoice] threw for', p.docNo, e);
    return null;
  }
}

/** The order of a delivery, for hooks that hold only the delivery's id. */
export async function runDeliveryInvoiceForDo(sb: Db, doId: string, actorId: string | null): Promise<DeliveryInvoiceRunResult | null> {
  try {
    // company-scope: the DO id is the caller's own, already-authorised delivery;
    // its company comes from the row itself and scopes every read after.
    const { data, error } = await sb.from('delivery_orders').select('so_doc_no, company_id').eq('id', doId).maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as { so_doc_no?: string | null; company_id?: number | null } | null;
    return await runDeliveryInvoiceBestEffort(sb, { docNo: row?.so_doc_no ?? null, companyId: row?.company_id ?? null, actorId });
  } catch (e) {
    // eslint-disable-next-line no-console -- best-effort hook: the log is the trail
    console.error('[delivery-invoice] could not read delivery', doId, e);
    return null;
  }
}

const SWEEP_ORDERS_PER_COMPANY = 300;

/**
 * The daily catch-up (10:10 MYT, after the delivered sweep): every order of a
 * company whose flow runs, with a delivery that arrived since the start day,
 * is run once more. A missed hook (a failed request, a photo added by an
 * unusual path) is invoiced the next morning; everything else is a no-op.
 */
export async function sweepDeliveryInvoices(sb: Db, today: string):
  Promise<{ companies: number; orders: number; invoiced: string[]; failed: number }> {
  const out = { companies: 0, orders: 0, invoiced: [] as string[], failed: 0 };
  for (const co of await companiesWithFlowOn(sb, today)) {
    out.companies += 1;
    const { data: dos, error: doErr } = await sb.from('delivery_orders')
      .select('so_doc_no')
      .eq('company_id', co.companyId).in('status', [...DO_ARRIVED_STATES])
      .gte('delivered_at', `${co.fromDate}T00:00:00+08:00`)
      .order('delivered_at', { ascending: false }).limit(SWEEP_ORDERS_PER_COMPANY * 3);
    if (doErr) { out.failed += 1; continue; }
    const docNos = [...new Set(((dos ?? []) as Array<{ so_doc_no: string | null }>).map((d) => d.so_doc_no).filter((x): x is string => !!x))]
      .slice(0, SWEEP_ORDERS_PER_COMPANY);
    for (const docNo of docNos) {
      out.orders += 1;
      const r = await runDeliveryInvoiceBestEffort(sb, { docNo, companyId: co.companyId, actorId: null });
      if (!r || !r.ok) out.failed += 1;
      else if (r.status === 'invoiced') out.invoiced.push(r.invoiceNumber);
    }
  }
  return out;
}
