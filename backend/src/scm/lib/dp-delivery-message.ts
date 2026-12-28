import type { Context } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env, Variables } from '../env';
import { CHAT_MESSAGE_STATUS } from '../../lib/chat-request-patch';
import { logChatTap, type ChatTapInput, type ChatTapResult } from '../../lib/chat-callback-record';
import { loadAssrChatState } from './assr-arrangement-message';
import { scopeToAllowedCompanies, scopeToCompanyIdOrOpen } from './companyScope';
import type { MessageKind } from './delivery-message-kinds';
import type { StatusNotMoved } from './delivery-message-status';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase-js schema generics; the call sites are typed
type AnySchemaClient = SupabaseClient<any, any, any, any, any>;

const DP_ROW_KEY_RE = /^DP:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The kinds a DP delivery with no Sales Order can send. The others read facts only a Sales Order
 *  carries (balance, amend reason with its original date, East Malaysia shipment). Keep in step with
 *  the board's own list (frontend vendor/scm/lib/dp-message.ts). */
export const DP_SEND_KINDS: ReadonlySet<MessageKind> = new Set<MessageKind>([
  'delivery', 'amend', 'driver_info', 'reminder_1', 'reminder_2', 'reminder_3', 'delivery_completed',
]);

/** `DP:<uuid>` (the board row key) -> the dp_orders id; null for an SO or Service Case key. */
export function parseDpRowKey(key: string): string | null {
  return DP_ROW_KEY_RE.exec(key)?.[1] ?? null;
}

const dpRowKey = (id: string): string => `DP:${id}`;

type DpMessageRow = {
  id: string; company_id: number | null; dp_no: string | null; job_type: string | null; status: string | null;
  party_name: string | null; contact_name: string | null; contact_phone: string | null; state: string | null;
  requested_date: string | null; delivery_message_status: string | null;
};

const text = (v: string | null | undefined): string => String(v ?? '').trim();

function dpSkipReason(row: DpMessageRow, kind: MessageKind): string | null {
  if (!DP_SEND_KINDS.has(kind)) return 'so_only';
  if (row.job_type !== 'DELIVERY') return 'dp_not_delivery';
  if (row.status === 'CANCELLED') return 'dp_cancelled';
  if (!text(row.dp_no)) return 'dp_no_number';
  if (!text(row.requested_date)) return 'dp_no_date';
  return null;
}

export interface DpMessageRows {
  rows: Array<Record<string, unknown>>;
  skipReasons: Map<string, string>;
  error: string | null;
}

/** The ticked DP deliveries in the shape of the Sales Order header the sender reads, so one customer's
 *  SO and DP go out in ONE message. `message_ref` is the number the customer reads and the tap returns. */
export async function loadDpMessageRows(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  keys: readonly string[],
  kind: MessageKind,
): Promise<DpMessageRows> {
  const out: DpMessageRows = { rows: [], skipReasons: new Map(), error: null };
  const ids = keys.map(parseDpRowKey).filter((id): id is string => id != null);
  if (ids.length === 0) return out;
  const { data, error } = await scopeToAllowedCompanies(
    c.get('supabase').from('dp_orders')
      .select('id, company_id, dp_no, job_type, status, party_name, contact_name, contact_phone, state, requested_date, delivery_message_status')
      .in('id', ids),
    c,
  );
  if (error) return { ...out, error: error.message };
  for (const row of (data ?? []) as DpMessageRow[]) {
    const key = dpRowKey(row.id);
    const skip = dpSkipReason(row, kind);
    if (skip) { out.skipReasons.set(key, skip); continue; }
    out.rows.push({
      doc_no: key,
      message_ref: text(row.dp_no),
      ref: text(row.dp_no),
      debtor_name: text(row.party_name) || text(row.contact_name),
      phone: row.contact_phone,
      branding: null,
      company_id: row.company_id,
      customer_delivery_date: row.requested_date,
      amended_delivery_date: null,
      customer_state: row.state,
      delivery_message_status: row.delivery_message_status,
    });
  }
  return out;
}

/** Land each sent DP delivery on its "Done X". The write is conditional on the status read before the
 *  send, so a customer's tap or a staff pick that landed meanwhile keeps its newer value (HC-0205). */
