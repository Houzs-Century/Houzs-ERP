/* The Collection & merchant report's By salesman, Deposit and Balance views (owner
   2026-12-07: Collection balance = Cash flow settlement amount, Collection Deposit =
   Cash flow deposit; by the sales order's method, then the detail, several levels;
   in one view by salesman, then the method, then the detail, seen first). The order
   payments paid in the period, by the day paid; each one's kind is the Cash Flow's
   rule read over every payment on its order whatever the date
   (acc/order-payment-kind), so the views' totals are the Cash Flow's Deposit and
   Settlement. The threshold marks the deposits whose order is paid less than it by
   the period's end. Built in scm/lib/collection-money. GET
   /accounting/reports/collection?from&to[&threshold][&salesperson]; see
   docs/modules/accounting.md. */

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { paginateAll } from '../lib/paginate-all';
import { paymentKinds } from '../../acc/order-payment-kind';
import { readPaymentCharges } from '../lib/payment-charges-read';
import { buildCollectionMoney, paymentOrders, type CollectionPaymentFact, type CompanyLists, type ListOption } from '../lib/collection-money';
import { PAYMENT_OPTION_CATEGORIES, type PaymentOptionCategory } from '../lib/payment-vocab';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const requirePerm = (c: Ctx): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const NO_PERM = { error: "You don't have permission to read the financial statements." };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK = 150;

type PayRow = {
  id: string; so_doc_no: string; amount_sen: number | null; paid_at: string | null; created_at: string | null;
  method: string | null; merchant_provider: string | null; installment_months: number | null; online_type: string | null;
  refund_pv_id: string | null; converted_from_so_doc_no: string | null; converted_to_so_doc_no: string | null;
};
type OrderPayRow = {
  id: string; so_doc_no: string; amount_sen: number | null; paid_at: string | null; created_at: string | null; converted_to_so_doc_no: string | null;
};
type OrderRow = {
  doc_no: string; status: string | null; debtor_name: string | null; local_total_sen: number | null;
  salesperson_id: string | null; agent: string | null;
};
type ListRow = ListOption & { category: string };

const chunks = <T,>(list: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};
const dayOf = (p: { paid_at: string | null; created_at: string | null }): string => String(p.paid_at ?? p.created_at ?? '').slice(0, 10);

