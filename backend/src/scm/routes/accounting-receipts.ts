// ----------------------------------------------------------------------------
// accounting-receipts — the Official Receipts surface (GL redesign item 9).
// The receipts themselves are born inside the payment writers and formalised
// by the money-confirmation hooks (acc/receipts.ts); this file is the screen's
// doors: list them, fetch-or-heal one for a payment (the print button's path),
// the MANUAL confirm — the owner's 客户催收据 route: he verified the slip
// himself, the receipt goes formal now, recon links up later — and the customer
// details of one receipt, changed on that receipt alone (owner 2026-12-28).
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { ensureReceiptForPayment, formaliseReceipt, loadReceiptParties, readReceiptParties, receiptPartyOf, withReceiptParty } from '../../acc/receipts';
import { receiptCustomerEdit, type ReceiptCustomerBody, type ReceiptCustomerPatch } from '../../acc/receipt-customer';
import { rebankTxFor } from '../../acc/rebank-transaction';
import { resolveRoles } from '../../acc/rules';
import { companyCodeById } from '../lib/doc-no';
import { auditUnavailableBody, recordEntityAudit } from '../lib/entity-audit';
import { runScmPgCommand } from '../lib/pg-supabase-transaction';
import { paginateAll } from '../lib/paginate-all';
import { monthRange } from './accounting-receipts-check';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Tx = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];

const requirePerm = (c: any): boolean =>
  hasHouzsPerm(c, 'scm.payment_voucher.post') || hasHouzsPerm(c, 'scm.sales_order.write');

export const receiptsList = async (c: any): Promise<Response> => {
  if (!requirePerm(c)) return c.json({ error: "You don't have permission to see receipts." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const status = String(c.req.query('status') ?? '').trim().toUpperCase();
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 100) || 100));
  const month = String(c.req.query('month') ?? '').trim();
  const range = month ? monthRange(month) : null;
  if (month && !range) return c.json({ error: 'bad_month', message: 'Which month? YYYY-MM.' }, 400);

  const COLS = 'id, or_number, status, payment_source, payment_id, doc_no, customer_name, customer_phone, customer_address, customer_email, method, amount_sen, paid_at, channel_account_code, issued_at, issued_by, created_at, cancelled_at, cancelled_by, cancel_reason';
  const scoped = (q: any) => (status === 'DRAFT' || status === 'FORMAL' || status === 'CANCELLED' ? q.eq('status', status) : q);
  /* Each row carries its customer's name, phone and address for the batch print (owner 2026-11-09). */
  const withParties = async (rows: Array<Record<string, unknown>>) => {
    const parties = await loadReceiptParties(sb, co.companyId, rows);
    return rows.map((r) => withReceiptParty(r, parties));
  };
  if (range) {
    const all = await paginateAll<Record<string, unknown>>((from, to) => scoped(sb.from('acc_official_receipts').select(COLS)
      .eq('company_id', co.companyId).gte('paid_at', range.from).lte('paid_at', range.to))
      .order('paid_at', { ascending: true }).order('or_number', { ascending: true }).order('id').range(from, to));
    if (all.error) return c.json({ error: 'load_failed', reason: all.error.message }, 500);
    return c.json({ receipts: await withParties(all.data ?? []) });
  }
  if (String(c.req.query('all') ?? '') === '1') {
    const every = await paginateAll<Record<string, unknown>>((from, to) => scoped(sb.from('acc_official_receipts').select(COLS)
      .eq('company_id', co.companyId))
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to));
    if (every.error) return c.json({ error: 'load_failed', reason: every.error.message }, 500);
    return c.json({ receipts: await withParties(every.data ?? []) });
  }
  const { data, error } = await scoped(sb.from('acc_official_receipts').select(COLS).eq('company_id', co.companyId))
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  return c.json({ receipts: await withParties((data ?? []) as Array<Record<string, unknown>>) });
};

type PaymentNow = { amountSen: number; paidAt: string | null; method: string | null; soDocNo: string | null; salesInvoiceId: string | null };
type Rec = Record<string, unknown>;
const textOf = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

