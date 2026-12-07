/* The Collection & merchant report's By salesman view, once Methods & charges (owner 2026-12-04: merchant charge 和
   collection combine; 按收钱日期): the order payments paid in the period, by the day
   paid, so the total is the Cash Flow's money in; each payment under its order's
   salesman; the card money's cost from Merchant Recon's matches. The figures are
   built in scm/lib/collection-methods. GET /accounting/reports/collection-methods;
   see docs/modules/accounting.md. */

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { paginateAll } from '../lib/paginate-all';
import { isVoucherPayment } from '../../acc/voucher-payment';
import { NOT_MONEY_IN, buildCollectionMethods, type MethodPaymentFact } from '../lib/collection-methods';
import { readPaymentCharges } from '../lib/payment-charges-read';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const requirePerm = (c: Ctx): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const NO_PERM = { error: "You don't have permission to read the financial statements." };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK = 150;

type PayRow = {
  id: string; so_doc_no: string; paid_at: string; method: string; merchant_provider: string | null;
  installment_months: number | null; online_type: string | null; amount_sen: number | null;
};
type OrderRow = { doc_no: string; salesperson_id: string | null; agent: string | null; status: string | null };

const chunks = <T,>(list: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

export const collectionMethodsReport = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!DATE.test(from) || !DATE.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM-DD, from on or before to.' }, 400);
  }
  const onlySalesperson = String(c.req.query('salesperson') ?? '').trim() || null;
  const sb = c.get('supabase');
  const companyId = co.companyId;
  const failed = (what: string, e: unknown) =>
    c.json({ error: 'load_failed', reason: `${what}: ${String((e as { message?: string } | null)?.message ?? e)}` }, 500);

  const pays = await paginateAll<PayRow>((f, t) =>
    sb.from('mfg_sales_order_payments')
      .select('id, so_doc_no, paid_at, method, merchant_provider, installment_months, online_type, amount_sen')
      .eq('company_id', companyId).not('method', 'in', `(${NOT_MONEY_IN.join(',')})`)
      .gte('paid_at', from).lte('paid_at', to)
      .order('paid_at').order('id').range(f, t));
  if (pays.error) return failed('payments', pays.error);
  const payRows = ((pays.data ?? []) as PayRow[]).filter((p) => !isVoucherPayment(p.method, p.online_type));

  const orders = new Map<string, OrderRow>();
  for (const docs of chunks([...new Set(payRows.map((p) => p.so_doc_no))])) {
    const { data, error } = await sb.from('mfg_sales_orders')
      .select('doc_no, salesperson_id, agent, status')
      .eq('company_id', companyId).in('doc_no', docs);
    if (error) return failed('orders', error);
    for (const o of (Array.isArray(data) ? data : []) as OrderRow[]) orders.set(o.doc_no, o);
  }
  const kept = payRows.filter((p) => onlySalesperson == null || String(orders.get(p.so_doc_no)?.salesperson_id ?? '') === onlySalesperson);

  const nameOf = new Map<string, string>();
  const staffIds = [...new Set(kept.map((p) => orders.get(p.so_doc_no)?.salesperson_id).filter((x): x is string => typeof x === 'string' && x !== ''))];
  for (const ids of chunks(staffIds)) {
    // company-scope: staff ids come from this company's orders above, read by id only for their names, as the Collection report does
    const { data, error } = await sb.from('staff').select('id, name').in('id', ids);
    if (error) return failed('salesmen', error);
    for (const s of (Array.isArray(data) ? data : []) as Array<{ id: string; name: string | null }>) nameOf.set(String(s.id), String(s.name ?? s.id));
  }

  const read = await readPaymentCharges(sb, companyId, kept.map((p) => String(p.id)));
  if (!read.ok) return failed(read.what, read.error);

  const facts: MethodPaymentFact[] = kept.map((p) => {
    const o = orders.get(p.so_doc_no);
    const id = o?.salesperson_id ? String(o.salesperson_id) : null;
    return {
      id: String(p.id), docNo: p.so_doc_no, paidOn: String(p.paid_at).slice(0, 10), amountSen: Number(p.amount_sen ?? 0),
      method: String(p.method), provider: p.merchant_provider, months: p.installment_months, onlineType: p.online_type,
      salespersonId: id, salesperson: id ? (nameOf.get(id) ?? o?.agent ?? id) : (o?.agent ?? 'Unassigned'),
      orderCancelled: String(o?.status ?? '').toUpperCase() === 'CANCELLED',
    };
  });

  return c.json(buildCollectionMethods(from, to, facts, read.charges));
};
