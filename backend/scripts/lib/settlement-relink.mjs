/* relink-settlement-line.mjs's decision (owner 2026-12-11: 你来接回去). A card
   line confirmed on Merchant Recon keeps the link to the payment it settled;
   Unmatched reads only that link (acc/unmatched-payments.ts). A confirmed line
   that lost it leaves its paid payment listed as not on a merchant report, and
   the matcher may offer that payment to another line. The fee entry already
   stands, so the link is all there is to put back. */

export const CARD_METHODS = new Set(['merchant', 'installment']);
const QR_CHANNEL = 'QR';

const same = (a, b) => String(a ?? '').trim().toUpperCase() === String(b ?? '').trim().toUpperCase();

/**
 * @param {{
 *   line: object | null, payment: object | null, order: object | null, journal: object | null,
 *   lineLinks: object[], paymentLinks: object[], bankTaken: boolean, atCompany: boolean,
 * }} s
 * @returns {{ nothing: boolean, refusals: string[], link: object | null }}
 */
export function planSettlementRelink(s) {
  const { line, payment } = s;
  if (!line) return { nothing: false, refusals: ['the report line is not in this company'], link: null };
  if (!payment) return { nothing: false, refusals: ['the payment is not in this company'], link: null };

  const held = s.lineLinks;
  const elsewhere = s.paymentLinks.filter((l) => Number(l.settlement_row_id) !== Number(line.id));
  const ownLink = held.length === 1 && held[0].payment_source === 'SOPAY' && String(held[0].payment_id) === String(payment.id);
  if (ownLink && elsewhere.length === 0) return { nothing: true, refusals: [], link: null };

  const refusals = [];
  if (held.length > 0) refusals.push(`the line already holds ${held.length} link(s)`);
  if (elsewhere.length > 0) refusals.push(`the payment is already linked to report line ${elsewhere.map((l) => l.settlement_row_id).join(', ')}`);
  if (Number(payment.company_id) !== Number(line.company_id)) refusals.push('the payment belongs to another company');
  if (!line.confirmed_at) refusals.push('the line is not confirmed: the app matches an open line again, confirm it on Merchant Recon');
  if (line.bucket !== 'MATCHED') refusals.push(`the line is ${line.bucket}, not MATCHED`);
  if (line.channel === QR_CHANNEL) refusals.push('a DuitNow QR line settles Online money; this repairs a card line only');
  if (line.sold_by_company_id != null || line.sold_by_account_code != null) refusals.push('the line is another company\'s sale, which is never linked to a payment here');
  const je = s.journal;
  if (!line.posted_je_no || !je) refusals.push('the line names no fee entry');
  else if (!je.posted || je.reversed) refusals.push(`the fee entry ${je.je_no} is not live`);
  if (Number(payment.amount_sen) !== Number(line.gross_sen)) refusals.push('the payment amount is not the line gross');
  if (!CARD_METHODS.has(String(payment.method ?? ''))) refusals.push(`the payment is keyed ${payment.method || 'without a method'}, not card`);
  if (!same(payment.merchant_provider, line.acquirer_code)) refusals.push(`the payment is tagged ${payment.merchant_provider || 'with no merchant'}, the line is ${line.acquirer_code}`);
  if (!String(line.ref ?? '').trim() || !same(payment.approval_code, line.ref)) refusals.push('the line reference is not the payment approval code');
  if (!s.order) refusals.push('the payment has no order in this company');
  else if (String(s.order.status) === 'CANCELLED') refusals.push(`${s.order.doc_no} is cancelled`);
  if (s.bankTaken) refusals.push('a bank movement took this payment in (Bank Recon)');
  if (s.atCompany) refusals.push('the payment is marked as money another company holds');
  if (refusals.length) return { nothing: false, refusals, link: null };

  return {
    nothing: false,
    refusals,
    link: {
      settlement_row_id: Number(line.id),
      company_id: Number(line.company_id),
      payment_source: 'SOPAY',
      payment_id: String(payment.id),
      doc_no: payment.so_doc_no ?? null,
      amount_sen: Number(payment.amount_sen),
    },
  };
}

/** What the line and the payment must read back as once the link is written:
 *  one link each, carrying the planned values, and the line still confirmed on
 *  the same fee entry. */
export function relinkShapeProblems(link, back) {
  const problems = [];
  if (back.lineLinks.length !== 1) problems.push(`the line holds ${back.lineLinks.length} link(s), expected 1`);
  const got = back.lineLinks[0];
  if (got) {
    for (const k of ['payment_source', 'payment_id', 'doc_no']) {
      if (String(got[k] ?? '') !== String(link[k] ?? '')) problems.push(`the link's ${k} reads ${got[k]}, planned ${link[k]}`);
    }
    if (Number(got.company_id) !== link.company_id) problems.push(`the link's company reads ${got.company_id}, planned ${link.company_id}`);
    if (Number(got.amount_sen) !== link.amount_sen) problems.push('the link amount is not the planned amount');
  }
  const lines = back.paymentLinks.map((l) => Number(l.settlement_row_id));
  if (lines.length !== 1 || lines[0] !== link.settlement_row_id) problems.push(`the payment is linked to line(s) ${lines.join(', ') || 'none'}, expected ${link.settlement_row_id}`);
  if (!back.line) problems.push('the line is gone');
  else {
    if (!back.line.confirmed_at) problems.push('the line is no longer confirmed');
    if (back.line.posted_je_no !== back.jeNoBefore) problems.push(`the line's fee entry reads ${back.line.posted_je_no}, was ${back.jeNoBefore}`);
  }
  return problems;
}
