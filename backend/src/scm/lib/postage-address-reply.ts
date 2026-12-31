import { ChatTapLogFailed, logChatTap, type ChatTapInput, type ChatTapResult } from '../../lib/chat-callback-record';
import type { getSupabaseService } from '../../db/supabase';
import { fitAddressLines } from '../../services/autocount-address-fit';
import type { Env } from '../../types';
import { soProcessingLocked } from '../routes/mfg-sales-orders';
import { DO_ADDRESS_LINE_MAX } from '../shared/do-address-limit';
import { normalizePhone } from '../shared/phone';
import { SO_DELIVERED_OR_BEYOND, soCanRaiseDo } from '../shared/so-deliverable-states';
import { enqueueEdit } from './autocount-outbox';
import { canonicalizeMyState } from './canonical-state';
import { scopeToCompanyId } from './companyScope';
import { joinDeliveryAddress, KIND_AUTOMATION } from './delivery-message-kinds';
import { addressChangeWaits, addressLocks, sosWithAddressChangeWaiting } from './postage-address-locks';
import { sameAddressText, type CustomerReply, type ReplyFields } from './postage-customer-reply';
import { openPostageDos } from './postage-open-dos';
import { parcelAddressText, withParcelAddress, type ParcelAddress } from './postage-parcel-address';
import { planReplyAmendment, raiseReplyAmendment, REPLY_ACTOR, REPLY_SO_FIELDS, type ReplyAmendment } from './postage-reply-amendment';
import { readAfterDoTargets } from './so-after-do';
import { recordSoAudit, type FieldChange } from './so-audit';
import { advanceSoGeneration } from './so-generation';
import { SO_CONVERT_HEADER } from './so-to-do-fields';
import { enqueueStockAllocationRecompute } from './stock-allocation-queue';

type Sb = ReturnType<typeof getSupabaseService>;
type SoHead = Record<string, unknown>;
type Patch = Record<string, unknown>;
type Outcome = { patch: Patch; soChanged: boolean } | { problem: string; raise?: ReplyAmendment; waitsOn?: string };

const TRIES = 3;
const NOT_READ = 'The SO could not be checked when the reply came, so nothing was changed on it.';
const BUSY = 'The SO was being edited when the reply came, so nothing was changed on it.';
const SAVED_NOT_CHECKED = 'The new address was saved, but the DOs of the SO could not be checked after it.';
const NOT_RAISED = 'The SO is locked, and the new address could not be sent to Logistic as an SO Amendment. Correct it here.';
const CAME_WHILE_OFF = 'The reply came while postage by SPX was turned off, so nothing was changed on the SO.';
const NOT_SHOWN = 'The customer confirmed, but the ERP has no record of the address the message showed.';
const HEAD = `${SO_CONVERT_HEADER}, delivery_address1, delivery_address2, delivery_address3, delivery_address4, status, version, processing_date, postage_converted_at, postage_address, postage_customer_reply`;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const ownAddress = (head: SoHead): ParcelAddress | null => (head.postage_address as ParcelAddress | null | undefined) ?? null;

const madeBefore = (made: readonly string[]): string => `${made.join(', ')} ${made.length === 1 ? 'was' : 'were'} already made with the address before this reply.`;
const withoutLorryOnlyAddress = ({ delivery_address1: _1, delivery_address2: _2, delivery_address3: _3, delivery_address4: _4, ...own }: SoHead): SoHead => own;

/** PURE. The address cut between words into the two lines a DO has, or null when it does not fit. */
export function parcelLines(address: string): { address1: string; address2: string | null } | null {
  const all = address.replace(/\s+/g, ' ').trim();
  if (all.length <= DO_ADDRESS_LINE_MAX) return { address1: all, address2: null };
  const cut = all.lastIndexOf(' ', DO_ADDRESS_LINE_MAX);
  const rest = all.slice(cut + 1);
  return cut <= 0 || rest.length > DO_ADDRESS_LINE_MAX ? null : { address1: all.slice(0, cut), address2: rest };
}

