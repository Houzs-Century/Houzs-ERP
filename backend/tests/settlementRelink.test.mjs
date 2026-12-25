/* relink-settlement-line.mjs's own decision (owner 2026-12-11: a confirmed card
   line that lost its payment link gets the link back). Made-up figures. Pinned:
   which line and payment may be linked again, every refusal, a second run doing
   nothing, and what the read-back must show. */

import { describe, expect, test } from 'vitest';
import { planSettlementRelink, relinkShapeProblems } from '../scripts/lib/settlement-relink.mjs';

const line = (extra = {}) => ({
  id: 7, company_id: 2, batch_id: 3, line_no: 4, acquirer_code: 'PBB', ref: '123456', gross_sen: '50000',
  bucket: 'MATCHED', confirmed_at: '2026-11-30 09:00:00+00', posted_je_no: 'JE-1', channel: null, sold_by_company_id: null, sold_by_account_code: null, ...extra,
});
const payment = (extra = {}) => ({
  id: 'pay-1', company_id: 2, so_doc_no: 'SO-1', amount_sen: '50000', method: 'merchant', merchant_provider: 'PBB', approval_code: '123456', ...extra,
});
const state = (extra = {}) => ({
  line: line(), payment: payment(), order: { doc_no: 'SO-1', status: 'DELIVERED' }, journal: { je_no: 'JE-1', posted: true, reversed: false },
  lineLinks: [], paymentLinks: [], bankTaken: false, atCompany: false, ...extra,
});
const planned = { settlement_row_id: 7, company_id: 2, payment_source: 'SOPAY', payment_id: 'pay-1', doc_no: 'SO-1', amount_sen: 50000 };

describe('planSettlementRelink', () => {
  test('a confirmed card line with no link takes back the payment it names', () => {
    expect(planSettlementRelink(state())).toEqual({ nothing: false, refusals: [], link: planned });
  });

  test('an instalment payment and a lower-case merchant tag are the same card money', () => {
    const plan = planSettlementRelink(state({ payment: payment({ method: 'installment', merchant_provider: 'pbb' }) }));
    expect(plan.refusals).toEqual([]);
    expect(plan.link).toEqual(planned);
  });

  test('a second run finds the link in place and does nothing', () => {
    const plan = planSettlementRelink(state({
      lineLinks: [{ settlement_row_id: 7, payment_source: 'SOPAY', payment_id: 'pay-1' }],
      paymentLinks: [{ settlement_row_id: 7 }],
    }));
    expect(plan).toEqual({ nothing: true, refusals: [], link: null });
  });

  test.each([
    ['the line is missing', { line: null }, 'the report line is not in this company'],
    ['the payment is missing', { payment: null }, 'the payment is not in this company'],
    ['the line holds another link', { lineLinks: [{ settlement_row_id: 7, payment_source: 'SOPAY', payment_id: 'pay-9' }] }, 'the line already holds 1 link(s)'],
    ['the payment is linked elsewhere', { paymentLinks: [{ settlement_row_id: 8 }] }, 'the payment is already linked to report line 8'],
    ['the payment is another company\'s', { payment: payment({ company_id: 1 }) }, 'the payment belongs to another company'],
    ['the line is still open', { line: line({ confirmed_at: null }) }, 'the line is not confirmed: the app matches an open line again, confirm it on Merchant Recon'],
    ['the line is set aside', { line: line({ bucket: 'IGNORED' }) }, 'the line is IGNORED, not MATCHED'],
    ['the line is a QR line', { line: line({ channel: 'QR' }) }, 'a DuitNow QR line settles Online money; this repairs a card line only'],
    ['the line is another company\'s sale', { line: line({ sold_by_company_id: '1' }) }, 'the line is another company\'s sale, which is never linked to a payment here'],
    ['the line is the sale of a company with no books here', { line: line({ sold_by_account_code: '350-0010' }) }, 'the line is another company\'s sale, which is never linked to a payment here'],
    ['the line names no fee entry', { line: line({ posted_je_no: null }), journal: null }, 'the line names no fee entry'],
    ['the fee entry was reversed', { journal: { je_no: 'JE-1', posted: true, reversed: true } }, 'the fee entry JE-1 is not live'],
    ['the amounts differ', { payment: payment({ amount_sen: '49900' }) }, 'the payment amount is not the line gross'],
    ['the payment is a transfer', { payment: payment({ method: 'transfer' }) }, 'the payment is keyed transfer, not card'],
    ['the payment is another merchant\'s', { payment: payment({ merchant_provider: 'HLB' }) }, 'the payment is tagged HLB, the line is PBB'],
    ['the approval code differs', { payment: payment({ approval_code: '654321' }) }, 'the line reference is not the payment approval code'],
    ['the line has no reference', { line: line({ ref: '' }), payment: payment({ approval_code: '' }) }, 'the line reference is not the payment approval code'],
    ['the order is missing', { order: null }, 'the payment has no order in this company'],
    ['the order is cancelled', { order: { doc_no: 'SO-1', status: 'CANCELLED' } }, 'SO-1 is cancelled'],
    ['a bank movement took the payment', { bankTaken: true }, 'a bank movement took this payment in (Bank Recon)'],
    ['the payment is another company\'s money', { atCompany: true }, 'the payment is marked as money another company holds'],
  ])('refused when %s', (_, extra, reason) => {
    const plan = planSettlementRelink(state(extra));
    expect(plan.nothing).toBe(false);
    expect(plan.link).toBeNull();
    expect(plan.refusals).toContain(reason);
  });
});

