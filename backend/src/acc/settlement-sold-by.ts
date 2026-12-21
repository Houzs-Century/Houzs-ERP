// ----------------------------------------------------------------------------
// acc/settlement-sold-by — a merchant report line that is ANOTHER company's sale.
//
// Owner, 2026-11-17: 2990's AEON instalment sales are swiped on Houzs's AEON
// terminal (2990's own AEON is switched off), so they land on HOUZS's AEON
// reports with no Houzs sale behind them, and Houzs pays 2990 the money back by
// voucher — 「houzs 那边的报表要确定这些和refund给2990 contra 掉」, then
// 「可以开始做先」.
//
// Confirming such a line books it to the account this company keeps for the
// other one (scm.acc_company_links; Houzs -> 2990: 350-0070), one SETTLEFOR
// journal dated by the swipe:
//
//     Dr card clearing        gross   the swipe is on this company's report…
//         Cr link account     gross   …and the money is the other company's
//     Dr link account         fee     the acquirer's fee is theirs too
//         Cr card clearing    fee
//     Dr link account         share   and so is the line's share of the statement
//         Cr merchant charges share   charge, which SETTLEADJ booked here whole
//
// The link account then holds what the acquirer pays for the line — the net
// the other company is owed — the voucher paying them back clears it (Dr link,
// Cr bank), and the report counts the line confirmed, so its payout matches.
// A statement charge is shared over the report's lines by gross (owner: the
// RM 106.93 of RM 150.88 Houzs gave R21077), largest remainder, so the shares
// of a report sold wholly by the other company add up to the whole charge.
//
// A DUITNOW QR LINE can be another company's too (owner 2026-12-21, on two of
// 2990's: 「有没有办法我在这个merchant recon 界面按就好？」). Its money went
// straight into this company's bank, with no fee and nothing through clearing:
//
//     Dr the bank this merchant pays into   gross
//         Cr that company's account         gross
//
// dated by the QR, or by the first open day after it when that bank month is
// closed. The bank's QR credit then matches that entry by itself
// (acc/bank loadQrReports), as it does a QR sale's.
//
// WHOSE: a company with books here (scm.acc_company_links), or a related party
// this one only keeps an account for, beside theirs under the same header.
// ----------------------------------------------------------------------------

import type { RuleLine } from './rules';
import { postJournal, reverseJournal, storedDay } from './engine';
import { QR_CHANNEL, bankHeldPayments, loadAcquirer, postStatementCharge } from './settlement';
import { loadLiveMonthLock } from './bank';
import { lockMonthOf, lockedRefusal, monthAsDate, monthFromDate } from './bank-lock';
import { nextMonth } from './bank-month';
import { SOLD_BY_COLUMNS, SOLD_BY_SOURCE, isSoldByOther, soldByDocNo, type SoldByMark } from './sold-by-keys';
import { fmtSen } from '../scm/shared/format';

type Sb = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- PostgREST builders are chained structurally, as in acc/settlement
type Fail = { ok: false; status: string; reason: string };

const SOLD_BY_NOTE = 'Sold by ';
const isoDay = (v: unknown): string => String(v ?? '').slice(0, 10);
const fail = (status: string, reason: string): Fail => ({ ok: false, status, reason });

/** Each line's share of a statement charge, by gross, to the sen: largest
    remainder, so the shares add up to the charge exactly. A line with no gross
    (a refund) takes none. */
