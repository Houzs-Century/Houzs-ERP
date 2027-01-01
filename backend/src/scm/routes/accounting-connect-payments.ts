import { allowedCompanyIds, companyCodeMap, companyShortLabel, requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { mytDateOf, todayMyt } from '../lib/my-time';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { classifySoMatch, type SoMatchRow } from '../lib/connect-payment-map';
import { slipBindings } from '../lib/slip';
import { mimeFromKey } from '../lib/r2';
import { writeAudit } from '../../services/audit';
import { connectPaymentOf, type ConnectPayment, type PushRow } from '../../acc/connect-payment-todo';
import type { TodoDone } from '../../acc/finance-todo';

export const CONNECT_PAYMENT_CLOSE = 'scm.connect_payment.close';
const TABLE = 'connect_payment_pushes';
const COLS = 'id, order_ref, so_doc_no, customer_name, amount_sen, paid_at, reference, approval_code, slip_key, error, created_at';
const MOST = 500;
const PLAIN_REF = /^[\w./ -]{1,64}$/;

export type ConnectPaymentsTodo = {
  rows: ConnectPayment[];
  elsewhere: Array<{ company: string; count: number }>;
};

type Caller = { id: number | null; email: string | null };
const caller = (c: any): Caller => {
  const hu = c.get('houzsUser') as { id?: number; email?: string } | undefined;
  const id = Number(hu?.id);
  return { id: Number.isFinite(id) && id > 0 ? id : null, email: hu?.email ?? null };
};

export const mayCloseConnectPayments = (c: any): boolean => hasHouzsPerm(c, CONNECT_PAYMENT_CLOSE);
const NO_RIGHT = { error: 'forbidden', message: 'Only Finance can work on customer payments from Houzs Connect.' };

const waiting = (sb: any, cols: string, opts?: { count: 'exact'; head: true }) =>
  sb.from(TABLE).select(cols, opts).eq('status', 'needs_manual').is('entered_at', null);

const failed = (e: { message: string }): Error => new Error(e.message);

async function ordersFor(sb: any, companyId: number, rows: PushRow[]): Promise<Map<string, string>> {
  const refs = [...new Set(rows.flatMap((r) => [r.order_ref?.trim(), r.so_doc_no?.trim()]).filter((x): x is string => !!x && PLAIN_REF.test(x)))];
  const found = new Map<string, string>();
  for (let i = 0; i < refs.length; i += 100) {
    const some = refs.slice(i, i + 100);
    const orders = () => scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, linked_ac_docno'), companyId);
    const [byNo, byOld] = await Promise.all([orders().in('doc_no', some), orders().in('linked_ac_docno', some)]);
    const bad = byNo.error ?? byOld.error;
    if (bad) throw failed(bad);
    const hits = [...new Map([...byNo.data, ...byOld.data].map((h: SoMatchRow) => [h.doc_no, h])).values()];
    for (const ref of some) {
      const m = classifySoMatch(hits, ref);
      if (m.ok) found.set(ref, m.docNo);
    }
  }
  return found;
}

export async function countConnectPayments(sb: any, companyId: number): Promise<number> {
  const { count, error } = await scopeToCompanyId(waiting(sb, 'id', { count: 'exact', head: true }), companyId);
  if (error) throw failed(error);
  return Math.min(Number(count ?? 0), MOST);
}

async function countElsewhere(c: any, companyId: number): Promise<ConnectPaymentsTodo['elsewhere']> {
  const others = (allowedCompanyIds(c) ?? []).filter((id) => id !== companyId);
  const codes = companyCodeMap(c);
  const counts = await Promise.all(others.map(async (id) => ({
    company: companyShortLabel(codes.get(id) ?? null) ?? 'another company',
    count: await countConnectPayments(c.get('supabase'), id),
  })));
  return counts.filter((x) => x.count > 0);
}

export async function readConnectPayments(c: any, companyId: number): Promise<ConnectPaymentsTodo> {
  const sb = c.get('supabase');
  const [{ data, error }, elsewhere] = await Promise.all([
    scopeToCompanyId(waiting(sb, COLS), companyId).order('created_at', { ascending: true }).limit(MOST),
    countElsewhere(c, companyId),
  ]);
  if (error) throw failed(error);
  const rows = data as PushRow[];
  const orders = await ordersFor(sb, companyId, rows);
  return {
    rows: rows.map((r) => connectPaymentOf(
      r, orders.get(r.so_doc_no?.trim() ?? '') ?? orders.get(r.order_ref?.trim() ?? '') ?? null, mytDateOf(r.created_at),
    )),
    elsewhere,
  };
}

const startOf = (day: string): string => new Date(`${day}T00:00:00+08:00`).toISOString();
const clock = (iso: string): string => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(11, 16);

export async function connectPaymentsDoneToday(c: any, companyId: number, today: string): Promise<TodoDone[]> {
  if (!mayCloseConnectPayments(c)) return [];
  const { data, error } = await scopeToCompanyId(
    c.get('supabase').from(TABLE).select('id, order_ref, entered_at, entered_by').eq('status', 'needs_manual'), companyId,
  ).gte('entered_at', startOf(today)).order('entered_at', { ascending: false }).limit(MOST);
  if (error) throw failed(error);
  const rows = data as Array<{ id: string; order_ref: string | null; entered_at: string; entered_by: number | null }>;
  const names = await namesOf(c.env, rows.map((r) => r.entered_by));
  return rows.map((r) => ({
    key: `connect-payment:${r.id}`,
    text: `Customer payment for ${r.order_ref?.trim() || 'an order with no number'} marked as already entered by ${names.get(Number(r.entered_by)) ?? 'someone no longer listed'}`,
    je: null, at: clock(r.entered_at), connectPaymentId: r.id,
  }));
}

export async function namesOf(env: { DB: D1Database }, ids: Array<number | string | null>): Promise<Map<number, string>> {
  const unique = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (unique.length === 0) return new Map();
  const res = await env.DB.prepare(`SELECT id, name FROM users WHERE id IN (${unique.map(() => '?').join(',')})`)
    .bind(...unique).all<{ id: number; name: string | null }>();
  return new Map(res.results.filter((r) => r.name?.trim()).map((r) => [Number(r.id), r.name!.trim()]));
}

const ID = /^[0-9a-f-]{36}$/i;

async function setEntered(c: any, entered: boolean): Promise<Response> {
  if (!mayCloseConnectPayments(c)) return c.json(NO_RIGHT, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const who = caller(c);
  if (who.id === null) return c.json({ error: 'no_person', message: 'Sign in with your own account, so your name is kept with this.' }, 403);
  const id = String(c.req.param('id'));
  if (!ID.test(id)) return c.json(NOT_THIS_COMPANY, 404);
  const at = entered ? new Date().toISOString() : null;
  const by = entered ? who.id : null;
  const write = scopeToCompanyId(
    c.get('supabase').from(TABLE)
      .update({ entered_at: at, entered_by: by, closed_at: at, closed_by: by })
      .eq('id', id).eq('status', 'needs_manual'),
    co.companyId,
  );
  const { data, error } = await (entered ? write.is('entered_at', null) : write.gte('entered_at', startOf(todayMyt()))).select('id, connect_payment_id, order_ref').maybeSingle();
  if (error) return c.json({ error: 'save_failed', message: 'Not saved. Nothing was changed. Please try again.' }, 500);
  if (!data) return c.json({ error: 'changed', message: entered ? 'Somebody has already changed this payment. The list is read again now.' : 'This can be undone only on the day it was pressed, and only once. The list is read again now.' }, 409);
  const row = data as { connect_payment_id: string; order_ref: string | null };
  await writeAudit(c.env, {
    action: entered ? 'connect_payment.already_entered' : 'connect_payment.back_on_list',
    entityType: 'connect_payment', entityId: id, actorId: who.id, actorEmail: who.email,
    summary: `${entered ? 'Marked as already entered' : 'Put back on the list'}: customer payment for ${row.order_ref ?? 'no order number'}`,
    meta: { company_id: co.companyId, connect_payment_id: row.connect_payment_id },
  });
  return c.json({ ok: true });
}

export const connectPaymentEnteredHandler = (c: any): Promise<Response> => setEntered(c, true);
export const connectPaymentUndoHandler = (c: any): Promise<Response> => setEntered(c, false);

export const connectPaymentSlipHandler = async (c: any): Promise<Response> => {
  if (!mayCloseConnectPayments(c)) return c.json(NO_RIGHT, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = String(c.req.param('id'));
  if (!ID.test(id)) return c.json(NOT_THIS_COMPANY, 404);
  const { data, error } = await scopeToCompanyId(c.get('supabase').from(TABLE).select('slip_key').eq('id', id), co.companyId).maybeSingle();
  if (error) return c.json({ error: 'load_failed', message: 'The slip could not be read. Please try again.' }, 500);
  const key = (data as { slip_key: string | null } | null)?.slip_key;
  if (!key) return c.json({ error: 'no_slip', message: 'This payment has no slip.' }, 404);
  const obj = await slipBindings(c.env).bucket.get(key);
  if (!obj) return c.json({ error: 'file_not_found', message: 'The slip file is not there any more.' }, 404);
  return new Response(obj.body as unknown as BodyInit, {
    headers: {
      'content-type': obj.httpMetadata?.contentType ?? mimeFromKey(key),
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
    },
  });
};
