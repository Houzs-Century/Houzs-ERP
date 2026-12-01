// Owner 2026-11-30: a 2990 customer's money that landed with Houzs — a transfer
// into Houzs's bank, a swipe on Houzs's terminal — comes back in one transfer
// from Houzs, and 2990's bank has to tally by itself: 「我到时要自动tally」;
// Houzs's reconciliation runs behind 2990's, so 2990 says where its money is;
// then 「好，照这样做」.
//
// Pinned (figures invented): the rules, a transfer's receipt moving onto the
// link account and back, a card payment's SETTLEAT from the other company's
// report, the transfer back booked on the bank by itself and its Undo, the
// payment leaving the lists that take money in, and the doors.

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  bookCompanyTransfers, cardAtChargeLines, cardAtLines, companyInLines, companyTransferOf, findMoneyAtCharges, listMoneyAt, markMoneyAt,
  matchReturns, pickSwipe, undoMoneyAt, type SwipeLine,
} from '../src/acc/money-at-company';
import { moneyAtCharges, moneyAtList, moneyAtMark, moneyAtUndo } from '../src/scm/routes/accounting-money-at-company';
import { bankLineUndo } from '../src/scm/routes/accounting-bank';
import { paymentReconciliation } from '../src/acc/payment-reconciled';
import { loadSettledKeysFor } from '../src/acc/settled-keys';
import { loadUnmatchedPayments } from '../src/acc/unmatched-payments';
import { rebankCandidates } from '../src/acc/receipt-rebank';

const HOLDER = 1;
const OWNER = 2;

