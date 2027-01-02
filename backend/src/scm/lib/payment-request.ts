// ----------------------------------------------------------------------------
// payment-request.ts — the rules of a payment request (申请付款, owner
// 2026-09-29/30: 3a a new document, 4a a new permission). The routes are
// routes/payment-requests.ts; the voucher link is here because the voucher's
// create door (createPaymentVoucherCore) calls it.
//
// A request is the requester's half: who to pay, how much, by when, for which
// event, what for, the payee's bank details, and the bill (its files). Finance
// answers with a payment voucher through the untouched Draft → Prepared →
// Checked → Approved cycle. What the requester reads is DERIVED from that
// voucher, never copied onto the request, so the two cannot disagree:
//   Submitted        waiting for Finance
//   Processing       Finance made voucher N, not yet approved
//   Paid             the voucher is approved (posted) — owner: 已付 at Approve
//   Bank confirmed   the voucher's bank line is matched on a statement
//   Returned         Finance sent it back, with the why; the requester may fix
//                    it and send it again
//   Withdrawn        the requester took it back before Finance acted
//   Voucher cancelled  the voucher was cancelled — Finance makes the next one
//
// Or Finance answers with an AP INVOICE (owner 2026-09-30, 6.1–6.4 → 做): a
// supplier's bill is booked first and an AP Payment pays it later. That path
// reads off the invoice and the AP Payments that paid it:
//   Processing       AP invoice N is a draft
//   Booked           posted to the books, nothing paid yet (已入账、未付)
//   Partly paid      an AP Payment paid part of it (部分已付 RM x / y)
//   Paid             paid in full; Bank confirmed once every AP Payment that
//                    paid it is matched on a bank statement
// A request points at ONE live document at a time; a cancelled one lets
// Finance make the next, of either kind.
//
// A REFUND request (owner 2026-10-14, lib/refund-request.ts) is raised from a
// Sales Order's money panel; it needs no bill, and only a Customer Refund
// voucher on that order answers it — once it is APPROVED (owner 2026-11-27:
// 「只要一级，但这一级的权限和cancel 的第二级一样」): one approval, by whoever
// holds the key that signs a Sales Order cancellation's second level, and the
// voucher pays no more than the request asked.
// ----------------------------------------------------------------------------

import { hasHouzsPerm } from './houzs-perms';
import { requireActiveCompanyId, scopeToCompany } from './companyScope';
import { chunkIn } from './paginate-all';
import { approveKeyFor } from '../shared/document-cancel';
import { fmtSen } from '../shared/format';
import { PV_FILES } from '../routes/pv-files';
import { AP_INVOICE_FILES } from '../routes/ap-invoice-files';

type Row = Record<string, any>;

export const PAYMENT_REQUEST_KEY = 'scm.payment_request.create';

export type StoredStatus = 'SUBMITTED' | 'VOUCHERED' | 'REJECTED' | 'WITHDRAWN';
export type RequestStage =
  | 'AWAITING_APPROVAL' | 'SUBMITTED' | 'PROCESSING' | 'BOOKED' | 'PARTLY_PAID' | 'PAID' | 'BANK_CONFIRMED'
  | 'RETURNED' | 'WITHDRAWN' | 'VOUCHER_CANCELLED';

/** Finance, for a request: whoever may raise the voucher that answers it. */
export const isRequestFinance = (c: any): boolean => hasHouzsPerm(c, 'scm.payment_voucher.create');

function refundApproveKey(): string {
  const key = approveKeyFor('SO', 2);
  if (!key) throw new Error('a Sales Order cancellation has no level-2 key, and the refund approval is that key');
  return key;
}

/** The key that approves a refund request: the Sales Order cancellation's
    level-2 key itself (owner 2026-11-27), so Roles sets both at once. */
export const REFUND_APPROVE_KEY: string = refundApproveKey();

/** Whoever may approve — or reject — a refund request before Finance answers it. */
export const mayApproveRefund = (c: any): boolean => hasHouzsPerm(c, REFUND_APPROVE_KEY);

