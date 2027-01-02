// /payment-requests — 申请付款 (owner 2026-09-29/30: 3a a new document, 4a a new
// permission; Event 的 rental 要还的要相关负责人 upload，然后我 finance 这里负责做
// payment，慢慢接下来全部 payment 都会需要).
//
//   GET    /                    requests: a requester's own; Finance's all
//   GET    /from-checklist      the requests raised from PMS rows (?items=1,2,…)
//   GET    /waiting-count       how many wait for Finance — the PV page's reminder and the badge
//   GET    /event-options       the event picker, for a requester too
//   GET    /:id                 one request, its voucher and where it stands
//   POST   /                    raise a request (SUBMITTED)
//   PATCH  /:id                 the requester changes it — or sends a returned one again
//   POST   /:id/balance         申请付余额 — the next instalment of the same bill
//   POST   /:id/withdraw        the requester takes it back
//   POST   /:id/return          Finance sends it back, saying why — a refund request
//                                waiting for its approval, its approver too
//   GET    /refund-approvals    refund requests for their one approval (?scope=all: every refund request)
//   POST   /:id/approve-refund  that approval — the cancel level-2 key's holder, never the requester
//   POST|GET /:id/files, GET|DELETE /:id/files/:fileId — the bill
//   POST   /read-bill, GET /bill-matches — the bill READ as it is attached
//                                (routes/payment-request-bill.ts)
//
// The bill (owner 2026-10-01, item 1 → 做: 申请一定要有): a request keeps its
// last file, and Finance cannot answer one that has none. What the reader read
// off it — number, date, total, whether it is for an event — rides the request
// (bill_no, bill_date, bill_total_sen, event_bill); an event bill goes with its
// Event or the requester's reason why there is none; and every other live
// request, voucher or AP invoice carrying the same number and date is named on
// it (lib/bill-matches.ts — said out loud, never refused).
//
// Finance answers a request with a voucher raised on PV New (?fromRequest=), or
// with an AP invoice raised on AP Invoices (?fromRequest=, owner 2026-09-30
// 6.1); each create door links the two (lib/payment-request.ts). The stage the
// requester reads — Processing, Booked, Partly paid, Paid, Bank confirmed — is
// read off that document on every request, never stored here.
//
// NO area guard (scm/index.ts): a sales PIC has no SCM area, only the flat key
// scm.payment_request.create, which requireScmAccess admits for this prefix
// alone. Every handler checks the key or Finance's own (scm.payment_voucher.create)
// against the real caller, and a requester sees their own requests only.
//
// From a PMS row (owner 2026-10-08: 我的bd 会upload rental invoice 在这里，可以让他
// 连过来for request payment … 就在这里加request payment): an event's CONTRACT row
// raises a request with its own files as the bill; the request keeps the row
// (checklist_item_id, lib/pms-checklist-source.ts), takes the row's event, and
// the row reads its requests back — stage and 欠正式单 — through /from-checklist.
//
// The requester's note (owner 2026-10-02: 我希望多一个第五给他们写note): free
// words to Finance, the form's fifth step — kept on the request (note), carried
// into the voucher's or AP invoice's Notes when Finance answers. Finance's own
// words when it returns a request stay finance_note.
//
// A REFUND request (owner 2026-10-14: sales order 的 refund request 可以让他跑去
// payment request … 我可能还会拒绝 … A，做) is raised by a Sales Order's Refund
// button (routes/so-money-routes.ts, lib/refund-request.ts) — by anyone who may
// work the order, a salesperson without the key included. So READING is open to
// every caller who reaches this router, their own requests only (option A: 只看到
// 自己的退款申请); raising one here still takes the key or Finance's. A refund
// request is never edited and takes no balance; Finance's Return is its refusal.
// Since 2026-11-27 (owner: 「只要一级，但这一级的权限和cancel 的第二级一样」) it
// is approved once before Finance may answer it — by a holder of the cancel
// level-2 key (lib/payment-request.ts REFUND_APPROVE_KEY), who may also reject
// it while it waits; whoever raised it never approves it.

import { readAllIn } from '../lib/paginate-all';
import { Hono } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { activeCompanySql, companyDocPrefix, requireActiveCompanyId, scopeToCompany } from '../lib/companyScope';
import { badgeCountViaSql, countSql, PAYMENT_WAITING_COUNT_SQL } from '../lib/badge-counts-sql';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { docMonthTag, mintMonthlyDocNo } from '../lib/doc-no';
import { dateOrNull } from '../lib/date-coerce';
import { todayMyt } from '../lib/my-time';
import { assertAuditWritable, auditUnavailableBody, compactChanges, fieldChange, recordEntityAudit } from '../lib/entity-audit';
import { makeDocFileHandlers, type DocFilesSpec } from '../lib/doc-files';
import { companyHasEvents, parseEventId, unknownEventRefusal } from '../lib/event-tags';
import { eventBillRefusal, findBillMatches, readBillFacts, type BillMatch, type RequestBillFacts } from '../lib/bill-matches';
import { checklistSourceCheck, parseChecklistItemId } from '../lib/pms-checklist-source';
import { eventOptionsHandler } from './acc-events';
import { billMatchesHandler, readRequestBillHandler, uploadOfficialDocHandler, enqueueRequestBillReadHandler, pollRequestBillReadHandler } from './payment-request-bill';
import {
  PAYMENT_REQUEST_KEY, awaitsRefundApproval, bankConfirmedVoucherNumbers, callerUserId, familyFigures, familyRootId, isRequestFinance, liveAnswerOf,
  mayApproveRefund, requestStage, requesterMayChange, type FamilyMember, type InvoiceFacts, type RequestStage, type VoucherFacts,
} from '../lib/payment-request';