describe('the rules', () => {
  test("SETTLEAT: what the other company's acquirer pays onto the link account, what it kept to charges, the gross out of clearing", () => {
    const lines = cardAtLines(
      { linkAccountCode: '350-0110', clearingAccountCode: '326-0000', feeAccountCode: '900-T009' },
      { docNo: 'B-SO-0201', grossSen: 300000, chargeSen: 9600, holder: 'Houzs Century', acquirerCode: 'AEON', swipeDay: '2026-10-30', ref: 'A1001' },
    );
    expect(lines.map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['350-0110', 290400, 0], ['900-T009', 9600, 0], ['326-0000', 0, 300000]]);
    expect(lines[0]!.notes).toBe('Money at Houzs Century — B-SO-0201 · AEON 2026-10-30 ref A1001');
    const free = cardAtLines(
      { linkAccountCode: '350-0110', clearingAccountCode: '326-0000', feeAccountCode: '900-T009' },
      { docNo: 'B-SO-0201', grossSen: 300000, chargeSen: 0, holder: 'Houzs Century', acquirerCode: 'AEON', swipeDay: '2026-10-30', ref: null },
    );
    expect(free.map((l) => l.accountCode)).toEqual(['350-0110', '326-0000']);
  });

  test('charges found later: Dr charges, Cr the link account', () => {
    expect(cardAtChargeLines({ linkAccountCode: '350-0110', feeAccountCode: '900-T009' }, { docNo: 'B-SO-0201', chargeSen: 9600, holder: 'Houzs Century', acquirerCode: 'AEON', swipeDay: '2026-10-30', ref: 'A1001' })
      .map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['900-T009', 9600, 0], ['350-0110', 0, 9600]]);
  });

  test('a transfer back pays the payments its voucher lines name, then the one payment at an amount; a line taking none is money sent beyond them', () => {
    const claims = [
      { key: 'a', docNo: 'B-SO-0001', owedSen: 210000 },
      { key: 'b', docNo: 'B-SO-0002', owedSen: 165700 },
      { key: 'c', docNo: 'B-SO-0003', owedSen: 331898 },
      { key: 'd', docNo: 'B-SO-0004', owedSen: 164000 },
      { key: 'e', docNo: 'B-SO-0005', owedSen: 164000 },
    ];
    const line = (lineNo: number, amountSen: number, description: string | null) => ({ pvNumber: 'HC-HPV-2611-900', lineNo, description, amountSen, on: '2026-11-13' });
    const got = matchReturns(claims, [
      line(1, 210000, 'REFUND (B-SO-0001)'), line(2, 165700, 'REFUND (B-SO-0002'), line(3, 349000, 'REFUND (B-SO-0002'),
      line(4, 331898, 'REFUND (TNN0227)'), line(5, 164000, 'REFUND'),
    ]);
    expect([...got.paidBack.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(got.paidBack.get('a')).toEqual({ pvNumber: 'HC-HPV-2611-900', on: '2026-11-13' });
    expect(got.unmatched.map((l) => [l.lineNo, l.amountSen])).toEqual([[3, 349000], [5, 164000]]);
  });

  test('COMPANYIN: the bank in, the link account out', () => {
    expect(companyInLines({ bankAccountCode: '310-0020', linkAccountCode: '350-0110' }, { amountSen: 490400, from: 'Houzs Century', voucherNo: 'HC-HPV-2611-900' })
      .map((l) => [l.accountCode, l.debitSen, l.creditSen])).toEqual([['310-0020', 490400, 0], ['350-0110', 0, 490400]]);
  });

  const swipe = (over: Partial<SwipeLine> & { id: number }): SwipeLine => ({
    batchId: 1, acquirerCode: 'AEON', txnDate: '2026-10-30', ref: null, grossSen: 300000, feeSen: 0, soldByCompanyId: null, ...over,
  });

  test('the swipe: the approval code first, then the line the other company already gave this one, then the only line', () => {
    expect(pickSwipe([], 'A1', OWNER)).toEqual({ ok: false, why: 'none' });
    expect(pickSwipe([swipe({ id: 1, ref: 'Z' })], 'A1', OWNER)).toMatchObject({ ok: true, line: { id: 1 } });
    expect(pickSwipe([swipe({ id: 1, ref: 'Z' }), swipe({ id: 2, ref: 'a 1' })], 'A1', OWNER)).toMatchObject({ ok: true, line: { id: 2 } });
    expect(pickSwipe([swipe({ id: 1 }), swipe({ id: 2, soldByCompanyId: OWNER })], null, OWNER)).toMatchObject({ ok: true, line: { id: 2 } });
    expect(pickSwipe([swipe({ id: 1 }), swipe({ id: 2 })], null, OWNER)).toEqual({ ok: false, why: 'several' });
  });

  const pv = { companyId: HOLDER, pvNumber: 'HC-HPV-2611-900', status: 'POSTED', totalSen: 490400, debitAccounts: ['350-0070', '350-0070'] };
  const theirs = new Map([[HOLDER, '350-0070']]);
  const words = 'Fund Transfer HOUZS CENTURY SDN. BHD. REFUND TO 2990 HC-HPV-2611-900';

  test("the transfer back: names the linked company's posted voucher, for its total, every line on the account kept for this company", () => {
    expect(companyTransferOf({ amountSen: 490400, words }, [pv], theirs)).toMatchObject({ ok: true, voucher: { pvNumber: 'HC-HPV-2611-900' } });
    expect(companyTransferOf({ amountSen: -490400, words }, [pv], theirs)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words: 'Fund Transfer' }, [pv], theirs)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490401, words }, [pv], theirs)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [{ ...pv, status: 'APPROVED' }], theirs)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [{ ...pv, debitAccounts: ['350-0070', '946-0000'] }], theirs)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [pv], new Map())).toMatchObject({ ok: false });
  });
});

const account = (company_id: number, account_code: string, account_name = account_code): Row => ({ company_id, account_code, account_name, parent_code: null, is_active: true });
const payment = (id: string, over: Partial<Row>): Row => ({
  id, company_id: OWNER, so_doc_no: `B-SO-${id}`, paid_at: '2026-10-07', amount_sen: 100000, method: 'transfer', merchant_provider: null,
  online_type: 'Bank Transfer', approval_code: null, account_sheet: 'office', collected_by: null, created_by: null, ...over,
});
const receipt = (paymentId: string, jeNo: string, day: string, account_code: string, sen: number): { je: Row; lines: Row[] } => ({
  je: {
    id: `je-${paymentId}`, company_id: OWNER, je_no: jeNo, entry_date: day, source_type: 'SOPAY', source_doc_no: paymentId, posted: true, reversed: false,
    narration: `Payment on B-SO-${paymentId}`, total_debit_sen: sen, total_credit_sen: sen,
  },
  lines: [
    { journal_entry_id: `je-${paymentId}`, company_id: OWNER, line_no: 1, account_code, debit_sen: sen, credit_sen: 0 },
    { journal_entry_id: `je-${paymentId}`, company_id: OWNER, line_no: 2, account_code: '300-0000', debit_sen: 0, credit_sen: sen },
  ],
});