async function confirmOutcome(sb: Sb, companyId: number, companyIds: readonly number[], head: SoHead, at: string): Promise<Outcome> {
  const docNo = String(head.doc_no);
  const [log, waiting] = await Promise.all([
    sb.from('wa_message_log').select('payload').in('company_id', [...companyIds]).eq('doc_no', docNo).eq('success', true)
      .like('payload', `%"automation":"${KIND_AUTOMATION.postage}"%`).order('created_at', { ascending: false }).limit(1),
    sosWithAddressChangeWaiting(sb, companyId, [docNo]),
  ]);
  if (log.error || !waiting) return { problem: NOT_READ };
  if (waiting.has(docNo)) return { problem: addressChangeWaits(docNo) };
  const sent = (log.data as Array<{ payload: string }>).at(0);
  let shown = '';
  try { shown = text((JSON.parse(sent?.payload ?? '{}') as { attributes?: { delivery_address?: unknown } }).attributes?.delivery_address); } catch { return { problem: NOT_READ }; }
  if (!shown) return { problem: NOT_SHOWN };
  const parcel = joinDeliveryAddress(withParcelAddress(withoutLorryOnlyAddress(head), ownAddress(head)));
  if (!sameAddressText(shown, parcel)) return { problem: `The customer confirmed "${shown}", which is not the address the parcel would use.` };
  return { patch: { postage_converted_at: head.postage_converted_at ?? at }, soChanged: false };
}

async function townProblem(sb: Sb, f: ReplyFields): Promise<{ problem: string } | { city: string }> {
  const { data, error } = await sb.from('my_localities').select('city, state').eq('postcode', f.postcode).limit(200);
  if (error) return { problem: 'The postcode could not be checked when the reply came.' };
  const towns = data as Array<{ city: string | null; state: string | null }>;
  if (towns.length === 0) return { problem: `Postcode ${f.postcode} is not in the postcode list.` };
  if (!towns.some((t) => canonicalizeMyState(t.state) === f.state)) return { problem: `Postcode ${f.postcode} is not in ${f.state}.` };
  return { city: towns.map((t) => t.city?.trim() ?? '').find((c) => c.toLowerCase() === f.city.toLowerCase()) ?? f.city };
}

const samePhone = (a: string, b: string): boolean => (normalizePhone(a) ?? a) === (normalizePhone(b) ?? b);

/** PURE. The new values that differ from the SO. An address that is the same place, written another way, is not a change. */
export function replyChanges(head: SoHead, next: Record<string, string | null>): Record<string, string | null> {
  const own = withoutLorryOnlyAddress(head);
  const samePlace = sameAddressText(joinDeliveryAddress(own), joinDeliveryAddress({ ...own, ...next }));
  const same = (col: string): boolean => (col === 'debtor_name' ? sameAddressText(text(head[col]), next[col] ?? '')
    : col === 'phone' ? samePhone(text(head[col]), next[col] ?? '') : samePlace || text(head[col]) === (next[col] ?? ''));
  return Object.fromEntries(Object.entries(next).filter(([col]) => !same(col)));
}

async function customerRecordOfReply(sb: Sb, companyId: number, head: SoHead, f: ReplyFields): Promise<Patch | null> {
  const { data, error } = await sb.rpc('upsert_customer_by_name_phone', { p_name: f.name, p_phone: f.phone, p_email: text(head.email) || null, p_company_id: companyId });
  return error || typeof data !== 'string' ? null : { customer_id: data };
}

/** PURE. The customer sent the address that already waits for Logistic once more: its approval must still confirm the SO. */
export function sameAddressAgain(head: SoHead, f: ReplyFields): { problem: string; waitsOn: string } | null {
  const before = head.postage_customer_reply as CustomerReply | null | undefined;
  if (!before?.amendmentId || !before.problem || !before.fields) return null;
  const was = before.fields;
  const same = (Object.keys(f) as Array<keyof ReplyFields>).every((key) => sameAddressText(was[key], f[key]));
  return same ? { problem: before.problem, waitsOn: before.amendmentId } : null;
}