export const receiptDetail = async (c: Parameters<typeof receiptsList>[0]): Promise<Response> => {
  if (!requirePerm(c)) return c.json({ error: "You don't have permission to see receipts." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) return c.json({ error: 'bad_id' }, 400);
  const sb = c.get('supabase');
  const fail = (what: string, reason: string) => c.json({ error: 'load_failed', reason: `${what}: ${reason}` }, 500);

  const { data: row, error } = await sb.from('acc_official_receipts')
    .select('id, or_number, status, payment_source, payment_id, doc_no, customer_name, customer_phone, customer_address, customer_email, method, amount_sen, paid_at, channel_account_code, issued_at, issued_by, created_at, created_by, cancelled_at, cancelled_by, cancel_reason, replaced_by_id')
    .eq('company_id', co.companyId).eq('id', id).maybeSingle();
  if (error) return fail('receipt', error.message);
  if (!row) return c.json({ error: 'not_found', message: 'That receipt is not in the company you are working in.' }, 404);
  const r = row as Rec;
  const source = String(r.payment_source ?? '');
  const paymentId = String(r.payment_id ?? '');

  const [next, prev, jes] = await Promise.all([
    r.replaced_by_id != null
      ? sb.from('acc_official_receipts').select('id, or_number, status').eq('company_id', co.companyId).eq('id', r.replaced_by_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    sb.from('acc_official_receipts').select('id, or_number, status').eq('company_id', co.companyId).eq('replaced_by_id', id).maybeSingle(),
    sb.from('journal_entries').select('id, je_no, entry_date, reversed, created_at')
      .eq('company_id', co.companyId).eq('source_type', source).eq('source_doc_no', paymentId).order('created_at', { ascending: false }),
  ]);
  if (next.error) return fail('replacement', next.error.message);
  if (prev.error) return fail('replaced receipt', prev.error.message);
  if (jes.error) return fail('payment journal', jes.error.message);
  const entries = (jes.data ?? []) as Array<{ id: string; je_no: string; reversed: boolean | null }>;
  const je = entries.find((e) => !e.reversed) ?? entries.at(0);

  const table = source === 'SIPAY' ? 'sales_invoice_payments' : 'mfg_sales_order_payments';
  const payCols = source === 'SIPAY' ? 'id, sales_invoice_id, paid_at, method, amount_sen' : 'id, so_doc_no, paid_at, method, amount_sen';
  const { data: payRaw, error: payErr } = await sb.from(table).select(payCols).eq('company_id', co.companyId).eq('id', paymentId).maybeSingle();
  if (payErr) return fail('payment', payErr.message);
  const pay = payRaw as Rec | null;
  const payment: PaymentNow | null = pay ? {
    amountSen: Number(pay.amount_sen ?? 0), paidAt: textOf(pay.paid_at)?.slice(0, 10) ?? null, method: textOf(pay.method),
    soDocNo: textOf(pay.so_doc_no), salesInvoiceId: textOf(pay.sales_invoice_id),
  } : null;

  let salesInvoice: { id: string; number: string } | null = null;
  let soDocNo: string | null = payment?.soDocNo ?? (source === 'SOPAY' ? textOf(r.doc_no) : null);
  if (source === 'SIPAY') {
    const siId = payment?.salesInvoiceId ?? textOf(r.doc_no);
    if (siId) {
      const { data: siRaw, error: siErr } = await sb.from('sales_invoices').select('id, invoice_number, so_doc_no').eq('company_id', co.companyId).eq('id', siId).maybeSingle();
      if (siErr) return fail('sales invoice', siErr.message);
      const si = siRaw as Rec | null;
      if (si) { salesInvoice = { id: String(si.id), number: String(si.invoice_number ?? '') }; soDocNo = textOf(si.so_doc_no); }
    }
  }
  let salesperson: string | null = null;
  if (soDocNo) {
    const { data: soRaw, error: soErr } = await sb.from('mfg_sales_orders').select('doc_no, salesperson_id').eq('company_id', co.companyId).eq('doc_no', soDocNo).maybeSingle();
    if (soErr) return fail('sales order', soErr.message);
    const spId = textOf((soRaw as Rec | null)?.salesperson_id);
    if (spId) {
      const { data: spRaw, error: spErr } = await sb.from('staff').select('id, name').eq('id', spId).maybeSingle();
      if (spErr) return fail('salesperson', spErr.message);
      salesperson = textOf((spRaw as Rec | null)?.name);
    }
  }

  const read = await readReceiptParties(sb, co.companyId, [r]);
  if (!read.ok) return fail('customer details', read.reason);
  const ref = (x: unknown) => { const v = x as { id: number; or_number: string; status: string } | null; return v ? { id: v.id, orNumber: v.or_number, status: v.status } : null; };
  return c.json({
    receipt: withReceiptParty(r, read.parties),
    orderCustomer: receiptPartyOf(r, read.parties),
    replacedBy: ref(next.data),
    replaces: ref(prev.data),
    paymentJournal: je ? { id: je.id, jeNo: je.je_no, reversed: je.reversed === true } : null,
    payment,
    salesOrder: soDocNo,
    salesInvoice,
    salesperson,
  });
};

export const receiptEnsure = async (c: any): Promise<Response> => {
  if (!requirePerm(c)) return c.json({ error: "You don't have permission to issue receipts." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const source = String(body.source ?? '').trim().toUpperCase();
  const paymentId = String(body.paymentId ?? '').trim();
  if ((source !== 'SOPAY' && source !== 'SIPAY') || !paymentId) {
    return c.json({ error: 'bad_key', message: 'source (SOPAY/SIPAY) and paymentId are required.' }, 400);
  }
  const sb = c.get('supabase');
  // company-scope: ensureReceiptForPayment reads the receipt and the payment with co.companyId
  const r = await ensureReceiptForPayment(sb, source as 'SOPAY' | 'SIPAY', paymentId, co.companyId);
  if (!r.ok) return c.json({ error: 'ensure_failed', reason: r.reason }, r.reason.endsWith('not found') ? 404 : 500);
  const { data: row, error: rowErr } = await sb.from('acc_official_receipts').select('*').eq('id', r.id).maybeSingle();
  if (rowErr || !row) return c.json({ error: 'ensure_failed', reason: rowErr?.message ?? 'receipt vanished after ensure' }, 500);
  return c.json({ receipt: withReceiptParty(row as Rec, await loadReceiptParties(sb, co.companyId, [row as Rec])) });
};

export const receiptFormalise = async (c: any): Promise<Response> => {
  if (!requirePerm(c)) return c.json({ error: "You don't have permission to confirm receipts." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) return c.json({ error: 'bad_id' }, 400);
  let body: any = {};
  try { body = await c.req.json(); } catch { }
  const sb = c.get('supabase');

  const roles = await resolveRoles(sb, co.companyId);
  const accountCode = String(body?.accountCode ?? '').trim() || roles.BANK_DEFAULT;
  const code = await companyCodeById(sb, co.companyId);
  if (!code) return c.json({ error: 'load_failed', reason: `company ${co.companyId} has no code` }, 500);

  const actor = (c.get('houzsUser') as { name?: string } | undefined)?.name ?? null;
  const r = await formaliseReceipt(sb, { companyId: co.companyId, companyCode: code, receiptId: id, accountCode, actor, rebankTx: rebankTxFor(c.env) });
  if (!r.ok) {
    return c.json({ error: r.status, message: r.reason }, r.status === 'bank_letter_missing' || r.status === 'cancelled' || r.status === 'payment_reconciled' ? 409 : r.status === 'not_found' ? 404 : 500);
  }
  return c.json({ ok: true, orNumber: r.orNumber, already: r.already === true });
};

type ReceiptRow = Required<ReceiptCustomerPatch> & { id: number; or_number: string; status: string; payment_source: string; doc_no: string | null };

/** What ONE receipt says of its customer (owner 2026-12-28: 只改这张收据), and who changed it from what to what, in
 *  one transaction. A value somebody else has changed since it was read here is not written over. */
export async function saveReceiptCustomer(c: Ctx, tx: Tx, companyId: number, id: number, body: ReceiptCustomerBody): Promise<Response> {
  const got = await tx.from('acc_official_receipts')
    .select('id, or_number, status, payment_source, doc_no, customer_name, customer_phone, customer_address, customer_email')
    .eq('company_id', companyId).eq('id', id).maybeSingle();
  const r = got.data as ReceiptRow | null;
  if (got.error) return c.json({ error: 'load_failed', message: 'This receipt could not be read, so nothing was saved. Please try again.' }, 500);
  if (!r) return c.json({ error: 'not_found', message: 'That receipt is not in the company you are working in.' }, 404);
  if (r.status === 'CANCELLED') return c.json({ error: 'cancelled', message: 'This receipt is cancelled, so its customer details stay as they are.' }, 409);
  const read = await readReceiptParties(tx, companyId, [r]);
  if (!read.ok) return c.json({ error: 'load_failed', message: 'The order of this receipt could not be read, so nothing was saved. Please try again.' }, 500);

  const now = withReceiptParty(r, read.parties);
  const edit = receiptCustomerEdit(
    { name: now.customer_name, phone: now.phone, addressLines: now.address_lines, email: now.email },
    receiptPartyOf(r, read.parties), body,
  );
  if (!edit.ok) return c.json({ error: edit.error, message: edit.message }, 400);
  const columns = Object.keys(edit.patch) as Array<keyof ReceiptCustomerPatch>;
  if (columns.length === 0) return c.json({ ok: true, unchanged: true });

  const write = tx.from('acc_official_receipts').update(edit.patch).eq('company_id', companyId).eq('id', id).neq('status', 'CANCELLED');
  const guarded = columns.reduce((q, col) => (r[col] === null ? q.is(col, null) : q.eq(col, r[col])), write);
  const saved = await guarded.select('id').maybeSingle();
  if (saved.error) throw new Error(saved.error.message);
  if (!saved.data) {
    return c.json({ error: 'changed_meanwhile', message: 'Someone else changed this receipt just now, so nothing was saved. Go back, open it again and check it first.' }, 409);
  }
  const trail = await recordEntityAudit(tx as unknown as Variables['supabase'], {
    entityType: 'OFFICIAL_RECEIPT', entityId: String(id), entityDocNo: r.or_number, action: 'UPDATE',
    actor: c.get('houzsUser'), companyId, statusSnapshot: r.status, fieldChanges: edit.changes,
  });
  return trail.recorded ? c.json({ ok: true }) : c.json(auditUnavailableBody(), 409);
}

/** PATCH /accounting/receipts/:id/customer { name?, phone?, address?, email? } — a field left out is not touched. */
export const receiptCustomerSave = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json({ error: "You don't have permission to change receipts." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) return c.json({ error: 'bad_id' }, 400);
  let body: ReceiptCustomerBody | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const typed: ReceiptCustomerBody = { name: body?.name, phone: body?.phone, address: body?.address, email: body?.email };
  return runScmPgCommand(c, (tx) => saveReceiptCustomer(c, tx, co.companyId, id, typed));
};