describe('relinkShapeProblems', () => {
  const back = (extra = {}) => ({
    line: { confirmed_at: '2026-11-30 09:00:00+00', posted_je_no: 'JE-1' },
    jeNoBefore: 'JE-1',
    lineLinks: [{ company_id: 2, payment_source: 'SOPAY', payment_id: 'pay-1', doc_no: 'SO-1', amount_sen: '50000' }],
    paymentLinks: [{ settlement_row_id: 7 }],
    ...extra,
  });

  test('the planned link read back on a confirmed line is clean', () => {
    expect(relinkShapeProblems(planned, back())).toEqual([]);
  });

  test('a missing link, a second link, or a link with other values is a problem', () => {
    expect(relinkShapeProblems(planned, back({ lineLinks: [] }))).toContain('the line holds 0 link(s), expected 1');
    expect(relinkShapeProblems(planned, back({ lineLinks: [...back().lineLinks, ...back().lineLinks] }))).toContain('the line holds 2 link(s), expected 1');
    const off = relinkShapeProblems(planned, back({ lineLinks: [{ company_id: 1, payment_source: 'SIPAY', payment_id: 'pay-2', doc_no: 'SO-2', amount_sen: '1' }] }));
    expect(off).toEqual([
      "the link's payment_source reads SIPAY, planned SOPAY",
      "the link's payment_id reads pay-2, planned pay-1",
      "the link's doc_no reads SO-2, planned SO-1",
      "the link's company reads 1, planned 2",
      'the link amount is not the planned amount',
    ]);
  });

  test('the payment on another line, or the line unconfirmed or on another fee entry, is a problem', () => {
    expect(relinkShapeProblems(planned, back({ paymentLinks: [{ settlement_row_id: 8 }] }))).toEqual(['the payment is linked to line(s) 8, expected 7']);
    expect(relinkShapeProblems(planned, back({ line: { confirmed_at: null, posted_je_no: 'JE-1' } }))).toEqual(['the line is no longer confirmed']);
    expect(relinkShapeProblems(planned, back({ line: { confirmed_at: 'x', posted_je_no: 'JE-2' } }))).toEqual(["the line's fee entry reads JE-2, was JE-1"]);
    expect(relinkShapeProblems(planned, back({ line: null }))).toEqual(['the line is gone']);
  });
});
