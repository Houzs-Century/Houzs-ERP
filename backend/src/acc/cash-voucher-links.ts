// ----------------------------------------------------------------------------
// cash-voucher-links — the cash payments a cash-to-bank voucher banked (owner
// 2026-11-30, on one June voucher banking two orders' cash in one deposit:
// 「钱已经进银行为什还会再列表？」, then 「要，做这个功能」).
//
// A voucher moving cash to a bank (Cr the cash account, Dr the bank) that Bank
// Recon matched to the bank's own movement banked that cash already, as one sum:
// nothing said whose cash it was, so those payments stayed on Payments not
// matched yet. Linking says it. Each payment is CLAIMED for the movement the
// voucher is matched to (scm.acc_bank_card_settlements, je_no = the voucher's
// entry), as a credit taking cash in directly claims it, so the payment is
// settled everywhere: off the lists, locked against edits. Nothing is posted —
// the voucher moved the money.
//
// What links, each refusal said in words:
//   - the voucher: this company's, posted, not reversed, crediting the cash
//     account and debiting a bank, matched to that bank's movement;
//   - each payment: read as a credit taking cash in reads it (acc/bank-card-
//     settle readCards), and cash;
//   - with what is linked already, no more than the voucher banked.
// Unlink lets the claims go; so does undoing the movement's match in Bank Recon,
// as for every take-in. Neither touches a movement or an entry, so a closed bank
// month refuses neither (the owner's first voucher is in a closed June).
// ----------------------------------------------------------------------------

import { resolveRoles } from './rules';
import { BANK_CARD_TABLE } from './bank-card-settled';
import { SETTLECARD, loadCardAccounts, readCards, type CardPaymentRef, type CardRefusal } from './bank-card-settle';
import { chunkIn, paginateAll } from '../scm/lib/paginate-all';
import { fmtSen } from '../scm/shared/format';

type Sb = Parameters<typeof resolveRoles>[0];
type Row = Record<string, unknown>;
type Fail = { ok: false; reason: string };

export type VoucherPayment = { source: 'SOPAY' | 'SIPAY'; id: string; docNo: string | null; amountSen: number };

/** One voucher moving cash into a bank. `docNo` is its own number, else its entry's; `bankedOn` and
    `bankLineId` are the bank's movement it is matched to (null while none is); `problem` says why it
    takes no payments now, or is null. */
export type CashVoucher = {
  jeNo: string;
  docNo: string;
  date: string;
  narration: string | null;
  bankAccountCode: string;
  bankedOn: string | null;
  cashSen: number;
  linkedSen: number;
  linked: VoucherPayment[];
  bankLineId: number | null;
  problem: string | null;
};

const refuse = (httpStatus: CardRefusal['httpStatus'], status: string, message: string): CardRefusal => ({ ok: false, httpStatus, status, message });
const failedRead = (what: string, reason: string): CardRefusal => refuse(500, 'load_failed', `${what} could not be read (${reason}), so nothing was changed. Try again.`);
const none = { data: [] as Row[], error: null, truncated: false };
const sumOf = (xs: ReadonlyArray<{ amountSen: number }>): number => xs.reduce((s, x) => s + x.amountSen, 0);
const takeInOrReversal = (sourceType: string): boolean => sourceType === SETTLECARD || sourceType.endsWith('_REVERSAL');

/** Entries that moved money off `account` into a bank and are matched to that bank's movement, newest first,
    with the payments claimed against each: cash vouchers off the cash account here, customer deposits off
    the deposit account (acc/customer-deposits). */