/** A refund request nobody approved yet, at a stage where Finance would
    otherwise act: it waits for the approval first (owner 2026-11-27). */
export const awaitsRefundApproval = (r: Row, stage: RequestStage): boolean =>
  !!r.refund_source_doc_no && !r.refund_approved_at && (stage === 'SUBMITTED' || stage === 'VOUCHER_CANCELLED');

/** How many refund requests wait for this caller's approval, never their own —
    the Sales Order Amendment badge carries them (owner 2026-11-27), since the
    desk that signs a cancellation's second level signs these. Fails soft with
    0, the way that badge does. */
export async function refundApprovalsWaitingFor(c: any, userId: number | null): Promise<number> {
  try {
    const { data, error } = await scopeToCompany(c.get('supabase').from('acc_payment_requests').select('requested_by')
      .eq('status', 'SUBMITTED').not('refund_source_doc_no', 'is', null).is('refund_approved_at', null), c);
    if (error) {
      console.error('[payment-request] refund approvals count failed:', error.message);
      return 0;
    }
    return ((data ?? []) as Array<{ requested_by: number | null }>).filter((r) => userId == null || Number(r.requested_by) !== userId).length;
  } catch (e) {
    console.error('[payment-request] refund approvals count threw:', (e as Error).message);
    return 0;
  }
}

