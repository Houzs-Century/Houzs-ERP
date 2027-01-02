// ----------------------------------------------------------------------------
// acc/money-at-company — a customer payment whose money ANOTHER company holds,
// and that company's transfer bringing it back.
//
// Owner 2026-11-30, on 2990's Hong Leong credit of RM 26,308.81 from Houzs
// (HC-HPV-2611-052): 2990 customers' money lands with Houzs — a transfer into
// Houzs's bank, a swipe on Houzs's terminal — and Houzs sends it back later in
// one transfer, sometimes less what 2990 owes Houzs. 「我到时要自动tally」.
// Houzs's reconciliation runs behind 2990's (「主要是2990 的merchant recon 和
// bank recon 会比houzs的快」), so the company the payment belongs to says where
// its money is, on its own screen; then 「好，照这样做」.
//
// Everything goes through the account this company keeps for the other one
// (scm.acc_company_links; 2990 -> Houzs: 350-0110):
//
//   Money at the other company (Payments not matched yet: tick, press):
//     transfer — its receipt is booked again onto the link account, the rebank
//                pattern (acc/receipt-rebank): the old entry reversed on its
//                own date, so every reader leaves that pair out;
//     card     — SETTLEAT, dated by the swipe:
//                  Dr link account   what that acquirer pays for the swipe
//                  Dr charges        what it kept: the line's fee and its share
//                                    of the statement charge
//                      Cr card clearing   the payment's gross
//                The swipe is read off the other company's UPLOADED report — the
//                same gross, near the day, the approval code when it agrees —
//                so nothing waits for the other company to confirm the line.
//   The transfer back (Bank Recon, by itself on upload and on Match the obvious
//   ones): a money-in line naming a POSTED voucher of the linked company, for
//   exactly its total, every line of which pays this company's link account
//   there — COMPANYIN: Dr bank / Cr link account, matched on the reference.
//
// What is left on the link account is what one company still owes the other:
// the RM 3,490 of HC-HPV-2611-052 that 2990 had in fact received itself, say,
// which Houzs's next transfer will be short by.
//
// Owner 2026-12-08, on a transfer back whose one voucher line paid the orders
// its remark names, short by money Houzs had sent earlier for none and with two
// named orders left out, on an expense account, so 2990 took it in by Record
// journal and the list ticked nothing: 「这里有办法自动update吗？」, then
// 「要，做」. A transfer back is any
// posted entry crediting the link account that names the other company's
// voucher; what its lines do not pay one by one pays the payments its remark
// and lines name when exactly one combination of them adds up to it, alone or
// with the money sent earlier for no payment (`namedFit`). The same fit lets
// the bank line book itself whatever account the voucher pays.
//
// Then: 「但是要注意就是houzs 转的钱是什么purpose」. Both link accounts are loan
// accounts, so a loan, money sent by mistake or a payment for goods can reach
// them as well. A voucher brings this company's money back only when its
// remark or lines name one of this company's own orders or invoices; one naming
// none never books itself, pays no payment and is never netted off a later
// transfer back: on the account it is money a person says the purpose of.
//
// Every read fails closed. Undo takes each part back: the receipt onto the bank
// it came off, the SETTLEAT journal reversed, and the COMPANYIN journal with the
// bank line's own Undo.
// ----------------------------------------------------------------------------

import { postJournal, reverseJournal } from './engine';
import type { RuleLine } from './rules';
import { loadCardAccounts } from './bank-card-settle';
import { chargeSharesOf, loadCompanyLinks, owedOf, type CompanyLink } from './settlement-sold-by';
import { moveReceipts } from './receipt-rebank';
import type { RebankTx } from './rebank-transaction';
import { loadPreviousKeys, previousKey } from './previous-payments';
import { voucherNumbersIn } from './bank-match';
import { loadLiveMonthLock } from './bank';
import { lockMonthOf } from './bank-lock';
import { SOLD_BY_COLUMNS } from './sold-by-keys';
import { MONEY_AT_TABLE, loadMoneyAtRows, moneyAtKey, type MoneyAtRow } from './money-at-company-keys';
import { chunkIn, paginateAll } from '../scm/lib/paginate-all';
import { fmtSen } from '../scm/shared/format';

type Sb = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- PostgREST builders are chained structurally, as in acc/settlement
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- rows as PostgREST returns them
type Fail = { ok: false; reason: string };

export type PaymentSource = 'SOPAY' | 'SIPAY';
export type MoneyAtRef = { source: PaymentSource; id: string };
export type MoneyAtRefusal = MoneyAtRef & { docNo: string | null; message: string };

export const SETTLEAT = 'SETTLEAT';
export const COMPANYIN = 'COMPANYIN';
export const settleAtDocNo = (claimId: number): string => `${SETTLEAT}-${claimId}`;
export const companyInDocNo = (lineId: number): string => `${COMPANYIN}-${lineId}`;

/** How far from the day a payment was keyed its swipe may sit on the other company's report: a payment is often keyed
    days after the swipe (owner 2026-11-26: some a month late), never long before it. */
export const SWIPE_DAYS_BEFORE = 45;
export const SWIPE_DAYS_AFTER = 7;

const CARD_METHODS: ReadonlySet<string> = new Set(['merchant', 'installment']);
const day = (v: unknown): string => String(v ?? '').slice(0, 10);
const shift = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const norm = (v: unknown): string => String(v ?? '').replace(/\s+/g, '').toUpperCase();


/** The SETTLEAT journal of a card payment swiped on another company's terminal. */
export function cardAtLines(
  accounts: { linkAccountCode: string; clearingAccountCode: string; feeAccountCode: string },
  s: { docNo: string; grossSen: number; chargeSen: number; holder: string; acquirerCode: string; swipeDay: string; ref: string | null },
): RuleLine[] {
  const tag = `${s.docNo} · ${s.acquirerCode} ${s.swipeDay}${s.ref ? ` ref ${s.ref}` : ''}`;
  const lines: RuleLine[] = [
    { accountCode: accounts.linkAccountCode, debitSen: s.grossSen - s.chargeSen, creditSen: 0, notes: `Money at ${s.holder} — ${tag}` },
  ];
  if (s.chargeSen > 0) {
    lines.push({ accountCode: accounts.feeAccountCode, debitSen: s.chargeSen, creditSen: 0, notes: `${s.acquirerCode}'s charges, kept by ${s.holder} — ${tag}` });
  }
  lines.push({ accountCode: accounts.clearingAccountCode, debitSen: 0, creditSen: s.grossSen, notes: `Swiped on ${s.holder}'s terminal — ${tag}` });
  return lines;
}

/** The charges of a card payment marked before its swipe was on the other company's report, booked once it is. */
export function cardAtChargeLines(
  accounts: { linkAccountCode: string; feeAccountCode: string },
  s: { docNo: string; chargeSen: number; holder: string; acquirerCode: string; swipeDay: string; ref: string | null },
): RuleLine[] {
  const tag = `${s.docNo} · ${s.acquirerCode} ${s.swipeDay}${s.ref ? ` ref ${s.ref}` : ''}`;
  return [
    { accountCode: accounts.feeAccountCode, debitSen: s.chargeSen, creditSen: 0, notes: `${s.acquirerCode}'s charges, kept by ${s.holder} — ${tag}` },
    { accountCode: accounts.linkAccountCode, debitSen: 0, creditSen: s.chargeSen, notes: `Less what ${s.holder}'s acquirer kept — ${tag}` },
  ];
}

export const settleAtChargeDocNo = (claimId: number): string => `${settleAtDocNo(claimId)}-FEE`;

/** The COMPANYIN journal of the other company's transfer back. */
export function companyInLines(
  accounts: { bankAccountCode: string; linkAccountCode: string },
  s: { amountSen: number; from: string; voucherNo: string },
): RuleLine[] {
  return [
    { accountCode: accounts.bankAccountCode, debitSen: s.amountSen, creditSen: 0, notes: `Money from ${s.from} — ${s.voucherNo}` },
    { accountCode: accounts.linkAccountCode, debitSen: 0, creditSen: s.amountSen, notes: `Paid back by ${s.from} — ${s.voucherNo}` },
  ];
}

/** A line of the other company's card report that could be this payment's swipe. */
export type SwipeLine = {
  id: number; batchId: number; acquirerCode: string; txnDate: string; ref: string | null; grossSen: number; feeSen: number;
  soldByCompanyId: number | null;
};

/** Which of the candidates is the swipe: the approval code first, then a line the other company already gave this one,
    then the only line. Anything else is a person's call. */