function harness(over: Record<string, Row[]> = {}) {
  const t1 = receipt('t1', '2990-JE-2610-9001', '2026-10-07', '310-0020', 200000);
  const t2 = receipt('t2', '2990-JE-2610-9002', '2026-10-08', '310-0020', 150000);
  const c1 = receipt('c1', '2990-JE-2610-9003', '2026-10-30', '326-0000', 300000);
  const c2 = receipt('c2', '2990-JE-2610-9004', '2026-10-30', '326-0000', 777700);
  const db: Record<string, Row[]> = {
    companies: [{ id: HOLDER, code: 'HOUZS', name: 'Houzs Century' }, { id: OWNER, code: '2990', name: "2990's Home" }],
    accounts: [
      ...['310-0020', '300-0000', '326-0000', '900-T009'].map((c) => account(OWNER, c)),
      account(OWNER, '350-0110', 'LOAN TO RELATED PARTY - HOUZS CENTURY SDN. BHD.'),
      account(HOLDER, '350-0070', 'LOAN TO RELATED PARTY - 2990 HOME SDN BHD'),
    ],
    acc_account_roles: [],
    acc_company_links: [
      { company_id: HOLDER, other_company_id: OWNER, account_code: '350-0070' },
      { company_id: OWNER, other_company_id: HOLDER, account_code: '350-0110' },
    ],
    acc_acquirers: [
      { company_id: OWNER, code: 'AEON', display_name: 'AEON', transit_account_code: '326-0000', fee_account_code: '900-T009', bank_account_code: null, date_tolerance_days: 3, is_active: false, so_names: [] },
    ],
    mfg_sales_orders: ['t1', 't2', 'c1', 'c2'].map((id) => ({ doc_no: `B-SO-${id}`, company_id: OWNER, debtor_name: `Customer ${id}`, customer_id: `cust-${id}`, debtor_code: null, phone: null })),
    mfg_sales_order_payments: [
      payment('t1', { amount_sen: 200000 }),
      payment('t2', { paid_at: '2026-10-08', amount_sen: 150000 }),
      payment('c1', { paid_at: '2026-10-30', amount_sen: 300000, method: 'installment', merchant_provider: 'AEON', online_type: null, approval_code: 'A1001' }),
      payment('c2', { paid_at: '2026-10-30', amount_sen: 777700, method: 'installment', merchant_provider: 'AEON', online_type: null, approval_code: 'Q7' }),
    ],
    sales_invoice_payments: [],
    journal_entries: [t1.je, t2.je, c1.je, c2.je],
    journal_entry_lines: [...t1.lines, ...t2.lines, ...c1.lines, ...c2.lines],
    acc_bank_statements: [{ id: 50, company_id: OWNER, account_code: '310-0020', period_from: '2026-11-01', period_to: '2026-11-15' }],
    acc_bank_statement_lines: [
      { id: 700, statement_id: 50, company_id: OWNER, booked_on: '2026-11-02', amount_sen: 150000, state: 'POSTED', kind: 'OTHER', reference: 'customer', description: 'IBG', posted_je_no: '2990-JE-2610-9002' },
      { id: 701, statement_id: 50, company_id: OWNER, booked_on: '2026-11-13', amount_sen: 490400, state: 'OPEN', kind: 'OTHER', reference: 'HOUZS CENTURY SDN. BHD. REFUND TO 2990 HC-HPV-2611-900', description: 'Fund Transfer', posted_je_no: null },
      { id: 702, statement_id: 50, company_id: OWNER, booked_on: '2026-11-13', amount_sen: 50000, state: 'OPEN', kind: 'OTHER', reference: 'HOUZS CENTURY SDN. BHD. PAY BACK TO 2990 HC-HPV-2611-901', description: 'Fund Transfer', posted_je_no: null },
      { id: 703, statement_id: 50, company_id: OWNER, booked_on: '2026-11-14', amount_sen: 61000, state: 'OPEN', kind: 'OTHER', reference: 'HC-HPV-2611-902', description: 'Fund Transfer', posted_je_no: null },
    ],
    acc_bank_statement_matches: [{ id: 1, bank_line_id: 700, company_id: OWNER, je_no: '2990-JE-2610-9002', amount_sen: 150000, match_reason: 'manual' }],
    acc_bank_month_locks: [], acc_bank_card_settlements: [], acc_settlement_matches: [], acc_settlement_receipts: [],
    acc_previous_payment_records: [], acc_official_receipts: [], acc_money_at_company: [],
    acc_settlement_batches: [{ id: 900, company_id: HOLDER, acquirer_code: 'AEON', adjustment_sen: 9000 }],
    acc_settlement_rows: [
      { id: 31, batch_id: 900, company_id: HOLDER, acquirer_code: 'AEON', txn_date: '2026-10-30', ref: 'A1001', gross_sen: 300000, fee_sen: 3600, bucket: 'NEEDS_CONFIRM', channel: null, sold_by_company_id: null },
      { id: 32, batch_id: 900, company_id: HOLDER, acquirer_code: 'AEON', txn_date: '2026-10-30', ref: 'Z9', gross_sen: 150000, fee_sen: 1800, bucket: 'NEEDS_CONFIRM', channel: null, sold_by_company_id: null },
    ],
    payment_vouchers: [
      { id: 'pv900', company_id: HOLDER, pv_number: 'HC-HPV-2611-900', status: 'POSTED', total_sen: 490400 },
      { id: 'pv901', company_id: HOLDER, pv_number: 'HC-HPV-2611-901', status: 'POSTED', total_sen: 50000 },
      { id: 'pv902', company_id: HOLDER, pv_number: 'HC-HPV-2611-902', status: 'POSTED', total_sen: 60000 },
    ],
    payment_voucher_lines: [
      { pv_id: 'pv900', company_id: HOLDER, line_no: 1, debit_account_code: '350-0070', amount_sen: 200000, description: 'REFUND TO 2990 (B-SO-t1)' },
      { pv_id: 'pv900', company_id: HOLDER, line_no: 2, debit_account_code: '350-0070', amount_sen: 290400, description: 'REFUND TO 2990 (TNN0001)' },
      { pv_id: 'pv901', company_id: HOLDER, line_no: 1, debit_account_code: '946-0000', amount_sen: 50000 },
      { pv_id: 'pv902', company_id: HOLDER, line_no: 1, debit_account_code: '350-0070', amount_sen: 60000 },
    ],
    ...over,
  };
  const sb = fakeSb(db, {}, [{ table: 'acc_money_at_company', column: 'payment_id', name: 'acc_money_at_payment_once' }],
    ['acc_money_at_company', 'acc_bank_statements', 'acc_bank_statement_lines', 'acc_bank_statement_matches', 'acc_settlement_rows', 'acc_settlement_batches']);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, OWNER as never);
    c.set('houzsUser' as never, { name: 'Finance', permissions_set: ['scm.payment_voucher.post'] } as never);
    c.set('allowedCompanyIds' as never, [OWNER] as never);
    await next();
  });
  app.get('/money-at-company', moneyAtList as never);
  app.post('/money-at-company', moneyAtMark as never);
  app.post('/money-at-company/undo', moneyAtUndo as never);
  app.post('/money-at-company/charges', moneyAtCharges as never);
  app.post('/bank/lines/:id/undo', bankLineUndo as never);
  return { app, sb, db };
}