/** The caller as a requester: the Houzs user id (public.users.id). */
export const callerUserId = (c: any): number | null => {
  const id = Number(c.get('houzsUser')?.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export type VoucherFacts = { id: string; pv_number: string | null; status: string | null; approved_at: string | null; posted_at: string | null; official_doc?: string | null; official_doc_note?: string | null };
export type InvoiceFacts = { id: string; invoice_number: string | null; status: string | null; total_sen: number | null; paid_sen: number | null; supplier_id?: string | null; official_doc?: string | null; official_doc_note?: string | null };

/** What the requester reads, from the stored status and the answering
    document's own state — the voucher's, or the AP invoice's. `bankConfirmed`
    speaks for whichever answered: the voucher's bank line, or every AP Payment
    that paid the invoice. */
export function requestStage(status: string, pv: VoucherFacts | null, bankConfirmed: boolean, invoice: InvoiceFacts | null = null): RequestStage {
  if (status === 'WITHDRAWN') return 'WITHDRAWN';
  if (status === 'REJECTED') return 'RETURNED';
  if (status !== 'VOUCHERED') return 'SUBMITTED';
  if (invoice) {
    if (invoice.status === 'CANCELLED') return 'VOUCHER_CANCELLED';
    if (invoice.status === 'POSTED') return 'BOOKED';
    if (invoice.status === 'PARTIALLY_PAID') return 'PARTLY_PAID';
    if (invoice.status === 'PAID') return bankConfirmed ? 'BANK_CONFIRMED' : 'PAID';
    return 'PROCESSING';
  }
  if (!pv) return 'SUBMITTED';
  if (pv.status === 'CANCELLED') return 'VOUCHER_CANCELLED';
  if (pv.status === 'POSTED') return bankConfirmed ? 'BANK_CONFIRMED' : 'PAID';
  return 'PROCESSING';
}

/* ── A bill paid in instalments (owner 2026-10-01, item 2: 一张单付两次 — 我不想要
   他们上传两次) ──────────────────────────────────────────────────────────────
   The FIRST request names the bill — its total read off it — and how much is
   paid now; each balance is a request of its own on the same bill
   (parent_request_id → the first, installment_no 2, 3…), raised with one press
   and no second upload. What the requester reads, for the whole bill: its total,
   what is paid (an instalment whose money is out), what is asked and not yet
   paid, and what is left to ask. A withdrawn instalment asks for nothing. */
export type FamilyMember = { id: string; request_no: string; installment_no: number; amount_sen: number; pay_pct: number | null; stage: RequestStage };
export type BillFamily = {
  rootId: string;
  rootNo: string;
  totalSen: number | null;
  askedSen: number;
  paidSen: number;
  pendingSen: number;
  remainingSen: number | null;
  installments: FamilyMember[];
};

export function familyFigures(rootId: string, rootNo: string, totalSen: number | null, members: FamilyMember[]): BillFamily {
  const live = members.filter((m) => m.stage !== 'WITHDRAWN');
  const askedSen = live.reduce((t, m) => t + m.amount_sen, 0);
  const paidSen = live.filter((m) => m.stage === 'PAID' || m.stage === 'BANK_CONFIRMED').reduce((t, m) => t + m.amount_sen, 0);
  return {
    rootId,
    rootNo,
    totalSen,
    askedSen,
    paidSen,
    pendingSen: askedSen - paidSen,
    remainingSen: totalSen == null ? null : Math.max(0, totalSen - askedSen),
    installments: [...members].sort((a, b) => a.installment_no - b.installment_no),
  };
}

/** The bill's first request — itself, or the one a balance was raised from. */
export const familyRootId = (r: Row): string => String(r.parent_request_id ?? r.id);

/** Who may edit / withdraw: the requester, while Finance has not answered. */
export const requesterMayChange = (status: string): boolean => status === 'SUBMITTED' || status === 'REJECTED';

export async function bankConfirmedVoucherNumbers(sb: any, companyId: number, pvNumbers: string[]): Promise<{ ok: true; confirmed: Set<string> } | { ok: false; reason: string }> {
  const confirmed = new Set<string>();
  const nos = [...new Set(pvNumbers.filter(Boolean))];
  if (nos.length === 0) return { ok: true, confirmed };
  const jes = await chunkIn<{ je_no: string; source_doc_no: string; reversed: boolean | null }>(nos, (batch, lo, hi) =>
    sb.from('journal_entries').select('je_no, source_doc_no, reversed')
      .eq('company_id', companyId).eq('source_type', 'PV').in('source_doc_no', batch).order('je_no').range(lo, hi));
  if (jes.error) return { ok: false, reason: jes.error.message };
  const pvOfJe = new Map(jes.data.filter((j) => !j.reversed).map((j) => [j.je_no, j.source_doc_no]));
  if (pvOfJe.size === 0) return { ok: true, confirmed };
  const matches = await chunkIn<{ je_no: string; bank_line_id: string }>([...pvOfJe.keys()], (batch, lo, hi) =>
    sb.from('acc_bank_statement_matches').select('je_no, bank_line_id')
      .eq('company_id', companyId).in('je_no', batch).order('bank_line_id').order('id').range(lo, hi));
  if (matches.error) return { ok: false, reason: matches.error.message };
  const lineIds = [...new Set(matches.data.map((m) => String(m.bank_line_id)))];
  if (lineIds.length === 0) return { ok: true, confirmed };
  const lines = await chunkIn<{ id: string; state: string }>(lineIds, (batch, lo, hi) =>
    sb.from('acc_bank_statement_lines').select('id, state')
      .eq('company_id', companyId).in('id', batch).order('id').range(lo, hi));
  if (lines.error) return { ok: false, reason: lines.error.message };
  const posted = new Set(lines.data.filter((l) => l.state === 'POSTED').map((l) => String(l.id)));
  for (const m of matches.data) {
    if (posted.has(String(m.bank_line_id))) {
      const pvNo = pvOfJe.get(m.je_no);
      if (pvNo) confirmed.add(pvNo);
    }
  }
  return { ok: true, confirmed };
}

/* ── The document answering a request ─────────────────────────────────────
   A payment voucher, or an AP invoice (owner 2026-09-30, 6.1). Its LIVE answer
   — a document not cancelled — is what stops a second one, of either kind:
   one bill is never paid twice from a request. A request whose document was
   cancelled may take the next. */
export type AnswerKind = 'PV' | 'API';

/** The request's live answer by number, or null (never answered, or its
    document was cancelled). */
export async function liveAnswerOf(c: any, req: Row): Promise<{ answer: { kind: AnswerKind; number: string } | null } | { resp: Response }> {
  const sb = c.get('supabase');
  if (req.pv_id) {
    const { data: pv, error } = await scopeToCompany(sb.from('payment_vouchers').select('pv_number, status').eq('id', req.pv_id), c).maybeSingle();
    if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
    if (pv && pv.status !== 'CANCELLED') return { answer: { kind: 'PV', number: String(pv.pv_number ?? 'a voucher') } };
  }
  if (req.ap_invoice_id) {
    const { data: inv, error } = await scopeToCompany(sb.from('ap_invoices').select('invoice_number, status').eq('id', req.ap_invoice_id), c).maybeSingle();
    if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
    if (inv && inv.status !== 'CANCELLED') return { answer: { kind: 'API', number: String(inv.invoice_number ?? 'an AP invoice') } };
  }
  return { answer: null };
}

/** The document answering a request, as its create door describes it: a
    voucher (with the body it was sent — its purpose and refund source) or an
    AP invoice. */
export type AnswerDraft = { kind: AnswerKind; body?: Record<string, unknown> };

/** A refund request (owner 2026-10-14, lib/refund-request.ts) is answered by a
    Customer Refund voucher on its own order — and only a refund request is
    answered by one. Pure: the refusal to send, or null. */
export function refundAnswerRefusal(req: Row, answer: AnswerDraft): { error: string; message: string } | null {
  const refundOf = req.refund_source_doc_no ? String(req.refund_source_doc_no) : null;
  const isRefundVoucher = answer.kind === 'PV' && String(answer.body?.purpose ?? '').trim().toUpperCase() === 'CUSTOMER_REFUND';
  if (refundOf) {
    const sameOrder = isRefundVoucher
      && String(answer.body?.refundSourceType ?? '').trim().toUpperCase() === 'SO'
      && String(answer.body?.refundSourceDocNo ?? '').trim() === refundOf;
    return sameOrder ? null : { error: 'refund_request_needs_refund', message: `${req.request_no} asks for a refund on ${refundOf} — answer it with a Customer Refund on ${refundOf}.` };
  }
  return isRefundVoucher
    ? { error: 'request_not_a_refund', message: `${req.request_no} is not a refund request — answer it with a payment voucher or an AP invoice.` }
    : null;
}

export async function paymentRequestLinkGuard(c: any, rawId: unknown, answer: AnswerDraft = { kind: 'PV' }): Promise<{ request: Row | null } | { resp: Response }> {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) return { request: null };
  const sb = c.get('supabase');
  const { data: req, error } = await scopeToCompany(sb.from('acc_payment_requests')
    .select('id, company_id, request_no, status, amount_sen, pv_id, ap_invoice_id, bill_no, bill_date, parent_request_id, refund_source_type, refund_source_doc_no, refund_approved_at').eq('id', id), c).maybeSingle();
  if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
  if (!req) return { resp: c.json({ error: 'request_not_found', message: 'That payment request is not in the company you are working in.' }, 404) };
  if (req.status === 'WITHDRAWN' || req.status === 'REJECTED') {
    return { resp: c.json({ error: 'request_closed', message: `${req.request_no} was ${req.status === 'WITHDRAWN' ? 'withdrawn by the requester' : 'returned to the requester'} — it takes no voucher until it is sent again.` }, 409) };
  }
  if (req.status === 'VOUCHERED') {
    const live = await liveAnswerOf(c, req);
    if ('resp' in live) return live;
    if (live.answer) {
      return { resp: c.json({ error: 'request_has_voucher', message: `${req.request_no} is already answered by ${live.answer.number} — open that ${live.answer.kind === 'PV' ? 'voucher' : 'AP invoice'} instead.` }, 409) };
    }
  }
  const wrongAnswer = refundAnswerRefusal(req, answer);
  if (wrongAnswer) return { resp: c.json(wrongAnswer, 409) };
  if (req.refund_source_doc_no && !req.refund_approved_at) {
    return {
      resp: c.json({
        error: 'refund_not_approved',
        message: `${req.request_no} is waiting for its approval — whoever approves the second level of a Sales Order's cancellation approves a refund too, then Finance answers it.`,
      }, 409),
    };
  }
  /* A refund request goes without a file (owner 2026-10-14: 退款申请不一定要附件) —
     the order and its payments are the evidence. */
  if (req.refund_source_doc_no) return { request: req };
  /* 申请一定要有 (owner 2026-10-01): no bill, no payment — Finance returns it.
     A balance carries the bill of the request it was raised from (item 2). */
  const owners = [String(req.id), ...(req.parent_request_id ? [String(req.parent_request_id)] : [])];
  const { data: files, error: fErr } = await scopeToCompany(sb.from('acc_payment_request_files').select('id').in('request_id', owners), c);
  if (fErr) return { resp: c.json({ error: 'load_failed', reason: fErr.message }, 500) };
  if (((files ?? []) as Row[]).length === 0) {
    return { resp: c.json({ error: 'request_no_bill', message: `${req.request_no} has no bill attached — return it so the requester attaches one.` }, 409) };
  }
  return { request: req };
}

/* Several requests answered by ONE voucher (owner 2026-11-04: combine payment
   request 做一张pv — 不同人也可以). Each id passes the one-request guard above;
   duplicates count once. `rawIds` is the body's list, or its single id. */
export const MAX_REQUESTS_PER_VOUCHER = 30;
export async function paymentRequestsLinkGuard(c: any, rawIds: unknown, answer: AnswerDraft): Promise<{ requests: Row[] } | { resp: Response }> {
  const list: unknown[] = Array.isArray(rawIds) ? rawIds : [rawIds];
  const ids = [...new Set(list.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))];
  if (ids.length > MAX_REQUESTS_PER_VOUCHER) {
    return { resp: c.json({ error: 'too_many_requests', message: `One voucher answers at most ${MAX_REQUESTS_PER_VOUCHER} requests.` }, 400) };
  }
  const requests: Row[] = [];
  for (const id of ids) {
    const g = await paymentRequestLinkGuard(c, id, answer);
    if ('resp' in g) return g;
    if (g.request) requests.push(g.request);
  }
  const over = refundOverRequestsRefusal(requests, answer);
  if (over) return { resp: c.json(over, 409) };
  return { requests };
}