export async function markDpSentStatus(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  keys: readonly string[],
  status: string,
  statusAtSend: ReadonlyMap<string, string | null>,
): Promise<StatusNotMoved[]> {
  const notMoved: StatusNotMoved[] = [];
  for (const key of keys) {
    const id = parseDpRowKey(key);
    const before = statusAtSend.get(key) ?? null;
    if (!id || before === status) continue;
    const write = scopeToAllowedCompanies(
      c.get('supabase').from('dp_orders')
        .update({ delivery_message_status: status, updated_at: new Date().toISOString() })
        .eq('id', id),
      c,
    );
    const { error } = await (before === null
      ? write.is('delivery_message_status', null)
      : write.eq('delivery_message_status', before));
    if (error) notMoved.push({ docNo: key, reason: `write_failed: ${error.message.slice(0, 120)}` });
  }
  return notMoved;
}

export interface DpTapTarget { dpNo: string; docNo: string; companyId: number | null }

/** The DP deliveries behind the numbers a customer's tap named. */
export async function findDpTapTargets(
  sb: AnySchemaClient,
  dpNos: readonly string[],
  companyIds: readonly number[],
): Promise<{ targets: DpTapTarget[]; error: string | null }> {
  if (dpNos.length === 0) return { targets: [], error: null };
  let query = sb.from('dp_orders').select('id, dp_no, company_id').in('dp_no', [...dpNos]);
  if (companyIds.length) query = query.in('company_id', [...companyIds]);
  const { data, error } = await query;
  if (error) return { targets: [], error: error.message };
  return {
    targets: ((data ?? []) as Array<{ id: string; dp_no: string; company_id: number | string | null }>)
      .map((r) => ({ dpNo: r.dp_no, docNo: dpRowKey(r.id), companyId: r.company_id == null ? null : Number(r.company_id) })),
    error: null,
  };
}

const propertyNote = (p: ChatTapInput['property']): string =>
  [
    p?.houseType && `house: ${p.houseType}`,
    p?.deliveryPurpose && `purpose: ${p.deliveryPurpose}`,
    p?.needDisposal && `disposal: ${p.needDisposal}`,
    p?.disposalItem && `disposal item: ${p.disposalItem}`,
  ].filter(Boolean).join(' | ');

/** Record a customer's tap on a DP delivery: the log row, then the job's Delivery Message Status. A date
 *  the customer asks for stays a request; the job's own date is never written. */
export async function recordDpChatTap(sb: AnySchemaClient, input: ChatTapInput): Promise<ChatTapResult> {
  const { docNo, event, companyId, note, property } = input;
  const answers = propertyNote(property);
  const logged = await logChatTap(sb, { ...input, note: [note, answers].filter(Boolean).join(' | ') || null });
  if (logged.duplicate) return { docNo, ...logged, so_request: { written: false, reason: 'duplicate' } };

  const status = CHAT_MESSAGE_STATUS[event];
  const id = parseDpRowKey(docNo);
  if (!status || !id) return { docNo, ...logged, so_request: { written: false, reason: 'nothing_to_write' } };
  const { error } = await scopeToCompanyIdOrOpen(
    sb.from('dp_orders')
      .update({ delivery_message_status: status, updated_at: new Date().toISOString() })
      .eq('id', id),
    companyId,
  );
  return { docNo, ...logged, so_request: error ? { written: false, reason: error.message.slice(0, 160) } : { written: true } };
}

/** Put the customer's requested date and reason onto each open DP delivery row, in place. Best-effort: a
 *  failed read leaves the rows as they were. The status is the job's own column and is not touched. */
export async function overlayDpChatState(
  sb: AnySchemaClient,
  rows: Array<{
    so_doc_no: string; dp_job_type?: string | null; delivery_state: string;
    amend_date_from_customer: string | null; amend_reason_from_customer: string | null;
  }>,
): Promise<void> {
  const open = rows.filter((r) => r.dp_job_type === 'DELIVERY' && r.delivery_state !== 'DELIVERED');
  try {
    const state = await loadAssrChatState(sb, open.map((r) => r.so_doc_no));
    for (const r of open) {
      const s = state.get(r.so_doc_no);
      if (!s) continue;
      r.amend_date_from_customer = s.amend_date_from_customer;
      r.amend_reason_from_customer = s.amend_reason_from_customer;
    }
  } catch (e) {
    console.warn(`[delivery-planning] DP WhatsApp state skipped: ${String((e as Error).message).slice(0, 120)}`);
  }
}