/* No database here: the receipt moves take the two-step path, as RECEIPT_REBANK_MODE=two-step does. */
const ENV = { RECEIPT_REBANK_MODE: 'two-step' };
const post = (app: Hono, path: string, body: Record<string, unknown>) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, ENV);

/** The standing (not reversed) entry of a source document, as [account, debit, credit] lines; null when none stands. */
function standing(db: Record<string, Row[]>, sourceType: string, docNo: string) {
  const e = db.journal_entries!.find((x) => x.source_type === sourceType && x.source_doc_no === docNo && !x.reversed);
  return e ? db.journal_entry_lines!.filter((l) => l.journal_entry_id === e.id).map((l) => [l.account_code, Number(l.debit_sen), Number(l.credit_sen)]) : null;
}
/** What every entry leaves on one account of the owner, debit positive. */
const balance = (db: Record<string, Row[]>, accountCode: string): number => db.journal_entry_lines!
  .filter((l) => l.company_id === OWNER && l.account_code === accountCode).reduce((s, l) => s + Number(l.debit_sen) - Number(l.credit_sen), 0);
const mark = (sb: ReturnType<typeof harness>['sb'], ids: string[]) =>
  markMoneyAt(sb, OWNER, { refs: ids.map((id) => ({ source: 'SOPAY' as const, id })), otherCompanyId: HOLDER, actor: 'Finance', tx: null });