/** A refund voucher pays no more than the refund requests it answers asked
    for — the amount that was approved (owner 2026-11-27). Pure: the refusal to
    send, or null. */
export function refundOverRequestsRefusal(requests: readonly Row[], answer: AnswerDraft): { error: string; message: string } | null {
  const refunds = requests.filter((r) => r.refund_source_doc_no);
  if (refunds.length === 0 || answer.kind !== 'PV') return null;
  const askedSen = refunds.reduce((s, r) => s + Number(r.amount_sen ?? 0), 0);
  const amountSen = Number(answer.body?.refundAmountSen);
  if (!Number.isFinite(amountSen) || amountSen <= askedSen) return null;
  return {
    error: 'refund_over_request',
    message: `${refunds.map((r) => String(r.request_no)).join(', ')} asked for ${fmtSen(askedSen)} — the refund cannot be more than that (${fmtSen(amountSen)}).`,
  };
}

/** Claim every request for the document; if one cannot be claimed, the ones
    already claimed go back to how they were, and the caller rolls the document
    back as for one request. */
export async function linkPaymentRequests(
  c: any,
  reqs: Row[],
  doc: { kind: AnswerKind; id: string; number: string },
): Promise<{ ok: true; filesCopied: number } | { ok: false; status: 409 | 500; body: Record<string, unknown> }> {
  const claimed: Row[] = [];
  let filesCopied = 0;
  for (const req of reqs) {
    const linked = await linkPaymentRequest(c, req, doc);
    if (!linked.ok) {
      const sb = c.get('supabase');
      const co = requireActiveCompanyId(c);
      for (const back of claimed) {
        if (!co.ok) break;
        await sb.from('acc_payment_requests')
          .update({ status: back.status, pv_id: back.pv_id ?? null, ap_invoice_id: back.ap_invoice_id ?? null, updated_at: new Date().toISOString() })
          .eq('company_id', co.companyId).eq('id', back.id).eq(doc.kind === 'PV' ? 'pv_id' : 'ap_invoice_id', doc.id);
      }
      return linked;
    }
    claimed.push(req);
    filesCopied += linked.filesCopied;
  }
  return { ok: true, filesCopied };
}

