// ----------------------------------------------------------------------------
// Deposit invoices (owner 2026-09-12; docs/bugs/0828).
//
// WHY. 为什么我想要 deposit 开 invoice：因为 e-invoice 好像是根据收钱就认
// sales 了 … 每个顾客不是有自己本身的 account code 吗？ — money received is
// a sale the day it is received, and the customer's own code is the debit
// side, not a deposit liability. So: ONE DEPOSIT INVOICE per customer payment
// received before the order's final sales invoice exists,
//     Dr AR (party = the customer's code)  /  Cr DEPOSIT PAY BY CUSTOMER
// (role DEPOSIT_INCOME, 509-0000, a sales account). The payment itself has
// already booked Dr money / Cr AR, so the customer's sub-ledger nets to
// nothing and the deposit stands as a sale. At the final invoice the design
// raises one credit note per deposit invoice (credit_note_id is the link);
// a payment made AFTER the final invoice settles that invoice and gets no
// deposit invoice.
//
// THE SWITCH is per company with a start date (scm.acc_company_settings):
// off everywhere until Finance turns it on; a payment dated before the start
// is left alone. 2990 first; HOUZS later (owner: houzs 那边往后也是需要，只是
// 暂时先关闭).
//
// WHERE IT FIRES. so-payment-row's bookSoPaymentBestEffort — the one hook
// every payment birth passes (the panel, the scan job, both SO-create deposit
// inserts); the edit re-post cancels and re-issues; the delete cancels.
// Everything here is best-effort at the hook: the money is recorded first,
// and issue-missing (the page's button) heals any invoice a hiccup skipped.
//
// NUMBERING: {co}-DI-YYMM-NNN — a NEW series (flagged to the owner
// 2026-09-12, 可以). An edited payment's invoice is CANCELLED by contra and
// the next number issued, never rewritten — the way an e-invoice is
// cancelled and re-issued.
// ----------------------------------------------------------------------------

import { postJournal, reverseJournal } from './engine';
import { depositInvoiceLines, resolveRoles } from './rules';
import { CONVERTED_METHOD, customerPartyCode } from './payments';
import { companyCodeById, docMonthTag, mintMonthlyDocNo } from '../scm/lib/doc-no';
import { docPrefixForCode } from '../scm/lib/companyScope';
import { absorbsOrderDeposit } from '../scm/lib/si-order-deposit';
import { mytDateOf, todayMyt } from '../scm/lib/my-time';
import { CREDIT_NOTE_HEADER, cancelCreditNote, insertCreditNote, postCreditNote } from './credit-notes';
import { creditMoneyThatLeft, refundedByInvoice } from './deposit-refunds';
import { depositCostPct, depositCostSen } from './deposit-cost';
import { SO_NOT_AN_ORDER } from '../scm/shared/so-deliverable-states';
import { fmtSen } from '../scm/shared/format';
import { chunkIn, paginateAll } from '../scm/lib/paginate-all';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the acc layer */
type Db = any;

export const DI_COLS = 'id, company_id, di_number, payment_source, payment_id, so_doc_no, party_code, party_name, invoice_date, amount_sen, cost_sen, method, status, je_no, credit_note_id, cancel_reason, created_at, created_by, cancelled_at, cancelled_by';

export type DepositInvoiceSettings = { enabled: boolean; fromDate: string | null };

export type DepositInvoiceRow = {
  id: string; company_id: number; di_number: string; payment_source: string; payment_id: string; so_doc_no: string;
  party_code: string | null; party_name: string | null; invoice_date: string; amount_sen: number;
  cost_sen: number | null; method: string | null;
  status: 'ISSUED' | 'CANCELLED'; je_no: string | null; credit_note_id: string | null; cancel_reason: string | null;
  created_at: string; created_by: string | null; cancelled_at: string | null; cancelled_by: string | null;
};

const dayOf = (paidAt: string | null | undefined): string | null => {
  const d = String(paidAt ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

const laterDay = (a: string, b: string): string => {
  const [x, y] = [String(a).slice(0, 10), String(b).slice(0, 10)];
  return x > y ? x : y;
};

const log = (...args: unknown[]): void => {
  // eslint-disable-next-line no-console
  console.error('[acc/deposit-invoices]', ...args);
};


export async function loadDepositInvoiceSettings(
  sb: Db,
  companyId: number,
): Promise<{ ok: true; settings: DepositInvoiceSettings } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('acc_company_settings')
    .select('deposit_invoice_enabled, deposit_invoice_from')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error) return { ok: false, reason: error.message };
  const row = data as { deposit_invoice_enabled?: boolean | null; deposit_invoice_from?: string | null } | null;
  return {
    ok: true,
    settings: {
      enabled: row?.deposit_invoice_enabled === true,
      fromDate: dayOf(row?.deposit_invoice_from),
    },
  };
}

export async function saveDepositInvoiceSettings(
  sb: Db,
  companyId: number,
  settings: DepositInvoiceSettings,
  actor: string | null,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { error } = await sb.from('acc_company_settings').upsert({
    company_id: companyId,
    deposit_invoice_enabled: settings.enabled,
    deposit_invoice_from: settings.fromDate,
    updated_at: new Date().toISOString(),
    updated_by: actor,
  }, { onConflict: 'company_id' });
  if (error) return { ok: false, reason: error.message };
  return { ok: true };
}


export type NotDueWhy = 'switched_off' | 'before_start' | 'no_date' | 'no_amount' | 'invoice_exists' | 'order_not_live';

/** Orders that never became orders, or were taken back: their money is a
    refund or a credit, never a sale (docs/bugs/0832) — the sales side's one
    reading, shared with the Collection report. */
