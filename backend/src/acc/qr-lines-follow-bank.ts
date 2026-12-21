// ----------------------------------------------------------------------------
// qr-lines-follow-bank — a DuitNow QR line of a merchant report closes by
// itself once the bank's credit for that money is matched.
//
// Owner 2026-12-15, on a QR credit matched to its sale on Bank Recon before the
// merchant side was done: the report's line stayed open for good, because a sale
// already on the bank statement is never offered to a QR line again
// (acc/settlement bankHeldPayments, 「已经match 的就不应该出现」). Asked whether
// the line should close by itself: 「做」. The other way round, the merchant side
// first and the bank following, is acc/bank-merchant-auto.
//
// WHICH CREDIT IS THE REPORT'S: the same acquirer, the bank's trading day the
// report's, and the report's QR lines adding up to the credit to the sen, closed
// ones included, since the bank pays the day in one credit. One report and one
// credit, each the other's only answer: two that fit, or a credit whose day
// cannot be read, are a person's to tell apart.
//
// WHAT CLOSES, when both sides come to the same sen:
//   a sale     the line is linked to it through the door a person's Confirm goes
//              through: equal amounts first, then whatever is left on both sides
//              together (one QR for two sales, two QRs for one sale);
//   a receipt  money recorded in its own right (an official receipt, another
//              debtor's, a journal, card payments the credit took in) has no
//              Online sale to link, so the line is set aside with a note naming
//              the entry.
// The journal of a line already booked as another company's (SETTLEFOR, owner
// 2026-12-21) counts toward the credit and answers no other line.
// A credit matched to anything else stays a person's: a QR credit booked as a
// card payout has put the money in the books twice, and a closed line would hide
// it. So do a line somebody set aside, a sale somebody said is not the line's,
// and a line whose own confirm stopped half way: the confirm keeps the link it
// finds, whatever sale it is asked for. Nothing here posts.
//
// closed_by_bank_line_id remembers the credit, so Undo of its match on Bank
// Recon opens the lines again; Merchant Recon's Undo and Put back point there.
// ----------------------------------------------------------------------------

import { chunkIn, paginateAll } from '../scm/lib/paginate-all';
import { fmtDate, fmtSen } from '../scm/shared/format';
import { loadRecognitionRules } from './bank';
import { coversTradingDay, recogniseAcquirer, type BankRecognitionRule } from './bank-match';
import { loadSettledKeysFor } from './settled-keys';
import { SOLD_BY_SOURCE } from './sold-by-keys';
import { QR_CHANNEL, confirmSettlementGroup, confirmSettlementRow, notThisOf, type ConfirmInput } from './settlement';

type Sb = Parameters<typeof confirmSettlementRow>[0];
type Row = Record<string, unknown>;
type Payment = ConfirmInput['payments'][number];
type Fail = { ok: false; reason: string };

const RECORDED_APART = new Set(['RCT', 'ODR', 'MANUAL', 'SETTLECARD']);

const keyOf = (p: { source: string; id: string }): string => `${p.source}:${p.id}`;
const sumOf = (sens: readonly number[]): number => sens.reduce((t, s) => t + s, 0);
const isoDay = (v: unknown): string => String(v ?? '').slice(0, 10);

type QrLine = { rowId: number; lineNo: number; grossSen: number; notThis: ReadonlySet<string> };
type QrReport = {
  batchId: number; fileName: string | null; acquirerCode: string; periodFrom: string; periodTo: string;
  totalSen: number; asideSen: number; open: QrLine[];
};
type QrCredit = {
  lineId: number; bookedOn: string; amountSen: number; description: string; reference: string | null;
  matched: boolean;
};