export function pickSwipe(
  candidates: readonly SwipeLine[], approvalCode: string | null, companyId: number,
): { ok: true; line: SwipeLine } | { ok: false; why: 'none' | 'several' } {
  if (candidates.length === 0) return { ok: false, why: 'none' };
  const one = (list: readonly SwipeLine[]): SwipeLine | null => {
    if (list.length === 1) return list[0]!;
    const given = list.filter((l) => l.soldByCompanyId === companyId);
    return given.length === 1 ? given[0]! : null;
  };
  const code = norm(approvalCode);
  const same = code === '' ? [] : candidates.filter((l) => norm(l.ref) === code);
  const hit = one(same.length > 0 ? same : candidates);
  return hit ? { ok: true, line: hit } : { ok: false, why: 'several' };
}

/** A voucher of a linked company, as a bank line naming it needs it: `words` are its remark and its lines' descriptions;
    `namesOurs`, whether they name one of this company's own orders or invoices, which is what says the voucher brings
    this company's money back rather than lending it or paying for anything else. */
export type VoucherFact = { companyId: number; pvNumber: string; status: string; totalSen: number; debitAccounts: string[]; words: string; namesOurs: boolean };

/** Whether a money-in line is a linked company's transfer back, and which voucher it is. The voucher has to name one of
    this company's orders or invoices; one paying other accounts than the one kept for this company still is one when
    `paysNamed` says its amount pays payments it names. */
export function companyTransferOf(
  line: { amountSen: number; words: string },
  vouchers: readonly VoucherFact[],
  theirAccountFor: ReadonlyMap<number, string>,
  paysNamed: (v: VoucherFact) => boolean,
): { ok: true; voucher: VoucherFact } | { ok: false; why: string } {
  if (!(line.amountSen > 0)) return { ok: false, why: 'not money in' };
  const named = new Set(voucherNumbersIn(line.words));
  const hits = vouchers.filter((v) => named.has(v.pvNumber.toUpperCase()));
  if (hits.length === 0) return { ok: false, why: 'names no voucher of a linked company' };
  if (hits.length > 1) return { ok: false, why: `names ${hits.length} vouchers of linked companies` };
  const v = hits[0]!;
  if (v.status !== 'POSTED') return { ok: false, why: `${v.pvNumber} is ${v.status.toLowerCase()}, not posted` };
  if (v.totalSen !== line.amountSen) return { ok: false, why: `${v.pvNumber} is ${fmtSen(v.totalSen)}, the bank says ${fmtSen(line.amountSen)}` };
  if (!v.namesOurs) return { ok: false, why: `${v.pvNumber} names none of this company's orders or invoices, so a person says what it is for` };
  const theirs = theirAccountFor.get(v.companyId);
  const allTheirs = theirs != null && v.debitAccounts.length > 0 && v.debitAccounts.every((a) => a === theirs);
  if (!allTheirs && !paysNamed(v)) {
    return { ok: false, why: `${v.pvNumber} does not pay the whole amount to ${theirs ?? 'the account kept for this company'}, nor the payments it names` };
  }
  return { ok: true, voucher: v };
}


type PaymentFact = {
  source: PaymentSource; id: string; docNo: string | null; customer: string | null; paidOn: string; method: string;
  channel: string | null; approvalCode: string | null; amountSen: number;
};

async function readPayments(sb: Sb, companyId: number, refs: readonly MoneyAtRef[]): Promise<{ ok: true; facts: Map<string, PaymentFact> } | Fail> {
  const soIds = [...new Set(refs.filter((r) => r.source === 'SOPAY').map((r) => r.id))];
  const siIds = [...new Set(refs.filter((r) => r.source === 'SIPAY').map((r) => r.id))];
  const cols = 'id, paid_at, method, merchant_provider, online_type, approval_code, amount_sen';
  const none = { data: [] as Rec[], error: null };
  const [so, si] = await Promise.all([
    soIds.length === 0 ? none : chunkIn<Rec>(soIds, (b, f, t) => sb.from('mfg_sales_order_payments').select(`${cols}, so_doc_no`)
      .eq('company_id', companyId).in('id', b).order('id').range(f, t)),
    siIds.length === 0 ? none : chunkIn<Rec>(siIds, (b, f, t) => sb.from('sales_invoice_payments').select(`${cols}, sales_invoice_id`)
      .eq('company_id', companyId).in('id', b).order('id').range(f, t)),
  ]);
  if (so.error) return { ok: false, reason: `order payments: ${so.error.message}` };
  if (si.error) return { ok: false, reason: `invoice payments: ${si.error.message}` };
  const docs = [...new Set(so.data.map((r) => String(r.so_doc_no ?? '')).filter(Boolean))];
  const invoiceIds = [...new Set(si.data.map((r) => String(r.sales_invoice_id ?? '')).filter(Boolean))];
  const [orders, invoices] = await Promise.all([
    docs.length === 0 ? none : chunkIn<Rec>(docs, (b, f, t) => sb.from('mfg_sales_orders').select('doc_no, debtor_name')
      .eq('company_id', companyId).in('doc_no', b).order('doc_no').range(f, t)),
    invoiceIds.length === 0 ? none : chunkIn<Rec>(invoiceIds, (b, f, t) => sb.from('sales_invoices').select('id, invoice_number, debtor_name')
      .eq('company_id', companyId).in('id', b).order('id').range(f, t)),
  ]);
  if (orders.error) return { ok: false, reason: `orders: ${orders.error.message}` };
  if (invoices.error) return { ok: false, reason: `invoices: ${invoices.error.message}` };
  const customerOf = new Map(orders.data.map((o) => [String(o.doc_no), o.debtor_name == null ? null : String(o.debtor_name)]));
  const invoiceOf = new Map(invoices.data.map((i) => [String(i.id), i]));
  const facts = new Map<string, PaymentFact>();
  const base = (r: Rec) => {
    const method = String(r.method ?? '');
    const raw = CARD_METHODS.has(method) ? r.merchant_provider : r.online_type;
    const code = r.approval_code == null ? '' : String(r.approval_code).trim();
    return {
      id: String(r.id), paidOn: day(r.paid_at), method, channel: raw == null || String(raw).trim() === '' ? null : String(raw).trim(),
      approvalCode: code === '' ? null : code, amountSen: Number(r.amount_sen ?? 0),
    };
  };
  for (const r of so.data) {
    const doc = String(r.so_doc_no ?? '') || null;
    facts.set(moneyAtKey('SOPAY', String(r.id)), { source: 'SOPAY', ...base(r), docNo: doc, customer: doc ? customerOf.get(doc) ?? null : null });
  }
  for (const r of si.data) {
    const inv = invoiceOf.get(String(r.sales_invoice_id ?? ''));
    facts.set(moneyAtKey('SIPAY', String(r.id)), {
      source: 'SIPAY', ...base(r), docNo: inv?.invoice_number == null ? null : String(inv.invoice_number),
      customer: inv?.debtor_name == null ? null : String(inv.debtor_name),
    });
  }
  return { ok: true, facts };
}

type LiveReceipt = { jeNo: string; debits: Array<{ account: string; sen: number }>; count: number };

async function liveReceipts(sb: Sb, companyId: number, refs: readonly MoneyAtRef[]): Promise<{ ok: true; byKey: Map<string, LiveReceipt> } | Fail> {
  const byKey = new Map<string, LiveReceipt>();
  const ids = [...new Set(refs.map((r) => r.id))];
  if (ids.length === 0) return { ok: true, byKey };
  const jes = await chunkIn<Rec>(ids, (b, f, t) => sb.from('journal_entries')
    .select('id, je_no, source_type, source_doc_no, reversed').eq('company_id', companyId).eq('posted', true)
    .in('source_type', ['SOPAY', 'SIPAY']).in('source_doc_no', b).order('id').range(f, t));
  if (jes.error) return { ok: false, reason: `receipt entries: ${jes.error.message}` };
  /* `reversed` filtered here, not in the query (docs/bugs/0778). */
  const live = jes.data.filter((e) => e.reversed !== true);
  const keyOfJe = new Map<string, string>();
  for (const e of live) {
    const key = moneyAtKey(String(e.source_type), String(e.source_doc_no));
    keyOfJe.set(String(e.id), key);
    const had = byKey.get(key);
    byKey.set(key, { jeNo: had?.jeNo ?? String(e.je_no), debits: had?.debits ?? [], count: (had?.count ?? 0) + 1 });
  }
  if (keyOfJe.size === 0) return { ok: true, byKey };
  const legs = await chunkIn<Rec>([...keyOfJe.keys()], (b, f, t) => sb.from('journal_entry_lines')
    .select('journal_entry_id, account_code, debit_sen').eq('company_id', companyId).in('journal_entry_id', b)
    .order('journal_entry_id').order('id').range(f, t));
  if (legs.error) return { ok: false, reason: `receipt entry lines: ${legs.error.message}` };
  for (const l of legs.data) {
    const sen = Number(l.debit_sen ?? 0);
    const key = keyOfJe.get(String(l.journal_entry_id));
    if (!key || sen <= 0) continue;
    byKey.get(key)!.debits.push({ account: String(l.account_code), sen });
  }
  return { ok: true, byKey };
}