const NOT_AN_ORDER = SO_NOT_AN_ORDER;

/** Whether a payment on this order earns a deposit invoice: the company's
    switch is on, the payment's day is on or after the start, the amount is
    money, and the order has no LIVE sales invoice yet (a draft or a
    cancelled invoice is no invoice — si-order-deposit's own reading). */
export async function depositInvoiceDue(
  sb: Db,
  p: { companyId: number; soDocNo: string; paidAt: string | null | undefined; amountSen: number },
): Promise<{ ok: true; due: true; date: string } | { ok: true; due: false; why: NotDueWhy } | { ok: false; reason: string }> {
  const amount = Number(p.amountSen);
  if (!Number.isInteger(amount) || amount <= 0) return { ok: true, due: false, why: 'no_amount' };
  const date = dayOf(p.paidAt);
  if (!date) return { ok: true, due: false, why: 'no_date' };
  const st = await loadDepositInvoiceSettings(sb, p.companyId);
  if (!st.ok) return st;
  if (!st.settings.enabled) return { ok: true, due: false, why: 'switched_off' };
  if (st.settings.fromDate && date < st.settings.fromDate) return { ok: true, due: false, why: 'before_start' };
  const { data, error } = await sb.from('sales_invoices')
    .select('id, status')
    .eq('so_doc_no', p.soDocNo)
    .eq('company_id', p.companyId);
  if (error) return { ok: false, reason: `order invoices: ${error.message}` };
  const live = ((data ?? []) as Array<{ status?: string | null }>).some((r) => absorbsOrderDeposit(r.status));
  if (live) return { ok: true, due: false, why: 'invoice_exists' };
  return { ok: true, due: true, date };
}


export type IssueInput = {
  paymentId: string;
  soDocNo: string;
  paidAt: string | null | undefined;
  amountSen: number;
  method?: string | null;
  createdBy?: string | null;
};

export type IssueResult =
  | { ok: true; status: 'issued'; id: string; diNumber: string; jeNo: string | null; postProblem: string | null }
  | { ok: true; status: 'already_issued'; id: string; diNumber: string; jeNo: string | null }
  | { ok: true; status: 'not_due'; why: NotDueWhy }
  | { ok: false; status: 'read_failed' | 'so_not_found' | 'no_company' | 'insert_failed'; reason: string };

const activeFor = async (sb: Db, paymentId: string): Promise<{ row: DepositInvoiceRow | null; error: string | null }> => {
  const { data, error } = await sb.from('acc_deposit_invoices')
    .select(DI_COLS)
    .eq('payment_source', 'SOPAY')
    .eq('payment_id', paymentId)
    .neq('status', 'CANCELLED')
    .maybeSingle();
  if (error) return { row: null, error: error.message };
  return { row: (data as DepositInvoiceRow | null) ?? null, error: null };
};

/**
 * Issue the deposit invoice for one recorded payment — idempotent on the
 * payment (a retry or a second caller finds the standing invoice), silent
 * when none is due. Inserts the row, then posts it; a posting refusal leaves
 * the invoice ISSUED with no journal, which the page shows and "Post" heals.
 */
export async function issueDepositInvoice(
  sb: Db,
  p: IssueInput,
  knownNone: boolean,
): Promise<IssueResult> {
  const paymentId = String(p.paymentId).trim();
  const soDocNo = String(p.soDocNo).trim();
  if (!paymentId || !soDocNo) return { ok: false, status: 'read_failed', reason: 'payment id and order are required' };

  const [existing, { data: so, error: soErr }] = await Promise.all([
    knownNone ? Promise.resolve({ row: null, error: null }) : activeFor(sb, paymentId),
    sb.from('mfg_sales_orders')
      .select('company_id, debtor_name, customer_id, debtor_code, status')
      .eq('doc_no', soDocNo)
      .maybeSingle(),
  ]);
  if (existing.error) return { ok: false, status: 'read_failed', reason: existing.error };
  if (existing.row) return { ok: true, status: 'already_issued', id: existing.row.id, diNumber: existing.row.di_number, jeNo: existing.row.je_no };
  if (soErr) return { ok: false, status: 'read_failed', reason: `order: ${soErr.message}` };
  const order = so as { company_id?: number | null; debtor_name?: string | null; customer_id?: string | null; debtor_code?: string | null; status?: string | null } | null;
  if (!order) return { ok: false, status: 'so_not_found', reason: soDocNo };
  if (NOT_AN_ORDER.has(String(order.status ?? '').toUpperCase())) return { ok: true, status: 'not_due', why: 'order_not_live' };
  const companyId = order.company_id ?? null;
  if (companyId == null) return { ok: false, status: 'no_company', reason: `${soDocNo} carries no company` };

  const [due, code] = await Promise.all([
    depositInvoiceDue(sb, { companyId, soDocNo, paidAt: p.paidAt, amountSen: p.amountSen }),
    companyCodeById(sb, companyId),
  ]);
  if (!due.ok) return { ok: false, status: 'read_failed', reason: due.reason };
  if (!due.due) return { ok: true, status: 'not_due', why: due.why };

  if (!code) return { ok: false, status: 'no_company', reason: `company ${companyId} has no code to number under` };
  const prefix = docPrefixForCode(code);
  const partyCode = customerPartyCode(order.debtor_code, order.customer_id);
  const partyName = order.debtor_name ?? null;
  const amountSen = Number(p.amountSen);

  let inserted: { id: string; di_number: string } | null = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const diNumber = await mintMonthlyDocNo(sb, 'acc_deposit_invoices', 'di_number', `${prefix}DI-${docMonthTag(due.date)}`);
    const { data, error } = await sb.from('acc_deposit_invoices').insert({
      company_id: companyId,
      di_number: diNumber,
      payment_source: 'SOPAY',
      payment_id: paymentId,
      so_doc_no: soDocNo,
      party_code: partyCode,
      party_name: partyName,
      invoice_date: due.date,
      amount_sen: amountSen,
      method: p.method ?? null,
      status: 'ISSUED',
      je_no: null,
      created_by: p.createdBy ?? null,
    }).select('id, di_number').single();
    if (!error) { inserted = data as { id: string; di_number: string }; break; }
    const msg = String(error.message ?? '');
    const clash = String(error.code ?? '') === '23505' || /duplicate key/i.test(msg);
    if (!clash) return { ok: false, status: 'insert_failed', reason: msg };
    if (/payment/i.test(msg)) {
      const again = await activeFor(sb, paymentId);
      if (again.error) return { ok: false, status: 'read_failed', reason: `invoice exists but could not be read back: ${again.error}` };
      if (again.row) return { ok: true, status: 'already_issued', id: again.row.id, diNumber: again.row.di_number, jeNo: again.row.je_no };
    }
  }
  if (!inserted) return { ok: false, status: 'insert_failed', reason: 'could not mint a deposit invoice number after 8 attempts' };

  const posted = await postDepositInvoice(sb, {
    id: inserted.id, companyId, diNumber: inserted.di_number, soDocNo, partyCode, partyName, amountSen, invoiceDate: due.date,
  });
  return {
    ok: true, status: 'issued', id: inserted.id, diNumber: inserted.di_number,
    jeNo: posted.ok ? posted.jeNo : null, postProblem: posted.ok ? null : posted.reason,
  };
}

