// ---------------------------------------------------------------------------
// co-delivery-siblings.ts — the "don't leave a co-delivered order out of the
// WhatsApp" safeguard for the Delivery Planning board (owner 2026-12-03).
//
// When staff press "Send Now" for a delivery follow-up, the board only sends
// the orders they ticked. A customer with two orders going out on the SAME day
// could get a follow-up for one and silence for the other — the real sighting
// was Chew (HC-SO-013288 sofa + HC-SO-2610-341 bedframe, both 2026-12-08): only
// the bedframe was messaged, and the customer replied "woth sofa?".
//
// Given the ticked Sales Orders, this finds that customer's OTHER orders on the
// same effective delivery date that have NOT yet had their own delivery opener,
// so the board can surface them (default-included, operator may opt out) and the
// /send path can fold them into the same message as a backstop. Matching is by
// (normalised phone, company_id, effective delivery date) — never across
// companies (a 2990 order keeps 2990's profile) and never across dates.
// ---------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { scopeToAllowedCompanies } from './companyScope';
import { lorryDosOnly } from './delivery-type';
import { TO_SEND_POSTAGE } from './message-status-values';
import { postageIsOn } from './postage-switch';
import { doHasArrived } from '../shared/do-shipped-states';
import { effectiveSoDelivery, type SoDeliveryDateRow } from '../shared';
import { normalizePhone } from '../shared/phone';
import { salesOrderRefOf } from '../../../../shared/src/lib/customer-ref';

type SiblingCtx = Context<{ Bindings: Env; Variables: Variables }>;

/** Delivery Message Status values a co-delivered sibling may carry and still be
 *  safe to fold into a delivery follow-up: the order has NOT yet been sent its
 *  own delivery opener, so bundling it does not re-open (and thus unlock) a
 *  conversation the customer already answered. "(D)" is the board's delivery-
 *  date conversation (frontend MESSAGE_STATUSES). A blank / null status is the
 *  freshly-ready order that has never been touched. Every later state ("Done
 *  Send", "Done Scheduling", "Pending Reschedule (D)", the driver / balance /
 *  reminder / EM states) is deliberately left out — those orders are already in
 *  flight and must not be silently re-opened. */
export const SENDABLE_DELIVERY_SIBLING_STATUSES: ReadonlySet<string> = new Set<string>([
  'To Send Delivery Date',
  'Not Sent (D)',
]);

/** True when a would-be sibling's Delivery Message Status still allows it to be
 *  folded into a delivery follow-up (see SENDABLE_DELIVERY_SIBLING_STATUSES). */
export function isSendableDeliverySibling(status: string | null | undefined): boolean {
  const s = String(status ?? '').trim();
  return s === '' || SENDABLE_DELIVERY_SIBLING_STATUSES.has(s);
}

/** One co-delivered order the operator did NOT tick but which shares a ticked
 *  order's customer (phone + company) and effective delivery date. */
export interface DeliverySiblingRow {
  so_doc_no: string;
  phone: string;
  debtor_name: string;
  branding: string;
  ref: string;
  company_id: number | null;
  effective_date: string;
  delivery_message_status: string | null;
}

export interface FindDeliverySiblingsResult {
  siblings: DeliverySiblingRow[];
  readError?: { code: string; reason: string };
}

const groupKey = (phone: string, companyId: number, effDate: string): string =>
  `${phone}\u0000${companyId}\u0000${effDate}`;

/**
 * Fold detected siblings into the send's doc list, minus the ones the operator
 * unticked (excludeDocNos). Returns the expanded docNos and the folded-in docs
 * (autoIncluded) so the response can tell the board what grew. A pure function
 * so the /send wiring is covered without standing up the whole route.
 */
export function expandWithSiblings(
  selectedDocNos: string[],
  siblings: DeliverySiblingRow[],
  excludeDocNos: string[],
): { docNos: string[]; autoIncluded: Array<{ docNo: string; phone: string }> } {
  const excluded = new Set(excludeDocNos);
  const added = siblings.filter((s) => !excluded.has(s.so_doc_no));
  return {
    docNos: [...selectedDocNos, ...added.map((s) => s.so_doc_no)],
    autoIncluded: added.map((s) => ({ docNo: s.so_doc_no, phone: s.phone })),
  };
}

/**
 * Find the co-delivered siblings of a set of ticked Sales Orders: other orders
 * for the SAME (normalised phone, company, effective delivery date) that are
 * sendable (not draft / cancelled, have a phone, not yet past the delivery
 * opener) and are NOT themselves in `selectedDocNos`. Company-scoped like every
 * other board read — the service-role client bypasses RLS, so the company_id
 * predicate is the only boundary. The candidate read is broad (the few company /
 * date pairs in play), then matched exactly per (phone, company, date) in JS,
 * because phone equality must run through normalizePhone (a stored "+60..." /
 * "0176..." / "+6060..." all mean one number) and a SQL predicate cannot.
 */