export const collectionReport = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!DATE.test(from) || !DATE.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM-DD, from on or before to.' }, 400);
  }
  const thresholdRaw = Number(c.req.query('threshold') ?? 50);
  const thresholdPct = Number.isFinite(thresholdRaw) && thresholdRaw > 0 && thresholdRaw <= 100 ? thresholdRaw : 50;
  const onlySalesperson = String(c.req.query('salesperson') ?? '').trim() || null;
  const sb = c.get('supabase');
  const companyId = co.companyId;
  const failed = (what: string, e: unknown) =>
    c.json({ error: 'load_failed', reason: `${what}: ${String((e as { message?: string } | null)?.message ?? e)}` }, 500);

  const paid = await paginateAll<PayRow>((f, t) =>
    sb.from('mfg_sales_order_payments')
      .select('id, so_doc_no, amount_sen, paid_at, created_at, method, merchant_provider, installment_months, online_type, refund_pv_id, converted_from_so_doc_no, converted_to_so_doc_no')
      .eq('company_id', companyId).gte('paid_at', from).lte('paid_at', to)
      .order('paid_at').order('id').range(f, t));
  if (paid.error) return failed('payments', paid.error);
  const inPeriod = (paid.data ?? []) as PayRow[];

  const docs = [...new Set(inPeriod.map((p) => p.so_doc_no))];
  const orders = new Map<string, OrderRow>();
  const onOrders: OrderPayRow[] = [];
  for (const part of chunks(docs)) {
    const { data, error } = await sb.from('mfg_sales_orders')
      .select('doc_no, status, debtor_name, local_total_sen, salesperson_id, agent')
      .eq('company_id', companyId).in('doc_no', part);
    if (error) return failed('orders', error);
    for (const o of (Array.isArray(data) ? data : []) as OrderRow[]) orders.set(o.doc_no, o);
    const all = await paginateAll<OrderPayRow>((f, t) =>
      sb.from('mfg_sales_order_payments').select('id, so_doc_no, amount_sen, paid_at, created_at, converted_to_so_doc_no')
        .eq('company_id', companyId).in('so_doc_no', part).order('id').range(f, t));
    if (all.error) return failed('order payments', all.error);
    for (const p of (all.data ?? []) as OrderPayRow[]) onOrders.push(p);
  }
  const kindOf = paymentKinds({
    orders: [...orders.values()].map((o) => ({ doc_no: o.doc_no, local_total_sen: o.local_total_sen })),
    payments: onOrders.map((p) => ({ id: String(p.id), so_doc_no: p.so_doc_no, amount_sen: Number(p.amount_sen ?? 0), paid_at: p.paid_at, created_at: p.created_at })),
  });
  const paidByEnd = new Map<string, number>();
  for (const p of onOrders) if (dayOf(p) <= to) paidByEnd.set(p.so_doc_no, (paidByEnd.get(p.so_doc_no) ?? 0) + Number(p.amount_sen ?? 0));

  const ordersOf = paymentOrders(onOrders.map((p) => ({
    id: String(p.id), docNo: p.so_doc_no, day: dayOf(p), createdAt: String(p.created_at ?? ''), amountSen: Number(p.amount_sen ?? 0),
    movedTo: p.converted_to_so_doc_no,
  })));
  const totalOf = new Map([...orders.values()].map((o) => [o.doc_no, Number(o.local_total_sen ?? 0)]));
  for (const part of chunks([...new Set([...ordersOf.values()].flat())].filter((doc) => !totalOf.has(doc)))) {
    const { data, error } = await sb.from('mfg_sales_orders').select('doc_no, local_total_sen').eq('company_id', companyId).in('doc_no', part);
    if (error) return failed('orders money was moved to', error);
    for (const o of (Array.isArray(data) ? data : []) as Array<Pick<OrderRow, 'doc_no' | 'local_total_sen'>>) totalOf.set(o.doc_no, Number(o.local_total_sen ?? 0));
  }

  const sellerOf = (doc: string): string | null => {
    const id = orders.get(doc)?.salesperson_id;
    return id ? String(id) : null;
  };
  const kept = inPeriod.filter((p) => onlySalesperson == null || sellerOf(p.so_doc_no) === onlySalesperson);

  const nameOf = new Map<string, string>();
  for (const ids of chunks([...new Set(inPeriod.map((p) => sellerOf(p.so_doc_no)).filter((x): x is string => x != null))])) {
    // company-scope: staff ids come from this company's orders above, read by id only for their names, as the By salesman view does
    const { data, error } = await sb.from('staff').select('id, name').in('id', ids);
    if (error) return failed('salesmen', error);
    for (const s of (Array.isArray(data) ? data : []) as Array<{ id: string; name: string | null }>) nameOf.set(String(s.id), String(s.name ?? s.id));
  }

  const voucherOf = new Map<string, string>();
  for (const ids of chunks([...new Set(kept.map((p) => p.refund_pv_id).filter((x): x is string => typeof x === 'string' && x !== ''))])) {
    const { data, error } = await sb.from('payment_vouchers').select('id, pv_number').eq('company_id', companyId).in('id', ids);
    if (error) return failed('refund vouchers', error);
    for (const v of (Array.isArray(data) ? data : []) as Array<{ id: string; pv_number: string | null }>) voucherOf.set(String(v.id), String(v.pv_number ?? ''));
  }

  const { data: optionRowsOnAndOff, error: listErr } = await paginateAll<ListRow>((f, t) =>
    sb.from('so_dropdown_options').select('category, value, label, sort_order, active')
      .eq('company_id', companyId).in('category', [...PAYMENT_OPTION_CATEGORIES]).order('id').range(f, t));
  if (listErr) return failed('payment lists', listErr);
  const rowsOf = (category: PaymentOptionCategory): ListOption[] =>
    (optionRowsOnAndOff ?? []).filter((r) => r.category === category)
      .map((r) => ({ value: r.value, label: r.label, sort_order: r.sort_order, active: r.active }));
  const lists: CompanyLists = {
    methods: rowsOf('payment_method'), banks: rowsOf('payment_merchant'), plans: rowsOf('installment_plan'), onlineTypes: rowsOf('online_type'),
  };

  const read = await readPaymentCharges(sb, companyId, kept.map((p) => String(p.id)));
  if (!read.ok) return failed(read.what, read.error);

  const sellerName = (doc: string): string => {
    const id = sellerOf(doc);
    const agent = orders.get(doc)?.agent ?? null;
    return id ? (nameOf.get(id) ?? agent ?? id) : (agent ?? 'Unassigned');
  };
  const payments: CollectionPaymentFact[] = kept.map((p) => {
    const o = orders.get(p.so_doc_no);
    return {
      id: String(p.id), docNo: p.so_doc_no, paidOn: dayOf(p), amountSen: Number(p.amount_sen ?? 0),
      method: String(p.method ?? ''), provider: p.merchant_provider, months: p.installment_months, onlineType: p.online_type,
      kind: kindOf.get(String(p.id)) ?? 'DEP',
      refundVoucher: p.refund_pv_id ? (voucherOf.get(String(p.refund_pv_id)) ?? '') : null,
      movedTo: p.converted_to_so_doc_no, movedFrom: p.converted_from_so_doc_no,
      salespersonId: sellerOf(p.so_doc_no), salesperson: sellerName(p.so_doc_no), customer: o?.debtor_name ?? null,
      orderCancelled: String(o?.status ?? '').toUpperCase() === 'CANCELLED',
      orderTotalSen: Number(o?.local_total_sen ?? 0), orderPaidSen: paidByEnd.get(p.so_doc_no) ?? 0,
      paidOrders: (ordersOf.get(String(p.id)) ?? []).map((docNo) => ({ docNo, totalSen: totalOf.get(docNo) ?? 0 })),
    };
  });
  const salespeople = [...new Set(inPeriod.map((p) => sellerOf(p.so_doc_no)).filter((x): x is string => x != null))]
    .map((id) => ({ id, name: nameOf.get(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return c.json(buildCollectionMoney({ from, to, thresholdPct, payments, charges: read.charges, lists, salespeople }));
};