/** Post one issued invoice's journal (Dr AR party / Cr DEPOSIT_INCOME, and the
    deposit's cost where the company books one: Dr DEPOSIT_COST / Cr
    DEPOSIT_COST_ACCRUAL) through the one gate — keyed (DI, di_number), so a
    second post echoes — and record the number and the cost on the invoice. */
export async function postDepositInvoice(
  sb: Db,
  di: { id: string; companyId: number; diNumber: string; soDocNo: string; partyCode: string | null; partyName: string | null; amountSen: number; invoiceDate: string },
): Promise<{ ok: true; jeNo: string; status: 'posted' | 'already_posted' } | { ok: false; reason: string }> {
  const roles = await resolveRoles(sb, di.companyId);
  const pct = await depositCostPct(sb, di.companyId);
  if (!pct.ok) return { ok: false, reason: `deposit cost: ${pct.reason}` };
  const costSen = depositCostSen(di.amountSen, pct.pct);
  const r = await postJournal(sb, {
    companyId: di.companyId,
    entryDate: di.invoiceDate,
    sourceType: 'DI',
    sourceDocNo: di.diNumber,
    narration: `Deposit invoice ${di.diNumber} — ${di.soDocNo}${di.partyName ? ` — ${di.partyName}` : ''}`,
    lines: depositInvoiceLines(roles, { diNumber: di.diNumber, docNo: di.soDocNo, customerCode: di.partyCode, customerName: di.partyName }, di.amountSen, costSen),
  });
  if (!r.ok) return { ok: false, reason: `${r.status}${r.reason ? `: ${r.reason}` : ''}` };
  const recorded = r.status === 'already_posted' ? { je_no: r.jeNo } : { je_no: r.jeNo, cost_sen: costSen };
  const { error } = await sb.from('acc_deposit_invoices').update(recorded).eq('company_id', di.companyId).eq('id', di.id);
  if (error) return { ok: false, reason: `posted as ${r.jeNo} but the invoice did not record it: ${error.message}` };
  return { ok: true, jeNo: r.jeNo, status: r.status === 'already_posted' ? 'already_posted' : 'posted' };
}

/**
 * Post a deposit invoice's entry again with the cost its company now books —
 * the back-fill for invoices posted before (scripts/backfill-deposit-invoice-cost.mjs).
 * The old entry is reversed on its own day, so the pair stays out of the
 * month; the new one is posted and the cost recorded. An invoice a note
 * already stands against is left alone: that note released nothing, and
 * booking the cost now would leave it booked for good. Resumable: an
 * invoice whose old entry was reversed before a cut-off is posted.
 */
export async function repostDepositInvoiceCost(
  sb: Db,
  p: { companyId: number; diNumber: string },
): Promise<
  | { ok: true; status: 'reposted'; oldJeNo: string | null; jeNo: string; costSen: number }
  | { ok: true; status: 'not_needed' | 'noted'; why: string }
  | { ok: false; reason: string }