describe('a payment whose money Houzs holds', () => {
  test("a transfer: its receipt is booked again onto 350-0110, the old one reversed on its own day", async () => {
    const { sb, db } = harness();
    const got = await mark(sb, ['t1']);
    if (!got.ok) throw new Error(got.reason);
    expect(got.refused).toEqual([]);
    expect(got.marked).toMatchObject([{ id: 't1', kind: 'transfer', owedSen: 200000 }]);
    expect(standing(db, 'SOPAY', 't1')).toEqual([['350-0110', 200000, 0], ['300-0000', 0, 200000]]);
    const reversal = db.journal_entries!.find((e) => e.source_type === 'SOPAY_REVERSAL' && e.source_doc_no === 't1')!;
    expect(reversal.entry_date).toBe('2026-10-07');
    expect(balance(db, '310-0020')).toBe(150000);
    expect(db.acc_money_at_company).toMatchObject([{
      payment_id: 't1', other_company_id: HOLDER, kind: 'transfer', gross_sen: 200000, charge_sen: 0,
      from_account_code: '310-0020', link_account_code: '350-0110', je_no: got.marked[0]!.jeNo,
    }]);
  });

  test("a card payment: SETTLEAT dated by the swipe on Houzs's report — its fee and its share of the statement charge to charges", async () => {
    const { sb, db } = harness();
    const got = await mark(sb, ['c1']);
    if (!got.ok) throw new Error(got.reason);
    expect(got.refused).toEqual([]);
    /* RM 90.00 statement charge shared by gross over RM 3,000 and RM 1,500: RM 60.00, plus the RM 36.00 fee. */
    expect(got.marked).toMatchObject([{ id: 'c1', kind: 'card', owedSen: 290400 }]);
    const claim = db.acc_money_at_company![0]!;
    expect(claim).toMatchObject({ kind: 'card', gross_sen: 300000, charge_sen: 9600, from_account_code: '326-0000', other_line_id: 31 });
    expect(standing(db, 'SETTLEAT', `SETTLEAT-${String(claim.id)}`)).toEqual([['350-0110', 290400, 0], ['900-T009', 9600, 0], ['326-0000', 0, 300000]]);
    expect(db.journal_entries!.find((e) => e.source_type === 'SETTLEAT')!.entry_date).toBe('2026-10-30');
    expect(balance(db, '326-0000')).toBe(777700);
  });

  test('payments with an approval code take their swipe first, so one keyed without a code gets the line left', async () => {
    const { sb, db } = harness();
    const c3 = receipt('c3', '2990-JE-2610-9005', '2026-10-30', '326-0000', 300000);
    db.mfg_sales_orders!.push({ doc_no: 'B-SO-c3', company_id: OWNER, debtor_name: 'Customer c3', customer_id: 'cust-c3', debtor_code: null, phone: null });
    db.mfg_sales_order_payments!.push(payment('c3', { paid_at: '2026-10-30', amount_sen: 300000, method: 'installment', merchant_provider: 'AEON', online_type: null }));
    db.journal_entries!.push(c3.je);
    db.journal_entry_lines!.push(...c3.lines);
    db.acc_settlement_rows!.push({ id: 33, batch_id: 900, company_id: HOLDER, acquirer_code: 'AEON', txn_date: '2026-10-30', ref: 'B2', gross_sen: 300000, fee_sen: 3600, bucket: 'NEEDS_CONFIRM', channel: null, sold_by_company_id: null });
    const got = await mark(sb, ['c3', 'c1']);
    if (!got.ok) throw new Error(got.reason);
    expect(got.refused).toEqual([]);
    expect(db.acc_money_at_company!.map((r) => [r.payment_id, r.other_line_id])).toEqual([['c1', 31], ['c3', 33]]);
  });

  test('a payment keyed weeks after its swipe still finds it; one keyed long before does not', async () => {
    const late = harness();
    late.db.mfg_sales_order_payments!.find((p) => p.id === 'c1')!.paid_at = '2026-12-10';
    const got = await mark(late.sb, ['c1']);
    expect(got.ok && got.marked.map((m) => m.id)).toEqual(['c1']);
    const early = harness();
    early.db.mfg_sales_order_payments!.find((p) => p.id === 'c1')!.paid_at = '2026-10-20';
    const none = await mark(early.sb, ['c1']);
    expect(none.ok && none.marked.map((m) => [m.id, m.chargeKnown])).toEqual([['c1', false]]);
  });

  test("a line whose reference is another payment's approval code is never taken by a payment without it", async () => {
    const { sb, db } = harness();
    const c4 = receipt('c4', '2990-JE-2610-9006', '2026-10-30', '326-0000', 300000);
    db.mfg_sales_orders!.push({ doc_no: 'B-SO-c4', company_id: OWNER, debtor_name: 'Customer c4', customer_id: 'cust-c4', debtor_code: null, phone: null });
    db.mfg_sales_order_payments!.push(payment('c4', { paid_at: '2026-10-30', amount_sen: 300000, method: 'installment', merchant_provider: 'AEON', online_type: null, approval_code: 'X9' }));
    db.journal_entries!.push(c4.je);
    db.journal_entry_lines!.push(...c4.lines);
    const got = await mark(sb, ['c4']);
    expect(got.ok && got.marked.map((m) => [m.id, m.chargeKnown, m.owedSen])).toEqual([['c4', false, 300000]]);
    const then = await mark(sb, ['c1']);
    expect(then.ok && then.marked.map((m) => [m.id, m.chargeKnown, m.owedSen])).toEqual([['c1', true, 290400]]);
    expect(db.acc_money_at_company!.map((r) => [r.payment_id, r.other_line_id])).toEqual([['c4', null], ['c1', 31]]);
  });

  test("not on the other company's reports yet: booked at its gross, and Find charges books what was kept once the report is there", async () => {
    const { sb, db } = harness();
    const got = await mark(sb, ['c2']);
    expect(got.ok && got.marked.map((m) => [m.id, m.chargeKnown, m.owedSen])).toEqual([['c2', false, 777700]]);
    const claim = db.acc_money_at_company![0]!;
    expect(standing(db, 'SETTLEAT', `SETTLEAT-${String(claim.id)}`)).toEqual([['350-0110', 777700, 0], ['326-0000', 0, 777700]]);
    expect(await findMoneyAtCharges(sb, OWNER, null)).toMatchObject({ ok: true, found: 0, missing: [{ id: 'c2' }] });

    db.acc_settlement_rows!.push({ id: 41, batch_id: 901, company_id: HOLDER, acquirer_code: 'AEON', txn_date: '2026-11-02', ref: 'Q7', gross_sen: 777700, fee_sen: 9332, bucket: 'NEEDS_CONFIRM', channel: null, sold_by_company_id: null });
    db.acc_settlement_batches!.push({ id: 901, company_id: HOLDER, acquirer_code: 'AEON', adjustment_sen: 0 });
    expect(await findMoneyAtCharges(sb, OWNER, null)).toEqual({ ok: true, found: 1, missing: [] });
    expect(standing(db, 'SETTLEAT', `SETTLEAT-${String(claim.id)}-FEE`)).toEqual([['900-T009', 9332, 0], ['350-0110', 0, 9332]]);
    expect(db.acc_money_at_company![0]).toMatchObject({ other_line_id: 41, charge_sen: 9332 });
    expect(balance(db, '350-0110')).toBe(768368);

    expect(await undoMoneyAt(sb, OWNER, [{ source: 'SOPAY', id: 'c2' }], null)).toEqual({ ok: true, undone: 1, refused: [] });
    expect([balance(db, '350-0110'), balance(db, '900-T009'), balance(db, '326-0000')]).toEqual([0, 0, 1077700]);
  });

  test('refused, each in words: matched on the bank, already marked, no link', async () => {
    const { sb } = harness();
    const first = await mark(sb, ['t2']);
    if (!first.ok) throw new Error(first.reason);
    expect(first.marked).toEqual([]);
    expect(first.refused.map((r) => r.message)).toEqual([
      'B-SO-t2: its entry 2990-JE-2610-9002 is matched on the 310-0020 statement, so the money reached this company\'s bank. Undo that match first if it is wrong.',
    ]);
    await mark(sb, ['t1']);
    const again = await mark(sb, ['t1']);
    expect(again.ok && again.refused.map((r) => r.message)).toEqual(['B-SO-t1: it is already marked as money another company holds.']);
    expect(await markMoneyAt(sb, OWNER, { refs: [{ source: 'SOPAY', id: 't1' }], otherCompanyId: 99, actor: null, tx: null }))
      .toMatchObject({ ok: false, status: 409 });
  });

  test('marked, it leaves Payments not matched yet and the pools, the rebank tool leaves it alone, and its edit is locked', async () => {
    const { sb } = harness();
    const before = await loadUnmatchedPayments(sb, OWNER, { from: '2026-10-01', to: '2026-10-31', today: '2026-11-30' });
    if (!before.ok) throw new Error(before.reason);
    expect(before.rows.map((r) => r.paymentId).sort()).toEqual(['c1', 'c2', 't1']);
    await mark(sb, ['t1', 'c1']);
    const after = await loadUnmatchedPayments(sb, OWNER, { from: '2026-10-01', to: '2026-10-31', today: '2026-11-30' });
    expect(after.ok && after.rows.map((r) => r.paymentId)).toEqual(['c2']);
    const settled = await loadSettledKeysFor(sb, OWNER, [{ source: 'SOPAY', id: 'c1' }, { source: 'SOPAY', id: 'c2' }]);
    expect(settled.ok && [...settled.keys]).toEqual(['SOPAY:c1']);
    const tool = await rebankCandidates(sb, OWNER, '2026-10-01', '2026-10-31');
    expect(tool.ok && tool.rows.map((r) => r.paymentId)).not.toContain('t1');
    expect(await paymentReconciliation(sb, OWNER, 't1')).toEqual({ ok: true, by: { kind: 'company', accountCode: '350-0110' } });
  });

  test('Undo puts each back where it was', async () => {
    const { sb, db } = harness();
    await mark(sb, ['t1', 'c1']);
    const back = await undoMoneyAt(sb, OWNER, [{ source: 'SOPAY', id: 't1' }, { source: 'SOPAY', id: 'c1' }], null);
    expect(back).toEqual({ ok: true, undone: 2, refused: [] });
    expect(standing(db, 'SOPAY', 't1')).toEqual([['310-0020', 200000, 0], ['300-0000', 0, 200000]]);
    expect(db.journal_entries!.filter((e) => e.source_type === 'SETTLEAT' && !e.reversed)).toEqual([]);
    expect([balance(db, '310-0020'), balance(db, '326-0000'), balance(db, '350-0110'), balance(db, '900-T009')]).toEqual([350000, 1077700, 0, 0]);
    expect(db.acc_money_at_company).toEqual([]);
  });
});