function creditOfEachReport(
  reports: readonly QrReport[], credits: readonly QrCredit[], rules: BankRecognitionRule[],
): Array<{ report: QrReport; credit: QrCredit }> {
  const fits = credits.flatMap((credit) => {
    const seen = recogniseAcquirer(rules, credit);
    const day = seen?.tradingDate;
    if (!seen || !day) return [];
    return reports
      .filter((r) => r.acquirerCode === seen.acquirerCode && r.totalSen === credit.amountSen && coversTradingDay(r, day))
      .map((report) => ({ report, credit }));
  });
  return fits.filter((f) => f.credit.matched && f.report.open.length > 0
    && fits.filter((x) => x.report.batchId === f.report.batchId).length === 1
    && fits.filter((x) => x.credit.lineId === f.credit.lineId).length === 1);
}

type LinesToClose = { links: Array<{ rowIds: number[]; payments: Payment[] }>; aside: number[] };

function linesToClose(open: readonly QrLine[], sales: readonly Payment[], apartSen: number): LinesToClose | null {
  if (open.length === 0 || apartSen < 0 || [...open.map((l) => l.grossSen), ...sales.map((p) => p.amountSen)].some((sen) => sen <= 0)) return null;
  if (sumOf(open.map((l) => l.grossSen)) !== sumOf(sales.map((p) => p.amountSen)) + apartSen) return null;

  const left = [...sales];
  const links: LinesToClose['links'] = [];
  const unpaired: QrLine[] = [];
  const turnedDownFirst = [...open].sort((a, b) => b.notThis.size - a.notThis.size || a.lineNo - b.lineNo);
  for (const line of turnedDownFirst) {
    const at = left.findIndex((p) => p.amountSen === line.grossSen && !line.notThis.has(keyOf(p)));
    if (at < 0) unpaired.push(line);
    else links.push({ rowIds: [line.rowId], payments: left.splice(at, 1) });
  }
  if (left.length === 0) return { links, aside: unpaired.map((l) => l.rowId) };
  if (apartSen > 0 || unpaired.some((l) => left.some((p) => l.notThis.has(keyOf(p))))) return null;
  return { links: [...links, { rowIds: unpaired.map((l) => l.rowId), payments: left }], aside: [] };
}

export type QrLinesClosed = { ok: true; linked: number[]; aside: number[]; left: string[] };

/**
 * Close every open QR line of the company whose money a matched bank credit
 * already holds. Run after anything that can be the second half: a match on Bank
 * Recon, a bank statement or a merchant report coming in. `left` names what a
 * door refused; the next run tries it again. Reads fail closed.
 */