> {
  const { data, error } = await sb.from('acc_deposit_invoices')
    .select(DI_COLS).eq('company_id', p.companyId).eq('di_number', p.diNumber).maybeSingle();
  if (error) return { ok: false, reason: `${p.diNumber}: ${error.message}` };
  const di = data as DepositInvoiceRow | null;
  if (!di) return { ok: false, reason: `${p.diNumber}: no such deposit invoice` };
  if (di.status === 'CANCELLED') return { ok: true, status: 'not_needed', why: 'cancelled' };
  if (Number(di.cost_sen ?? 0) > 0) return { ok: true, status: 'not_needed', why: 'its cost is already recorded' };
  const { data: noted, error: nErr } = await sb.from('acc_credit_notes')
    .select('note_number').eq('company_id', p.companyId).eq('kind', 'CN').eq('source_doc_no', di.di_number).neq('status', 'CANCELLED');
  if (nErr) return { ok: false, reason: `${p.diNumber}: notes: ${nErr.message}` };
  if (((noted ?? []) as unknown[]).length > 0) return { ok: true, status: 'noted', why: `a note stands against it (${((noted ?? []) as Array<{ note_number: string }>).map((n) => n.note_number).join(', ')})` };
  const pct = await depositCostPct(sb, p.companyId);
  if (!pct.ok) return { ok: false, reason: `deposit cost: ${pct.reason}` };
  if (pct.pct == null) return { ok: false, reason: `company ${p.companyId} books no deposit cost` };
  const oldJeNo = di.je_no;
  const rev = await reverseJournal(sb, {
    sourceType: 'DI', sourceDocNo: di.di_number, companyId: p.companyId, onOriginalDate: true,
    narration: (orig) => `Deposit invoice ${di.di_number} posted again with its cost — reverses ${orig.je_no}`,
  });
  if (!rev.ok) return { ok: false, reason: `${p.diNumber}: old entry not reversed: ${rev.status}${rev.reason ? `: ${rev.reason}` : ''}` };
  const posted = await postDepositInvoice(sb, {
    id: di.id, companyId: p.companyId, diNumber: di.di_number, soDocNo: di.so_doc_no, partyCode: di.party_code, partyName: di.party_name,
    amountSen: Number(di.amount_sen), invoiceDate: dayOf(di.invoice_date) ?? String(di.invoice_date).slice(0, 10),
  });
  if (!posted.ok) return { ok: false, reason: `${p.diNumber}: old entry reversed, new one not posted: ${posted.reason}` };
  return { ok: true, status: 'reposted', oldJeNo, jeNo: posted.jeNo, costSen: depositCostSen(Number(di.amount_sen), pct.pct) };
}


export type CancelResult =
  | { ok: true; status: 'cancelled'; diNumber: string; contraJeNo: string | null }
  | { ok: true; status: 'already_cancelled'; diNumber: string }
  | { ok: false; status: 'noted'; reason: string }
  | { ok: false; status: 'not_found' | 'read_failed' | 'reversal_failed' | 'update_failed'; reason: string };

/** The credit notes standing against an invoice: the one that closed it
    (`credit_note_id` — the final invoice's close-out, or a refund in full) and
    any partial refund or conversion note naming it. */
export async function notesAgainst(
  sb: Db, companyId: number, di: Pick<DepositInvoiceRow, 'di_number' | 'credit_note_id'>,
): Promise<{ ok: true; numbers: string[] } | { ok: false; reason: string }> {
  const numbers: string[] = [];
  if (di.credit_note_id) {
    const { data, error } = await sb.from('acc_credit_notes')
      .select('note_number').eq('company_id', companyId).eq('id', di.credit_note_id).maybeSingle();
    if (error) return { ok: false, reason: `closing note: ${error.message}` };
    numbers.push(String((data as { note_number?: string } | null)?.note_number ?? di.credit_note_id));
  }
  const partial = await refundedByInvoice(sb, companyId, [di.di_number]);
  if (!partial.ok) return { ok: false, reason: partial.reason };
  for (const n of partial.notes.get(di.di_number) ?? []) if (!numbers.includes(n.noteNumber)) numbers.push(n.noteNumber);
  return { ok: true, numbers };
}

/** Cancel one invoice: the contra for its journal (dated the day of the
    cancel), the row kept on file as CANCELLED with the reason. An invoice
    that never posted is simply marked. */
export async function cancelDepositInvoice(
  sb: Db,
  p: { companyId: number; id: string; reason: string | null; actor: string | null; entryDate?: string },
): Promise<CancelResult> {
  const { data, error } = await sb.from('acc_deposit_invoices')
    .select(DI_COLS).eq('id', p.id).eq('company_id', p.companyId).maybeSingle();
  if (error) return { ok: false, status: 'read_failed', reason: error.message };
  const di = data as DepositInvoiceRow | null;
  if (!di) return { ok: false, status: 'not_found', reason: p.id };
  if (di.status === 'CANCELLED') return { ok: true, status: 'already_cancelled', diNumber: di.di_number };
  /* An invoice with a credit note against it — the final invoice's close-out,
     a refund's or a conversion's note — is never cancelled (owner 2026-09-21:
     closed-DI guard 做). The invoice and its notes stay and net as they do; a
     cancel would leave the notes naming a void paper and the customer's AR
     short by the deposit, and a re-issue an open invoice on an invoiced
     order. Cancelling the final invoice or the refund voucher takes the note
     back first; only then does this door open. One door for every caller:
     the page, the payment's edit and the payment's delete. */
  const noted = await notesAgainst(sb, p.companyId, di);
  if (!noted.ok) return { ok: false, status: 'read_failed', reason: noted.reason };
  if (noted.numbers.length > 0) {
    return { ok: false, status: 'noted', reason: `${di.di_number} has credit note ${noted.numbers.join(', ')} against it and stays — cancel that note first, or raise a credit note instead` };
  }

  let contraJeNo: string | null = null;
  if (di.je_no) {
    const rev = await reverseJournal(sb, {
      sourceType: 'DI',
      sourceDocNo: di.di_number,
      companyId: p.companyId,
      narration: (orig) => `Reversal of ${orig.je_no} — deposit invoice ${di.di_number} cancelled${p.reason ? `: ${p.reason}` : ''}`,
      entryDate: p.entryDate ?? todayMyt(),
    });
    if (!rev.ok) return { ok: false, status: 'reversal_failed', reason: rev.reason ?? rev.status };
    contraJeNo = rev.status === 'reversed' ? rev.jeNo : null;
  }
  const { error: upErr } = await sb.from('acc_deposit_invoices').update({
    status: 'CANCELLED',
    cancel_reason: p.reason,
    cancelled_at: new Date().toISOString(),
    cancelled_by: p.actor,
  }).eq('id', p.id);
  if (upErr) return { ok: false, status: 'update_failed', reason: upErr.message };
  return { ok: true, status: 'cancelled', diNumber: di.di_number, contraJeNo };
}