type Row = Record<string, any>;

export const paymentRequests = new Hono<{ Bindings: Env; Variables: Variables }>();
paymentRequests.use('*', supabaseAuth);

const COLS = 'id, company_id, request_no, requested_by, requested_by_name, payee_name, amount_sen, due_date, purpose, project_id, bank_name, bank_account_no, bank_account_name, status, pv_id, ap_invoice_id, finance_note, decided_by, decided_at, created_at, updated_at, bill_no, bill_date, bill_total_sen, event_bill, no_event_reason, parent_request_id, installment_no, pay_pct, note, checklist_item_id, refund_source_type, refund_source_doc_no, refund_approved_by, refund_approved_by_name, refund_approved_at';
const NO_PERM = { error: "You don't have permission to do that." };

const mayRequest = (c: any): boolean => hasHouzsPerm(c, PAYMENT_REQUEST_KEY);
const mayOpen = (c: any): boolean => mayRequest(c) || isRequestFinance(c);
/** Reads and withdraws their OWN requests: anyone signed in (a salesperson's
    refund request, owner 2026-10-14 option A); Finance reads all. */
const mayRead = (c: any): boolean => mayOpen(c) || callerUserId(c) != null;
const isRefundRequest = (r: Row): boolean => !!r.refund_source_doc_no;

const text = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s : null;
};

async function loadVisible(c: any, id: string): Promise<{ req: Row } | { resp: Response }> {
  const sb = c.get('supabase');
  const { data, error } = await scopeToCompany(sb.from('acc_payment_requests').select(COLS).eq('id', id), c).maybeSingle();
  if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
  const me = callerUserId(c);
  const approver = !!data && isRefundRequest(data as Row) && mayApproveRefund(c);
  if (!data || (!isRequestFinance(c) && Number(data.requested_by) !== me && !approver)) {
    return { resp: c.json({ error: 'not_found', message: 'That payment request is not one you can open.' }, 404) };
  }
  return { req: data as Row };
}

const stageOf = (r: Row, stage: RequestStage): RequestStage => (awaitsRefundApproval(r, stage) ? 'AWAITING_APPROVAL' : stage);

/** 欠正式单 (owner 2026-10-01, item 3) as the requester reads it: the answering
    document's mark — OWED, RECEIVED (to check) or CHECKED — and the reader's note. */
const officialOf = (doc: Row): { state: string; note: string | null } | null =>
  doc.official_doc ? { state: String(doc.official_doc), note: doc.official_doc_note ?? null } : null;

async function withStages(c: any, companyId: number, rows: Row[]): Promise<{ rows: Row[] } | { resp: Response }> {
  const sb = c.get('supabase');
  const pvIds = [...new Set(rows.map((r) => r.pv_id).filter(Boolean))] as string[];
  let vouchers = new Map<string, VoucherFacts>();
  if (pvIds.length > 0) {
    const { data, error } = await sb.from('payment_vouchers').select('id, pv_number, status, approved_at, posted_at, official_doc, official_doc_note')
      .eq('company_id', companyId).in('id', pvIds);
    if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
    vouchers = new Map(((data ?? []) as VoucherFacts[]).map((v) => [v.id, v]));
  }
  const invoiceIds = [...new Set(rows.map((r) => r.ap_invoice_id).filter(Boolean))] as string[];
  let invoices = new Map<string, InvoiceFacts>();
  const payersOf = new Map<string, string[]>();
  if (invoiceIds.length > 0) {
    const { data, error } = await sb.from('ap_invoices').select('id, invoice_number, status, total_sen, paid_sen, supplier_id, official_doc, official_doc_note')
      .eq('company_id', companyId).in('id', invoiceIds);
    if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
    invoices = new Map(((data ?? []) as InvoiceFacts[]).map((v) => [v.id, v]));
    const { data: allocs, error: aErr } = await readAllIn(invoiceIds, (batch, from, to) => sb.from('pv_allocations').select('pv_id, ap_invoice_id')
      .eq('company_id', companyId).in('ap_invoice_id', batch).order('id').range(from, to));
    if (aErr) return { resp: c.json({ error: 'load_failed', reason: aErr.message }, 500) };
    const payerIds = [...new Set(((allocs ?? []) as Row[]).map((a) => String(a.pv_id)))];
    if (payerIds.length > 0) {
      const { data: payers, error: pErr } = await sb.from('payment_vouchers').select('id, pv_number, status')
        .eq('company_id', companyId).in('id', payerIds);
      if (pErr) return { resp: c.json({ error: 'load_failed', reason: pErr.message }, 500) };
      const postedNo = new Map(((payers ?? []) as Row[]).filter((p) => p.status === 'POSTED' && p.pv_number).map((p) => [String(p.id), String(p.pv_number)]));
      for (const a of (allocs ?? []) as Row[]) {
        const no = postedNo.get(String(a.pv_id));
        if (!no) continue;
        const list = payersOf.get(String(a.ap_invoice_id)) ?? [];
        if (!list.includes(no)) list.push(no);
        payersOf.set(String(a.ap_invoice_id), list);
      }
    }
  }
  const postedNos = [
    ...[...vouchers.values()].filter((v) => v.status === 'POSTED' && v.pv_number).map((v) => String(v.pv_number)),
    ...[...payersOf.values()].flat(),
  ];
  const bank = await bankConfirmedVoucherNumbers(sb, companyId, postedNos);
  if (!bank.ok) return { resp: c.json({ error: 'load_failed', reason: bank.reason }, 500) };
  return {
    rows: rows.map((r) => {
      const inv = r.ap_invoice_id ? invoices.get(String(r.ap_invoice_id)) ?? null : null;
      if (inv) {
        const payers = payersOf.get(inv.id) ?? [];
        const confirmed = payers.length > 0 && payers.every((no) => bank.confirmed.has(no));
        return {
          ...r,
          stage: requestStage(String(r.status), null, confirmed, inv),
          /* 欠正式单 (item 3): read off the document answering it. */
          officialDoc: officialOf(inv),
          voucher: null,
          invoice: {
            id: inv.id, invoiceNumber: inv.invoice_number, status: inv.status, supplierId: inv.supplier_id ?? null,
            totalSen: Number(inv.total_sen ?? 0), paidSen: Number(inv.paid_sen ?? 0), paidBy: payers, bankConfirmed: confirmed,
          },
        };
      }
      const pv = r.pv_id ? vouchers.get(String(r.pv_id)) ?? null : null;
      const confirmed = !!pv?.pv_number && bank.confirmed.has(String(pv.pv_number));
      return {
        ...r,
        stage: stageOf(r, requestStage(String(r.status), pv, confirmed)),
        officialDoc: pv && pv.status !== 'CANCELLED' ? officialOf(pv) : null,
        voucher: pv ? { id: pv.id, pvNumber: pv.pv_number, status: pv.status, approvedAt: pv.approved_at, postedAt: pv.posted_at, bankConfirmed: confirmed } : null,
        invoice: null,
      };
    }),
  };
}

