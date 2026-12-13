// ----------------------------------------------------------------------------
// customer-deposits — money a customer paid before there is an order (owner
// 2026-12-01, on a 10% lock-promo transfer whose order comes in December:
// 「我要一劳永逸的功能，因为往后会越来越多 … 我这边record journal，然后当开订单时，
// sales man 会key-in 这个amount。我这边verify从定金转，而不是他们去选」, then
// 「用订金户口」).
//
// Finance records the money on Bank Recon with Record journal: Dr the bank /
// Cr the deposit account (role CUSTOMER_DEPOSITS, 400-0001). When the order is
// opened the salesperson keys the amount as an ordinary transfer; it reaches no
// bank line, so it waits on Payments not matched yet, and Finance, not the
// salesperson, says it came from the deposit. Then, per payment:
//   - its official receipt turns formal on the deposit's bank while the receipt
//     still sits on a bank, so no later Confirm money can move it again;
//   - it is CLAIMED for the deposit's bank movement (scm.acc_bank_card_
//     settlements, je_no = the deposit's entry, the account it came off kept
//     for Undo), so it is settled everywhere, as a cash voucher's payments are;
//   - its receipt is booked again onto the deposit account (the rebank pattern,
//     acc/receipt-rebank: the old entry reversed on its own date, so no reader
//     sees the pair): Dr deposit / Cr AR, and the bank is not debited twice.
// A deposit takes payments up to what it holds. Undo books each receipt back
// where it came from and lets the claims go; undoing the deposit's bank match is
// refused while payments use it (acc/bank-card-settle undoCardSettlement).
// ----------------------------------------------------------------------------

import { resolveRoles } from './rules';
import { readMoneyIntoBank, type CashVoucher, type VoucherPayment } from './cash-voucher-links';
import { BANK_CARD_TABLE } from './bank-card-settled';
import type { CardPaymentRef, CardRefusal } from './bank-card-settle';
import { loadSettledKeysFor } from './settled-keys';
import { loadPreviousKeys } from './previous-payments';
import { moveReceipts, transferMoveFor } from './receipt-rebank';
import type { RebankTx } from './rebank-transaction';
import { formaliseReceiptsForSettlement } from './receipts';
import { companyCodeById } from '../scm/lib/doc-no';
import { chunkIn, paginateAll } from '../scm/lib/paginate-all';
import { fmtSen } from '../scm/shared/format';

type Sb = Parameters<typeof resolveRoles>[0];
type Row = Record<string, unknown>;
type Fail = { ok: false; reason: string };
type Pay = { source: CardPaymentRef['source']; id: string; docNo: string | null; method: string; amountSen: number };

const refuse = (httpStatus: CardRefusal['httpStatus'], status: string, message: string): CardRefusal => ({ ok: false, httpStatus, status, message });
const failedRead = (what: string, reason: string): CardRefusal => refuse(500, 'load_failed', `${what} could not be read (${reason}), so nothing was changed. Try again.`);
const none = { data: [] as Row[], error: null, truncated: false };
const METHOD_WORDS: Record<string, string> = { cash: 'cash', merchant: 'card', installment: 'instalment', transfer: 'transfer', voucher: 'voucher' };
const FORMAL_OK = new Set(['formalised', 'already_formal', 'no_receipt']);

/** What the account holds in the books: its posted credits less its posted debits, a reversal netting its original. */
export async function depositAccountHolds(sb: Sb, companyId: number, account: string): Promise<{ ok: true; sen: number } | Fail> {
  const legs = await paginateAll<Row>((f, t) => sb.from('journal_entry_lines').select('journal_entry_id, debit_sen, credit_sen')
    .eq('company_id', companyId).eq('account_code', account).order('id').range(f, t));
  if (legs.error) return { ok: false, reason: `lines on ${account}: ${legs.error.message}` };
  const rows = legs.data ?? [];
  const ids = [...new Set(rows.map((l) => String(l.journal_entry_id)))];
  if (ids.length === 0) return { ok: true, sen: 0 };
  const jes = await chunkIn<Row>(ids, (b, f, t) => sb.from('journal_entries').select('id, posted')
    .eq('company_id', companyId).in('id', b).order('id').range(f, t));
  if (jes.error) return { ok: false, reason: `entries on ${account}: ${jes.error.message}` };
  const posted = new Set(jes.data.filter((e) => e.posted === true).map((e) => String(e.id)));
  return { ok: true, sen: rows.filter((l) => posted.has(String(l.journal_entry_id))).reduce((s, l) => s + Number(l.credit_sen ?? 0) - Number(l.debit_sen ?? 0), 0) };
}