/** After a payment row is born: issue its invoice when one is due. `row` is
    the inserted payment (id, so_doc_no, paid_at, amount_sen, method). */
export async function issueDepositInvoiceBestEffort(sb: Db, row: Record<string, unknown> | null | undefined, where: string): Promise<void> {
  if (!row) return;
  try {
    const r = await issueDepositInvoice(sb, {
      paymentId: String(row.id ?? ''),
      soDocNo: String(row.so_doc_no ?? ''),
      paidAt: typeof row.paid_at === 'string' ? row.paid_at : null,
      amountSen: Number(row.amount_sen),
      method: typeof row.method === 'string' ? row.method : null,
      createdBy: typeof row.created_by === 'string' ? row.created_by : null,
    }, false);
    if (!r.ok) log(`${where}: no deposit invoice for payment`, row.id, r.status, r.reason);
    else if (r.status === 'issued' && r.postProblem) log(`${where}: ${r.diNumber} issued but not posted:`, r.postProblem);
  } catch (e) {
    log(`${where}: deposit invoice hook threw:`, e);
  }
}

const PAYMENT_ROW = 'id, so_doc_no, paid_at, amount_sen, method, created_by, created_at';

/** The day a payment's deposit invoice carries: the day it was paid. Money
    moved over from another order keeps its old paid day on the row, so it
    takes the day of the move, as afterConvertedRowBooked dates it. */
export const depositInvoiceDay = (p: { method: string | null; paid_at: string | null; created_at: string | null }): string | null =>
  (p.method === CONVERTED_METHOD && p.created_at ? mytDateOf(p.created_at) : dayOf(p.paid_at));

/**
 * When a draft becomes an order (or a cancelled one lives again): the money
 * taken on it while it was no order gets the deposit invoices the payment
 * hook held back (`order_not_live`), each dated the day the money came in, and
 * what had already left it comes off them (creditMoneyThatLeft). Idempotent on
 * the payment, and best-effort like the payment hook: never throws, never
 * blocks the order.
 */
export async function issueDepositInvoicesOnceLive(
  sb: Db,
  p: { companyId: number; soDocNo: string; fromStatus: string | null; toStatus: string },
): Promise<void> {
  if (!NOT_AN_ORDER.has(String(p.fromStatus ?? '').toUpperCase()) || NOT_AN_ORDER.has(p.toStatus.toUpperCase())) return;
  try {
    const { data, error } = await sb.from('mfg_sales_order_payments')
      .select(PAYMENT_ROW)
      .eq('company_id', p.companyId)
      .eq('so_doc_no', p.soDocNo)
      .neq('method', 'imported')
      .gt('amount_sen', 0)
      .order('paid_at', { ascending: true })
      .order('id', { ascending: true });
    if (error) { log(`${p.soDocNo} now live: its payments were not read:`, error.message); return; }
    for (const row of (data ?? []) as MissingPayment[]) {
      // eslint-disable-next-line no-await-in-loop -- one order's few payments, in date order so the numbers follow the money
      await issueDepositInvoiceBestEffort(sb, { ...row, paid_at: depositInvoiceDay(row) }, `${p.soDocNo} now live`);
    }
    const left = await creditMoneyThatLeft(sb, { companyId: p.companyId, soDocNo: p.soDocNo });
    if (!left.ok) log(`${p.soDocNo} now live: the money that had left it stays on its deposit invoices —`, left.reason);
  } catch (e) {
    log(`${p.soDocNo} now live: deposit invoices threw:`, e);
  }
}

/** After a payment is edited: a standing invoice whose amount or day no
    longer matches is cancelled by contra and the next number issued; a
    payment with no standing invoice simply gets one if it is now due. */
export async function reissueDepositInvoiceBestEffort(
  sb: Db,
  p: { paymentId: string; docNo: string; paidAt: string | null | undefined; amountSen: number; method?: string | null; actor?: string | null },
): Promise<void> {
  try {
    const cur = await activeFor(sb, p.paymentId);
    if (cur.error) { log('edit: standing invoice not read:', p.paymentId, cur.error); return; }
    if (cur.row) {
      const same = Number(cur.row.amount_sen) === Number(p.amountSen) && dayOf(cur.row.invoice_date) === dayOf(p.paidAt);
      if (same) return;
      const c = await cancelDepositInvoice(sb, {
        companyId: cur.row.company_id, id: cur.row.id, reason: `payment on ${p.docNo} edited — re-issued`, actor: p.actor ?? null,
      });
      if (!c.ok && c.status === 'noted') { log('edit: invoice left standing —', c.reason); return; }
      if (!c.ok) { log('edit: standing invoice not cancelled:', cur.row.di_number, c.status, c.reason); return; }
    }
    const r = await issueDepositInvoice(sb, {
      paymentId: p.paymentId, soDocNo: p.docNo, paidAt: p.paidAt, amountSen: p.amountSen, method: p.method ?? null, createdBy: p.actor ?? null,
    }, cur.row == null);
    if (!r.ok) log('edit: deposit invoice not re-issued:', p.paymentId, r.status, r.reason);
    else if (r.status === 'issued' && r.postProblem) log(`edit: ${r.diNumber} re-issued but not posted:`, r.postProblem);
  } catch (e) {
    log('edit: deposit invoice hook threw:', e);
  }
}