async function withFamilies(c: any, companyId: number, rows: Row[]): Promise<{ rows: Row[] } | { resp: Response }> {
  const roots = [...new Set(rows.map(familyRootId))];
  if (roots.length === 0) return { rows };
  const sb = c.get('supabase');
  const [byId, byParent] = await Promise.all([
    sb.from('acc_payment_requests').select(COLS).eq('company_id', companyId).in('id', roots),
    sb.from('acc_payment_requests').select(COLS).eq('company_id', companyId).in('parent_request_id', roots),
  ]);
  const err = byId.error ?? byParent.error;
  if (err) return { resp: c.json({ error: 'load_failed', reason: err.message }, 500) };
  const members = new Map<string, Row>();
  for (const r of [...((byId.data ?? []) as Row[]), ...((byParent.data ?? []) as Row[])]) members.set(String(r.id), r);
  const staged = await withStages(c, companyId, [...members.values()]);
  if ('resp' in staged) return staged;
  const family = new Map<string, FamilyMember[]>();
  const first = new Map<string, Row>();
  for (const m of staged.rows) {
    const root = familyRootId(m);
    if (String(m.id) === root) first.set(root, m);
    const list = family.get(root) ?? [];
    list.push({
      id: String(m.id), request_no: String(m.request_no), installment_no: Number(m.installment_no ?? 1),
      amount_sen: Number(m.amount_sen ?? 0), pay_pct: m.pay_pct == null ? null : Number(m.pay_pct), stage: m.stage,
    });
    family.set(root, list);
  }
  return {
    rows: rows.map((r) => {
      const root = familyRootId(r);
      const top = first.get(root);
      const total = top?.bill_total_sen == null ? null : Number(top.bill_total_sen);
      return { ...r, family: familyFigures(root, String(top?.request_no ?? ''), total, family.get(root) ?? []), familyInvoice: top?.invoice ?? null };
    }),
  };
}

async function withBillMatches(c: any, companyId: number, rows: Row[]): Promise<{ rows: Row[] } | { resp: Response }> {
  const found = await findBillMatches(c.get('supabase'), companyId, rows.map((r) => ({
    key: String(r.id), billNo: r.bill_no, billDate: r.bill_date,
    exclude: {
      requestIds: [String(r.id), ...((r.family?.installments ?? []) as FamilyMember[]).map((m) => m.id)],
      pvIds: [r.pv_id], apInvoiceIds: [r.ap_invoice_id],
    },
  })));
  if (!found.ok) return { resp: c.json({ error: 'load_failed', reason: found.reason }, 500) };
  return { rows: rows.map((r) => ({ ...r, billMatches: found.matches.get(String(r.id)) ?? ([] as BillMatch[]) })) };
}

async function hasEventsOf(c: any): Promise<boolean> {
  try { return await companyHasEvents(c.env.DB, activeCompanySql(c, 'p.company_id')); } catch { return true; }
}