export async function closeQrLinesHeldByBank(sb: Sb, companyId: number, actor: string | null): Promise<QrLinesClosed | Fail> {
  const done: QrLinesClosed = { ok: true, linked: [], aside: [], left: [] };
  const rows = await paginateAll<Row>((f, t) => sb
    .from('acc_settlement_rows').select('id, batch_id, line_no, gross_sen, bucket, confirmed_at, not_this')
    .eq('company_id', companyId).eq('channel', QR_CHANNEL).order('id').range(f, t));
  if (rows.error) return { ok: false, reason: `QR lines: ${rows.error.message}` };
  const lines = rows.data ?? [];
  const isOpen = (r: Row): boolean => !r.confirmed_at && r.bucket !== 'IGNORED';
  if (!lines.some(isOpen)) return done;

  const [batches, rules] = await Promise.all([
    chunkIn<Row, number>([...new Set(lines.map((r) => Number(r.batch_id)))], (ids, f, t) => sb
      .from('acc_settlement_batches').select('id, acquirer_code, file_name, period_from, period_to')
      .eq('company_id', companyId).in('id', ids).order('id').range(f, t)),
    loadRecognitionRules(sb),
  ]);
  if (batches.error) return { ok: false, reason: `QR reports: ${batches.error.message}` };
  if (!rules.ok) return rules;
  const reports = batches.data.map((b): QrReport => {
    const mine = lines.filter((r) => Number(r.batch_id) === Number(b.id));
    return {
      batchId: Number(b.id), fileName: b.file_name == null ? null : String(b.file_name), acquirerCode: String(b.acquirer_code),
      periodFrom: isoDay(b.period_from), periodTo: isoDay(b.period_to),
      totalSen: sumOf(mine.map((r) => Number(r.gross_sen))),
      asideSen: sumOf(mine.filter((r) => r.bucket === 'IGNORED').map((r) => Number(r.gross_sen))),
      open: mine.filter(isOpen).map((r) => ({
        rowId: Number(r.id), lineNo: Number(r.line_no), grossSen: Number(r.gross_sen), notThis: new Set(notThisOf(r.not_this)),
      })),
    };
  });

  const amounts = [...new Set(reports.filter((r) => r.open.length > 0 && r.totalSen > 0).map((r) => r.totalSen))];
  const credits = await chunkIn<Row, number>(amounts, (batch, f, t) => sb
    .from('acc_bank_statement_lines').select('id, booked_on, amount_sen, description, reference, state')
    .eq('company_id', companyId).in('state', ['OPEN', 'POSTED']).in('amount_sen', batch).order('id').range(f, t));
  if (credits.error) return { ok: false, reason: `bank lines: ${credits.error.message}` };
  const tied = creditOfEachReport(reports, credits.data.map((l) => ({
    lineId: Number(l.id), bookedOn: isoDay(l.booked_on), amountSen: Number(l.amount_sen),
    description: String(l.description ?? ''), reference: l.reference == null ? null : String(l.reference), matched: l.state === 'POSTED',
  })), rules.rules);
  if (tied.length === 0) return done;

  const [held, links] = await Promise.all([
    loadHeldMoney(sb, companyId, tied.map((x) => x.credit.lineId)),
    chunkIn<Row, number>(tied.flatMap((x) => x.report.open.map((l) => l.rowId)), (ids, f, t) => sb
      .from('acc_settlement_matches').select('settlement_row_id')
      .eq('company_id', companyId).in('settlement_row_id', ids).order('id').range(f, t)),
  ]);
  if (!held.ok) return held;
  if (links.error) return { ok: false, reason: `QR lines' links: ${links.error.message}` };
  const halfDone = new Set(links.data.map((l) => Number(l.settlement_row_id)));

  for (const { report, credit } of tied) {
    const money = held.byLine.get(credit.lineId);
    if (!money || report.open.some((l) => halfDone.has(l.rowId))) continue;
    if (sumOf(money.sales.map((p) => p.amountSen)) + money.apartSen + money.soldByOtherSen !== credit.amountSen) continue;
    const plan = linesToClose(report.open, money.sales.filter((p) => !held.linked.has(keyOf(p))), money.apartSen - report.asideSen);
    if (!plan) continue;
    const named = (rowIds: number[]): string => report.open.filter((l) => rowIds.includes(l.rowId))
      .map((l) => `line ${l.lineNo} (${fmtSen(l.grossSen)})`).join(' + ') + ` of ${report.fileName ?? `report ${report.batchId}`}`;

    for (const link of plan.links) {
      const common = { companyId, payments: link.payments, userName: actor, closedByBankLineId: credit.lineId };
      const r = link.rowIds.length === 1
        ? await confirmSettlementRow(sb, { ...common, rowId: link.rowIds[0]!, matchReason: 'amount+date' })
        : await confirmSettlementGroup(sb, { ...common, rowIds: link.rowIds });
      if (r.ok) done.linked.push(...link.rowIds);
      else done.left.push(`${named(link.rowIds)}: ${r.reason}`);
    }
    if (plan.aside.length > 0) {
      const { error } = await sb.from('acc_settlement_rows').update({
        bucket: 'IGNORED', closed_by_bank_line_id: credit.lineId, updated_at: new Date().toISOString(),
        notes: `The bank's credit of ${fmtDate(credit.bookedOn)} is matched to ${money.apartNames.join(', ')}, not to an Online sale, so there is nothing to link here.`,
      }).eq('company_id', companyId).in('id', plan.aside).is('confirmed_at', null);
      if (error) done.left.push(`${named(plan.aside)}: ${error.message}`);
      else done.aside.push(...plan.aside);
    }
  }
  return done;
}