/** After a payment is deleted: its standing invoice is cancelled by contra. */
export async function cancelDepositInvoiceForPaymentBestEffort(
  sb: Db,
  p: { paymentId: string; reason: string; actor?: string | null },
): Promise<void> {
  try {
    const cur = await activeFor(sb, p.paymentId);
    if (cur.error) { log('delete: standing invoice not read:', p.paymentId, cur.error); return; }
    if (!cur.row) return;
    const c = await cancelDepositInvoice(sb, { companyId: cur.row.company_id, id: cur.row.id, reason: p.reason, actor: p.actor ?? null });
    if (!c.ok && c.status === 'noted') { log('delete: invoice left standing —', c.reason); return; }
    if (!c.ok) log('delete: deposit invoice not cancelled:', cur.row.di_number, c.status, c.reason);
  } catch (e) {
    log('delete: deposit invoice hook threw:', e);
  }
}


export type MissingPayment = {
  id: string; so_doc_no: string; paid_at: string | null; amount_sen: number; method: string | null; created_by: string | null; created_at: string | null;
};

/** The company's payments whose invoice day (depositInvoiceDay) is on or after
    the start, that are due a deposit invoice and have no standing one — what
    turning the switch on with a past start date leaves behind, and what a hook
    hiccup skipped. `paid_at` comes back as that day; oldest first. */
