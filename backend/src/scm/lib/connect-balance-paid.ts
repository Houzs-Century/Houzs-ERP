import { buildBalancePaid, isConnectConfigured, postConnectContact, type ConnectConfig } from '../../services/connect';
import { normalizePhone } from '../shared/phone';
import { readSoOutstandingSen } from './autocount-read';
import { companyCodeById } from './doc-no';
import { demoCompanyCheck } from '../../services/demoCompany';
import { firstSignalTry, type Prepared } from '../../services/transferItems';

/** The pure gate: signal only for money that came in, on an order the customer
 *  was messaged about through Connect, once it owes nothing and no other order
 *  on the same phone still does. */
export function shouldSignalBalancePaid(i: {
  amountSen: number;
  outstandingSen: number | null;
  messaged: boolean;
  otherOrderOwing: boolean;
}): boolean {
  return i.amountSen > 0 && i.outstandingSen === 0 && i.messaged && !i.otherOrderOwing;
}

type PaidMessage = { contact: ReturnType<typeof buildBalancePaid>; companyId: number };
type PaidOrder = { docNo: string; companyId: number; amountSen: number };

/** The signal for one order as the order stands now: nothing to send once it owes again. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the payment writers' own untyped client
export async function prepareBalancePaid(sb: any, connect: ConnectConfig, p: PaidOrder): Promise<Prepared<PaidMessage>> {
  const nothing = { send: null, unread: null };
  const unread = { send: null, unread: 'The order could not be read' };
  const { data: header, error: headerErr } = await sb.from('mfg_sales_orders')
    .select('doc_no, debtor_name, phone, total_revenue_sen, local_total_sen')
    .eq('doc_no', p.docNo)
    .eq('company_id', p.companyId)
    .maybeSingle();
  if (headerErr) return unread;
  if (!header) return nothing;
  const h = header as Record<string, unknown>;
  const rawPhone = String(h.phone ?? '').trim();
  const phone = normalizePhone(rawPhone);
  if (!phone) return nothing;

  let outstandingSen: number | null;
  try {
    outstandingSen = await readSoOutstandingSen(sb, h);
  } catch (e) {
    console.error(`[so.connect-signal] balance not read (${p.docNo}):`, (e as Error).message);
    return unread;
  }
  if (outstandingSen !== 0) return nothing;

  const [sent, others] = await Promise.all([
    sb.from('wa_message_log').select('id').eq('company_id', p.companyId).eq('doc_no', p.docNo).eq('success', true).limit(1),
    sb.from('mfg_sales_orders_with_payment_totals').select('doc_no')
      .eq('company_id', p.companyId).eq('phone', rawPhone).neq('doc_no', p.docNo)
      .neq('status', 'CANCELLED').gt('balance_sen_live', 0).limit(1),
  ]);
  if (sent.error || others.error) return unread;
  const go = shouldSignalBalancePaid({
    amountSen: p.amountSen,
    outstandingSen,
    messaged: (sent.data ?? []).length > 0,
    otherOrderOwing: (others.data ?? []).length > 0,
  });
  if (!go || await demoCompanyCheck(connect, p.companyId) === 'demo') return nothing;

  const companyCode = await companyCodeById(sb, p.companyId);
  return {
    send: {
      contact: buildBalancePaid(phone, String(h.debtor_name ?? ''), companyCode ? String(companyCode).toUpperCase() : null),
      companyId: p.companyId,
    },
    unread: null,
  };
}

export const postBalancePaid = (connect: ConnectConfig, m: PaidMessage) =>
  postConnectContact(connect, m.contact, m.companyId, { expectTrigger: false });

/** After a payment row lands: tell Houzs Connect the balance was received so the
 *  conversation's balance tag comes off. Sends the customer nothing, never throws,
 *  and does nothing when `connect` is null or not configured. Each signal is recorded; one that
 *  got no answer is tried again by the 30-minute job. */
export async function signalBalancePaidBestEffort(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the payment writers' own untyped client
  sb: any,
  connect: ConnectConfig | null,
  p: { docNo: string; companyId: number | null; amountSen: number },
): Promise<void> {
  try {
    if (!connect || !isConnectConfigured(connect)) return;
    if (!(p.amountSen > 0) || p.companyId == null) return;
    const order = { docNo: p.docNo, companyId: p.companyId, amountSen: p.amountSen };
    const outcome = await firstSignalTry(
      sb,
      { key: `balance_paid:${p.docNo}`, companyId: p.companyId, params: { kind: 'balance_paid', ...order } },
      await prepareBalancePaid(sb, connect, order),
      (m) => postBalancePaid(connect, m),
    );
    if (outcome && outcome.result !== 'sent') console.error(`[so.connect-signal] balance paid failed (${p.docNo}): ${outcome.reason}`);
  } catch (e) {
    console.error('[so.connect-signal] balance paid failed:', (e as Error).message);
  }
}