/** Every customer deposit on the deposit account, newest first, with the payments that used it. */
export async function listCustomerDeposits(sb: Sb, companyId: number): Promise<{ ok: true; account: string; deposits: CashVoucher[] } | Fail> {
  const account = (await resolveRoles(sb, companyId)).CUSTOMER_DEPOSITS;
  const got = await readMoneyIntoBank(sb, companyId, account);
  if (!got.ok) return got;
  return { ok: true, account, deposits: got.vouchers };
}

async function readPayments(sb: Sb, companyId: number, refs: readonly CardPaymentRef[]): Promise<{ ok: true; pays: Map<string, Pay> } | Fail> {
  const idsOf = (source: CardPaymentRef['source']) => [...new Set(refs.filter((r) => r.source === source).map((r) => r.id))];
  const soIds = idsOf('SOPAY');
  const siIds = idsOf('SIPAY');
  const [so, si] = await Promise.all([
    soIds.length === 0 ? none : chunkIn<Row>(soIds, (b, f, t) => sb.from('mfg_sales_order_payments')
      .select('id, so_doc_no, amount_sen, method').eq('company_id', companyId).in('id', b).order('id').range(f, t)),
    siIds.length === 0 ? none : chunkIn<Row>(siIds, (b, f, t) => sb.from('sales_invoice_payments')
      .select('id, sales_invoice_id, amount_sen, method').eq('company_id', companyId).in('id', b).order('id').range(f, t)),
  ]);
  if (so.error) return { ok: false, reason: `order payments: ${so.error.message}` };
  if (si.error) return { ok: false, reason: `invoice payments: ${si.error.message}` };
  const invoiceIds = [...new Set(si.data.map((r) => String(r.sales_invoice_id ?? '')).filter(Boolean))];
  const inv = invoiceIds.length === 0 ? none : await chunkIn<Row>(invoiceIds, (b, f, t) => sb.from('sales_invoices')
    .select('id, invoice_number').eq('company_id', companyId).in('id', b).order('id').range(f, t));
  if (inv.error) return { ok: false, reason: `invoices: ${inv.error.message}` };
  const invoiceNo = new Map(inv.data.map((r) => [String(r.id), String(r.invoice_number ?? r.id)]));
  const pays = new Map<string, Pay>();
  const fact = (source: Pay['source'], r: Row, docNo: string | null): Pay => ({
    source, id: String(r.id), docNo, method: String(r.method ?? ''), amountSen: Number(r.amount_sen ?? 0),
  });
  for (const r of so.data) pays.set(`SOPAY:${String(r.id)}`, fact('SOPAY', r, r.so_doc_no == null ? null : String(r.so_doc_no)));
  for (const r of si.data) pays.set(`SIPAY:${String(r.id)}`, fact('SIPAY', r, invoiceNo.get(String(r.sales_invoice_id ?? '')) ?? null));
  return { ok: true, pays };
}

