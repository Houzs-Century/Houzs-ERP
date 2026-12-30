import type { getSupabaseService } from '../../db/supabase';
import { notifySoAmendmentRaised } from '../../services/amendmentNotify';
import type { Env } from '../../types';
import { recordAmendmentRequested } from './amendment-raised-effects';
import { scopeToCompanyId } from './companyScope';
import type { CustomerReply, PostageAddressStatus } from './postage-customer-reply';
import { resolveUserIdByStaffId } from './salesScope';
import { recordSoAudit } from './so-audit';

type Sb = ReturnType<typeof getSupabaseService>;
type SoHead = Record<string, unknown>;

/** The SO columns a customer's reply can change, each with its name in an SO amendment. */
export const REPLY_SO_FIELDS: Readonly<Record<string, string>> = {
  debtor_name: 'debtorName', phone: 'phone', address1: 'address1', address2: 'address2', address3: 'address3', address4: 'address4', city: 'city', postcode: 'postcode',
};
/** The name the ERP writes for what a customer did in WhatsApp. */
export const REPLY_ACTOR = 'Customer (WhatsApp)';
const REASON = 'The customer sent a new address in WhatsApp, in answer to Postage Confirm.';

/** A new address that waits for Logistic. `changes`: the new values by SO column, only those that differ. */
export type ReplyAmendment = { id: string; amendmentNo: string; changes: Record<string, string | null> };

const byField = (changes: Record<string, string | null>, valueOf: (col: string) => string | null): Record<string, string | null> =>
  Object.fromEntries(Object.keys(changes).map((col) => [REPLY_SO_FIELDS[col]!, valueOf(col)]));

/** The amendment of a locked SO, before it is saved, or why there cannot be one now. The rule of one open amendment for each desk is `submitSoAmendment`'s. */
export async function planReplyAmendment(sb: Sb, companyId: number, docNo: string, changes: Record<string, string | null>): Promise<ReplyAmendment | { problem: string } | null> {
  const { data, error } = await scopeToCompanyId(sb.from('so_amendments').select('id, amendment_no, status, lane'), companyId).eq('so_doc_no', docNo).limit(1000);
  if (error) return null;
  const prior = data as Array<{ amendment_no: string | null; status: string; lane: string | null }>;
  const open = prior.find((a) => (a.lane === null ? !['SENT', 'REJECTED'].includes(a.status) : a.lane === 'DELIVERY' && a.status === 'REQUESTED'));
  if (open) return { problem: `The SO is locked and ${open.amendment_no ?? 'an SO Amendment'} is still open, so the new address could not go to Logistic. Finish that one, then correct the address here.` };
  return { id: crypto.randomUUID(), amendmentNo: `${docNo}/A${prior.length + 1}`, changes };
}

/** Sends the new address to Logistic as an SO Amendment (owner 2026-12-30). False when it could not be saved. */
export async function raiseReplyAmendment(env: Env, sb: Sb, companyId: number, head: SoHead, plan: ReplyAmendment): Promise<boolean> {
  const docNo = String(head.doc_no);
  const headerChanges = byField(plan.changes, (col) => plan.changes[col] ?? null);
  const oldHeaderSnapshot = byField(plan.changes, (col) => (head[col] as string | null | undefined) ?? null);
  const { error } = await sb.from('so_amendments').insert({
    id: plan.id, so_doc_no: docNo, amendment_no: plan.amendmentNo, status: 'REQUESTED', lane: 'DELIVERY', reason: REASON, requested_by: null,
    company_id: companyId, header_changes: headerChanges, old_header_snapshot: oldHeaderSnapshot,
  });
  if (error) {
    console.error(`[postage-reply] ${docNo}: the SO Amendment was not saved:`, error);
    return false;
  }
  try {
    await recordAmendmentRequested(sb, {
      docNo, amendmentNo: plan.amendmentNo, lane: 'DELIVERY', actorId: null, actorName: REPLY_ACTOR, reason: REASON, headerKeys: Object.keys(headerChanges),
      headerChanges, oldHeaderSnapshot, columnOf: Object.fromEntries(Object.entries(REPLY_SO_FIELDS).map(([col, field]) => [field, col])),
    });
    await notifySoAmendmentRaised(env, {
      amendmentNo: plan.amendmentNo, soDocNo: docNo, lane: 'DELIVERY', companyId, reason: REASON, requesterName: REPLY_ACTOR, requesterUserId: null,
      salespersonUserId: await resolveUserIdByStaffId(sb, head.salesperson_id as string | null | undefined),
    });
  } catch (e) { console.error(`[postage-reply] ${docNo}: ${plan.amendmentNo} was saved, but not everyone was told:`, e); }
  return true;
}

/**
 * After an SO Amendment was approved: when it carried the customer's new address, the SO is address confirmed. Runs in the
 * transaction of the approval, so false (the SO could not be read or saved) must undo the approval.
 */
export async function confirmApprovedReply(sb: Sb, companyId: number, docNo: string, amendmentIds: readonly string[], at: string): Promise<boolean> {
  const { data, error } = await scopeToCompanyId(sb.from('mfg_sales_orders').select('status, postage_converted_at, postage_address_status, postage_customer_reply'), companyId)
    .eq('doc_no', docNo).maybeSingle();
  if (error) return false;
  const so = data as { status: string | null; postage_converted_at: string | null; postage_address_status: PostageAddressStatus | null; postage_customer_reply: CustomerReply | null } | null;
  const reply = so?.postage_customer_reply;
  if (!so || so.postage_address_status !== 'TO_UPDATE' || !reply?.amendmentId || !amendmentIds.includes(reply.amendmentId)) return true;
  const saved = await sb.from('mfg_sales_orders').update({
    postage_address_status: 'CONFIRMED', postage_converted_at: so.postage_converted_at ?? at, postage_customer_reply: { ...reply, problem: null },
  }).eq('company_id', companyId).eq('doc_no', docNo);
  if (saved.error) return false;
  await recordSoAudit(sb as unknown as Parameters<typeof recordSoAudit>[0], {
    docNo, action: 'UPDATE_DETAILS', actorId: null, actorName: REPLY_ACTOR, statusSnapshot: so.status, source: 'chat-callback',
    fieldChanges: [{ field: 'postageAddressStatus', from: 'TO_UPDATE', to: 'CONFIRMED' }], note: "Logistic approved the customer's new address, so the postage address is confirmed",
  });
  return true;
}