export async function readMoneyIntoBank(sb: Sb, companyId: number, account: string): Promise<{ ok: true; vouchers: CashVoucher[] } | Fail> {
  const [credits, statements] = await Promise.all([
    paginateAll<Row>((f, t) => sb.from('journal_entry_lines').select('journal_entry_id')
      .eq('company_id', companyId).eq('account_code', account).gt('credit_sen', 0).order('id').range(f, t)),
    paginateAll<Row>((f, t) => sb.from('acc_bank_statements').select('id, account_code')
      .eq('company_id', companyId).order('id').range(f, t)),
  ]);
  if (credits.error) return { ok: false, reason: `entries taking money off ${account}: ${credits.error.message}` };
  if (statements.error) return { ok: false, reason: `bank statements: ${statements.error.message}` };
  const accountOf = new Map((statements.data ?? []).map((s) => [Number(s.id), String(s.account_code)]));
  const banks = new Set(accountOf.values());
  const jeIds = [...new Set((credits.data ?? []).map((l) => String(l.journal_entry_id)))];
  if (jeIds.length === 0 || banks.size === 0) return { ok: true, vouchers: [] };

  const jes = await chunkIn<Row>(jeIds, (b, f, t) => sb.from('journal_entries')
    .select('id, je_no, entry_date, source_type, source_doc_no, narration, reversed')
    .eq('company_id', companyId).eq('posted', true).in('id', b).order('id').range(f, t));
  if (jes.error) return { ok: false, reason: `entries: ${jes.error.message}` };
  const kept = jes.data.filter((e) => !takeInOrReversal(String(e.source_type)));
  if (kept.length === 0) return { ok: true, vouchers: [] };
  const jeNos = kept.map((e) => String(e.je_no));
  const [legs, matches, claims] = await Promise.all([
    chunkIn<Row>(kept.map((e) => String(e.id)), (b, f, t) => sb.from('journal_entry_lines')
      .select('journal_entry_id, account_code, debit_sen, credit_sen').eq('company_id', companyId).in('journal_entry_id', b).order('id').range(f, t)),
    chunkIn<Row>(jeNos, (b, f, t) => sb.from('acc_bank_statement_matches')
      .select('bank_line_id, je_no').eq('company_id', companyId).in('je_no', b).order('id').range(f, t)),
    chunkIn<Row>(jeNos, (b, f, t) => sb.from(BANK_CARD_TABLE)
      .select('payment_source, payment_id, doc_no, gross_sen, je_no').eq('company_id', companyId).in('je_no', b).order('id').range(f, t)),
  ]);
  if (legs.error) return { ok: false, reason: `entry lines: ${legs.error.message}` };
  if (matches.error) return { ok: false, reason: `bank matches: ${matches.error.message}` };
  if (claims.error) return { ok: false, reason: `linked payments: ${claims.error.message}` };
  const lineIds = [...new Set(matches.data.map((m) => String(m.bank_line_id)))];
  const lines = lineIds.length === 0 ? none : await chunkIn<Row>(lineIds, (b, f, t) => sb.from('acc_bank_statement_lines')
    .select('id, statement_id, booked_on, state').eq('company_id', companyId).in('id', b).order('id').range(f, t));
  if (lines.error) return { ok: false, reason: `bank movements: ${lines.error.message}` };
  const lineOf = new Map(lines.data.map((l) => [Number(l.id), l]));

  const vouchers: CashVoucher[] = [];
  for (const e of kept) {
    const jeNo = String(e.je_no);
    const mine = legs.data.filter((l) => String(l.journal_entry_id) === String(e.id));
    const cashSen = mine.filter((l) => String(l.account_code) === account)
      .reduce((s, l) => s + Number(l.credit_sen ?? 0) - Number(l.debit_sen ?? 0), 0);
    const bank = mine.find((l) => Number(l.debit_sen ?? 0) > 0 && banks.has(String(l.account_code)));
    const linked: VoucherPayment[] = claims.data.filter((c) => String(c.je_no) === jeNo).map((c) => ({
      source: String(c.payment_source) as VoucherPayment['source'], id: String(c.payment_id),
      docNo: c.doc_no == null ? null : String(c.doc_no), amountSen: Number(c.gross_sen ?? 0),
    }));
    if ((!bank || cashSen <= 0) && linked.length === 0) continue;
    if (e.reversed === true && linked.length === 0) continue;
    const bankAccountCode = bank ? String(bank.account_code) : '';
    const moves = matches.data.filter((m) => String(m.je_no) === jeNo)
      .map((m) => lineOf.get(Number(m.bank_line_id)))
      .filter((l): l is Row => l != null && String(l.state) === 'POSTED' && accountOf.get(Number(l.statement_id)) === bankAccountCode)
      .sort((a, b) => String(b.booked_on).localeCompare(String(a.booked_on)) || Number(a.id) - Number(b.id));
    const problem = e.reversed === true
      ? 'This entry was reversed, so it banked nothing — take its payments off.'
      : !bank || cashSen <= 0
        ? 'This entry no longer moves money into a bank — take its payments off.'
        : moves.length === 0
          ? `Not matched to ${bankAccountCode}'s movement yet — match it in Bank Recon first.`
          : null;
    vouchers.push({
      jeNo, docNo: String(e.source_doc_no ?? '') || jeNo, date: String(e.entry_date).slice(0, 10),
      narration: e.narration == null ? null : String(e.narration), bankAccountCode,
      bankedOn: moves.length > 0 ? String(moves[0]!.booked_on).slice(0, 10) : null,
      cashSen: Math.max(cashSen, 0), linkedSen: sumOf(linked), linked, problem,
      bankLineId: moves.length > 0 ? Number(moves[0]!.id) : null,
    });
  }
  vouchers.sort((a, b) => b.date.localeCompare(a.date) || b.jeNo.localeCompare(a.jeNo));
  return { ok: true, vouchers };
}