/** AFTER the document's header and lines are in: claim the request for it
    (only if nobody claimed it in between — else the caller rolls the document
    back), pointing at this document alone, then copy the request's files onto
    it, best-effort. */
export async function linkPaymentRequest(
  c: any,
  req: Row,
  doc: { kind: AnswerKind; id: string; number: string },
): Promise<{ ok: true; filesCopied: number } | { ok: false; status: 409 | 500; body: Record<string, unknown> }> {
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { ok: false, status: 500, body: { error: 'no_company' } };
  const points = doc.kind === 'PV' ? { pv_id: doc.id, ap_invoice_id: null } : { ap_invoice_id: doc.id, pv_id: null };
  let claim = sb.from('acc_payment_requests')
    .update({ status: 'VOUCHERED', ...points, updated_at: new Date().toISOString() })
    .eq('company_id', co.companyId).eq('id', req.id).eq('status', String(req.status));
  claim = req.pv_id ? claim.eq('pv_id', req.pv_id) : claim.is('pv_id', null);
  claim = req.ap_invoice_id ? claim.eq('ap_invoice_id', req.ap_invoice_id) : claim.is('ap_invoice_id', null);
  const { data: claimed, error } = await claim.select('id').maybeSingle();
  if (error) return { ok: false, status: 500, body: { error: 'link_failed', reason: error.message } };
  if (!claimed) {
    return { ok: false, status: 409, body: { error: 'request_taken', message: `${req.request_no} was answered by another document a moment ago — nothing was created.` } };
  }
  let copied = 0;
  if (req.parent_request_id) copied += await copyRequestFiles(c, co.companyId, String(req.parent_request_id), doc);
  copied += await copyRequestFiles(c, co.companyId, String(req.id), doc);
  return { ok: true, filesCopied: copied };
}