export async function findDeliverySiblings(
  c: SiblingCtx,
  selectedDocNos: string[],
  doDates: ReadonlyMap<string, string>,
): Promise<FindDeliverySiblingsResult> {
  const selected = [...new Set(selectedDocNos)];
  if (selected.length === 0) return { siblings: [] };
  const sb = c.get('supabase');

  const { data: selRaw, error: selErr } = await scopeToAllowedCompanies(
    sb.from('mfg_sales_orders')
      .select('doc_no, phone, company_id, customer_delivery_date, amended_delivery_date')
      .in('doc_no', selected),
    c,
  );
  if (selErr) return { siblings: [], readError: { code: 'sibling_selection_load_failed', reason: selErr.message } };

  const targets = new Set<string>();
  const companyIds = new Set<number>();
  const dates = new Set<string>();
  for (const r of (selRaw as Array<Record<string, unknown>> | null) ?? []) {
    const phone = normalizePhone(r.phone == null ? null : String(r.phone));
    if (!phone) continue;
    if (r.company_id == null) continue;
    const companyId = Number(r.company_id);
    const eff = doDates.get(String(r.doc_no)) ?? effectiveSoDelivery(r as SoDeliveryDateRow);
    if (!eff) continue;
    targets.add(groupKey(phone, companyId, eff));
    companyIds.add(companyId);
    dates.add(eff);
  }
  if (targets.size === 0) return { siblings: [] };

  const dateList = [...dates];
  const { data: candRaw, error: candErr } = await scopeToAllowedCompanies(
    sb.from('mfg_sales_orders')
      .select('doc_no, phone, company_id, debtor_name, branding, ref, customer_so_no, customer_delivery_date, amended_delivery_date, delivery_message_status, status')
      .in('company_id', [...companyIds])
      .neq('status', 'DRAFT')
      .neq('status', 'CANCELLED')
      .or(`amended_delivery_date.in.(${dateList.join(',')}),customer_delivery_date.in.(${dateList.join(',')})`),
    c,
  );
  if (candErr) return { siblings: [], readError: { code: 'sibling_candidate_load_failed', reason: candErr.message } };

  const selectedSet = new Set(selected);
  const seen = new Set<string>();
  const siblings: DeliverySiblingRow[] = [];
  for (const r of (candRaw as Array<Record<string, unknown>> | null) ?? []) {
    const docNo = String(r.doc_no ?? '');
    if (!docNo || selectedSet.has(docNo) || seen.has(docNo)) continue;
    const phone = normalizePhone(r.phone == null ? null : String(r.phone));
    if (!phone) continue;
    if (r.company_id == null) continue;
    const companyId = Number(r.company_id);
    const eff = effectiveSoDelivery(r as SoDeliveryDateRow);
    if (!eff) continue;
    if (!targets.has(groupKey(phone, companyId, eff))) continue;
    if (r.delivery_message_status !== TO_SEND_POSTAGE && !isSendableDeliverySibling(r.delivery_message_status as string | null)) continue;
    seen.add(docNo);
    siblings.push({
      so_doc_no: docNo,
      phone: String(r.phone ?? ''),
      debtor_name: String(r.debtor_name ?? ''),
      branding: String(r.branding ?? ''),
      ref: salesOrderRefOf(r),
      company_id: companyId,
      effective_date: eff,
      delivery_message_status: (r.delivery_message_status as string | null) ?? null,
    });
  }
  const marked = siblings.filter((s) => s.delivery_message_status === TO_SEND_POSTAGE).map((s) => s.so_doc_no);
  if (marked.length === 0) return { siblings };
  const postageOn = await postageIsOn(sb).catch((e: Error) => e);
  if (postageOn instanceof Error) return { siblings: [], readError: { code: 'sibling_candidate_load_failed', reason: postageOn.message } };
  if (!postageOn) return { siblings: siblings.filter((s) => s.delivery_message_status !== TO_SEND_POSTAGE) };
  const { data: lorry, error: lorryErr } = await lorryDosOnly(scopeToAllowedCompanies(
    sb.from('delivery_orders').select('so_doc_no, status').in('so_doc_no', marked).neq('status', 'CANCELLED'), c,
  ));
  if (lorryErr) return { siblings: [], readError: { code: 'sibling_candidate_load_failed', reason: lorryErr.message } };
  const onLorry = new Set((lorry as Array<{ so_doc_no: string; status: string | null }>).filter((d) => !doHasArrived(d.status)).map((d) => d.so_doc_no));
  return { siblings: siblings.filter((s) => s.delivery_message_status !== TO_SEND_POSTAGE || onLorry.has(s.so_doc_no)) };
}