type HeldMoney = { sales: Payment[]; apartSen: number; apartNames: string[]; soldByOtherSen: number };

async function loadHeldMoney(
  sb: Sb, companyId: number, lineIds: number[],
): Promise<{ ok: true; byLine: Map<number, HeldMoney>; linked: Set<string> } | Fail> {
  const matches = await chunkIn<Row, number>(lineIds, (ids, f, t) => sb
    .from('acc_bank_statement_matches').select('bank_line_id, je_no, amount_sen')
    .eq('company_id', companyId).in('bank_line_id', ids).order('id').range(f, t));
  if (matches.error) return { ok: false, reason: `bank matches: ${matches.error.message}` };
  const jes = await chunkIn<Row>([...new Set(matches.data.map((m) => String(m.je_no)))], (nos, f, t) => sb
    .from('journal_entries').select('je_no, source_type, source_doc_no, reversed')
    .eq('company_id', companyId).eq('posted', true).in('je_no', nos).order('je_no').range(f, t));
  if (jes.error) return { ok: false, reason: `the credits' entries: ${jes.error.message}` };
  const entryOf = new Map(jes.data.filter((e) => e.reversed !== true).map((e) => [String(e.je_no), e]));

  const idsOf = (source: string): string[] => [...new Set([...entryOf.values()].filter((e) => e.source_type === source).map((e) => String(e.source_doc_no)))];
  const [so, si] = await Promise.all([
    chunkIn<Row>(idsOf('SOPAY'), (ids, f, t) => sb.from('mfg_sales_order_payments').select('id, so_doc_no, amount_sen')
      .eq('company_id', companyId).in('id', ids).order('id').range(f, t)),
    chunkIn<Row>(idsOf('SIPAY'), (ids, f, t) => sb.from('sales_invoice_payments').select('id, sales_invoice_id, amount_sen')
      .eq('company_id', companyId).in('id', ids).order('id').range(f, t)),
  ]);
  if (so.error) return { ok: false, reason: `SO payments: ${so.error.message}` };
  if (si.error) return { ok: false, reason: `SI payments: ${si.error.message}` };
  const invoices = await chunkIn<Row>([...new Set(si.data.map((p) => String(p.sales_invoice_id)))], (ids, f, t) => sb
    .from('sales_invoices').select('id, invoice_number').eq('company_id', companyId).in('id', ids).order('id').range(f, t));
  if (invoices.error) return { ok: false, reason: `SI documents: ${invoices.error.message}` };
  const invoiceNo = new Map(invoices.data.map((i) => [String(i.id), i.invoice_number == null ? null : String(i.invoice_number)]));

  const saleOf = new Map<string, Payment>([
    ...so.data.map((p): Payment => ({ source: 'SOPAY', id: String(p.id), docNo: p.so_doc_no == null ? null : String(p.so_doc_no), amountSen: Number(p.amount_sen) })),
    ...si.data.map((p): Payment => ({ source: 'SIPAY', id: String(p.id), docNo: invoiceNo.get(String(p.sales_invoice_id)) ?? null, amountSen: Number(p.amount_sen) })),
  ].map((p) => [keyOf(p), p]));
  const settled = await loadSettledKeysFor(sb, companyId, [...saleOf.values()]);
  if (!settled.ok) return settled;

  const byLine = new Map<number, HeldMoney>();
  for (const lineId of lineIds) {
    const mine = matches.data.filter((m) => Number(m.bank_line_id) === lineId);
    const money: HeldMoney = { sales: [], apartSen: 0, apartNames: [], soldByOtherSen: 0 };
    const read = mine.every((m) => {
      const e = entryOf.get(String(m.je_no));
      const sale = e && saleOf.get(`${String(e.source_type)}:${String(e.source_doc_no)}`);
      if (sale) money.sales.push(sale);
      else if (e?.source_type === SOLD_BY_SOURCE) money.soldByOtherSen += Number(m.amount_sen);
      else if (e && RECORDED_APART.has(String(e.source_type))) {
        money.apartSen += Number(m.amount_sen);
        money.apartNames.push(e.source_type === 'SETTLECARD' || !e.source_doc_no ? String(m.je_no) : `${String(e.source_doc_no)} (${String(m.je_no)})`);
      } else return false;
      return true;
    });
    if (read && mine.length > 0) byLine.set(lineId, money);
  }
  return { ok: true, byLine, linked: settled.keys };
}