export async function useCustomerDeposit(sb: Sb, companyId: number, input: {
  jeNo: string; payments: CardPaymentRef[]; actor: string | null; tx: RebankTx | null;
}): Promise<{ ok: true; used: VoucherPayment[]; deposit: CashVoucher } | CardRefusal> {
  const listed = await listCustomerDeposits(sb, companyId);
  if (!listed.ok) return failedRead('The customer deposits', listed.reason);
  const { account } = listed;
  const d = listed.deposits.find((x) => x.jeNo === input.jeNo);
  if (!d) return refuse(404, 'deposit_not_found', `${input.jeNo} is not a customer deposit on ${account}. Refresh the list.`);
  if (d.problem !== null || d.bankLineId === null || d.bankedOn === null) {
    return refuse(409, 'deposit_not_banked', `${d.docNo}: ${d.problem ?? 'its bank movement could not be found.'}`);
  }

  const refs = [...new Map(input.payments.map((r) => [`${r.source}:${r.id}`, r])).values()];
  const [read, settled, previous] = await Promise.all([
    readPayments(sb, companyId, refs),
    loadSettledKeysFor(sb, companyId, refs),
    loadPreviousKeys(sb, companyId),
  ]);
  if (!read.ok) return failedRead('The payments', read.reason);
  if (!settled.ok) return failedRead('The payments already matched', settled.reason);
  if (!previous.ok) return failedRead('The previous records', previous.reason);
  const pays: Pay[] = [];
  for (const ref of refs) {
    const key = `${ref.source}:${ref.id}`;
    const p = read.pays.get(key);
    if (!p) return refuse(404, 'payment_not_found', `Payment ${ref.id} is not in this company's books. Refresh the list.`);
    const name = p.docNo ?? p.id;
    if (p.method !== 'transfer') {
      return refuse(409, 'not_transfer', `${name} is keyed as ${METHOD_WORDS[p.method] ?? p.method} — a deposit is taken by a payment keyed as a bank transfer. Change its method first.`);
    }
    if (settled.keys.has(key)) return refuse(409, 'payment_already_settled', `${name} is matched already — on a merchant report, a bank movement or another company's account. Refresh the list.`);
    if (previous.keys.has(key)) return refuse(409, 'previous_record', `${name} is marked a previous record — it is in no reconciliation.`);
    const plan = await transferMoveFor(sb, companyId, { source: p.source, paymentId: p.id }, account);
    if (!plan.ok) return failedRead(`${name}'s entry`, plan.reason);
    if (!plan.move) return refuse(409, 'no_receipt_entry', `${name} has no live entry on a bank to move onto ${account}. Book the payment first.`);
    if (plan.move.blocked) return refuse(409, 'payment_reconciled', `${name}: ${plan.move.blocked}.`);
    pays.push(p);
  }
  const addSen = pays.reduce((s, p) => s + p.amountSen, 0);
  const over = (usedSen: number): CardRefusal => refuse(409, 'over_deposit',
    `The ticked payments come to ${fmtSen(addSen)}, but ${d.docNo} holds ${fmtSen(d.cashSen)}`
    + `${usedSen > 0 ? ` and ${fmtSen(usedSen)} of it is used already` : ''} — untick what this deposit did not pay.`);
  if (d.linkedSen + addSen > d.cashSen) return over(d.linkedSen);

  const code = await companyCodeById(sb, companyId);
  if (code) {
    const formal = await formaliseReceiptsForSettlement(sb, companyId, code, pays.map((p) => ({ source: p.source, id: p.id })), d.bankAccountCode, input.actor);
    const stuck = formal.find((f) => !FORMAL_OK.has(f.outcome));
    if (stuck) {
      const name = pays.find((p) => p.id === stuck.paymentId)?.docNo ?? stuck.paymentId;
      return refuse(409, 'receipt_not_confirmed', `${name}'s official receipt could not be confirmed on ${d.bankAccountCode} (${stuck.outcome}), so nothing was moved.`);
    }
  }

  const done: Array<{ p: Pay; claimId: number; from: string }> = [];
  const dropClaim = async (id: number) => { await sb.from(BANK_CARD_TABLE).delete().eq('company_id', companyId).eq('id', id); };
  const takeBack = async () => {
    for (const x of [...done].reverse()) {
      await moveReceipts(sb, companyId, [{ source: x.p.source, paymentId: x.p.id }], x.from, input.tx);
      await dropClaim(x.claimId);
    }
  };
  for (const p of pays) {
    const name = p.docNo ?? p.id;
    const item = { source: p.source, paymentId: p.id };
    const plan = await transferMoveFor(sb, companyId, item, account);
    if (!plan.ok || !plan.move || plan.move.blocked) {
      await takeBack();
      return refuse(409, 'payment_reconciled', `${name}: ${plan.ok ? plan.move?.blocked ?? 'its entry moved meanwhile' : plan.reason} — nothing was kept.`);
    }
    const from = plan.move.fromAccount;
    const { data: claimed, error: claimErr } = await sb.from(BANK_CARD_TABLE).insert([{
      company_id: companyId, bank_line_id: d.bankLineId, payment_source: p.source, payment_id: p.id, doc_no: p.docNo,
      gross_sen: p.amountSen, clearing_account_code: from, received_on: d.bankedOn, je_no: d.jeNo, created_by: input.actor,
    }]).select('id');
    const claimId = Number(((Array.isArray(claimed) ? claimed : []) as Array<{ id: number }>)[0]?.id ?? NaN);
    if (claimErr || !Number.isFinite(claimId)) {
      if (!claimErr) await sb.from(BANK_CARD_TABLE).delete().eq('company_id', companyId).eq('je_no', d.jeNo).eq('payment_source', p.source).eq('payment_id', p.id);
      await takeBack();
      const message = String(claimErr?.message ?? 'the claim did not report back');
      if (String(claimErr?.code ?? '') === '23505' || /duplicate key|payment_on_merchant_report/i.test(message)) {
        return refuse(409, 'payment_already_settled', `${name} was just taken by a merchant report or a bank movement. Refresh the list.`);
      }
      if (/payment_at_other_company/i.test(message)) return refuse(409, 'payment_at_other_company', `${name} is marked as money another company holds — undo that first.`);
      return refuse(500, 'save_failed', message);
    }
    const moved = await moveReceipts(sb, companyId, [item], account, input.tx);
    const out = moved.ok ? moved.results[0] : null;
    if (!out || out.status !== 'moved') {
      await dropClaim(claimId);
      await takeBack();
      return refuse(409, 'not_moved', `${name}: ${moved.ok ? out?.reason ?? 'the receipt did not move' : moved.reason} — nothing was kept.`);
    }
    done.push({ p, claimId, from });
  }

  const { data: nowRaw, error: nowErr } = await sb.from(BANK_CARD_TABLE).select('gross_sen').eq('company_id', companyId).eq('je_no', d.jeNo);
  if (nowErr) {
    await takeBack();
    return failedRead('The payments just put on the deposit', String(nowErr.message ?? nowErr));
  }
  const nowSen = ((Array.isArray(nowRaw) ? nowRaw : []) as Array<{ gross_sen: number }>).reduce((s, r) => s + Number(r.gross_sen), 0);
  if (nowSen > d.cashSen) {
    await takeBack();
    return over(nowSen - addSen);
  }
  const used = pays.map((p): VoucherPayment => ({ source: p.source, id: p.id, docNo: p.docNo, amountSen: p.amountSen }));
  const linked = [...d.linked, ...used];
  return { ok: true, used, deposit: { ...d, linked, linkedSen: linked.reduce((s, x) => s + x.amountSen, 0) } };
}