async function heldElsewhere(sb: Sb, companyId: number, refs: readonly MoneyAtRef[]): Promise<{ ok: true; report: Set<string>; bank: Set<string> } | Fail> {
  const ids = [...new Set(refs.map((r) => r.id))];
  const none = { data: [] as Rec[], error: null };
  const [m, b] = await Promise.all([
    ids.length === 0 ? none : chunkIn<Rec>(ids, (x, f, t) => sb.from('acc_settlement_matches').select('payment_source, payment_id')
      .eq('company_id', companyId).in('payment_id', x).order('payment_id').order('id').range(f, t)),
    ids.length === 0 ? none : chunkIn<Rec>(ids, (x, f, t) => sb.from('acc_bank_card_settlements').select('payment_source, payment_id')
      .eq('company_id', companyId).in('payment_id', x).order('payment_id').order('id').range(f, t)),
  ]);
  if (m.error) return { ok: false, reason: `merchant report links: ${m.error.message}` };
  if (b.error) return { ok: false, reason: `card payments taken in by the bank: ${b.error.message}` };
  return {
    ok: true,
    report: new Set(m.data.map((r) => moneyAtKey(String(r.payment_source), String(r.payment_id)))),
    bank: new Set(b.data.map((r) => moneyAtKey(String(r.payment_source), String(r.payment_id)))),
  };
}

async function onTheBank(sb: Sb, companyId: number, jeNos: readonly string[]): Promise<{ ok: true; jeNos: Set<string> } | Fail> {
  if (jeNos.length === 0) return { ok: true, jeNos: new Set() };
  const r = await chunkIn<Rec>([...new Set(jeNos)], (b, f, t) => sb.from('acc_bank_statement_matches').select('je_no')
    .eq('company_id', companyId).in('je_no', b).order('je_no').order('id').range(f, t));
  if (r.error) return { ok: false, reason: `bank matches: ${r.error.message}` };
  return { ok: true, jeNos: new Set(r.data.map((m) => String(m.je_no))) };
}

async function findSwipe(
  sb: Sb, holder: CompanyLink, companyId: number, pay: PaymentFact, usedLines: ReadonlySet<number>,
): Promise<{ ok: true; line: SwipeLine; chargeSen: number } | { ok: false; why: string } | Fail> {
  const rows = await paginateAll<Rec>((f, t) => sb.from('acc_settlement_rows')
    .select(`id, batch_id, acquirer_code, txn_date, ref, gross_sen, fee_sen, bucket, channel, ${SOLD_BY_COLUMNS}`)
    .eq('company_id', holder.companyId).eq('gross_sen', pay.amountSen)
    .gte('txn_date', shift(pay.paidOn, -SWIPE_DAYS_BEFORE)).lte('txn_date', shift(pay.paidOn, SWIPE_DAYS_AFTER))
    .order('id').range(f, t));
  if (rows.error) return { ok: false, reason: `${holder.name}'s card report lines: ${rows.error.message}` };
  const open = (rows.data ?? []).filter((r) => String(r.bucket ?? '') !== 'IGNORED' && String(r.channel ?? '') !== 'QR'
    && (r.sold_by_company_id == null || Number(r.sold_by_company_id) === companyId) && r.sold_by_account_code == null && !usedLines.has(Number(r.id)));
  const ids = open.map((r) => Number(r.id));
  const theirs = ids.length === 0 ? { data: [] as Rec[], error: null } : await chunkIn<Rec, number>(ids, (b, f, t) => sb
    .from('acc_settlement_matches').select('settlement_row_id').eq('company_id', holder.companyId).in('settlement_row_id', b)
    .order('settlement_row_id').order('id').range(f, t));
  if (theirs.error) return { ok: false, reason: `${holder.name}'s merchant matches: ${theirs.error.message}` };
  const ownSale = new Set(theirs.data.map((m) => Number(m.settlement_row_id)));
  const codes = [...new Set(open.map((r) => (r.ref == null ? '' : String(r.ref))).filter((r) => r.trim() !== ''))];
  const none = { data: [] as Rec[], error: null };
  const [soCodes, siCodes] = codes.length === 0 ? [none, none] : await Promise.all(['mfg_sales_order_payments', 'sales_invoice_payments'].map((table) => chunkIn<Rec>(codes, (b, f, t) => sb
    .from(table).select('id, approval_code').eq('company_id', companyId).in('method', [...CARD_METHODS]).in('approval_code', b)
    .order('id').range(f, t))));
  if (soCodes.error || siCodes.error) return { ok: false, reason: `this company's approval codes: ${(soCodes.error ?? siCodes.error)!.message}` };
  const others = new Set([...soCodes.data, ...siCodes.data].filter((r) => String(r.id) !== pay.id).map((r) => norm(r.approval_code)));
  const mine = norm(pay.approvalCode);
  const candidates: SwipeLine[] = open.filter((r) => !ownSale.has(Number(r.id)) && (norm(r.ref) === mine || !others.has(norm(r.ref)))).map((r) => ({
    id: Number(r.id), batchId: Number(r.batch_id), acquirerCode: String(r.acquirer_code ?? ''), txnDate: day(r.txn_date),
    ref: r.ref == null ? null : String(r.ref), grossSen: Number(r.gross_sen), feeSen: Number(r.fee_sen ?? 0),
    soldByCompanyId: r.sold_by_company_id == null ? null : Number(r.sold_by_company_id),
  }));
  const picked = pickSwipe(candidates, pay.approvalCode, companyId);
  if (!picked.ok) {
    return {
      ok: false,
      why: picked.why === 'none'
        ? `no swipe of ${fmtSen(pay.amountSen)} near ${pay.paidOn} is on ${holder.name}'s uploaded card reports. Upload that report, or check the payment.`
        : `${holder.name}'s card reports have more than one swipe of ${fmtSen(pay.amountSen)} near ${pay.paidOn}, and the approval code does not tell which.`,
    };
  }
  const line = picked.line;
  const [batch, siblings] = await Promise.all([
    sb.from('acc_settlement_batches').select('id, adjustment_sen').eq('id', line.batchId).eq('company_id', holder.companyId).maybeSingle(),
    paginateAll<Rec>((f, t) => sb.from('acc_settlement_rows').select('id, gross_sen').eq('company_id', holder.companyId)
      .eq('batch_id', line.batchId).order('id').range(f, t)),
  ]);
  if (batch.error) return { ok: false, reason: `${holder.name}'s card report: ${batch.error.message}` };
  if (siblings.error) return { ok: false, reason: `${holder.name}'s card report lines: ${siblings.error.message}` };
  const shares = chargeSharesOf(Number((batch.data as Rec | null)?.adjustment_sen ?? 0),
    (siblings.data ?? []).map((s) => ({ id: Number(s.id), grossSen: Number(s.gross_sen ?? 0) })));
  const owed = owedOf({ grossSen: line.grossSen, feeSen: line.feeSen, chargeShareSen: shares.get(line.id) ?? 0 });
  return { ok: true, line, chargeSen: line.grossSen - owed };
}


/** `chargeKnown` false: a card payment whose swipe is not on the other company's uploaded reports yet, booked at its gross
    until Find charges finds it there. */
export type MarkedPayment = MoneyAtRef & { docNo: string | null; kind: 'transfer' | 'card'; jeNo: string; owedSen: number; chargeKnown: boolean };
export type MoneyAtResult = { ok: true; holder: string; accountCode: string; marked: MarkedPayment[]; refused: MoneyAtRefusal[] };