const readVouchers = async (sb: Sb, companyId: number) => readMoneyIntoBank(sb, companyId, (await resolveRoles(sb, companyId)).CASH);

/** Every voucher that moved cash into a bank, newest first, with the payments linked to it. */
export const listCashVouchers = readVouchers;

export async function linkCashVoucher(sb: Sb, companyId: number, input: { jeNo: string; payments: CardPaymentRef[]; actor: string | null }): Promise<
  { ok: true; linked: VoucherPayment[]; voucher: CashVoucher } | CardRefusal
> {
  const got = await readVouchers(sb, companyId);
  if (!got.ok) return failedRead('The cash vouchers', got.reason);
  const v = got.vouchers.find((x) => x.jeNo === input.jeNo);
  if (!v) return refuse(404, 'voucher_not_found', `${input.jeNo} is not an entry that moved cash into a bank. Refresh the list.`);
  if (v.problem !== null || v.bankLineId === null || v.bankedOn === null) return refuse(409, 'voucher_not_banked', `${v.docNo}: ${v.problem ?? 'its bank movement could not be found.'}`);

  const accounts = await loadCardAccounts(sb, companyId);
  if (!accounts.ok) return accounts;
  const read = await readCards(sb, companyId, input.payments, accounts.clearing, accounts.cashAccountCode);
  if (!read.ok) return read;
  const card = read.cards.find((c) => !c.isCash);
  if (card) return refuse(409, 'not_cash', `${card.docNo ?? card.id} was paid by card, not cash — a cash voucher banks cash only.`);
  const adding = read.cards.map((c): VoucherPayment => ({ source: c.source, id: c.id, docNo: c.docNo, amountSen: c.grossSen }));
  const over = (addSen: number, linkedSen: number): CardRefusal => refuse(409, 'over_voucher',
    `The ticked cash comes to ${fmtSen(addSen)}, but ${v.docNo} banked ${fmtSen(v.cashSen)}`
    + `${linkedSen > 0 ? ` and ${fmtSen(linkedSen)} of it is linked already` : ''} — untick what this voucher did not bank.`);
  if (v.linkedSen + sumOf(adding) > v.cashSen) return over(sumOf(adding), v.linkedSen);

  const { data: claimedRaw, error: claimErr } = await sb.from(BANK_CARD_TABLE).insert(read.cards.map((c) => ({
    company_id: companyId, bank_line_id: v.bankLineId, payment_source: c.source, payment_id: c.id, doc_no: c.docNo,
    gross_sen: c.grossSen, clearing_account_code: c.clearingAccountCode, received_on: v.bankedOn, je_no: v.jeNo, created_by: input.actor,
  }))).select('id');
  if (claimErr) {
    const message = String(claimErr.message ?? claimErr);
    if (String(claimErr.code ?? '') === '23505' || /duplicate key|payment_on_merchant_report/i.test(message)) {
      return refuse(409, 'payment_already_settled', 'One of these payments was just taken by a merchant report or a bank movement. Refresh the list.');
    }
    if (/payment_at_other_company/i.test(message)) return refuse(409, 'payment_at_other_company', 'One of these payments is marked as money another company holds — undo that first.');
    return refuse(500, 'save_failed', message);
  }
  const ids = ((Array.isArray(claimedRaw) ? claimedRaw : []) as Array<{ id: number }>).map((r) => Number(r.id));
  const release = async () => { if (ids.length > 0) await sb.from(BANK_CARD_TABLE).delete().eq('company_id', companyId).in('id', ids); };
  if (ids.length !== read.cards.length) {
    await release();
    return refuse(500, 'save_failed', 'The links were written but did not report back, so nothing was kept. Try again.');
  }
  const { data: withOthersRaw, error: nowErr } = await sb.from(BANK_CARD_TABLE).select('gross_sen').eq('company_id', companyId).eq('je_no', v.jeNo);
  if (nowErr) {
    await release();
    return failedRead('The links just written', String(nowErr.message ?? nowErr));
  }
  const nowSen = ((Array.isArray(withOthersRaw) ? withOthersRaw : []) as Array<{ gross_sen: number }>).reduce((s, r) => s + Number(r.gross_sen), 0);
  if (nowSen > v.cashSen) {
    await release();
    return over(sumOf(adding), nowSen - sumOf(adding));
  }
  const linked = [...v.linked, ...adding];
  return { ok: true, linked: adding, voucher: { ...v, linked, linkedSen: sumOf(linked) } };
}