/** Every payment that used the deposit goes back where it came from, on Payments not matched yet. */
export async function undoCustomerDeposit(sb: Sb, companyId: number, input: { jeNo: string; tx: RebankTx | null }): Promise<
  { ok: true; undone: number } | CardRefusal
> {
  const listed = await listCustomerDeposits(sb, companyId);
  if (!listed.ok) return failedRead('The customer deposits', listed.reason);
  if (!listed.deposits.some((x) => x.jeNo === input.jeNo)) {
    return refuse(404, 'deposit_not_found', `${input.jeNo} is not a customer deposit on ${listed.account}. Refresh the list.`);
  }
  const { data: rowsRaw, error } = await sb.from(BANK_CARD_TABLE).select('id, payment_source, payment_id, doc_no, clearing_account_code')
    .eq('company_id', companyId).eq('je_no', input.jeNo).order('id');
  if (error) return failedRead('The payments on the deposit', String(error.message ?? error));
  const rows = (Array.isArray(rowsRaw) ? rowsRaw : []) as Array<{ id: number; payment_source: CardPaymentRef['source']; payment_id: string; doc_no: string | null; clearing_account_code: string }>;
  let undone = 0;
  for (const r of rows) {
    const name = r.doc_no ?? r.payment_id;
    const item = { source: r.payment_source, paymentId: String(r.payment_id) };
    const plan = await transferMoveFor(sb, companyId, item, r.clearing_account_code);
    if (!plan.ok) return failedRead(`${name}'s entry`, plan.reason);
    if (plan.move?.blocked) return refuse(409, 'payment_reconciled', `${name}: ${plan.move.blocked}. ${undone} put back before it.`);
    if (plan.move) {
      const moved = await moveReceipts(sb, companyId, [item], r.clearing_account_code, input.tx);
      const out = moved.ok ? moved.results[0] : null;
      if (!out || out.status !== 'moved') {
        return refuse(409, 'not_moved', `${name}: ${moved.ok ? out?.reason ?? 'the receipt did not move back' : moved.reason}. ${undone} put back before it.`);
      }
    }
    const { error: delErr } = await sb.from(BANK_CARD_TABLE).delete().eq('company_id', companyId).eq('id', r.id);
    if (delErr) return refuse(500, 'save_failed', `${name}'s receipt is back on ${r.clearing_account_code}, but its claim stayed (${String(delErr.message ?? delErr)}) — press Undo again.`);
    undone += 1;
  }
  return { ok: true, undone };
}