/** Mark the payments as money `otherCompanyId` holds — those the rules allow; the rest come back refused, each in words. */
export async function markMoneyAt(
  sb: Sb, companyId: number,
  input: { refs: readonly MoneyAtRef[]; otherCompanyId: number; actor: string | null; tx: RebankTx | null },
): Promise<MoneyAtResult | (Fail & { status: number })> {
  const links = await loadCompanyLinks(sb, companyId);
  if (!links.ok) return { ok: false, status: 500, reason: links.reason };
  const holder = links.links.find((l) => l.companyId === input.otherCompanyId);
  if (!holder) return { ok: false, status: 409, reason: 'No account is kept here for that company, so its money cannot be booked to it.' };
  if (!holder.usable) return { ok: false, status: 409, reason: `${holder.accountCode} is not an active account of this company.` };

  const seen = new Set<string>();
  const refs = input.refs.filter((r) => { const k = moneyAtKey(r.source, r.id); if (seen.has(k)) return false; seen.add(k); return true; });
  const [pays, previous, claims, held, receipts] = await Promise.all([
    readPayments(sb, companyId, refs), loadPreviousKeys(sb, companyId), loadMoneyAtRows(sb, companyId, refs),
    heldElsewhere(sb, companyId, refs), liveReceipts(sb, companyId, refs),
  ]);
  if (!pays.ok) return { ...pays, status: 500 };
  if (!previous.ok) return { ...previous, status: 500 };
  if (!claims.ok) return { ...claims, status: 500 };
  if (!held.ok) return { ...held, status: 500 };
  if (!receipts.ok) return { ...receipts, status: 500 };
  const banked = await onTheBank(sb, companyId, [...receipts.byKey.values()].map((r) => r.jeNo));
  if (!banked.ok) return { ...banked, status: 500 };

  const anyCard = refs.some((r) => CARD_METHODS.has(pays.facts.get(moneyAtKey(r.source, r.id))?.method ?? ''));
  const cardAccounts = anyCard ? await loadCardAccounts(sb, companyId) : null;
  if (cardAccounts && !cardAccounts.ok) return { ok: false, status: 500, reason: cardAccounts.message };
  const used = await paginateAll<Rec>((f, t) => sb.from(MONEY_AT_TABLE).select('other_line_id')
    .eq('company_id', companyId).eq('other_company_id', holder.companyId).not('other_line_id', 'is', null).order('id').range(f, t));
  if (used.error) return { ok: false, status: 500, reason: `money another company holds: ${used.error.message}` };
  const usedLines = new Set((used.data ?? []).map((r) => Number(r.other_line_id)));

  const codeFirst = (r: MoneyAtRef): number => (pays.facts.get(moneyAtKey(r.source, r.id))?.approvalCode ? 0 : 1);
  const ordered = [...refs].sort((a, b) => codeFirst(a) - codeFirst(b));
  const marked: MarkedPayment[] = [];
  const refused: MoneyAtRefusal[] = [];
  for (const ref of ordered) {
    const key = moneyAtKey(ref.source, ref.id);
    const pay = pays.facts.get(key);
    const doc = pay?.docNo ?? 'This payment';
    const no = (message: string) => { refused.push({ ...ref, docNo: pay?.docNo ?? null, message }); };
    if (!pay) { no('This payment is not on file for this company.'); continue; }
    if (claims.rows.has(key)) { no(`${doc}: it is already marked as money another company holds.`); continue; }
    if (previous.keys.has(previousKey(ref.source, ref.id))) { no(`${doc}: it is marked a previous record. Put it back on Previous records first.`); continue; }
    if (held.report.has(key)) { no(`${doc}: a merchant report line of this company holds it — its money came through that report. Release it on Merchant Recon first.`); continue; }
    if (held.bank.has(key)) { no(`${doc}: a bank movement of this company took it in already.`); continue; }
    const receipt = receipts.byKey.get(key);
    if (!receipt) { no(`${doc}: it has no posted entry, so there is nothing in the books to move.`); continue; }
    if (receipt.count !== 1 || receipt.debits.length !== 1) { no(`${doc}: it has ${receipt.count} live entries — fix the payment first.`); continue; }
    const leg = receipt.debits[0]!;
    if (leg.sen !== pay.amountSen) { no(`${doc}: its entry ${receipt.jeNo} is ${fmtSen(leg.sen)}, the payment ${fmtSen(pay.amountSen)}. Correct the payment first.`); continue; }
    if (leg.account === holder.accountCode) { no(`${doc}: its entry ${receipt.jeNo} is on ${holder.accountCode} already.`); continue; }

    if (pay.method === 'transfer') {
      if (banked.jeNos.has(receipt.jeNo)) {
        no(`${doc}: its entry ${receipt.jeNo} is matched on the ${leg.account} statement, so the money reached this company's bank. Undo that match first if it is wrong.`);
        continue;
      }
      const claim = await insertClaim(sb, companyId, holder, pay, { kind: 'transfer', chargeSen: 0, fromAccountCode: leg.account, otherLineId: null, actor: input.actor });
      if (!claim.ok) { no(`${doc}: ${claim.reason}`); continue; }
      const moved = await moveReceipts(sb, companyId, [{ source: ref.source, paymentId: ref.id }], holder.accountCode, input.tx, 'move');
      const out = moved.ok ? moved.results[0] : null;
      if (!out || out.status !== 'moved' || !out.jeNo) {
        await dropClaim(sb, companyId, claim.id);
        no(`${doc}: ${moved.ok ? out?.reason ?? 'the receipt did not move' : moved.reason}`);
        continue;
      }
      await sb.from(MONEY_AT_TABLE).update({ je_no: out.jeNo }).eq('id', claim.id).eq('company_id', companyId);
      marked.push({ ...ref, docNo: pay.docNo, kind: 'transfer', jeNo: out.jeNo, owedSen: pay.amountSen, chargeKnown: true });
      continue;
    }

    if (!CARD_METHODS.has(pay.method)) { no(`${doc}: it was paid by ${pay.method || 'an unknown method'} — only a transfer or a card payment can be with another company.`); continue; }
    if (!cardAccounts || !cardAccounts.clearing.has(leg.account)) {
      no(`${doc}: its entry ${receipt.jeNo} does not put its money on a card clearing account.`);
      continue;
    }
    if (!cardAccounts.feeAccountCode) { no(`${doc}: ${cardAccounts.feeProblem ?? 'no charges account is set up.'}`); continue; }
    const swipe = await findSwipe(sb, holder, companyId, pay, usedLines);
    if (!swipe.ok && !('why' in swipe)) { no(`${doc}: ${swipe.reason} — nothing was changed`); continue; }
    const found = swipe.ok ? swipe : null;
    if (found && (found.chargeSen < 0 || found.chargeSen >= pay.amountSen)) {
      no(`${doc}: ${holder.name}'s report gives ${fmtSen(pay.amountSen - found.chargeSen)} for it, which is no charge a card payment carries.`);
      continue;
    }
    const chargeSen = found?.chargeSen ?? 0;
    const claim = await insertClaim(sb, companyId, holder, pay, { kind: 'card', chargeSen, fromAccountCode: leg.account, otherLineId: found?.line.id ?? null, actor: input.actor });
    if (!claim.ok) { no(`${doc}: ${claim.reason}`); continue; }
    const posted = await postCardAt(sb, companyId, claim.id, {
      pay, holder, clearingAccountCode: leg.account, feeAccountCode: cardAccounts.feeAccountCode, line: found?.line ?? null, chargeSen,
    });
    if (!posted.ok) {
      await dropClaim(sb, companyId, claim.id);
      no(`${doc}: the posting gate refused the entry (${posted.status}${posted.reason ? `: ${posted.reason}` : ''}).`);
      continue;
    }
    const { error: stampErr } = await sb.from(MONEY_AT_TABLE).update({ je_no: posted.jeNo }).eq('id', claim.id).eq('company_id', companyId);
    if (stampErr) {
      await reverseJournal(sb, { sourceType: SETTLEAT, sourceDocNo: settleAtDocNo(claim.id), companyId, onOriginalDate: true, narration: (o) => `Reversal of ${o.je_no} — the mark could not be saved` });
      await dropClaim(sb, companyId, claim.id);
      no(`${doc}: the mark could not be saved (${String(stampErr.message ?? stampErr)}); the entry was taken back.`);
      continue;
    }
    if (found) usedLines.add(found.line.id);
    marked.push({ ...ref, docNo: pay.docNo, kind: 'card', jeNo: posted.jeNo, owedSen: pay.amountSen - chargeSen, chargeKnown: found !== null });
  }
  const tickOf = new Map(refs.map((r, i) => [moneyAtKey(r.source, r.id), i]));
  const asTicked = (a: MoneyAtRef, b: MoneyAtRef): number => (tickOf.get(moneyAtKey(a.source, a.id)) ?? 0) - (tickOf.get(moneyAtKey(b.source, b.id)) ?? 0);
  return { ok: true, holder: holder.name, accountCode: holder.accountCode, marked: marked.sort(asTicked), refused: refused.sort(asTicked) };
}

function postCardAt(
  sb: Sb, companyId: number, claimId: number,
  c: { pay: PaymentFact; holder: CompanyLink; clearingAccountCode: string; feeAccountCode: string; line: SwipeLine | null; chargeSen: number },
) {
  const docNo = c.pay.docNo ?? c.pay.id;
  return postJournal(sb, {
    companyId,
    entryDate: c.line?.txnDate ?? c.pay.paidOn,
    sourceType: SETTLEAT,
    sourceDocNo: settleAtDocNo(claimId),
    narration: c.line
      ? `${docNo} swiped on ${c.holder.name}'s ${c.line.acquirerCode} terminal — ${fmtSen(c.pay.amountSen - c.chargeSen)} owed by ${c.holder.name}, charges ${fmtSen(c.chargeSen)}`
      : `${docNo} swiped on ${c.holder.name}'s terminal — ${fmtSen(c.pay.amountSen)} owed by ${c.holder.name}, its charges not known yet`,
    lines: cardAtLines(
      { linkAccountCode: c.holder.accountCode, clearingAccountCode: c.clearingAccountCode, feeAccountCode: c.feeAccountCode },
      {
        docNo, grossSen: c.pay.amountSen, chargeSen: c.chargeSen, holder: c.holder.name,
        acquirerCode: c.line?.acquirerCode ?? 'Card', swipeDay: c.line?.txnDate ?? c.pay.paidOn, ref: c.line?.ref ?? c.pay.approvalCode,
      },
    ),
  });
}