export const listPaymentRequestsHandler = async (c: any): Promise<Response> => {
  if (!mayRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const finance = isRequestFinance(c);
  const me = callerUserId(c);
  if (!finance && me == null) return c.json(NO_PERM, 403);
  const sb = c.get('supabase');
  let q = scopeToCompany(sb.from('acc_payment_requests').select(COLS), c);
  if (!finance || c.req.query('mine') === '1') q = q.eq('requested_by', me);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(500);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const staged = await withStages(c, co.companyId, (data ?? []) as Row[]);
  if ('resp' in staged) return staged.resp;
  const families = await withFamilies(c, co.companyId, staged.rows);
  if ('resp' in families) return families.resp;
  const matched = await withBillMatches(c, co.companyId, families.rows);
  if ('resp' in matched) return matched.resp;
  return c.json({ requests: matched.rows, finance, mayRaise: mayOpen(c), hasEvents: await hasEventsOf(c) });
};
paymentRequests.get('/', listPaymentRequestsHandler);

/* ── GET /from-checklist?items=1,2,… — the requests raised from PMS rows ──────
   (owner 2026-10-08). The PMS page reads its CONTRACT rows' requests back: each
   with its stage and its 欠正式单 state, the same as the list — a requester's
   own, Finance's all. At most 200 rows a read; a bad id is refused. */
export const CHECKLIST_READ_MAX = 200;
export const checklistRequestsHandler = async (c: any): Promise<Response> => {
  if (!mayOpen(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const raw = String(c.req.query('items') ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
  const ids = raw.map(parseChecklistItemId);
  if (ids.some((n) => n === 'invalid' || n == null)) return c.json({ error: 'bad_items', message: 'items must be PMS checklist row ids, comma-separated.' }, 400);
  const wanted = [...new Set(ids as number[])];
  if (wanted.length > CHECKLIST_READ_MAX) return c.json({ error: 'too_many_items', message: `Ask for at most ${CHECKLIST_READ_MAX} rows at a time.` }, 400);
  const finance = isRequestFinance(c);
  if (wanted.length === 0) return c.json({ requests: [], finance });
  const me = callerUserId(c);
  if (!finance && me == null) return c.json(NO_PERM, 403);
  let q = scopeToCompany(c.get('supabase').from('acc_payment_requests').select(COLS).in('checklist_item_id', wanted), c);
  if (!finance) q = q.eq('requested_by', me);
  const { data, error } = await q.order('created_at', { ascending: true }).limit(500);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const staged = await withStages(c, co.companyId, (data ?? []) as Row[]);
  if ('resp' in staged) return staged.resp;
  return c.json({ requests: staged.rows, finance });
};
paymentRequests.get('/from-checklist', checklistRequestsHandler);

/* ── GET /waiting-count — how many requests wait for Finance ──────────────────
   (owner 2026-10-08: 在payment voucher 会有一个接口 … 提醒我有几个payment request
   还没proceed). The page's own 「Waiting for Finance」 (lib/payment-request.ts
   requestStage): a SUBMITTED request, and an answered one whose answer is gone —
   its AP invoice cancelled, or (no AP invoice) its voucher cancelled or none at
   all. Counted, never listed: the PV page's reminder and the sidebar badge poll
   it. Finance's alone — anyone else reads 0, so the badge never shows a number
   its reader cannot clear. */
export const waitingCountHandler = async (c: any): Promise<Response> => {
  if (!isRequestFinance(c)) return c.json({ count: 0 });
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json({ count: 0 });
  const viaSql = await badgeCountViaSql(c, (sql, companyId) => countSql(sql, PAYMENT_WAITING_COUNT_SQL, companyId));
  if (viaSql != null) return c.json({ count: viaSql });
  const sb = c.get('supabase');
  const requests = (cols: string) => scopeToCompany(sb.from('acc_payment_requests').select(cols, { count: 'exact', head: true }), c);
  /* A refund request waiting for its approval (owner 2026-11-27) is not Finance's yet. */
  const counts = await Promise.all([
    requests('id').or('and(status.eq.SUBMITTED,or(refund_source_doc_no.is.null,refund_approved_at.not.is.null)),and(status.eq.VOUCHERED,ap_invoice_id.is.null,pv_id.is.null)'),
    requests('id, inv:ap_invoices!inner(status)').eq('status', 'VOUCHERED').eq('inv.status', 'CANCELLED'),
    requests('id, pv:payment_vouchers!inner(status)').eq('status', 'VOUCHERED').is('ap_invoice_id', null).eq('pv.status', 'CANCELLED'),
  ]);
  const failed = counts.find((r) => r.error);
  if (failed) return c.json({ error: 'load_failed', reason: failed.error.message }, 500);
  return c.json({ count: counts.reduce((n, r) => n + Number(r.count ?? 0), 0) });
};
paymentRequests.get('/waiting-count', waitingCountHandler);

/** The approver's list (owner 2026-11-27): refund requests waiting for their
    one approval, oldest first — or, with ?scope=all, the latest refund requests
    of every state. A caller who may not approve reads an empty list. */
export const REFUND_APPROVALS_MAX = 200;
export const refundApprovalsHandler = async (c: any): Promise<Response> => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!mayApproveRefund(c)) return c.json({ requests: [], mayApprove: false });
  const all = c.req.query('scope') === 'all';
  let q = scopeToCompany(c.get('supabase').from('acc_payment_requests').select(COLS), c).not('refund_source_doc_no', 'is', null);
  if (!all) q = q.eq('status', 'SUBMITTED').is('refund_approved_at', null);
  const { data, error } = await q.order('created_at', { ascending: !all }).order('id').limit(REFUND_APPROVALS_MAX);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const staged = await withStages(c, co.companyId, (data ?? []) as Row[]);
  if ('resp' in staged) return staged.resp;
  return c.json({ requests: staged.rows, mayApprove: true, me: callerUserId(c) });
};
paymentRequests.get('/refund-approvals', refundApprovalsHandler);

paymentRequests.get('/event-options', async (c) => {
  if (!mayOpen(c)) return c.json(NO_PERM, 403);
  return eventOptionsHandler(c);
});

paymentRequests.post('/read-bill', readRequestBillHandler);
paymentRequests.post('/read-bill/enqueue', enqueueRequestBillReadHandler);
paymentRequests.get('/read-bill/jobs', pollRequestBillReadHandler);
paymentRequests.get('/bill-matches', billMatchesHandler);

export const PAYMENT_REQUEST_FILES: DocFilesSpec = {
  table: 'acc_payment_request_files',
  fkColumn: 'request_id',
  keyPrefix: 'payment-request-files',
  writePerms: [PAYMENT_REQUEST_KEY, 'scm.payment_voucher.create'],
  scanKind: null,
  takesOffice: false,
  load: async (c: any) => {
    const found = await loadVisible(c, c.req.param('id'));
    if ('resp' in found) return found;
    const r = found.req;
    return { doc: { id: String(r.id), closed: r.status === 'WITHDRAWN', locked: r.status === 'VOUCHERED' } };
  },
  closedRefusal: { error: 'request_withdrawn', message: 'A withdrawn request takes no more files.' },
  lockedRefusal: { error: 'request_answered', message: 'Finance has answered this request — its bill stays.' },
  /* 申请一定要有 (owner 2026-10-01): the last file stays — a wrong bill is
     replaced by attaching the right one first. */
  keepOne: { error: 'bill_required', message: 'A request keeps its bill — attach the right file first, then remove this one.' },
};
const fileHandlers = makeDocFileHandlers(PAYMENT_REQUEST_FILES);
export const uploadPaymentRequestFileHandler = fileHandlers.upload;
export const listPaymentRequestFilesHandler = fileHandlers.list;
export const streamPaymentRequestFileHandler = fileHandlers.stream;
export const deletePaymentRequestFileHandler = fileHandlers.remove;
paymentRequests.post('/:id/files', uploadPaymentRequestFileHandler);
paymentRequests.get('/:id/files', listPaymentRequestFilesHandler);
paymentRequests.get('/:id/files/:fileId', streamPaymentRequestFileHandler);
paymentRequests.delete('/:id/files/:fileId', deletePaymentRequestFileHandler);

export const getPaymentRequestHandler = async (c: any): Promise<Response> => {
  if (!mayRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const found = await loadVisible(c, c.req.param('id'));
  if ('resp' in found) return found.resp;
  const staged = await withStages(c, co.companyId, [found.req]);
  if ('resp' in staged) return staged.resp;
  const families = await withFamilies(c, co.companyId, staged.rows);
  if ('resp' in families) return families.resp;
  const matched = await withBillMatches(c, co.companyId, families.rows);
  if ('resp' in matched) return matched.resp;
  return c.json({ request: matched.rows[0], finance: isRequestFinance(c) });
};
paymentRequests.get('/:id', getPaymentRequestHandler);

type Fields = {
  payee_name: string; amount_sen: number; due_date: string | null; purpose: string;
  project_id: number | null; bank_name: string | null; bank_account_no: string | null; bank_account_name: string | null;
  pay_pct: number | null;
  note: string | null;
} & RequestBillFacts;

/** A note is a few lines to Finance, not a document. */
export const REQUEST_NOTE_MAX = 2000;

function readPayPct(v: unknown): number | null | 'invalid' {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 100) return 'invalid';
  return Math.round(n * 100) / 100;
}
function readFields(body: Row): { fields: Fields } | { error: string; message: string } {
  const payee = text(body.payeeName);
  if (!payee) return { error: 'payee_required', message: 'Who is to be paid?' };
  const amount = Number(body.amountSen);
  if (!Number.isInteger(amount) || amount <= 0) return { error: 'amount_invalid', message: 'The amount must be more than zero.' };
  const purpose = text(body.purpose);
  if (!purpose) return { error: 'purpose_required', message: 'Say what the payment is for.' };
  const project = parseEventId(body.projectId);
  if (project === 'invalid') return { error: 'bad_event', message: 'projectId must be an event id.' };
  const bill = readBillFacts(body);
  if ('error' in bill) return bill;
  const pct = readPayPct(body.payPct);
  if (pct === 'invalid') return { error: 'pay_pct_invalid', message: 'The percent must be more than 0 and at most 100.' };
  const note = text(body.note);
  if (note && note.length > REQUEST_NOTE_MAX) return { error: 'note_too_long', message: `Keep the note to ${REQUEST_NOTE_MAX.toLocaleString('en-MY')} characters.` };
  return {
    fields: {
      payee_name: payee, amount_sen: amount, due_date: dateOrNull(body.dueDate), purpose, project_id: project, pay_pct: pct, note,
      bank_name: text(body.bankName), bank_account_no: text(body.bankAccountNo), bank_account_name: text(body.bankAccountName),
      ...bill.facts,
      ...(project != null ? { no_event_reason: null } : {}),
    },
  };
}

async function eventBillCheck(c: any, f: Fields): Promise<{ error: string; message: string } | null> {
  if (!f.event_bill) return null;
  if (!(await hasEventsOf(c))) { f.event_bill = false; return null; }
  return eventBillRefusal(f);
}

export const createPaymentRequestHandler = async (c: any): Promise<Response> => {
  if (!mayOpen(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const me = callerUserId(c);
  if (me == null) return c.json({ error: 'no_user', message: 'Sign in again — the request needs to know who is asking.' }, 409);
  let body: Row;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const read = readFields(body);
  if ('error' in read) return c.json(read, 400);
  /* Raised from a PMS row (owner 2026-10-08): the row must be the event's own
     CONTRACT row, and the request goes with the row's event. */
  const source = parseChecklistItemId(body.checklistItemId);
  if (source === 'invalid') return c.json({ error: 'bad_checklist_item', message: 'checklistItemId must be a PMS checklist row id.' }, 400);
  let checklistItemId: number | null = null;
  if (source != null) {
    const chk = await checklistSourceCheck(c, source, read.fields.project_id);
    if (!chk.ok) return chk.resp;
    checklistItemId = chk.item.id;
    if (read.fields.project_id == null) {
      read.fields.project_id = chk.item.projectId;
      read.fields.no_event_reason = null;
    }
  }
  const eventErr = await unknownEventRefusal(c, [read.fields.project_id]);
  if (eventErr) return eventErr;
  const billErr = await eventBillCheck(c, read.fields);
  if (billErr) return c.json(billErr, 400);

  const sb = c.get('supabase');
  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_REQUEST', action: 'CREATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const requestNo = await mintMonthlyDocNo(sb, 'acc_payment_requests', 'request_no', `${companyDocPrefix(c)}PRQ-${docMonthTag(todayMyt())}`);
  const houzsUser = c.get('houzsUser') as { name?: string | null; email?: string | null } | undefined;
  const { data: row, error } = await sb.from('acc_payment_requests').insert({
    company_id: co.companyId,
    request_no: requestNo,
    requested_by: me,
    requested_by_name: houzsUser?.name ?? houzsUser?.email ?? null,
    ...read.fields,
    checklist_item_id: checklistItemId,
    status: 'SUBMITTED',
  }).select(COLS).single();
  if (error || !row) return c.json({ error: 'save_failed', reason: error?.message ?? 'insert returned nothing' }, 500);
  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_REQUEST', entityId: String(row.id), entityDocNo: requestNo, action: 'CREATE',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: 'SUBMITTED',
    fieldChanges: compactChanges([
      fieldChange('payeeName', null, read.fields.payee_name), fieldChange('amountSen', null, read.fields.amount_sen), fieldChange('projectId', null, read.fields.project_id), fieldChange('billNo', null, read.fields.bill_no),
      ...(checklistItemId != null ? [fieldChange('checklistItemId', null, checklistItemId)] : []),
    ]),
  });
  return c.json({ ok: true, request: { ...row, stage: 'SUBMITTED', voucher: null } }, 201);
};
paymentRequests.post('/', createPaymentRequestHandler);

export const updatePaymentRequestHandler = async (c: any): Promise<Response> => {
  if (!mayOpen(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const found = await loadVisible(c, c.req.param('id'));
  if ('resp' in found) return found.resp;
  const before = found.req;
  if (Number(before.requested_by) !== callerUserId(c)) {
    return c.json({ error: 'not_yours', message: 'Only the person who asked can change a request — Finance returns it instead.' }, 403);
  }
  /* A refund request (owner 2026-10-14) stands as it was sent: what it holds of
     the order's money was checked when it was raised. */
  if (isRefundRequest(before)) {
    return c.json({ error: 'refund_request_fixed', message: `${before.request_no} is a refund on ${before.refund_source_doc_no} — it is not changed. ${before.status === 'SUBMITTED' ? 'Withdraw it and send' : 'Send'} a new one from the order.` }, 409);
  }
  if (!requesterMayChange(String(before.status))) {
    return c.json({ error: 'request_locked', message: `${before.request_no} is ${before.status === 'WITHDRAWN' ? 'withdrawn' : 'answered by Finance'} — it can no longer change.` }, 409);
  }
  let body: Row;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const read = readFields({
    payeeName: body.payeeName ?? before.payee_name, amountSen: body.amountSen ?? before.amount_sen,
    dueDate: body.dueDate !== undefined ? body.dueDate : before.due_date, purpose: body.purpose ?? before.purpose,
    projectId: body.projectId !== undefined ? body.projectId : before.project_id,
    bankName: body.bankName !== undefined ? body.bankName : before.bank_name,
    bankAccountNo: body.bankAccountNo !== undefined ? body.bankAccountNo : before.bank_account_no,
    bankAccountName: body.bankAccountName !== undefined ? body.bankAccountName : before.bank_account_name,
    billNo: body.billNo !== undefined ? body.billNo : before.bill_no,
    billDate: body.billDate !== undefined ? body.billDate : before.bill_date,
    billTotalSen: body.billTotalSen !== undefined ? body.billTotalSen : before.bill_total_sen,
    eventBill: body.eventBill !== undefined ? body.eventBill : before.event_bill,
    noEventReason: body.noEventReason !== undefined ? body.noEventReason : before.no_event_reason,
    payPct: body.payPct !== undefined ? body.payPct : before.pay_pct,
    note: body.note !== undefined ? body.note : before.note,
  });
  if ('error' in read) return c.json(read, 400);
  /* Raised from a PMS row (owner 2026-10-08): it stays that row's event's. */
  if (before.checklist_item_id != null && read.fields.project_id !== (before.project_id == null ? null : Number(before.project_id))) {
    return c.json({ error: 'checklist_event_locked', message: `${before.request_no} was raised from the event's PMS row — its event stays.` }, 409);
  }
  const eventErr = await unknownEventRefusal(c, [read.fields.project_id]);
  if (eventErr) return eventErr;
  const billErr = await eventBillCheck(c, read.fields);
  if (billErr) return c.json(billErr, 400);
  const sb = c.get('supabase');
  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_REQUEST', entityId: String(before.id), action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const resubmit = before.status === 'REJECTED';
  const { data: row, error } = await sb.from('acc_payment_requests')
    .update({ ...read.fields, ...(resubmit ? { status: 'SUBMITTED' } : {}), updated_at: new Date().toISOString() })
    .eq('company_id', co.companyId).eq('id', before.id).eq('status', String(before.status)).select(COLS).maybeSingle();
  if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  if (!row) return c.json({ error: 'request_moved', message: `${before.request_no} changed a moment ago — open it again.` }, 409);
  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_REQUEST', entityId: String(before.id), entityDocNo: before.request_no, action: resubmit ? 'SUBMIT_FOR_APPROVAL' : 'UPDATE',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: String(row.status),
    fieldChanges: compactChanges((Object.keys(read.fields) as Array<keyof Fields>).map((k) => fieldChange(k, before[k] ?? null, read.fields[k] ?? null))),
  });
  const staged = await withStages(c, co.companyId, [row as Row]);
  if ('resp' in staged) return staged.resp;
  return c.json({ ok: true, request: staged.rows[0] });
};
paymentRequests.patch('/:id', updatePaymentRequestHandler);

/* ── POST /:id/balance — 申请付余额 (owner 2026-10-01, item 2) ─────────────────
   The next instalment of the SAME bill, raised from any of its requests with
   one press: no second upload — the bill stays on the first request, and the
   answer to this one carries it. Payee, bank and event come from the first
   request; the amount defaults (on the form) to what is left to ask, and more
   than that is the requester's call — said, never refused. Anything attached
   to the balance itself (the official invoice) uploads to it afterwards. */
export const requestBalanceHandler = async (c: any): Promise<Response> => {
  if (!mayOpen(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const me = callerUserId(c);
  if (me == null) return c.json({ error: 'no_user', message: 'Sign in again — the request needs to know who is asking.' }, 409);
  const found = await loadVisible(c, c.req.param('id'));
  if ('resp' in found) return found.resp;
  if (isRefundRequest(found.req)) {
    return c.json({ error: 'refund_no_balance', message: `${found.req.request_no} is a refund on ${found.req.refund_source_doc_no} — a refund takes no balance; send another from the order.` }, 409);
  }
  const sb = c.get('supabase');
  const rootId = familyRootId(found.req);
  let root = found.req;
  if (String(root.id) !== rootId) {
    const { data, error } = await scopeToCompany(sb.from('acc_payment_requests').select(COLS).eq('id', rootId), c).maybeSingle();
    if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
    if (!data) return c.json({ error: 'not_found', message: 'The first request of this bill is not in the company you are working in.' }, 404);
    root = data as Row;
  }
  if (root.status === 'WITHDRAWN') {
    return c.json({ error: 'bill_withdrawn', message: `${root.request_no} was withdrawn — raise a new request for this bill.` }, 409);
  }
  let body: Row;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const amount = Number(body.amountSen);
  if (!Number.isInteger(amount) || amount <= 0) return c.json({ error: 'amount_invalid', message: 'The amount must be more than zero.' }, 400);
  const pct = readPayPct(body.payPct);
  if (pct === 'invalid') return c.json({ error: 'pay_pct_invalid', message: 'The percent must be more than 0 and at most 100.' }, 400);

  const { data: kin, error: kErr } = await sb.from('acc_payment_requests').select('id, amount_sen, status, installment_no')
    .eq('company_id', co.companyId).or(`id.eq.${rootId},parent_request_id.eq.${rootId}`);
  if (kErr) return c.json({ error: 'load_failed', reason: kErr.message }, 500);
  const family = (kin ?? []) as Row[];
  const next = family.reduce((m, r) => Math.max(m, Number(r.installment_no ?? 1)), 1) + 1;
  const asked = family.filter((r) => r.status !== 'WITHDRAWN').reduce((t, r) => t + Number(r.amount_sen ?? 0), 0);
  const total = root.bill_total_sen == null ? null : Number(root.bill_total_sen);

  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_REQUEST', action: 'CREATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const requestNo = await mintMonthlyDocNo(sb, 'acc_payment_requests', 'request_no', `${companyDocPrefix(c)}PRQ-${docMonthTag(todayMyt())}`);
  const houzsUser = c.get('houzsUser') as { name?: string | null; email?: string | null } | undefined;
  const { data: row, error } = await sb.from('acc_payment_requests').insert({
    company_id: co.companyId,
    request_no: requestNo,
    requested_by: me,
    requested_by_name: houzsUser?.name ?? houzsUser?.email ?? null,
    payee_name: root.payee_name,
    amount_sen: amount,
    due_date: dateOrNull(body.dueDate),
    purpose: text(body.purpose) ?? `Balance — ${String(root.purpose)}`.slice(0, 500),
    project_id: root.project_id ?? null,
    bank_name: root.bank_name ?? null,
    bank_account_no: root.bank_account_no ?? null,
    bank_account_name: root.bank_account_name ?? null,
    status: 'SUBMITTED',
    bill_no: root.bill_no ?? null,
    bill_date: dateOrNull(root.bill_date),
    bill_total_sen: root.bill_total_sen ?? null,
    event_bill: false,
    no_event_reason: root.no_event_reason ?? null,
    parent_request_id: rootId,
    installment_no: next,
    pay_pct: pct,
    /* The PMS row the bill came from (owner 2026-10-08) shows every instalment. */
    checklist_item_id: root.checklist_item_id ?? null,
  }).select(COLS).single();
  if (error || !row) {
    const taken = String(error?.code ?? '') === '23505' || /duplicate key/i.test(String(error?.message ?? ''));
    if (taken) return c.json({ error: 'balance_taken', message: `Another instalment of ${root.request_no} was asked a moment ago — open it again.` }, 409);
    return c.json({ error: 'save_failed', reason: error?.message ?? 'insert returned nothing' }, 500);
  }
  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_REQUEST', entityId: String(row.id), entityDocNo: requestNo, action: 'CREATE',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: 'SUBMITTED',
    fieldChanges: compactChanges([fieldChange('balanceOf', null, root.request_no), fieldChange('installmentNo', null, next), fieldChange('amountSen', null, amount)]),
  });
  return c.json({
    ok: true,
    request: { ...row, stage: 'SUBMITTED', voucher: null },
    overTotal: total != null && asked + amount > total,
  }, 201);
};
paymentRequests.post('/:id/balance', requestBalanceHandler);
/* 补正式单 (item 3): the official invoice, after a proforma was paid (routes/payment-request-bill.ts). */
paymentRequests.post('/:id/official-doc', uploadOfficialDocHandler);

export const withdrawPaymentRequestHandler = async (c: any): Promise<Response> => {
  if (!mayRead(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const found = await loadVisible(c, c.req.param('id'));
  if ('resp' in found) return found.resp;
  const r = found.req;
  if (Number(r.requested_by) !== callerUserId(c)) return c.json({ error: 'not_yours', message: 'Only the person who asked can withdraw a request.' }, 403);
  if (r.status === 'WITHDRAWN') return c.json({ ok: true, already: true });
  if (!requesterMayChange(String(r.status))) {
    return c.json({ error: 'request_answered', message: `Finance has answered ${r.request_no} with a voucher or AP invoice — ask Finance to cancel it instead.` }, 409);
  }
  const sb = c.get('supabase');
  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_REQUEST', entityId: String(r.id), action: 'CANCEL', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const { data: row, error } = await sb.from('acc_payment_requests').update({ status: 'WITHDRAWN', updated_at: new Date().toISOString() })
    .eq('company_id', co.companyId).eq('id', r.id).eq('status', String(r.status)).select('id').maybeSingle();
  if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  if (!row) return c.json({ error: 'request_moved', message: `${r.request_no} changed a moment ago — open it again.` }, 409);
  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_REQUEST', entityId: String(r.id), entityDocNo: r.request_no, action: 'CANCEL',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: 'WITHDRAWN',
  });
  return c.json({ ok: true });
};
paymentRequests.post('/:id/withdraw', withdrawPaymentRequestHandler);

export const returnPaymentRequestHandler = async (c: any): Promise<Response> => {
  const finance = isRequestFinance(c);
  if (!finance && !mayApproveRefund(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: Row;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const note = text(body.note);
  if (!note) return c.json({ error: 'note_required', message: 'Say why it goes back — the requester reads it.' }, 400);
  const found = await loadVisible(c, c.req.param('id'));
  if ('resp' in found) return found.resp;
  const r = found.req;
  if (!finance && (!isRefundRequest(r) || r.refund_approved_at)) {
    return c.json({ error: 'not_yours_to_return', message: `${r.request_no} is with Finance now — only Finance can return it.` }, 403);
  }
  const sb = c.get('supabase');
  if (r.status === 'VOUCHERED') {
    const live = await liveAnswerOf(c, r);
    if ('resp' in live) return live.resp;
    if (live.answer) {
      return c.json({ error: 'request_has_voucher', message: `${r.request_no} is answered by ${live.answer.number} — cancel that ${live.answer.kind === 'PV' ? 'voucher' : 'AP invoice'} first.` }, 409);
    }
  } else if (r.status !== 'SUBMITTED') {
    return c.json({ error: 'request_closed', message: `${r.request_no} is ${String(r.status).toLowerCase()} — there is nothing to return.` }, 409);
  }
  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_REQUEST', entityId: String(r.id), action: 'REJECT', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const decider = String(c.get('houzsUser')?.name ?? c.get('houzsUser')?.email ?? '');
  const { data: row, error } = await sb.from('acc_payment_requests')
    .update({ status: 'REJECTED', finance_note: note, decided_by: decider, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('company_id', co.companyId).eq('id', r.id).eq('status', String(r.status)).select('id').maybeSingle();
  if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  if (!row) return c.json({ error: 'request_moved', message: `${r.request_no} changed a moment ago — open it again.` }, 409);
  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_REQUEST', entityId: String(r.id), entityDocNo: r.request_no, action: 'REJECT',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: 'REJECTED',
    fieldChanges: compactChanges([fieldChange('financeNote', r.finance_note ?? null, note)]),
  });
  return c.json({ ok: true });
};
paymentRequests.post('/:id/return', returnPaymentRequestHandler);

/** The refund request's one approval (owner 2026-11-27: 只要一级，但这一级的权限和
    cancel 的第二级一样): a holder of the cancel level-2 key, never the one who
    raised it, while nothing answers it. Finance may answer it from then on. */
export const approveRefundRequestHandler = async (c: any): Promise<Response> => {
  if (!mayApproveRefund(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const me = callerUserId(c);
  if (me == null) return c.json(NO_PERM, 403);
  const found = await loadVisible(c, c.req.param('id'));
  if ('resp' in found) return found.resp;
  const r = found.req;
  if (!isRefundRequest(r)) return c.json({ error: 'not_a_refund', message: `${r.request_no} is not a refund request — it takes no approval.` }, 409);
  if (r.refund_approved_at) return c.json({ ok: true, already: true });
  if (r.status !== 'SUBMITTED' && r.status !== 'VOUCHERED') {
    return c.json({ error: 'request_closed', message: `${r.request_no} is ${String(r.status).toLowerCase()} — there is nothing to approve.` }, 409);
  }
  if (Number(r.requested_by) === me) {
    return c.json({ error: 'self_approval', message: 'You raised this refund request — someone else has to approve it.' }, 403);
  }
  if (r.status === 'VOUCHERED') {
    const live = await liveAnswerOf(c, r);
    if ('resp' in live) return live.resp;
    if (live.answer) return c.json({ error: 'request_has_voucher', message: `${r.request_no} is already answered by ${live.answer.number}.` }, 409);
  }
  const sb = c.get('supabase');
  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_REQUEST', entityId: String(r.id), action: 'APPROVE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const who = c.get('houzsUser') as { name?: string | null; email?: string | null } | undefined;
  const name = String(who?.name ?? who?.email ?? '').trim() || null;
  const now = new Date().toISOString();
  const { data: row, error } = await sb.from('acc_payment_requests')
    .update({ refund_approved_by: me, refund_approved_by_name: name, refund_approved_at: now, updated_at: now })
    .eq('company_id', co.companyId).eq('id', r.id).eq('status', String(r.status)).is('refund_approved_at', null)
    .select('id').maybeSingle();
  if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  if (!row) return c.json({ error: 'request_moved', message: `${r.request_no} changed a moment ago — open it again.` }, 409);
  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_REQUEST', entityId: String(r.id), entityDocNo: r.request_no, action: 'APPROVE',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: String(r.status),
    fieldChanges: compactChanges([fieldChange('refundApprovedBy', null, name)]),
  });
  return c.json({ ok: true });
};
paymentRequests.post('/:id/approve-refund', approveRefundRequestHandler);