export async function missingDepositInvoices(
  sb: Db,
  companyId: number,
): Promise<{ ok: true; enabled: boolean; payments: MissingPayment[] } | { ok: false; reason: string }> {
  const st = await loadDepositInvoiceSettings(sb, companyId);
  if (!st.ok) return st;
  if (!st.settings.enabled) return { ok: true, enabled: false, payments: [] };

  const fromDate = st.settings.fromDate;
  const read = (moved: boolean) => paginateAll<MissingPayment>((from, to) => {
    let q = sb.from('mfg_sales_order_payments').select(PAYMENT_ROW).eq('company_id', companyId);
    if (moved) q = q.eq('method', CONVERTED_METHOD);
    else {
      q = q.neq('method', 'imported').neq('method', CONVERTED_METHOD);
      if (fromDate) q = q.gte('paid_at', fromDate);
    }
    return q.order('paid_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
  });
  const [paid, moved] = await Promise.all([read(false), read(true)]);
  const payErr = paid.error ?? moved.error;
  if (payErr) return { ok: false, reason: `payments: ${payErr.message}` };
  if (paid.truncated || moved.truncated) return { ok: false, reason: 'payments: too many to list in one read; set a later start date' };
  const candidates = [...(paid.data ?? []), ...(moved.data ?? [])]
    .map((p) => ({ ...p, paid_at: depositInvoiceDay(p) }))
    .filter((p) => p.paid_at != null && (!fromDate || p.paid_at >= fromDate) && Number(p.amount_sen) > 0)
    .sort((a, b) => a.paid_at!.localeCompare(b.paid_at!) || String(a.id).localeCompare(String(b.id)));
  if (candidates.length === 0) return { ok: true, enabled: true, payments: [] };

  const { data: dis, error: diErr, truncated: diCut } = await paginateAll<{ payment_id: string }>((from, to) => sb.from('acc_deposit_invoices')
    .select('payment_id')
    .eq('company_id', companyId)
    .neq('status', 'CANCELLED')
    .order('id', { ascending: true })
    .range(from, to));
  if (diErr) return { ok: false, reason: `deposit invoices: ${diErr.message}` };
  if (diCut) return { ok: false, reason: 'deposit invoices: too many to read in one pass' };
  const have = new Set(((dis ?? []) as Array<{ payment_id: string }>).map((d) => String(d.payment_id)));

  const docNos = [...new Set(candidates.map((p) => p.so_doc_no))];
  const invoiced = new Set<string>();
  const notLive = new Set<string>();
  const [orders, sis] = await Promise.all([
    chunkIn<{ doc_no: string; status?: string | null }>(docNos, (batch, from, to) => sb.from('mfg_sales_orders')
      .select('doc_no, status').eq('company_id', companyId).in('doc_no', batch).order('doc_no', { ascending: true }).range(from, to)),
    chunkIn<{ so_doc_no: string; status?: string | null }>(docNos, (batch, from, to) => sb.from('sales_invoices')
      .select('so_doc_no, status').eq('company_id', companyId).in('so_doc_no', batch).order('id', { ascending: true }).range(from, to)),
  ]);
  if (orders.error) return { ok: false, reason: `orders: ${orders.error.message}` };
  if (sis.error) return { ok: false, reason: `order invoices: ${sis.error.message}` };
  for (const r of orders.data) if (NOT_AN_ORDER.has(String(r.status ?? '').toUpperCase())) notLive.add(String(r.doc_no));
  for (const r of sis.data) if (absorbsOrderDeposit(r.status)) invoiced.add(String(r.so_doc_no));
  return {
    ok: true, enabled: true,
    payments: candidates.filter((p) => !have.has(String(p.id)) && !invoiced.has(String(p.so_doc_no)) && !notLive.has(String(p.so_doc_no))),
  };
}

async function ordersMoneyLeftWithAnOpenInvoice(sb: Db, companyId: number): Promise<{ ok: true; orders: string[] } | { ok: false; reason: string }> {
  const gone = await paginateAll<{ so_doc_no: string }>((from, to) => sb.from('mfg_sales_order_payments')
    .select('so_doc_no').eq('company_id', companyId).lt('amount_sen', 0).order('id', { ascending: true }).range(from, to));
  if (gone.error || gone.truncated) return { ok: false, reason: gone.error?.message ?? 'more rows than one read can take' };
  const open = await chunkIn<{ so_doc_no: string }>([...new Set((gone.data ?? []).map((r) => String(r.so_doc_no)))], (batch, from, to) =>
    sb.from('acc_deposit_invoices').select('so_doc_no').eq('company_id', companyId).neq('status', 'CANCELLED').is('credit_note_id', null)
      .in('so_doc_no', batch).order('id', { ascending: true }).range(from, to));
  if (open.error || open.truncated) return { ok: false, reason: open.error?.message ?? 'more rows than one read can take' };
  return { ok: true, orders: [...new Set(open.data.map((r) => String(r.so_doc_no)))].sort() };
}

/** Issue every missing invoice, in payment-date order so the numbers follow
    the money, and take off an order's invoices, as soon as its last one is
    issued, what had already left it (creditMoneyThatLeft). Then the same for
    every other order money left whose invoice still stands open: an earlier
    run may have been cut off, or its note refused. Each payment and each order
    answers for itself; one refusal does not stop the rest. */
export async function issueMissingDepositInvoices(
  sb: Db,
  companyId: number,
  actor: string | null,
): Promise<{ ok: true; issued: string[]; skipped: Array<{ paymentId: string; why: string }> } | { ok: false; reason: string }> {
  const missing = await missingDepositInvoices(sb, companyId);
  if (!missing.ok) return missing;
  const issued: string[] = [];
  const skipped: Array<{ paymentId: string; why: string }> = [];
  if (!missing.enabled) return { ok: true, issued, skipped };
  const takeBack = async (soDocNo: string): Promise<void> => {
    const left = await creditMoneyThatLeft(sb, { companyId, soDocNo });
    if (!left.ok) skipped.push({ paymentId: soDocNo, why: `what had left ${soDocNo} stays on its deposit invoices: ${left.reason}` });
  };
  const lastOf = new Map(missing.payments.map((p) => [p.so_doc_no, String(p.id)]));
  for (const p of missing.payments) {
    const r = await issueDepositInvoice(sb, {
      paymentId: String(p.id), soDocNo: p.so_doc_no, paidAt: p.paid_at, amountSen: Number(p.amount_sen), method: p.method, createdBy: actor,
    }, false);
    if (!r.ok) skipped.push({ paymentId: String(p.id), why: `${r.status}: ${r.reason}` });
    else if (r.status === 'not_due') skipped.push({ paymentId: String(p.id), why: r.why });
    else issued.push(r.diNumber);
    if (lastOf.get(p.so_doc_no) === String(p.id)) await takeBack(p.so_doc_no);
  }
  const others = await ordersMoneyLeftWithAnOpenInvoice(sb, companyId);
  if (!others.ok) skipped.push({ paymentId: '', why: `the other orders money had left were not looked at: ${others.reason}` });
  else for (const soDocNo of others.orders.filter((d) => !lastOf.has(d))) await takeBack(soDocNo);
  return { ok: true, issued, skipped };
}


type NoteRow = Record<string, any>;

export type CloseoutResult =
  | { ok: true; applied: Array<{ diNumber: string; noteNumber: string; jeNo: string | null }>; skipped: Array<{ diNumber: string; why: string }> }
  | { ok: false; reason: string };

/**
 * At the FINAL invoice (docs/bugs/0831): every deposit invoice still standing
 * on the order is closed by a credit note of its own — Dr DEPOSIT PAY BY
 * CUSTOMER / Cr AR (party the customer) for the deposit's amount, dated the
 * invoice's day — or the deposit's own day when the money came after it, so
 * the note never takes a sale off a month before it was counted — raised and
 * posted through the note core, and linked on
 * `credit_note_id`. The sale then stands ONCE, on the final invoice's group
 * accounts; the customer's AR nets to the balance still owed. Idempotent: a
 * linked deposit invoice is left alone, and a note already raised for the
 * pair (a retry after the link failed to write) is linked, not duplicated.
 */
export async function applyDepositInvoicesToInvoice(
  sb: Db,
  p: { companyId: number; siId: string; siNumber: string; soDocNo: string | null; invoiceDate: string; actor: string | null },
): Promise<CloseoutResult> {
  if (!p.soDocNo) return { ok: true, applied: [], skipped: [] };
  const { data: dis, error } = await sb.from('acc_deposit_invoices')
    .select(DI_COLS).eq('company_id', p.companyId).eq('so_doc_no', p.soDocNo).neq('status', 'CANCELLED').order('di_number');
  if (error) return { ok: false, reason: `deposit invoices: ${error.message}` };
  const open = ((dis ?? []) as DepositInvoiceRow[]).filter((d) => !d.credit_note_id);
  if (open.length === 0) return { ok: true, applied: [], skipped: [] };
  /* What a refund already took off each (docs/bugs/0860): the note that
     closes the invoice is for the REMAINDER, and an invoice refunded in full
     was closed by its refund note and is not standing here. */
  const refunded = await refundedByInvoice(sb, p.companyId, open.map((d) => d.di_number));
  if (!refunded.ok) return { ok: false, reason: refunded.reason };
  const code = await companyCodeById(sb, p.companyId);
  if (!code) return { ok: false, reason: `company ${p.companyId} has no code to number under` };
  const roles = await resolveRoles(sb, p.companyId);
  const applied: Array<{ diNumber: string; noteNumber: string; jeNo: string | null }> = [];
  const skipped: Array<{ diNumber: string; why: string }> = [];
  for (const di of open) {
    const refundedSen = refunded.sen.get(di.di_number) ?? 0;
    const remaining = Number(di.amount_sen) - refundedSen;
    if (remaining <= 0) { skipped.push({ diNumber: di.di_number, why: 'refunded in full — closed by its refund notes' }); continue; }
    const { data: prior, error: priorErr } = await sb.from('acc_credit_notes')
      .select(CREDIT_NOTE_HEADER)
      .eq('company_id', p.companyId).eq('kind', 'CN').eq('source_doc_no', di.di_number).eq('sales_invoice_id', p.siId)
      .neq('status', 'CANCELLED')
      .maybeSingle();
    if (priorErr) { skipped.push({ diNumber: di.di_number, why: `prior note read: ${priorErr.message}` }); continue; }
    let note = (prior as NoteRow | null) ?? null;
    if (!note) {
      const raised = await insertCreditNote(sb, {
        companyId: p.companyId,
        docPrefix: docPrefixForCode(code),
        kind: 'CN',
        party: { code: di.party_code, name: di.party_name },
        soDocNo: di.so_doc_no,
        salesInvoiceId: p.siId,
        sourceDocNo: di.di_number,
        noteDate: laterDay(p.invoiceDate, di.invoice_date),
        reason: `Deposit invoice ${di.di_number} closed by final invoice ${p.siNumber}`,
        lines: [{
          description: `Deposit invoice ${di.di_number} applied to ${p.siNumber}`
            + (refundedSen > 0 ? ` (after ${fmtSen(refundedSen)} refunded)` : ''),
          code: roles.DEPOSIT_INCOME,
          amountSen: remaining,
        }],
        createdBy: p.actor,
      });
      if (!raised.ok) { skipped.push({ diNumber: di.di_number, why: `note not raised: ${raised.reason}` }); continue; }
      note = raised.note;
    }
    const posted = await postCreditNote(sb, { companyId: p.companyId, note, actor: p.actor });
    if (!posted.ok) log(`close-out: ${String(note.note_number)} raised for ${di.di_number} but not posted:`, posted.status, posted.reason);
    const { error: linkErr } = await sb.from('acc_deposit_invoices').update({ credit_note_id: note.id }).eq('id', di.id);
    if (linkErr) { skipped.push({ diNumber: di.di_number, why: `link: ${linkErr.message}` }); continue; }
    applied.push({ diNumber: di.di_number, noteNumber: String(note.note_number), jeNo: posted.ok ? posted.jeNo : null });
  }
  return { ok: true, applied, skipped };
}

/** The hook the revenue posting calls (best-effort): never throws. */
export async function applyDepositInvoicesBestEffort(
  sb: Db,
  p: { companyId: number | null; siId: string; siNumber: string; soDocNo: string | null; invoiceDate: string; actor: string | null },
): Promise<void> {
  if (p.companyId == null) return;
  try {
    const r = await applyDepositInvoicesToInvoice(sb, { ...p, companyId: p.companyId });
    if (!r.ok) log(`close-out for ${p.siNumber} did not run:`, r.reason);
    else for (const s of r.skipped) log(`close-out for ${p.siNumber}: ${s.diNumber} skipped —`, s.why);
  } catch (e) {
    log(`close-out for ${p.siNumber} threw:`, e);
  }
}

/**
 * When the final invoice is CANCELLED: the notes that closed its deposit
 * invoices are cancelled by contra and the deposit invoices stand again —
 * the deposits are deposits once more until a new final invoice. A note
 * Finance raised against the invoice by hand (no deposit invoice points at
 * it) is Finance's, and stays.
 */
export async function releaseDepositInvoicesFromInvoice(
  sb: Db,
  p: { companyId: number; siId: string; actor: string | null },
): Promise<{ ok: true; released: string[] } | { ok: false; reason: string }> {
  const { data: notes, error } = await sb.from('acc_credit_notes')
    .select(CREDIT_NOTE_HEADER).eq('company_id', p.companyId).eq('kind', 'CN').eq('sales_invoice_id', p.siId).neq('status', 'CANCELLED');
  if (error) return { ok: false, reason: `notes: ${error.message}` };
  const released: string[] = [];
  for (const note of (notes ?? []) as NoteRow[]) {
    const { data: dis, error: diErr } = await sb.from('acc_deposit_invoices')
      .select('id, di_number').eq('company_id', p.companyId).eq('credit_note_id', note.id);
    if (diErr) return { ok: false, reason: `deposit invoices: ${diErr.message}` };
    const linked = (dis ?? []) as Array<{ id: string; di_number: string }>;
    if (linked.length === 0) continue;
    const c = await cancelCreditNote(sb, { companyId: p.companyId, note, actor: p.actor });
    if (!c.ok) return { ok: false, reason: `${String(note.note_number)}: ${c.reason}` };
    const { error: unlinkErr } = await sb.from('acc_deposit_invoices').update({ credit_note_id: null }).eq('company_id', p.companyId).eq('credit_note_id', note.id);
    if (unlinkErr) return { ok: false, reason: `unlink ${String(note.note_number)}: ${unlinkErr.message}` };
    released.push(...linked.map((d) => d.di_number));
  }
  return { ok: true, released };
}

/** The hook the invoice cancel calls (best-effort): never throws. */
export async function releaseDepositInvoicesBestEffort(sb: Db, p: { companyId: number | null; siId: string; siNumber: string; actor: string | null }): Promise<void> {
  if (p.companyId == null) return;
  try {
    const r = await releaseDepositInvoicesFromInvoice(sb, { companyId: p.companyId, siId: p.siId, actor: p.actor });
    if (!r.ok) log(`release for ${p.siNumber} did not run:`, r.reason);
  } catch (e) {
    log(`release for ${p.siNumber} threw:`, e);
  }
}