/** Undo on Bank Recon: open again the report lines these bank lines closed. Its
    own write, not unconfirmSettlementRow: a QR line has no entry to take back.
    Pressed again after a failure, it finishes. */
export async function reopenQrLinesOf(sb: Sb, companyId: number, bankLineIds: readonly number[]): Promise<{ ok: true; reopened: number } | Fail> {
  const rows = await chunkIn<Row, number>(bankLineIds, (ids, f, t) => sb
    .from('acc_settlement_rows').select('id').eq('company_id', companyId).in('closed_by_bank_line_id', ids).order('id').range(f, t));
  if (rows.error) return { ok: false, reason: rows.error.message };
  const rowIds = rows.data.map((r) => Number(r.id));
  if (rowIds.length === 0) return { ok: true, reopened: 0 };
  const { error: delErr } = await sb.from('acc_settlement_matches').delete().eq('company_id', companyId).in('settlement_row_id', rowIds);
  if (delErr) return { ok: false, reason: delErr.message };
  const { error: upErr } = await sb.from('acc_settlement_rows').update({
    bucket: 'NEEDS_CONFIRM', match_reason: null, confirmed_at: null, confirmed_by: null, matched_with_row_id: null,
    notes: null, closed_by_bank_line_id: null, updated_at: new Date().toISOString(),
  }).eq('company_id', companyId).in('id', rowIds);
  if (upErr) return { ok: false, reason: upErr.message };
  return { ok: true, reopened: rowIds.length };
}

/** The day each of these bank lines was credited. */
export async function creditDaysOf(sb: Sb, companyId: number, bankLineIds: readonly number[]): Promise<{ ok: true; days: Map<number, string> } | Fail> {
  const lines = await chunkIn<Row, number>([...new Set(bankLineIds)], (ids, f, t) => sb
    .from('acc_bank_statement_lines').select('id, booked_on').eq('company_id', companyId).in('id', ids).order('id').range(f, t));
  if (lines.error) return { ok: false, reason: lines.error.message };
  return { ok: true, days: new Map(lines.data.map((l) => [Number(l.id), isoDay(l.booked_on)])) };
}

/** Why Merchant Recon may not open this line by itself, or null: while the bank
    credit that closed it stays matched, it would only close again. */
export async function closedByBankRefusal(sb: Sb, companyId: number, rowId: number): Promise<{ ok: true; message: string | null } | Fail> {
  const { data, error } = await sb.from('acc_settlement_rows')
    .select('closed_by_bank_line_id').eq('id', rowId).eq('company_id', companyId).maybeSingle();
  if (error) return { ok: false, reason: error.message };
  const lineId = (data as { closed_by_bank_line_id?: number | null } | null)?.closed_by_bank_line_id;
  if (lineId == null) return { ok: true, message: null };
  const credit = await creditDaysOf(sb, companyId, [Number(lineId)]);
  if (!credit.ok) return credit;
  const day = credit.days.get(Number(lineId));
  return {
    ok: true,
    message: `This line closed with the bank's credit${day ? ` of ${fmtDate(day)}` : ''}. Undo that match on Bank Recon and it opens again.`,
  };
}
