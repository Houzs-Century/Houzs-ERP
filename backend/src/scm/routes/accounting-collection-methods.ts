/* The Collection report's Methods & charges view (owner 2026-12-04: merchant charge 和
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
import { chargeSharesOf } from '../../acc/settlement-sold-by';
import { isVoucherPayment } from '../../acc/voucher-payment';
import {
  NOT_MONEY_IN, buildCollectionMethods, paymentCharges, type MethodLine, type MethodMatch, type MethodPaymentFact,
} from '../lib/collection-methods';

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
type MatchRow = { settlement_row_id: number; payment_id: string; amount_sen: number | null };
type LineRow = { id: number; batch_id: number | null; acquirer_code: string | null; gross_sen: number | null; fee_sen: number | null; matched_with_row_id: number | null };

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
  /* A voucher is not money in until its fair organiser pays (acc/voucher-payment):
     it sits on VOUCHER RECEIVED, so the Cash Flow does not count it either. */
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

  const matches: MethodMatch[] = [];
  for (const ids of chunks(kept.map((p) => String(p.id)))) {
    const res = await paginateAll<MatchRow>((f, t) =>
      sb.from('acc_settlement_matches').select('settlement_row_id, payment_id, amount_sen')
        .eq('company_id', companyId).eq('payment_source', 'SOPAY').in('payment_id', ids)
        .order('id').range(f, t));
    if (res.error) return failed('card matches', res.error);
    for (const m of (res.data ?? []) as MatchRow[]) {
      matches.push({ rowId: Number(m.settlement_row_id), paymentId: String(m.payment_id), amountSen: Number(m.amount_sen ?? 0) });
    }
  }

  const lineRows = new Map<number, LineRow>();
  const readLines = async (column: 'id' | 'matched_with_row_id', ids: number[]): Promise<unknown> => {
    for (const part of chunks(ids)) {
      const res = await paginateAll<LineRow>((f, t) =>
        sb.from('acc_settlement_rows').select('id, batch_id, acquirer_code, gross_sen, fee_sen, matched_with_row_id')
          .eq('company_id', companyId).in(column, part).order('id').range(f, t));
      if (res.error) return res.error;
      for (const r of (res.data ?? []) as LineRow[]) lineRows.set(Number(r.id), r);
    }
    return null;
  };
  const matchedErr = await readLines('id', [...new Set(matches.map((m) => m.rowId))]);
  if (matchedErr) return failed('card lines', matchedErr);
  const leads = [...new Set([...lineRows.values()].map((r) => Number(r.matched_with_row_id ?? r.id)))];
  const leadErr = await readLines('id', leads.filter((id) => !lineRows.has(id)));
  if (leadErr) return failed('card lines', leadErr);
  const memberErr = await readLines('matched_with_row_id', leads);
  if (memberErr) return failed('card lines', memberErr);

  const adjustmentOf = new Map<number, number>();
  for (const ids of chunks([...new Set([...lineRows.values()].map((r) => r.batch_id).filter((x): x is number => x != null))])) {
    const { data, error } = await sb.from('acc_settlement_batches').select('id, adjustment_sen').eq('company_id', companyId).in('id', ids);
    if (error) return failed('merchant reports', error);
    for (const b of (Array.isArray(data) ? data : []) as Array<{ id: number; adjustment_sen: number | null }>) {
      if (Number(b.adjustment_sen ?? 0) !== 0) adjustmentOf.set(Number(b.id), Number(b.adjustment_sen));
    }
  }
  const shareOf = new Map<number, number>();
  for (const ids of chunks([...adjustmentOf.keys()])) {
    const siblings = await paginateAll<{ id: number; batch_id: number; gross_sen: number | null }>((f, t) =>
      sb.from('acc_settlement_rows').select('id, batch_id, gross_sen')
        .eq('company_id', companyId).in('batch_id', ids).order('id').range(f, t));
    if (siblings.error) return failed('merchant report lines', siblings.error);
    const byBatch = new Map<number, Array<{ id: number; grossSen: number }>>();
    for (const r of (siblings.data ?? []) as Array<{ id: number; batch_id: number; gross_sen: number | null }>) {
      const list = byBatch.get(Number(r.batch_id)) ?? [];
      list.push({ id: Number(r.id), grossSen: Number(r.gross_sen ?? 0) });
      byBatch.set(Number(r.batch_id), list);
    }
    for (const [batchId, list] of byBatch) {
      for (const [rowId, sen] of chargeSharesOf(adjustmentOf.get(batchId) ?? 0, list)) shareOf.set(rowId, sen);
    }
  }

  const lines: MethodLine[] = [...lineRows.values()].map((r) => ({
    id: Number(r.id), leadId: r.matched_with_row_id == null ? null : Number(r.matched_with_row_id), acquirer: r.acquirer_code,
    grossSen: Number(r.gross_sen ?? 0), feeSen: Number(r.fee_sen ?? 0), statementShareSen: shareOf.get(Number(r.id)) ?? 0,
  }));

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

  return c.json(buildCollectionMethods(from, to, facts, paymentCharges(lines, matches)));
};