async function insertClaim(
  sb: Sb, companyId: number, holder: CompanyLink, pay: PaymentFact,
  c: { kind: 'transfer' | 'card'; chargeSen: number; fromAccountCode: string; otherLineId: number | null; actor: string | null },
): Promise<{ ok: true; id: number } | Fail> {
  const { data, error } = await sb.from(MONEY_AT_TABLE).insert({
    company_id: companyId, other_company_id: holder.companyId, payment_source: pay.source, payment_id: pay.id, doc_no: pay.docNo,
    kind: c.kind, gross_sen: pay.amountSen, charge_sen: c.chargeSen, from_account_code: c.fromAccountCode,
    link_account_code: holder.accountCode, other_line_id: c.otherLineId, created_by: c.actor, created_at: new Date().toISOString(),
  }).select('id').single();
  if (error) {
    const msg = String(error.message ?? error);
    if (String(error.code ?? '') === '23505') {
      return { ok: false, reason: /payment_once|duplicate key/i.test(msg)
        ? 'it was marked just now by someone else. Refresh the list.'
        : 'a merchant report line or a bank movement took it just now. Refresh the list.' };
    }
    return { ok: false, reason: `the mark could not be saved (${msg}).` };
  }
  return { ok: true, id: Number((data as { id: number }).id) };
}

async function dropClaim(sb: Sb, companyId: number, id: number): Promise<void> {
  await sb.from(MONEY_AT_TABLE).delete().eq('id', id).eq('company_id', companyId);
}