/**
 * Where a complete new address goes. An SO with a DO, an invoice or its own parcel address keeps its address, and the new one
 * is for the parcel only (owner 2026-12-28). An SO locked by its Processing Date or a PO gets an SO Amendment, and is
 * confirmed when Logistic approves it (owner 2026-12-30). Any other SO is corrected itself.
 */
async function amendOutcome(sb: Sb, companyId: number, head: SoHead, f: ReplyFields, at: string): Promise<Outcome> {
  const docNo = String(head.doc_no);
  const [town, open, locks, after, waiting] = await Promise.all([
    townProblem(sb, f), openPostageDos(sb, companyId, [docNo]), addressLocks(sb, companyId, [docNo]), readAfterDoTargets(sb, docNo, companyId), sosWithAddressChangeWaiting(sb, companyId, [docNo]),
  ]);
  if ('problem' in town) return town;
  if (!open || !locks || !after.ok || !waiting) return { problem: NOT_READ };
  const made = open.get(docNo);
  if (made) return { problem: madeBefore(made) };
  if (waiting.has(docNo)) return sameAddressAgain(head, f) ?? { problem: addressChangeWaits(docNo) };

  const converted = { postage_converted_at: head.postage_converted_at ?? at };
  if (ownAddress(head) !== null || locks.delivered.has(docNo) || after.targets.length > 0) {
    const lines = parcelLines(f.address);
    if (!lines) return { problem: `The address does not fit two lines of ${DO_ADDRESS_LINE_MAX} characters.` };
    const own: ParcelAddress = { name: f.name, phone: f.phone, ...lines, city: town.city, postcode: f.postcode, state: f.state, country: 'Malaysia' };
    return { patch: { ...converted, postage_address: own }, soChanged: false };
  }
  if (canonicalizeMyState(text(head.customer_state)) !== f.state) return { problem: `The new address is in ${f.state}. Changing the state of an SO can change its warehouse, so check it first.` };
  const fitted = fitAddressLines([f.address.replace(/\s+/g, ' ').trim(), null, null, null]);
  if (fitted.dropped !== null) return { problem: 'The address is too long for the four address lines of the SO.' };
  const [address1, address2, address3, address4] = fitted.lines;
  const next = { debtor_name: f.name, phone: f.phone, address1, address2, address3, address4, city: town.city, postcode: f.postcode };
  const changes = replyChanges(head, next);
  if (Object.keys(changes).length === 0) return { patch: converted, soChanged: false };

  if (soProcessingLocked(head as { processing_date?: string | null; status: string | null }) || locks.ordered.has(docNo)) {
    const plan = await planReplyAmendment(sb, companyId, docNo, changes);
    if (plan === null) return { problem: NOT_READ };
    if ('problem' in plan) return plan;
    return { problem: `The SO is locked, so the new address needs the approval of Logistic: SO Amendment ${plan.amendmentNo}. If it is not approved, correct the address here.`, raise: plan };
  }
  const customer = 'debtor_name' in changes || 'phone' in changes ? await customerRecordOfReply(sb, companyId, head, f) : {};
  return customer === null ? { problem: NOT_READ } : { patch: { ...converted, ...changes, ...customer }, soChanged: true };
}

function auditChanges(head: SoHead, patch: Patch, reply: CustomerReply): FieldChange[] {
  const plain = [...Object.entries(REPLY_SO_FIELDS), ['postage_converted_at', 'postageConvertedAt'] as const].filter(([col]) => col in patch && (patch[col] ?? null) !== (head[col] ?? null)).map(([col, field]) => ({ field, from: head[col] ?? null, to: patch[col] ?? null }));
  const parcel = 'postage_address' in patch ? [{ field: 'postageAddress', from: parcelAddressText(ownAddress(head)), to: parcelAddressText(patch.postage_address as ParcelAddress) }] : [];
  return [{ field: 'customerReply', from: null, to: reply.words }, ...plain, ...parcel];
}