export function chargeSharesOf(adjustmentSen: number, lines: ReadonlyArray<{ id: number; grossSen: number }>): Map<number, number> {
  const out = new Map<number, number>(lines.map((l) => [l.id, 0]));
  const counted = lines.filter((l) => l.grossSen > 0);
  const total = counted.reduce((s, l) => s + l.grossSen, 0);
  if (adjustmentSen === 0 || total === 0) return out;
  const whole = Math.abs(adjustmentSen);
  const parts = counted.map((l) => {
    const exact = (whole * l.grossSen) / total;
    return { id: l.id, sen: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let left = whole - parts.reduce((s, p) => s + p.sen, 0);
  for (const p of [...parts].sort((a, b) => b.rest - a.rest || a.id - b.id)) {
    if (left <= 0) break;
    p.sen += 1;
    left -= 1;
  }
  for (const p of parts) out.set(p.id, adjustmentSen < 0 ? -p.sen : p.sen);
  return out;
}

/** What the other company is owed for the line: what the acquirer pays for it. */
export const owedOf = (s: { grossSen: number; feeSen: number; chargeShareSen: number }): number =>
  s.grossSen - s.feeSen - s.chargeShareSen;

/** The SETTLEFOR journal of one line sold by another company. A zero fee or
    share books no pair; a negative one (a rebate) books its pair the other way. */
export function soldByLines(
  accounts: { transitAccountCode: string; linkAccountCode: string; feeAccountCode: string },
  s: { acquirerCode: string; txnDate: string; ref: string | null; grossSen: number; feeSen: number; chargeShareSen: number; soldBy: string },
): RuleLine[] {
  const tag = `${s.acquirerCode} ${s.txnDate}${s.ref ? ` ref ${s.ref}` : ''}, sold by ${s.soldBy}`;
  const out: RuleLine[] = [
    { accountCode: accounts.transitAccountCode, debitSen: s.grossSen, creditSen: 0, notes: `Swiped on this terminal — ${tag}` },
    { accountCode: accounts.linkAccountCode, debitSen: 0, creditSen: s.grossSen, notes: `The money is ${s.soldBy}'s — ${tag}` },
  ];
  const back = (sen: number, from: string, words: string, otherWords: string) => {
    if (sen === 0) return;
    const a = Math.abs(sen);
    out.push(
      { accountCode: accounts.linkAccountCode, debitSen: sen > 0 ? a : 0, creditSen: sen > 0 ? 0 : a, notes: `${words} — ${tag}` },
      { accountCode: from, debitSen: sen > 0 ? 0 : a, creditSen: sen > 0 ? a : 0, notes: `${otherWords} — ${tag}` },
    );
  };
  back(s.feeSen, accounts.transitAccountCode, `${s.acquirerCode}'s fee is ${s.soldBy}'s`, 'Fee is no longer receivable');
  back(s.chargeShareSen, accounts.feeAccountCode, `Its share of the statement charge is ${s.soldBy}'s`, 'Not this company\'s charge');
  return out;
}

/** The SETTLEFOR journal of one DuitNow QR line that is another company's: its gross, from the bank it is already in. */
export function qrSoldByLines(
  accounts: { bankAccountCode: string; linkAccountCode: string },
  s: { acquirerCode: string; txnDate: string; grossSen: number; soldBy: string },
): RuleLine[] {
  const tag = `${s.acquirerCode} ${s.txnDate} QR, sold by ${s.soldBy}`;
  return [
    { accountCode: accounts.bankAccountCode, debitSen: s.grossSen, creditSen: 0, notes: `Paid into this bank by DuitNow QR — ${tag}` },
    { accountCode: accounts.linkAccountCode, debitSen: 0, creditSen: s.grossSen, notes: `The money is ${s.soldBy}'s — ${tag}` },
  ];
}

export type CompanyLink = { companyId: number; code: string; name: string; accountCode: string; accountName: string | null; usable: boolean };

/** The companies this one keeps an account for, as Merchant Recon offers them,
    each with that account and whether the posting gate would take it (an
    ACTIVE account of THIS company). Fails closed. */
export async function loadCompanyLinks(sb: Sb, companyId: number): Promise<{ ok: true; links: CompanyLink[] } | Fail> {
  const { data, error } = await sb.from('acc_company_links')
    .select('other_company_id, account_code').eq('company_id', companyId).order('other_company_id');
  if (error) return fail('load_failed', error.message);
  const rows = (data ?? []) as Array<{ other_company_id: number; account_code: string }>;
  if (rows.length === 0) return { ok: true, links: [] };
  const [cos, accs] = await Promise.all([
    sb.schema('public').from('companies').select('id, code, name').in('id', rows.map((r) => Number(r.other_company_id))),
    sb.from('accounts').select('account_code, account_name, is_active')
      .eq('company_id', companyId).in('account_code', rows.map((r) => String(r.account_code))),
  ]);
  if (cos.error) return fail('load_failed', cos.error.message);
  if (accs.error) return fail('load_failed', accs.error.message);
  const companyOf = new Map(((cos.data ?? []) as Array<{ id: number; code: string | null; name: string | null }>).map((co) => [Number(co.id), co]));
  const accountOf = new Map(((accs.data ?? []) as Array<{ account_code: string; account_name: string | null; is_active: boolean | null }>).map((a) => [String(a.account_code), a]));
  return {
    ok: true,
    links: rows.map((r) => {
      const co = companyOf.get(Number(r.other_company_id));
      const acc = accountOf.get(String(r.account_code));
      return {
        companyId: Number(r.other_company_id),
        code: String(co?.code ?? r.other_company_id),
        name: String(co?.name ?? co?.code ?? r.other_company_id),
        accountCode: String(r.account_code),
        accountName: acc?.account_name ?? null,
        usable: acc?.is_active === true,
      };
    }),
  };
}

/** A company with no books here: the account this company keeps for it, and its name off that account. */
export type RelatedParty = { name: string; accountCode: string; accountName: string };
const PARTY_ACCOUNT = /^LOAN TO RELATED PARTY\s*-\s*/i;

/** Every company a line can be given to: those with books here, and the related
    parties whose account sits under the same header as theirs. Fails closed. */
export async function loadSoldByChoices(sb: Sb, companyId: number): Promise<{ ok: true; links: CompanyLink[]; others: RelatedParty[] } | Fail> {
  const got = await loadCompanyLinks(sb, companyId);
  if (!got.ok) return got;
  const linked = got.links.map((l) => l.accountCode);
  if (linked.length === 0) return { ok: true, links: [], others: [] };
  const headers = await sb.from('accounts').select('parent_code').eq('company_id', companyId).in('account_code', linked);
  if (headers.error) return fail('load_failed', headers.error.message);
  const parents = [...new Set(((headers.data ?? []) as Array<{ parent_code: string | null }>).flatMap((a) => (a.parent_code ? [a.parent_code] : [])))];
  if (parents.length === 0) return { ok: true, links: got.links, others: [] };
  const beside = await sb.from('accounts').select('account_code, account_name')
    .eq('company_id', companyId).eq('is_active', true).in('parent_code', parents).order('account_code');
  if (beside.error) return fail('load_failed', beside.error.message);
  const others = ((beside.data ?? []) as Array<{ account_code: string; account_name: string | null }>)
    .filter((a) => !linked.includes(String(a.account_code)))
    .map((a) => {
      const accountName = String(a.account_name ?? a.account_code);
      return { name: accountName.replace(PARTY_ACCOUNT, ''), accountCode: String(a.account_code), accountName };
    });
  return { ok: true, links: got.links, others };
}

/** Whose sale a line is, as the press names it: a company with books here, or the account kept for one without. */
export type SoldByOwner = { companyId: number } | { accountCode: string };
type Owner = { companyId: number | null; label: string; accountCode: string };

async function ownerOf(sb: Sb, companyId: number, to: SoldByOwner): Promise<{ ok: true; owner: Owner } | Fail> {
  if ('accountCode' in to) {
    const all = await loadSoldByChoices(sb, companyId);
    if (!all.ok) return all;
    const party = all.others.find((o) => o.accountCode === to.accountCode);
    if (!party) return fail('no_link', `${to.accountCode} is not an account kept here for another company's money.`);
    return { ok: true, owner: { companyId: null, label: party.name, accountCode: party.accountCode } };
  }
  const links = await loadCompanyLinks(sb, companyId);
  if (!links.ok) return links;
  const link = links.links.find((l) => l.companyId === to.companyId);
  if (!link) return fail('no_link', 'No account is kept here for that company\'s money, so its sale cannot be booked.');
  if (!link.usable) return fail('link_account_unusable', `${link.accountCode} is not an active account of this company.`);
  return { ok: true, owner: { companyId: link.companyId, label: link.code, accountCode: link.accountCode } };
}

/** `day`, or the first day after it that sits in a month this bank account has not closed. */
async function firstOpenDay(sb: Sb, companyId: number, accountCode: string, day: string): Promise<{ ok: true; day: string } | Fail> {
  const { data, error } = await sb.from('acc_bank_month_locks').select('period_month')
    .eq('company_id', companyId).eq('account_code', accountCode).is('released_at', null)
    .gte('period_month', monthAsDate(lockMonthOf(day)));
  if (error) return fail('load_failed', `the closed months of ${accountCode}: ${error.message}`);
  const closed = new Set(((data ?? []) as Array<{ period_month: string }>).map((l) => monthFromDate(String(l.period_month))));
  if (!closed.has(lockMonthOf(day))) return { ok: true, day };
  let month: string | null = lockMonthOf(day);
  while (month != null && closed.has(month)) month = nextMonth(month);
  return month == null ? fail('load_failed', `${day} is not a day this line can be booked on.`) : { ok: true, day: monthAsDate(month) };
}

export type SoldByInput = { companyId: number; rowId: number; to: SoldByOwner; note: string | null; userName: string | null };
export type SoldByResult =
  | { ok: true; status: 'confirmed'; jeNo: string; batchId: number; owedSen: number; chargeShareSen: number; accountCode: string; soldBy: string; entryDate: string }
  | Fail;

type LineRow = {
  id: number; batch_id: number; acquirer_code: string; txn_date: string; ref: string | null; gross_sen: number; fee_sen: number;
  bucket: string; confirmed_at: string | null; channel: string | null;
};

type Booking = { ok: true; entryDate: string; owedSen: number; chargeShareSen: number; what: string; lines: RuleLine[] };

/** A card swipe: through clearing, less its fee and its share of the report's statement charge. */
async function cardBooking(sb: Sb, companyId: number, row: LineRow, owner: Owner): Promise<Booking | Fail> {
  const [batchRes, siblings, acq] = await Promise.all([
    sb.from('acc_settlement_batches').select('id, adjustment_sen').eq('id', row.batch_id).eq('company_id', companyId).maybeSingle(),
    sb.from('acc_settlement_rows').select('id, gross_sen').eq('batch_id', row.batch_id).eq('company_id', companyId),
    loadAcquirer(sb, companyId, row.acquirer_code),
  ]);
  if (batchRes.error) return fail('load_failed', batchRes.error.message);
  if (!batchRes.data) return fail('not_found', `report ${row.batch_id} not found`);
  if (siblings.error) return fail('load_failed', siblings.error.message);
  if (!acq.ok) return fail('acquirer_unavailable', acq.reason);

  const lines = ((siblings.data ?? []) as Array<{ id: number; gross_sen: number }>).map((l) => ({ id: Number(l.id), grossSen: Number(l.gross_sen) }));
  const chargeShareSen = chargeSharesOf(Number((batchRes.data as { adjustment_sen: number | null }).adjustment_sen ?? 0), lines).get(row.id) ?? 0;
  const figures = { grossSen: Number(row.gross_sen), feeSen: Number(row.fee_sen), chargeShareSen };
  const day = isoDay(row.txn_date);
  return {
    ok: true, entryDate: day, owedSen: owedOf(figures), chargeShareSen,
    what: `${row.acquirer_code} ${day}${row.ref ? ` ref ${row.ref}` : ''}`,
    lines: soldByLines(
      { transitAccountCode: acq.acquirer.transit_account_code, linkAccountCode: owner.accountCode, feeAccountCode: acq.acquirer.fee_account_code },
      { acquirerCode: row.acquirer_code, txnDate: day, ref: row.ref, ...figures, soldBy: owner.label },
    ),
  };
}

/** A DuitNow QR: from the bank it went straight into, on the first day that bank's books can still take. */
async function qrBooking(sb: Sb, companyId: number, row: LineRow, owner: Owner): Promise<Booking | Fail> {
  const acq = await loadAcquirer(sb, companyId, row.acquirer_code);
  if (!acq.ok) return fail('acquirer_unavailable', acq.reason);
  const bankAccountCode = acq.acquirer.bank_account_code;
  if (!bankAccountCode) return fail('no_bank', `No bank account is set for ${row.acquirer_code} in Setup, so where this QR money went is not known.`);
  const day = isoDay(row.txn_date);
  const open = await firstOpenDay(sb, companyId, bankAccountCode, day);
  if (!open.ok) return open;
  const grossSen = Number(row.gross_sen);
  return {
    ok: true, entryDate: open.day, owedSen: grossSen, chargeShareSen: 0,
    what: `${row.acquirer_code} ${day} QR`,
    lines: qrSoldByLines({ bankAccountCode, linkAccountCode: owner.accountCode }, { acquirerCode: row.acquirer_code, txnDate: day, grossSen, soldBy: owner.label }),
  };
}

/** Whether a standing entry already credits this company's account: a press after
    a half-done one may only finish the same company's booking. */
async function booksOnto(sb: Sb, companyId: number, jeId: string, accountCode: string): Promise<{ ok: true; yes: boolean } | Fail> {
  const { data, error } = await sb.from('journal_entry_lines').select('account_code')
    .eq('company_id', companyId).eq('journal_entry_id', jeId).eq('account_code', accountCode).limit(1);
  if (error) return fail('load_failed', error.message);
  return { ok: true, yes: ((data ?? []) as unknown[]).length > 0 };
}

/** Confirm one line as the other company's sale: the SETTLEFOR journal, a card
    report's statement charge (once, SETTLEADJ — the share above reverses this
    line's part of it), then the line's stamp. A press after a half-done one
    resumes: both entries are idempotent through the gate. */
export async function markSoldBy(sb: Sb, input: SoldByInput): Promise<SoldByResult> {
  const { companyId } = input;
  const { data: rowRaw, error } = await sb.from('acc_settlement_rows')
    .select('id, batch_id, acquirer_code, txn_date, ref, gross_sen, fee_sen, bucket, confirmed_at, channel')
    .eq('id', input.rowId).eq('company_id', companyId).maybeSingle();
  if (error) return fail('load_failed', error.message);
  if (!rowRaw) return fail('not_found', `settlement line ${input.rowId} not found`);
  const row = rowRaw as LineRow;
  if (row.confirmed_at) return fail('already_confirmed', 'This line is already confirmed. Undo it first to book it another way.');
  if (row.bucket === 'IGNORED') return fail('ignored', 'This line was set aside. Put it back in the list first.');
  if (!(Number(row.gross_sen) > 0)) return fail('not_a_sale', 'Only a sale can be another company\'s; this line takes money back.');

  const [linked, whose] = await Promise.all([
    sb.from('acc_settlement_matches').select('id').eq('company_id', companyId).eq('settlement_row_id', row.id).limit(1),
    ownerOf(sb, companyId, input.to),
  ]);
  if (linked.error) return fail('load_failed', linked.error.message);
  if (((linked.data ?? []) as unknown[]).length > 0) {
    return fail('linked', 'This line is matched to one of this company\'s own sales. If that match is wrong, press Not this first.');
  }
  if (!whose.ok) return whose;
  const { owner } = whose;

  const qr = row.channel === QR_CHANNEL;
  const booking = qr ? await qrBooking(sb, companyId, row, owner) : await cardBooking(sb, companyId, row, owner);
  if (!booking.ok) return booking;

  const posted = await postJournal(sb, {
    companyId,
    entryDate: booking.entryDate,
    sourceType: SOLD_BY_SOURCE,
    sourceDocNo: soldByDocNo(row.id),
    narration: `${booking.what} — sold by ${owner.label}: ${fmtSen(booking.owedSen)} owed to it`,
    lines: booking.lines,
  });
  if (!posted.ok) return fail(posted.status, posted.reason ?? 'the posting gate refused the entry');
  if (posted.status === 'already_posted') {
    const same = await booksOnto(sb, companyId, posted.jeId, owner.accountCode);
    if (!same.ok) return same;
    if (!same.yes) return fail('booked_elsewhere', `${posted.jeNo} already books this line to another company. Press that company to finish it, then Undo.`);
  }

  if (!qr) {
    const charge = await postStatementCharge(sb, companyId, Number(row.batch_id));
    if (!charge.ok) return fail('statement_charge_failed', `${charge.reason} (the entry ${posted.jeNo} DID post — press again to finish)`);
  }

  const now = new Date().toISOString();
  const note = (input.note ?? '').trim();
  const mark: SoldByMark = { sold_by_company_id: owner.companyId, sold_by_account_code: owner.companyId == null ? owner.accountCode : null };
  const { error: upErr } = await sb.from('acc_settlement_rows').update({
    bucket: 'MATCHED',
    match_reason: 'manual',
    confirmed_at: now,
    confirmed_by: input.userName ?? null,
    posted_je_no: posted.jeNo,
    posted_je_id: posted.jeId,
    ...mark,
    notes: `${SOLD_BY_NOTE}${owner.label}${note ? `: ${note.slice(0, 200)}` : ''}`,
    updated_at: now,
  }).eq('id', row.id).eq('company_id', companyId);
  if (upErr) return fail('stamp_failed', `${upErr.message} (the entry ${posted.jeNo} DID post — press again to finish stamping the line)`);

  return {
    ok: true, status: 'confirmed', jeNo: posted.jeNo, batchId: Number(row.batch_id), owedSen: booking.owedSen, chargeShareSen: booking.chargeShareSen,
    accountCode: owner.accountCode, soldBy: owner.label, entryDate: booking.entryDate,
  };
}

/** The month a QR line's entry stands in on the bank account, closed since; or null. */
async function closedSince(sb: Sb, companyId: number, rowId: number): Promise<Fail | null> {
  const je = await sb.from('journal_entries').select('id, entry_date, reversed')
    .eq('company_id', companyId).eq('source_type', SOLD_BY_SOURCE).eq('source_doc_no', soldByDocNo(rowId));
  if (je.error) return fail('load_failed', je.error.message);
  const standing = ((je.data ?? []) as Array<{ id: string; entry_date: unknown; reversed: boolean | null }>).find((e) => !e.reversed);
  if (!standing) return null;
  const legs = await sb.from('journal_entry_lines').select('account_code, debit_sen')
    .eq('company_id', companyId).eq('journal_entry_id', standing.id);
  if (legs.error) return fail('load_failed', legs.error.message);
  const bank = ((legs.data ?? []) as Array<{ account_code: string; debit_sen: number }>).find((l) => Number(l.debit_sen) > 0);
  if (!bank) return null;
  const held = await loadLiveMonthLock(sb, companyId, bank.account_code, lockMonthOf(storedDay(standing.entry_date)));
  if (!held.ok) return fail('load_failed', held.reason);
  return held.lock ? fail('month_locked', lockedRefusal(held.lock, 'taking this line back').message) : null;
}

/** Why a booked line may not be taken back yet, or null. A card line: money is
    recorded received against its report, as for every undo of a line. A QR line's
    money is in no report's payout; its entry is on the bank itself, so what holds
    it is the bank's credit matched to that entry, or its month closed since. */
async function whyNotYet(sb: Sb, companyId: number, row: { id: number; batch_id: number; channel: string | null }): Promise<Fail | null> {
  if (row.channel === QR_CHANNEL) {
    const held = await bankHeldPayments(sb, companyId, [{ source: SOLD_BY_SOURCE, id: soldByDocNo(row.id) }]);
    if (!held.ok) return fail('load_failed', held.reason);
    if (held.keys.size > 0) {
      return fail('on_the_bank', 'The bank\'s credit for this QR is matched to its entry. Undo that match on Bank Recon first, then take this line back.');
    }
    return closedSince(sb, companyId, row.id);
  }
  const { data: received, error } = await sb.from('acc_settlement_receipts')
    .select('id').eq('batch_id', row.batch_id).eq('company_id', companyId).limit(1);
  if (error) return fail('load_failed', error.message);
  return ((received ?? []) as unknown[]).length > 0
    ? fail('has_receipts', 'Money is already recorded received against this statement. Undo those credits on the bank side first, then take this line back.')
    : null;
}

/** Take a line sold by another company back: its SETTLEFOR journal reversed on
    the day it stands, and the line back among the ones to decide. `not_sold_by`
    for any other line, so the caller takes it back the ordinary way. */
export async function unmarkSoldBy(
  sb: Sb, companyId: number, rowId: number,
): Promise<{ ok: true; status: 'unconfirmed'; jeNo: string | null } | Fail> {
  const { data: rowRaw, error } = await sb.from('acc_settlement_rows')
    .select(`id, batch_id, channel, confirmed_at, notes, ${SOLD_BY_COLUMNS}`)
    .eq('id', rowId).eq('company_id', companyId).maybeSingle();
  if (error) return fail('load_failed', error.message);
  if (!rowRaw) return fail('not_found', `settlement line ${rowId} not found`);
  const row = rowRaw as SoldByMark & { id: number; batch_id: number; channel: string | null; confirmed_at: string | null; notes: string | null };
  if (!isSoldByOther(row) || !row.confirmed_at) return fail('not_sold_by', 'This line is not booked as another company\'s sale.');
  const held = await whyNotYet(sb, companyId, row);
  if (held) return held;

  const reversed = await reverseJournal(sb, {
    sourceType: SOLD_BY_SOURCE,
    sourceDocNo: soldByDocNo(row.id),
    companyId,
    onOriginalDate: true,
    narration: (orig: { je_no: string }) => `Reversal of ${orig.je_no} — the line is no longer another company's sale`,
  });
  if (!reversed.ok) return fail(reversed.status, reversed.reason ?? 'the reversal was refused');

  const cleared: SoldByMark = { sold_by_company_id: null, sold_by_account_code: null };
  const { error: upErr } = await sb.from('acc_settlement_rows').update({
    confirmed_at: null, confirmed_by: null, posted_je_no: null, posted_je_id: null,
    bucket: 'NEEDS_CONFIRM', match_reason: null, ...cleared,
    notes: String(row.notes ?? '').startsWith(SOLD_BY_NOTE) ? null : row.notes,
    updated_at: new Date().toISOString(),
  }).eq('id', row.id).eq('company_id', companyId);
  if (upErr) return fail('update_failed', `${upErr.message} (the entry WAS reversed — press undo again to finish the line)`);
  return { ok: true, status: 'unconfirmed', jeNo: reversed.status === 'reversed' ? reversed.jeNo : null };
}