/** Put the payments back where they were: a receipt onto the bank it came off, a card payment's SETTLEAT reversed. */
export async function undoMoneyAt(
  sb: Sb, companyId: number, refs: readonly MoneyAtRef[], tx: RebankTx | null,
): Promise<{ ok: true; undone: number; refused: MoneyAtRefusal[] } | Fail> {
  const rows = await loadMoneyAtRows(sb, companyId, refs);
  if (!rows.ok) return rows;
  let undone = 0;
  const refused: MoneyAtRefusal[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = moneyAtKey(ref.source, ref.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const row = rows.rows.get(key);
    if (!row) continue;
    const no = (message: string) => { refused.push({ ...ref, docNo: row.doc_no, message: `${row.doc_no ?? 'This payment'}: ${message}` }); };
    if (row.kind === 'transfer') {
      const moved = await moveReceipts(sb, companyId, [{ source: ref.source, paymentId: ref.id }], row.from_account_code, tx, 'move');
      const out = moved.ok ? moved.results[0] : null;
      if (!out || out.status !== 'moved') { no(moved.ok ? out?.reason ?? 'the receipt did not move back' : moved.reason); continue; }
    } else {
      let failed: string | null = null;
      for (const docNo of [settleAtChargeDocNo(row.id), settleAtDocNo(row.id)]) {
        const back = await reverseJournal(sb, {
          sourceType: SETTLEAT, sourceDocNo: docNo, companyId, onOriginalDate: true,
          narration: (o) => `Reversal of ${o.je_no} — the card payment is no longer money another company holds`,
        });
        if (!back.ok) { failed = `${back.status}${back.reason ? `: ${back.reason}` : ''}`; break; }
      }
      if (failed) { no(`the entry could not be reversed (${failed}).`); continue; }
    }
    const { error } = await sb.from(MONEY_AT_TABLE).delete().eq('id', row.id).eq('company_id', companyId);
    if (error) { no(`its entry WAS put back, but the mark could not be removed (${String(error.message ?? error)}) — press Undo again.`); continue; }
    undone += 1;
  }
  return { ok: true, undone, refused };
}


/** For the marked card payments whose swipe was not on the other company's uploaded reports: look again, and book the
    charges of each one found there (SETTLEAT-<id>-FEE, Dr charges / Cr the link account), so what that company owes
    drops by what its acquirer kept. The rest come back, each in words. */
export async function findMoneyAtCharges(
  sb: Sb, companyId: number, refs: readonly MoneyAtRef[] | null,
): Promise<{ ok: true; found: number; missing: MoneyAtRefusal[] } | Fail> {
  const rows = await loadMoneyAtRows(sb, companyId, refs);
  if (!rows.ok) return rows;
  const pending = [...rows.rows.values()].filter((r) => r.kind === 'card' && r.other_line_id == null);
  if (pending.length === 0) return { ok: true, found: 0, missing: [] };
  const [links, pays, cardAccounts, used] = await Promise.all([
    loadCompanyLinks(sb, companyId),
    readPayments(sb, companyId, pending.map((r) => ({ source: r.payment_source, id: r.payment_id }))),
    loadCardAccounts(sb, companyId),
    paginateAll<Rec>((f, t) => sb.from(MONEY_AT_TABLE).select('other_line_id')
      .eq('company_id', companyId).not('other_line_id', 'is', null).order('id').range(f, t)),
  ]);
  if (!links.ok) return { ok: false, reason: links.reason };
  if (!pays.ok) return pays;
  if (!cardAccounts.ok) return { ok: false, reason: cardAccounts.message };
  if (used.error) return { ok: false, reason: `money another company holds: ${used.error.message}` };
  if (!cardAccounts.feeAccountCode) return { ok: false, reason: cardAccounts.feeProblem ?? 'no charges account is set up' };
  const feeAccountCode = cardAccounts.feeAccountCode;
  const usedLines = new Set((used.data ?? []).map((r) => Number(r.other_line_id)));
  let found = 0;
  const missing: MoneyAtRefusal[] = [];
  for (const row of pending) {
    const ref = { source: row.payment_source, id: row.payment_id };
    const no = (message: string) => { missing.push({ ...ref, docNo: row.doc_no, message: `${row.doc_no ?? 'This payment'}: ${message}` }); };
    const holder = links.links.find((l) => l.companyId === Number(row.other_company_id));
    const pay = pays.facts.get(moneyAtKey(row.payment_source, row.payment_id));
    if (!holder || !pay) { no('the payment or the company holding it is no longer on file.'); continue; }
    const swipe = await findSwipe(sb, holder, companyId, pay, usedLines);
    if (!swipe.ok) { no('why' in swipe ? swipe.why : `${swipe.reason} — nothing was changed`); continue; }
    if (swipe.chargeSen < 0 || swipe.chargeSen >= pay.amountSen) { no(`${holder.name}'s report gives ${fmtSen(pay.amountSen - swipe.chargeSen)} for it, which is no charge a card payment carries.`); continue; }
    const { error: claimErr } = await sb.from(MONEY_AT_TABLE).update({ other_line_id: swipe.line.id, charge_sen: swipe.chargeSen })
      .eq('id', row.id).eq('company_id', companyId).is('other_line_id', null);
    if (claimErr) { no(`the mark could not be updated (${String(claimErr.message ?? claimErr)}).`); continue; }
    if (swipe.chargeSen > 0) {
      const posted = await postJournal(sb, {
        companyId, entryDate: swipe.line.txnDate, sourceType: SETTLEAT, sourceDocNo: settleAtChargeDocNo(row.id),
        narration: `${pay.docNo ?? pay.id}: the charges ${holder.name}'s ${swipe.line.acquirerCode} terminal kept, ${fmtSen(swipe.chargeSen)}`,
        lines: cardAtChargeLines(
          { linkAccountCode: row.link_account_code, feeAccountCode },
          { docNo: pay.docNo ?? pay.id, chargeSen: swipe.chargeSen, holder: holder.name, acquirerCode: swipe.line.acquirerCode, swipeDay: swipe.line.txnDate, ref: swipe.line.ref },
        ),
      });
      if (!posted.ok) {
        await sb.from(MONEY_AT_TABLE).update({ other_line_id: null, charge_sen: 0 }).eq('id', row.id).eq('company_id', companyId);
        no(`the posting gate refused the charges (${posted.status}${posted.reason ? `: ${posted.reason}` : ''}).`);
        continue;
      }
    }
    usedLines.add(swipe.line.id);
    found += 1;
  }
  return { ok: true, found, missing };
}

export type MoneyAtListRow = MoneyAtRef & {
  docNo: string | null; customer: string | null; paidOn: string; method: string; channel: string | null; reference: string | null;
  kind: 'transfer' | 'card'; grossSen: number; chargeSen: number; owedSen: number; chargeKnown: boolean; holder: string; accountCode: string;
  jeNo: string | null; markedBy: string | null; markedAt: string; paidBack: { pvNumber: string; on: string } | null;
};
/** `openSen`: what the payments not paid back yet are owed; `unmatchedReturns`: voucher lines of a transfer back that
    paid none of the payments marked here (money sent beyond them, or for something else). */
export type MoneyAtHolder = {
  companyId: number; code: string; name: string; accountCode: string; accountName: string | null; usable: boolean; balanceSen: number;
  openSen: number; unmatchedReturns: ReturnLine[];
};

/** One line of the voucher a linked company paid this one back with, dated by the bank credit; `remark` is the voucher's own. */
export type ReturnLine = { pvNumber: string; lineNo: number; description: string | null; amountSen: number; on: string; remark: string | null };
export type ClaimForReturn = { key: string; docNo: string | null; owedSen: number };

/** At most this many payments a voucher names are tried in every combination; a voucher naming more waits for a person. */
export const NAMED_FIT_MAX = 16;

const isDocChar = (ch: string | undefined): boolean => ch != null && /[A-Z0-9]/.test(ch);

/** Whether upper-case `words` name the document as a whole number, not as the start or end of a longer one. */
export function namesDocument(words: string, docNo: string): boolean {
  const doc = docNo.toUpperCase();
  if (doc === '') return false;
  for (let at = words.indexOf(doc); at >= 0; at = words.indexOf(doc, at + 1)) {
    if (!isDocChar(words[at - 1]) && !isDocChar(words[at + doc.length])) return true;
  }
  return false;
}

/** The one combination of the open payments `words` name whose owed amounts `sen` pays: alone, or with `creditSen`, the
    money sent earlier for no payment that the other company netted off. Null when none or several combinations fit. */
export function namedFit(
  open: readonly ClaimForReturn[], words: string, sen: number, creditSen: number,
): { claims: ClaimForReturn[]; usesCredit: boolean } | null {
  const upper = words.toUpperCase();
  const named = open.filter((c) => c.docNo != null && namesDocument(upper, c.docNo));
  if (named.length === 0 || named.length > NAMED_FIT_MAX || !(sen > 0)) return null;
  const targets = creditSen > 0 ? [{ sen, usesCredit: false }, { sen: sen + creditSen, usesCredit: true }] : [{ sen, usesCredit: false }];
  let hit: { claims: ClaimForReturn[]; usesCredit: boolean } | null = null;
  for (let mask = 1; mask < 1 << named.length; mask++) {
    let total = 0;
    for (let i = 0; i < named.length; i++) if ((mask & (1 << i)) !== 0) total += named[i]!.owedSen;
    const target = targets.find((t) => t.sen === total);
    if (!target) continue;
    if (hit) return null;
    hit = { claims: named.filter((_, i) => (mask & (1 << i)) !== 0), usesCredit: target.usesCredit };
  }
  return hit;
}

const sumOf = (lines: readonly ReturnLine[]): number => lines.reduce((s, l) => s + l.amountSen, 0);

/** The upper-case words of `text` that could be a document number: letters and digits joined by dashes, with a digit. */
export function documentWordsIn(text: string): string[] {
  return [...new Set(text.toUpperCase().split(/[^A-Z0-9-]+/)
    .map((w) => w.replace(/^-+|-+$/g, '')).filter((w) => w.includes('-') && /\d/.test(w)))];
}

async function ownDocumentsAmong(sb: Sb, companyId: number, words: readonly string[]): Promise<{ ok: true; docs: Set<string> } | Fail> {
  const docs = new Set<string>();
  if (words.length === 0) return { ok: true, docs };
  const [orders, invoices] = await Promise.all([
    chunkIn<Rec>([...words], (b, f, t) => sb.from('mfg_sales_orders').select('doc_no')
      .eq('company_id', companyId).in('doc_no', b).order('doc_no').range(f, t)),
    chunkIn<Rec>([...words], (b, f, t) => sb.from('sales_invoices').select('invoice_number')
      .eq('company_id', companyId).in('invoice_number', b).order('invoice_number').order('id').range(f, t)),
  ]);
  if (orders.error) return { ok: false, reason: `orders a voucher names: ${orders.error.message}` };
  if (invoices.error) return { ok: false, reason: `invoices a voucher names: ${invoices.error.message}` };
  for (const o of orders.data) docs.add(String(o.doc_no ?? '').toUpperCase());
  for (const i of invoices.data) docs.add(String(i.invoice_number ?? '').toUpperCase());
  return { ok: true, docs };
}

/** Which marked payments the transfers back paid. Only a voucher in `ours`, one whose remark or lines name one of this
    company's own orders or invoices, pays any: one naming none (a loan, money sent by mistake, a payment for goods) is
    money on the account a person says the purpose of, never netted off a later transfer back. Each line of the others,
    oldest first, takes the payment whose document it names at the same amount; the lines left take the one payment
    still open at their amount, when only one is. What is then left of a voucher pays the payments its remark and lines
    name, by `namedFit` with `credit`, the money sent earlier for no payment (used up when it fits). `unmatched` is every
    line that paid none. */
export function matchReturns(claims: readonly ClaimForReturn[], lines: readonly ReturnLine[], ours: ReadonlySet<string>): {
  paidBack: Map<string, { pvNumber: string; on: string }>; unmatched: ReturnLine[]; credit: ReturnLine[];
} {
  const open = new Map(claims.map((c) => [c.key, c]));
  const paidBack = new Map<string, { pvNumber: string; on: string }>();
  const take = (c: ClaimForReturn, l: ReturnLine) => { paidBack.set(c.key, { pvNumber: l.pvNumber, on: l.on }); open.delete(c.key); };
  const order = (a: ReturnLine, b: ReturnLine) => a.on.localeCompare(b.on) || a.pvNumber.localeCompare(b.pvNumber) || a.lineNo - b.lineNo;
  const ordered = [...lines].sort(order);
  const elsewhere = ordered.filter((l) => !ours.has(l.pvNumber));
  const left: ReturnLine[] = [];
  for (const l of ordered) {
    if (!ours.has(l.pvNumber)) continue;
    const words = String(l.description ?? '').toUpperCase();
    const named = [...open.values()].find((c) => c.docNo != null && c.owedSen === l.amountSen && words.includes(c.docNo.toUpperCase()));
    if (named) take(named, l); else left.push(l);
  }
  const leftOf = new Map<string, ReturnLine[]>();
  for (const l of left) {
    const same = [...open.values()].filter((c) => c.owedSen === l.amountSen);
    if (same.length === 1) take(same[0]!, l); else leftOf.set(l.pvNumber, [...(leftOf.get(l.pvNumber) ?? []), l]);
  }
  const wordsOf = new Map<string, string[]>();
  for (const l of ordered) wordsOf.set(l.pvNumber, [...(wordsOf.get(l.pvNumber) ?? [l.remark ?? '']), l.description ?? '']);
  let sentBeyond: ReturnLine[] = [];
  for (const [pvNumber, mine] of leftOf) {
    const fit = namedFit([...open.values()], (wordsOf.get(pvNumber) ?? []).join(' '), sumOf(mine), sumOf(sentBeyond));
    if (!fit) { sentBeyond = [...sentBeyond, ...mine]; continue; }
    for (const c of fit.claims) take(c, mine[0]!);
    if (fit.usesCredit) sentBeyond = [];
  }
  return { paidBack, unmatched: [...elsewhere, ...sentBeyond].sort(order), credit: sentBeyond };
}

type Returns = { lines: ReturnLine[]; ours: Set<string> };

async function loadReturns(sb: Sb, companyId: number, links: readonly CompanyLink[]): Promise<{ ok: true; byHolder: Map<number, Returns> } | Fail> {
  const byHolder = new Map<number, Returns>();
  if (links.length === 0) return { ok: true, byHolder };
  const holderOfAccount = new Map(links.map((l) => [l.accountCode, l]));
  const credits = await paginateAll<Rec>((f, t) => sb.from('journal_entry_lines').select('journal_entry_id, account_code')
    .eq('company_id', companyId).in('account_code', [...holderOfAccount.keys()]).gt('credit_sen', 0)
    .order('journal_entry_id').order('line_no').order('id').range(f, t));
  if (credits.error) return { ok: false, reason: `transfers back: ${credits.error.message}` };
  const accountOfJe = new Map<string, string>();
  for (const l of credits.data ?? []) if (!accountOfJe.has(String(l.journal_entry_id))) accountOfJe.set(String(l.journal_entry_id), String(l.account_code));
  if (accountOfJe.size === 0) return { ok: true, byHolder };
  const jes = await chunkIn<Rec>([...accountOfJe.keys()], (b, f, t) => sb.from('journal_entries')
    .select('id, entry_date, narration, reversed, reversed_by_je').eq('company_id', companyId).eq('posted', true)
    .in('id', b).order('id').range(f, t));
  if (jes.error) return { ok: false, reason: `transfer back entries: ${jes.error.message}` };
  const wanted = new Map<number, Map<string, string>>();
  for (const e of jes.data) {
    if (e.reversed === true || e.reversed_by_je != null) continue;
    const holder = holderOfAccount.get(accountOfJe.get(String(e.id)) ?? '');
    if (!holder) continue;
    const nos = wanted.get(holder.companyId) ?? new Map<string, string>();
    for (const no of voucherNumbersIn(String(e.narration ?? ''))) if (!nos.has(no)) nos.set(no, day(e.entry_date));
    wanted.set(holder.companyId, nos);
  }
  for (const [holderId, nos] of wanted) {
    const pvs = await chunkIn<Rec>([...nos.keys()], (b, f, t) => sb.from('payment_vouchers').select('id, pv_number, notes')
      .eq('company_id', holderId).in('pv_number', b).order('id').range(f, t));
    if (pvs.error) return { ok: false, reason: `vouchers paying this company back: ${pvs.error.message}` };
    if (pvs.data.length === 0) continue;
    const pvLines = await chunkIn<Rec>(pvs.data.map((p) => String(p.id)), (b, f, t) => sb.from('payment_voucher_lines')
      .select('pv_id, line_no, description, amount_sen').eq('company_id', holderId).in('pv_id', b).order('pv_id').order('id').range(f, t));
    if (pvLines.error) return { ok: false, reason: `voucher lines paying this company back: ${pvLines.error.message}` };
    const voucherOf = new Map(pvs.data.map((p) => [String(p.id), { pvNumber: String(p.pv_number).toUpperCase(), remark: p.notes == null ? null : String(p.notes) }]));
    const lines: ReturnLine[] = pvLines.data.map((l) => {
      const v = voucherOf.get(String(l.pv_id));
      const pvNumber = v?.pvNumber ?? '';
      return {
        pvNumber, lineNo: Number(l.line_no ?? 0), description: l.description == null ? null : String(l.description),
        amountSen: Number(l.amount_sen ?? 0), on: nos.get(pvNumber) ?? '', remark: v?.remark ?? null,
      };
    });
    const wordsOf = new Map<string, string[]>();
    for (const v of voucherOf.values()) wordsOf.set(v.pvNumber, documentWordsIn(v.remark ?? ''));
    for (const l of lines) wordsOf.set(l.pvNumber, [...(wordsOf.get(l.pvNumber) ?? []), ...documentWordsIn(l.description ?? '')]);
    const own = await ownDocumentsAmong(sb, companyId, [...new Set([...wordsOf.values()].flat())]);
    if (!own.ok) return own;
    const ours = new Set([...wordsOf].filter(([, ws]) => ws.some((w) => own.docs.has(w))).map(([pvNumber]) => pvNumber));
    byHolder.set(holderId, { lines, ours });
  }
  return { ok: true, byHolder };
}

type PaidBack = { pvNumber: string; on: string };
type Standing = {
  paidBack: Map<string, PaidBack>; unmatchedOf: Map<number, ReturnLine[]>; creditOf: Map<number, number>; openOf: Map<number, ClaimForReturn[]>;
};

async function standingOf(
  sb: Sb, companyId: number, links: readonly CompanyLink[], claims: readonly MoneyAtRow[], docOf: (r: MoneyAtRow) => string | null,
): Promise<{ ok: true; standing: Standing } | Fail> {
  const returns = await loadReturns(sb, companyId, links);
  if (!returns.ok) return returns;
  const standing: Standing = { paidBack: new Map(), unmatchedOf: new Map(), creditOf: new Map(), openOf: new Map() };
  for (const l of links) {
    const mine = claims.filter((r) => Number(r.other_company_id) === l.companyId).map((r) => ({
      key: moneyAtKey(r.payment_source, r.payment_id), docNo: docOf(r), owedSen: Number(r.gross_sen) - Number(r.charge_sen),
    }));
    const back = returns.byHolder.get(l.companyId) ?? { lines: [], ours: new Set<string>() };
    const matched = matchReturns(mine, back.lines, back.ours);
    for (const [k, v] of matched.paidBack) standing.paidBack.set(k, v);
    standing.unmatchedOf.set(l.companyId, matched.unmatched);
    standing.creditOf.set(l.companyId, sumOf(matched.credit));
    standing.openOf.set(l.companyId, mine.filter((c) => !matched.paidBack.has(c.key)));
  }
  return { ok: true, standing };
}

/** Every payment of this company whose money another company holds, the last marked first, and where each link account stands. */
export async function listMoneyAt(sb: Sb, companyId: number): Promise<{ ok: true; self: string; rows: MoneyAtListRow[]; holders: MoneyAtHolder[] } | Fail> {
  const [rows, links, me] = await Promise.all([
    loadMoneyAtRows(sb, companyId, null), loadCompanyLinks(sb, companyId),
    sb.schema('public').from('companies').select('id, name').eq('id', companyId).maybeSingle(),
  ]);
  if (!rows.ok) return rows;
  if (!links.ok) return { ok: false, reason: links.reason };
  if (me.error) return { ok: false, reason: `this company: ${me.error.message}` };
  const self = String((me.data as Rec | null)?.name ?? 'this company');
  const claims = [...rows.rows.values()];
  const pays = await readPayments(sb, companyId, claims.map((r) => ({ source: r.payment_source, id: r.payment_id })));
  if (!pays.ok) return pays;
  const accounts = links.links.map((l) => l.accountCode);
  const balances = accounts.length === 0 ? { data: [] as Rec[], error: null } : await sb.from('v_account_balances')
    .select('account_code, total_debit_sen, total_credit_sen').eq('company_id', companyId).in('account_code', accounts);
  if (balances.error) return { ok: false, reason: `account balances: ${balances.error.message}` };
  const balanceOf = new Map(((balances.data ?? []) as Rec[]).map((b) => [String(b.account_code), Number(b.total_debit_sen ?? 0) - Number(b.total_credit_sen ?? 0)]));
  const nameOf = new Map(links.links.map((l) => [l.companyId, l.name]));
  const st = await standingOf(sb, companyId, links.links, claims, (r) => pays.facts.get(moneyAtKey(r.payment_source, r.payment_id))?.docNo ?? r.doc_no);
  if (!st.ok) return st;
  const { paidBack, unmatchedOf } = st.standing;
  const out: MoneyAtListRow[] = [];
  for (const r of claims) {
    const p = pays.facts.get(moneyAtKey(r.payment_source, r.payment_id));
    out.push({
      source: r.payment_source, id: r.payment_id, docNo: p?.docNo ?? r.doc_no, customer: p?.customer ?? null, paidOn: p?.paidOn ?? '',
      method: p?.method ?? '', channel: p?.channel ?? null, reference: p?.approvalCode ?? null, kind: r.kind,
      grossSen: Number(r.gross_sen), chargeSen: Number(r.charge_sen), owedSen: Number(r.gross_sen) - Number(r.charge_sen),
      chargeKnown: r.kind === 'transfer' || r.other_line_id != null,
      holder: nameOf.get(Number(r.other_company_id)) ?? String(r.other_company_id), accountCode: r.link_account_code,
      jeNo: r.je_no, markedBy: r.created_by, markedAt: r.created_at,
      paidBack: paidBack.get(moneyAtKey(r.payment_source, r.payment_id)) ?? null,
    });
  }
  out.sort((a, b) => b.markedAt.localeCompare(a.markedAt) || (a.docNo ?? '').localeCompare(b.docNo ?? ''));
  return {
    ok: true,
    self,
    rows: out,
    holders: links.links.map((l) => ({
      ...l, balanceSen: balanceOf.get(l.accountCode) ?? 0,
      openSen: out.filter((r) => r.accountCode === l.accountCode && r.paidBack === null).reduce((sum, r) => sum + r.owedSen, 0),
      unmatchedReturns: unmatchedOf.get(l.companyId) ?? [],
    })),
  };
}


/** Book every OPEN money-in line of these statements that is a linked company's transfer back. A closed month, or
    anything a write refuses, is left for a person and named in `left`. */
export async function bookCompanyTransfers(
  sb: Sb, companyId: number, scope: { statementIds: readonly number[] },
): Promise<{ ok: true; matched: number; jeNos: string[]; left: string[] } | Fail> {
  const done = { matched: 0, jeNos: [] as string[], left: [] as string[] };
  if (scope.statementIds.length === 0) return { ok: true, ...done };
  const links = await loadCompanyLinks(sb, companyId);
  if (!links.ok) return { ok: false, reason: links.reason };
  const usable = links.links.filter((l) => l.usable);
  if (usable.length === 0) return { ok: true, ...done };

  const [theirsRes, stmts, linesRes] = await Promise.all([
    sb.from('acc_company_links').select('company_id, account_code').in('company_id', usable.map((l) => l.companyId)).eq('other_company_id', companyId),
    chunkIn<Rec, number>([...scope.statementIds], (b, f, t) => sb.from('acc_bank_statements').select('id, account_code')
      .eq('company_id', companyId).in('id', b).order('id').range(f, t)),
    chunkIn<Rec, number>([...scope.statementIds], (b, f, t) => sb.from('acc_bank_statement_lines')
      .select('id, statement_id, booked_on, description, reference, amount_sen, state').eq('company_id', companyId)
      .in('statement_id', b).eq('state', 'OPEN').order('id').range(f, t)),
  ]);
  if (theirsRes.error) return { ok: false, reason: `the other companies' accounts for this one: ${theirsRes.error.message}` };
  if (stmts.error) return { ok: false, reason: `bank statements: ${stmts.error.message}` };
  if (linesRes.error) return { ok: false, reason: `bank lines: ${linesRes.error.message}` };
  const theirAccountFor = new Map(((theirsRes.data ?? []) as Rec[]).map((r) => [Number(r.company_id), String(r.account_code)]));
  const accountOf = new Map(stmts.data.map((s) => [Number(s.id), String(s.account_code ?? '')]));
  const words = (l: Rec) => `${String(l.description ?? '')} ${String(l.reference ?? '')}`;
  const lines = linesRes.data.filter((l) => Number(l.amount_sen) > 0 && voucherNumbersIn(words(l)).length > 0);
  if (lines.length === 0) return { ok: true, ...done };

  const named = [...new Set(lines.flatMap((l) => voucherNumbersIn(words(l))))];
  const read: Array<Omit<VoucherFact, 'namesOurs'>> = [];
  for (const link of usable) {
    if (!theirAccountFor.has(link.companyId)) continue;
    const pvs = await chunkIn<Rec>(named, (b, f, t) => sb.from('payment_vouchers').select('id, pv_number, status, total_sen, notes')
      .eq('company_id', link.companyId).in('pv_number', b).order('id').range(f, t));
    if (pvs.error) return { ok: false, reason: `${link.name}'s vouchers: ${pvs.error.message}` };
    if (pvs.data.length === 0) continue;
    const pvLines = await chunkIn<Rec>(pvs.data.map((p) => String(p.id)), (b, f, t) => sb.from('payment_voucher_lines')
      .select('pv_id, debit_account_code, description').eq('company_id', link.companyId).in('pv_id', b).order('pv_id').order('id').range(f, t));
    if (pvLines.error) return { ok: false, reason: `${link.name}'s voucher lines: ${pvLines.error.message}` };
    for (const p of pvs.data) {
      const mine = pvLines.data.filter((x) => String(x.pv_id) === String(p.id));
      read.push({
        companyId: link.companyId, pvNumber: String(p.pv_number ?? '').toUpperCase(), status: String(p.status ?? ''), totalSen: Number(p.total_sen ?? 0),
        debitAccounts: mine.map((x) => String(x.debit_account_code ?? '')),
        words: [p.notes, ...mine.map((x) => x.description)].map((w) => String(w ?? '')).join(' '),
      });
    }
  }
  if (read.length === 0) return { ok: true, ...done };
  const own = await ownDocumentsAmong(sb, companyId, [...new Set(read.flatMap((v) => documentWordsIn(v.words)))]);
  if (!own.ok) return own;
  const vouchers: VoucherFact[] = read.map((v) => ({ ...v, namesOurs: documentWordsIn(v.words).some((w) => own.docs.has(w)) }));

  const needsFit = (v: VoucherFact): boolean => v.debitAccounts.length === 0 || v.debitAccounts.some((a) => a !== theirAccountFor.get(v.companyId));
  let fitState: FitState | null = null;

  for (const l of lines) {
    const namedHere = new Set(voucherNumbersIn(words(l)));
    if (fitState === null && vouchers.some((v) => namedHere.has(v.pvNumber) && v.namesOurs && needsFit(v))) {
      const loaded = await fitStateOf(sb, companyId, links.links);
      if (!loaded.ok) return loaded;
      fitState = loaded.state;
    }
    const state: FitState | null = fitState;
    const paysNamed = (v: VoucherFact): boolean => state !== null
      && namedFit(state.openOf.get(v.companyId) ?? [], v.words, v.totalSen, state.creditOf.get(v.companyId) ?? 0) !== null;
    const decided = companyTransferOf({ amountSen: Number(l.amount_sen), words: words(l) }, vouchers, theirAccountFor, paysNamed);
    if (!decided.ok) continue;
    const holder = usable.find((u) => u.companyId === decided.voucher.companyId)!;
    const bankAccountCode = accountOf.get(Number(l.statement_id)) ?? '';
    const lineId = Number(l.id);
    const where = `line ${lineId} (${decided.voucher.pvNumber})`;
    if (!bankAccountCode) { done.left.push(`${where}: its statement names no bank account`); continue; }
    const lock = await loadLiveMonthLock(sb, companyId, bankAccountCode, lockMonthOf(day(l.booked_on)));
    if (!lock.ok) { done.left.push(`${where}: the month lock could not be read (${lock.reason})`); continue; }
    if (lock.lock) { done.left.push(`${where}: ${bankAccountCode} ${lock.lock.month} is closed`); continue; }
    const booked = await bookOne(sb, companyId, { lineId, bookedOn: day(l.booked_on), amountSen: Number(l.amount_sen), bankAccountCode }, holder, decided.voucher.pvNumber);
    if (!booked.ok) { done.left.push(`${where}: ${booked.reason}`); continue; }
    done.matched += 1;
    done.jeNos.push(booked.jeNo);
    fitState = null;
  }
  return { ok: true, ...done };
}

type FitState = { openOf: Map<number, ClaimForReturn[]>; creditOf: Map<number, number> };

async function fitStateOf(sb: Sb, companyId: number, links: readonly CompanyLink[]): Promise<{ ok: true; state: FitState } | Fail> {
  const rows = await loadMoneyAtRows(sb, companyId, null);
  if (!rows.ok) return rows;
  const claims = [...rows.rows.values()];
  const pays = await readPayments(sb, companyId, claims.map((r) => ({ source: r.payment_source, id: r.payment_id })));
  if (!pays.ok) return pays;
  const st = await standingOf(sb, companyId, links, claims, (r) => pays.facts.get(moneyAtKey(r.payment_source, r.payment_id))?.docNo ?? r.doc_no);
  if (!st.ok) return st;
  return { ok: true, state: { openOf: st.standing.openOf, creditOf: st.standing.creditOf } };
}

async function bookOne(
  sb: Sb, companyId: number, line: { lineId: number; bookedOn: string; amountSen: number; bankAccountCode: string },
  holder: CompanyLink, voucherNo: string,
): Promise<{ ok: true; jeNo: string } | Fail> {
  const sourceDocNo = companyInDocNo(line.lineId);
  const posted = await postJournal(sb, {
    companyId, entryDate: line.bookedOn, sourceType: COMPANYIN, sourceDocNo,
    narration: `Money from ${holder.name} — ${voucherNo}, to ${holder.accountCode}`,
    lines: companyInLines({ bankAccountCode: line.bankAccountCode, linkAccountCode: holder.accountCode }, { amountSen: line.amountSen, from: holder.name, voucherNo }),
  });
  if (!posted.ok) return { ok: false, reason: `the posting gate refused the entry (${posted.status}${posted.reason ? `: ${posted.reason}` : ''})` };
  const takeBack = async (why: string): Promise<Fail> => {
    await sb.from('acc_bank_statement_matches').delete().eq('company_id', companyId).eq('bank_line_id', line.lineId).eq('je_no', posted.jeNo);
    await reverseJournal(sb, { sourceType: COMPANYIN, sourceDocNo, companyId, onOriginalDate: true, narration: (o) => `Reversal of ${o.je_no} — ${why}` });
    return { ok: false, reason: `${why}; the entry was taken back` };
  };
  const { error: matchErr } = await sb.from('acc_bank_statement_matches')
    .insert({ bank_line_id: line.lineId, company_id: companyId, je_no: posted.jeNo, amount_sen: line.amountSen, match_reason: 'ref' });
  if (matchErr) return takeBack(`the match could not be saved (${String(matchErr.message ?? matchErr)})`);
  const { data: upd, error: upErr } = await sb.from('acc_bank_statement_lines')
    .update({ state: 'POSTED', posted_je_no: posted.jeNo, posted_je_id: posted.jeId, updated_at: new Date().toISOString() })
    .eq('id', line.lineId).eq('company_id', companyId).eq('state', 'OPEN').select('id');
  if (upErr) return takeBack(`the movement could not be marked matched (${String(upErr.message ?? upErr)})`);
  if (((upd ?? []) as unknown[]).length !== 1) return takeBack('the movement was taken by someone else just now');
  return { ok: true, jeNo: posted.jeNo };
}

/** The bank line's Undo: its COMPANYIN journal reversed, if it has one. Nothing to reverse is no failure. */
export async function undoCompanyTransfer(sb: Sb, companyId: number, lineId: number): Promise<{ ok: true } | Fail> {
  const back = await reverseJournal(sb, {
    sourceType: COMPANYIN, sourceDocNo: companyInDocNo(lineId), companyId, onOriginalDate: true,
    narration: (o) => `Reversal of ${o.je_no} — the transfer goes back to waiting on the bank`,
  });
  if (!back.ok) return { ok: false, reason: back.reason ?? back.status };
  return { ok: true };
}