const onRecord = (sb: Sb, head: SoHead, changes: FieldChange[], note: string) => recordSoAudit(sb as unknown as Parameters<typeof recordSoAudit>[0], {
  docNo: String(head.doc_no), action: 'UPDATE_DETAILS', actorId: null, actorName: REPLY_ACTOR, fieldChanges: changes,
  statusSnapshot: text(head.status) || null, source: 'chat-callback', note,
});

async function markOnly(sb: Sb, companyId: number, docNo: string, reply: CustomerReply, problem: string): Promise<void> {
  const { data, error } = await sb.from('mfg_sales_orders').update({
    postage_address_status: 'TO_UPDATE', postage_customer_reply: { ...reply, problem },
  }).eq('company_id', companyId).eq('doc_no', docNo).select('doc_no');
  if (error || data.length === 0) throw new ChatTapLogFailed(`${docNo}: the reply was logged but the SO was not marked`);
}

async function afterSave(sb: Sb, companyId: number, docNo: string, patch: Patch, converted: boolean, soChanged: boolean): Promise<void> {
  try {
    if (soChanged) await enqueueEdit(sb, { companyId, docType: 'SO', docNo, touchedFields: Object.keys(REPLY_SO_FIELDS) });
  } catch (e) { console.error(`[postage-reply] ${docNo}: the new address was not queued for AutoCount:`, e); }
  if ('customer_id' in patch) {
    const { error } = await sb.from('pwp_codes').update({ customer_id: patch.customer_id }).eq('company_id', companyId).eq('source_doc_no', docNo);
    if (error) console.error(`[postage-reply] ${docNo}: its PWP codes stay with the customer before:`, error);
  }
  if (!converted) return;
  try { await enqueueStockAllocationRecompute(sb, 'postage-reply'); } catch (e) { console.error(`[postage-reply] ${docNo}: stock was not queued to run again:`, e); }
}

async function problemAfterSave(env: Env, sb: Sb, companyId: number, head: SoHead, outcome: Outcome): Promise<string | null> {
  if ('problem' in outcome) return !outcome.raise || await raiseReplyAmendment(env, sb, companyId, head, outcome.raise) ? null : NOT_RAISED;
  const docNo = String(head.doc_no);
  const open = await openPostageDos(sb, companyId, [docNo]);
  if (!open) return SAVED_NOT_CHECKED;
  const made = open.get(docNo);
  return made ? madeBefore(made) : null;
}

/**
 * Puts one customer reply on one SO. The caller has logged it, so a reply that cannot be used marks the SO for staff. When
 * the SO cannot be saved, only the mark and the reply are written, without its version: no SO editor writes those two columns.
 * The open DOs are read again after the save: making a postage DO holds the SO, so one made at the same moment is seen here.
 */