describe("Houzs's transfer back, on 2990's bank", () => {
  test('is booked whole to 350-0110 and matched on the reference; what is left there is what is owed', async () => {
    const { sb, db } = harness();
    await mark(sb, ['t1', 'c1']);
    const got = await bookCompanyTransfers(sb, OWNER, { statementIds: [50] });
    if (!got.ok) throw new Error(got.reason);
    expect(got.matched).toBe(1);
    expect(standing(db, 'COMPANYIN', 'COMPANYIN-701')).toEqual([['310-0020', 490400, 0], ['350-0110', 0, 490400]]);
    expect(db.acc_bank_statement_matches!.find((m) => m.bank_line_id === 701)).toMatchObject({ je_no: got.jeNos[0], amount_sen: 490400, match_reason: 'ref' });
    expect(db.acc_bank_statement_lines!.map((l) => [l.id, l.state])).toEqual([[700, 'POSTED'], [701, 'POSTED'], [702, 'OPEN'], [703, 'OPEN']]);
    expect(balance(db, '350-0110')).toBe(0);
  });

  test('the list says which payments it paid back, and what is still open', async () => {
    const { sb } = harness();
    await mark(sb, ['t1', 'c1']);
    const before = await listMoneyAt(sb, OWNER);
    const byId = (rows: Array<{ id: string; paidBack: unknown }>) => rows.map((r) => [r.id, r.paidBack]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(before.ok && byId(before.rows)).toEqual([['c1', null], ['t1', null]]);
    expect(before.ok && before.holders.map((h) => h.openSen)).toEqual([490400]);
    await bookCompanyTransfers(sb, OWNER, { statementIds: [50] });
    const after = await listMoneyAt(sb, OWNER);
    if (!after.ok) throw new Error(after.reason);
    expect(byId(after.rows)).toEqual([
      ['c1', { pvNumber: 'HC-HPV-2611-900', on: '2026-11-13' }], ['t1', { pvNumber: 'HC-HPV-2611-900', on: '2026-11-13' }],
    ]);
    expect(after.holders.map((h) => [h.openSen, h.unmatchedReturns])).toEqual([[0, []]]);
  });

  test("a voucher paying other accounts, or another amount, waits for a person; the line's Undo reverses it", async () => {
    const { app, sb, db } = harness();
    await bookCompanyTransfers(sb, OWNER, { statementIds: [50] });
    expect(balance(db, '350-0110')).toBe(-490400);
    const res = await post(app, '/bank/lines/701/undo', {});
    expect(res.status).toBe(200);
    expect(standing(db, 'COMPANYIN', 'COMPANYIN-701')).toBeNull();
    expect(db.acc_bank_statement_lines!.find((l) => l.id === 701)).toMatchObject({ state: 'OPEN', posted_je_no: null });
    expect(balance(db, '350-0110')).toBe(0);
  });
});

describe('the doors', () => {
  test('mark, list and put back, with the refusals in words', async () => {
    const { app } = harness();
    const marked = await post(app, '/money-at-company', { otherCompanyId: HOLDER, payments: [{ source: 'SOPAY', id: 't1' }, { source: 'SOPAY', id: 't2' }] });
    expect(marked.status).toBe(200);
    expect(await marked.json()).toMatchObject({ holder: 'Houzs Century', accountCode: '350-0110', marked: [{ id: 't1' }], refused: [{ id: 't2' }] });
    const listed = await app.request('/money-at-company', {}, ENV);
    expect(await listed.json()).toMatchObject({
      self: "2990's Home",
      rows: [{ id: 't1', docNo: 'B-SO-t1', customer: 'Customer t1', kind: 'transfer', owedSen: 200000, holder: 'Houzs Century', accountCode: '350-0110' }],
      holders: [{ companyId: HOLDER, name: 'Houzs Century', accountCode: '350-0110', usable: true }],
    });
    const undone = await post(app, '/money-at-company/undo', { payments: [{ source: 'SOPAY', id: 't1' }] });
    expect(await undone.json()).toEqual({ ok: true, undone: 1, refused: [] });
    await post(app, '/money-at-company', { otherCompanyId: HOLDER, payments: [{ source: 'SOPAY', id: 'c2' }] });
    const charges = await post(app, '/money-at-company/charges', { payments: [{ source: 'SOPAY', id: 'c2' }] });
    expect(await charges.json()).toMatchObject({ ok: true, found: 0, missing: [{ id: 'c2' }] });
  });

  test('refuse a bad body, no company, and anyone without the bank permission', async () => {
    const { app, sb } = harness();
    expect((await post(app, '/money-at-company', { otherCompanyId: HOLDER, payments: [] })).status).toBe(400);
    expect((await post(app, '/money-at-company', { payments: [{ source: 'SOPAY', id: 't1' }] })).status).toBe(400);
    const outsider = new Hono();
    outsider.use('*', async (c, next) => {
      c.set('supabase' as never, sb as never);
      c.set('companyId' as never, OWNER as never);
      c.set('houzsUser' as never, { name: 'Sales', permissions_set: [] } as never);
      await next();
    });
    outsider.get('/money-at-company', moneyAtList as never);
    expect((await outsider.request('/money-at-company', {}, ENV)).status).toBe(403);
  });

  test('the list says where 350-0110 stands', async () => {
    const { sb } = harness({ v_account_balances: [{ company_id: OWNER, account_code: '350-0110', total_debit_sen: 0, total_credit_sen: 120000 }] });
    const got = await listMoneyAt(sb, OWNER);
    expect(got.ok && got.holders).toMatchObject([{ accountCode: '350-0110', balanceSen: -120000 }]);
  });
});