async function copyRequestFiles(c: any, companyId: number, requestId: string, doc: { kind: AnswerKind; id: string }): Promise<number> {
  const bucket = (c.env as { SLIPS?: { get: (k: string) => Promise<any>; put: (k: string, v: ArrayBuffer, o?: unknown) => Promise<unknown> } }).SLIPS;
  if (!bucket) return 0;
  const home = doc.kind === 'PV' ? PV_FILES : AP_INVOICE_FILES;
  const sb = c.get('supabase');
  const { data: files, error } = await sb.from('acc_payment_request_files')
    .select('file_key, file_name, mime, size_bytes, sort_no, kind').eq('company_id', companyId).eq('request_id', requestId).order('sort_no');
  if (error || !files) return 0;
  let copied = 0;
  for (const f of files as Row[]) {
    try {
      const obj = await bucket.get(String(f.file_key));
      if (!obj) continue;
      const bytes: ArrayBuffer = typeof obj.arrayBuffer === 'function' ? await obj.arrayBuffer() : await new Response(obj.body).arrayBuffer();
      const ext = String(f.file_key).split('.').pop() ?? 'bin';
      const key = `${home.keyPrefix}/${companyId}/${doc.id}/${crypto.randomUUID()}.${ext}`;
      await bucket.put(key, bytes, { httpMetadata: { contentType: String(f.mime) } });
      const { error: insErr } = await sb.from(home.table).insert({
        company_id: companyId, [home.fkColumn]: doc.id, file_key: key, file_name: f.file_name, mime: f.mime,
        size_bytes: f.size_bytes, sort_no: Number(f.sort_no ?? copied + 1), created_by: 'payment-request', kind: f.kind ?? 'bill',
      });
      if (!insErr) copied += 1;
    } catch {
    }
  }
  return copied;
}