/** Lets go of every payment linked to the voucher; they go back on Payments not matched yet. */
export async function unlinkCashVoucher(sb: Sb, companyId: number, jeNo: string): Promise<{ ok: true; undone: number } | CardRefusal> {
  const { data: je, error } = await sb.from('journal_entries').select('id, source_type').eq('company_id', companyId).eq('je_no', jeNo).maybeSingle();
  if (error) return failedRead('The voucher', String(error.message ?? error));
  if (!je) return refuse(404, 'voucher_not_found', `${jeNo} is not an entry of this company. Refresh the list.`);
  if (String((je as Row).source_type) === SETTLECARD) {
    return refuse(409, 'not_a_voucher', `${jeNo} took payments in on Bank Recon itself — undo that movement there.`);
  }
  const cash = (await resolveRoles(sb, companyId)).CASH;
  const { data: offCash, error: legErr } = await sb.from('journal_entry_lines').select('id')
    .eq('company_id', companyId).eq('journal_entry_id', String((je as Row).id)).eq('account_code', cash).gt('credit_sen', 0);
  if (legErr) return failedRead('The voucher', String(legErr.message ?? legErr));
  if (!Array.isArray(offCash) || offCash.length === 0) {
    return refuse(409, 'not_a_voucher', `${jeNo} moves no cash, so it is no cash voucher — a customer deposit's payments are undone under From deposit.`);
  }
  const { data: rowsRaw, error: readErr } = await sb.from(BANK_CARD_TABLE).select('id').eq('company_id', companyId).eq('je_no', jeNo);
  if (readErr) return failedRead('The linked payments', String(readErr.message ?? readErr));
  const ids = ((Array.isArray(rowsRaw) ? rowsRaw : []) as Array<{ id: number }>).map((r) => Number(r.id));
  if (ids.length === 0) return { ok: true, undone: 0 };
  const { error: delErr } = await sb.from(BANK_CARD_TABLE).delete().eq('company_id', companyId).in('id', ids);
  if (delErr) return refuse(500, 'save_failed', String(delErr.message ?? delErr));
  return { ok: true, undone: ids.length };
}