export async function applyPostageReply(env: Env, sb: Sb, companyId: number, companyIds: readonly number[], docNo: string, reply: CustomerReply): Promise<ChatTapResult['so_request']> {
  let problem = NOT_READ;
  try {
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const { data, error } = await scopeToCompanyId(sb.from('mfg_sales_orders').select<string, SoHead>(HEAD), companyId).eq('doc_no', docNo).maybeSingle();
      if (error) break;
      if (!data) return { written: false, reason: 'not_found' };
      const status = text(data.status).toUpperCase();
      if (!soCanRaiseDo(status, null) || SO_DELIVERED_OR_BEYOND.has(status)) {
        await onRecord(sb, data, [{ field: 'customerReply', from: null, to: reply.words }], `Postage reply came when the SO was ${status}. Nothing was changed`);
        return { written: false, reason: 'order_finished' };
      }
      const outcome: Outcome = reply.problem !== null ? { problem: reply.problem }
        : reply.fields ? await amendOutcome(sb, companyId, data, reply.fields, reply.at) : await confirmOutcome(sb, companyId, companyIds, data, reply.at);
      const why = 'problem' in outcome ? outcome.problem : null;
      const patch = 'patch' in outcome ? outcome.patch : {};
      const amendmentId = 'problem' in outcome ? outcome.raise?.id ?? outcome.waitsOn ?? null : null;
      const saved = await advanceSoGeneration(sb, docNo, {
        ...patch, postage_address_status: why === null ? 'CONFIRMED' : 'TO_UPDATE', postage_customer_reply: { ...reply, problem: why, amendmentId },
      }, { version: Number(data.version ?? 1) });
      if (saved.applied) {
        const late = reply.fields ? await problemAfterSave(env, sb, companyId, data, outcome).catch((e: unknown) => {
          console.error(`[postage-reply] ${docNo}: not finished after the save:`, e);
          return amendmentId === null ? SAVED_NOT_CHECKED : NOT_RAISED;
        }) : null;
        if (late !== null) await markOnly(sb, companyId, docNo, reply, late);
        const left = late ?? why;
        await onRecord(sb, data, auditChanges(data, patch, reply), left === null ? 'The customer confirmed the postage address' : `Address to update. ${left}`);
        await afterSave(sb, companyId, docNo, patch, why === null, 'soChanged' in outcome && outcome.soChanged);
        return left === null ? { written: true } : { written: true, reason: 'address_to_update' };
      }
      problem = BUSY;
      if (saved.reason !== 'conflict') break;
    }
  } catch (e) {
    console.error(`[postage-reply] ${docNo}:`, e);
  }
  await markOnly(sb, companyId, docNo, reply, problem);
  return { written: true, reason: 'address_to_update' };
}

async function forgetTap(sb: Sb, companyId: number, docNo: string, id: string | null, callbackId: string): Promise<void> {
  const row = sb.from('wa_message_log').delete().eq('company_id', companyId).eq('source', 'chat-callback').eq('doc_no', docNo);
  const { error } = await (id === null ? row.like('payload', `{"callback_id":"${callbackId.replaceAll('_', '\\_')}"%`) : row.eq('id', id));
  if (error) console.error(`[postage-reply] ${docNo}: the log row of ${callbackId} was not removed, so a second try will be read as a repeat:`, error);
}

/**
 * `recordChatTap` for the two postage events: the log row first, then the SO. Only the postage company's SOs go by post.
 * The log row of a reply that reached no SO is taken back, so the sender's next try is not read as a repeat.
 * `on` false (postage by SPX is off): nothing is converted or corrected. A new address only marks the SO, for staff to see once it is on.
 */
export function postageTapRecorder(env: Env, reply: CustomerReply, postageCompanyId: number, companyIds: readonly number[], on: boolean) {
  return async (client: Parameters<typeof logChatTap>[0], input: ChatTapInput): Promise<ChatTapResult> => {
    const { companyId, docNo } = input;
    const { id, duplicate } = await logChatTap(client, input);
    if (duplicate) return { docNo, id, duplicate, so_request: { written: false, reason: 'duplicate' } };
    if (companyId === null || companyId !== postageCompanyId) return { docNo, id, duplicate, so_request: { written: false, reason: 'not_a_postage_company' } };
    if (!on && reply.event === 'postage_confirm') return { docNo, id, duplicate, so_request: { written: false, reason: 'nothing_to_write' } };
    try {
      if (!on) {
        await markOnly(client as unknown as Sb, companyId, docNo, reply, reply.problem ?? CAME_WHILE_OFF);
        return { docNo, id, duplicate, so_request: { written: true, reason: 'address_to_update' } };
      }
      return { docNo, id, duplicate, so_request: await applyPostageReply(env, client as unknown as Sb, companyId, companyIds, docNo, reply) };
    } catch (e) {
      if (input.callbackId) await forgetTap(client as unknown as Sb, companyId, docNo, id, input.callbackId);
      throw e;
    }
  };
}
