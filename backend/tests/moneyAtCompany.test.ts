// Owner 2026-11-30: a 2990 customer's money that landed with Houzs — a transfer
// into Houzs's bank, a swipe on Houzs's terminal — comes back in one transfer
// from Houzs, and 2990's bank has to tally by itself: 「我到时要自动tally」;
// Houzs's reconciliation runs behind 2990's, so 2990 says where its money is;
// then 「好，照这样做」.
//
// Pinned (figures invented): the rules, a transfer's receipt moving onto the
// link account and back, a card payment's SETTLEAT from the other company's
// report, the transfer back booked on the bank by itself and its Undo, the
// payment leaving the lists that take money in, and the doors. Owner
// 2026-12-08 (「这里有办法自动update吗？」, 「要，做」): one voucher line paying the
// payments its remark names, short by money sent earlier for no payment, ticks
// them whether the bank line booked itself or a Record journal took it in.
// Then 「但是要注意就是houzs 转的钱是什么purpose」: a voucher naming none of
// 2990's orders (a loan, say) never books itself, ticks nothing and is never
// netted off.

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  NAMED_FIT_MAX, bookCompanyTransfers, cardAtChargeLines, cardAtLines, companyInLines, companyTransferOf, documentWordsIn, findMoneyAtCharges,
  listMoneyAt, markMoneyAt, matchReturns, namedFit, namesDocument, pickSwipe, undoMoneyAt, type SwipeLine,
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
    const line = (lineNo: number, amountSen: number, description: string | null) => ({ pvNumber: 'HC-HPV-2611-900', lineNo, description, amountSen, on: '2026-11-13', remark: null });
    const got = matchReturns(claims, [
      line(1, 210000, 'REFUND (B-SO-0001)'), line(2, 165700, 'REFUND (B-SO-0002'), line(3, 349000, 'REFUND (B-SO-0002'),
      line(4, 331898, 'REFUND (TNN0227)'), line(5, 164000, 'REFUND'),
    ], new Set(['HC-HPV-2611-900']));
    expect([...got.paidBack.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(got.paidBack.get('a')).toEqual({ pvNumber: 'HC-HPV-2611-900', on: '2026-11-13' });
    expect(got.unmatched.map((l) => [l.lineNo, l.amountSen])).toEqual([[3, 349000], [5, 164000]]);
    expect(got.credit).toEqual(got.unmatched);
  });

  test("a voucher naming none of this company's orders pays no payment, not even the one open at its amount", () => {
    const claims = [{ key: 'x', docNo: 'B-SO-0011', owedSen: 100000 }];
    const loan = { pvNumber: 'HC-HPV-2612-920', lineNo: 1, description: 'LOAN TO 2990', amountSen: 100000, on: '2026-12-04', remark: 'LOAN TO 2990' };
    expect(matchReturns(claims, [loan], new Set())).toEqual({ paidBack: new Map(), unmatched: [loan], credit: [] });
    expect([...matchReturns(claims, [loan], new Set([loan.pvNumber])).paidBack.keys()]).toEqual(['x']);
  });

  test("what a voucher's lines leave pays the payments its remark names when one combination fits, netting what was sent earlier for no payment", () => {
    const claims = [
      { key: 'a', docNo: 'B-SO-0001', owedSen: 120000 },
      { key: 'b', docNo: 'B-SO-0002', owedSen: 230000 },
      { key: 'c', docNo: 'B-SO-0003', owedSen: 95000 },
      { key: 'd', docNo: 'B-SO-0004', owedSen: 70000 },
      { key: 'e', docNo: 'B-SO-0005', owedSen: 20000 },
    ];
    const earlier = { pvNumber: 'HC-HPV-2611-900', lineNo: 1, description: 'REFUND (B-SO-0099)', amountSen: 50000, on: '2026-11-13', remark: null };
    const later = {
      pvNumber: 'HC-HPV-2612-910', lineNo: 1, description: 'REFUND TO 2990', amountSen: 370000, on: '2026-12-04',
      remark: 'REFUND TO 2990 (B-SO-0001, B-SO-0002 , B-SO-0003, B-SO-0004)',
    };
    const paid = { pvNumber: 'HC-HPV-2612-910', on: '2026-12-04' };
    const ours = new Set([earlier.pvNumber, later.pvNumber]);
    const got = matchReturns(claims, [later, earlier], ours);
    expect([...got.paidBack.entries()].sort()).toEqual([['a', paid], ['b', paid], ['d', paid]]);
    expect(got.unmatched).toEqual([]);
    expect(matchReturns(claims, [later], ours)).toEqual({ paidBack: new Map(), unmatched: [later], credit: [later] });
    const lentEarlier = matchReturns(claims, [later, earlier], new Set([later.pvNumber]));
    expect(lentEarlier).toEqual({ paidBack: new Map(), unmatched: [earlier, later], credit: [later] });
  });

  test('two combinations that both fit, or more named payments than are tried, tick none', () => {
    const claims = [{ key: 'x', docNo: 'B-SO-0011', owedSen: 100000 }, { key: 'y', docNo: 'B-SO-0012', owedSen: 100000 }];
    const l = { pvNumber: 'HC-HPV-2612-911', lineNo: 1, description: 'REFUND', amountSen: 100000, on: '2026-12-04', remark: 'B-SO-0011 B-SO-0012' };
    expect(matchReturns(claims, [l], new Set([l.pvNumber]))).toEqual({ paidBack: new Map(), unmatched: [l], credit: [l] });
    const many = Array.from({ length: NAMED_FIT_MAX + 1 }, (_, i) => ({ key: `m${i}`, docNo: `B-SO-${100 + i}`, owedSen: 1000 * (i + 1) }));
    const all = many.map((c) => c.docNo).join(' ');
    expect(namedFit(many, all, 1000, 0)).toBeNull();
    expect(namedFit(many.slice(0, NAMED_FIT_MAX), all, 1000, 0)).toMatchObject({ claims: [{ key: 'm0' }], usesCredit: false });
  });

  test('a remark names a document only as a whole number', () => {
    expect(namesDocument('REFUND (B-SO-0001, B-SO-00012)', 'b-so-0001')).toBe(true);
    expect(namesDocument('REFUND (B-SO-00012)', 'B-SO-0001')).toBe(false);
    expect(namesDocument('REFUND (XB-SO-0001)', 'B-SO-0001')).toBe(false);
    expect(namesDocument('REFUND', '')).toBe(false);
    expect(documentWordsIn('Refund to 2990 (b-so-0001, B-SO-0002 ,TNN0227) HC-HPV-2611-900.')).toEqual(['B-SO-0001', 'B-SO-0002', 'HC-HPV-2611-900']);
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

  const pv = { companyId: HOLDER, pvNumber: 'HC-HPV-2611-900', status: 'POSTED', totalSen: 490400, debitAccounts: ['350-0070', '350-0070'], words: '', namesOurs: true };
  const theirs = new Map([[HOLDER, '350-0070']]);
  const words = 'Fund Transfer HOUZS CENTURY SDN. BHD. REFUND TO 2990 HC-HPV-2611-900';
  const never = (): boolean => false;

  test("the transfer back: names the linked company's posted voucher, for its total, every line on the account kept for this company", () => {
    expect(companyTransferOf({ amountSen: 490400, words }, [pv], theirs, never)).toMatchObject({ ok: true, voucher: { pvNumber: 'HC-HPV-2611-900' } });
    expect(companyTransferOf({ amountSen: -490400, words }, [pv], theirs, never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words: 'Fund Transfer' }, [pv], theirs, never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490401, words }, [pv], theirs, never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [{ ...pv, status: 'APPROVED' }], theirs, never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [{ ...pv, debitAccounts: ['350-0070', '946-0000'] }], theirs, never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [pv], new Map(), never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [{ ...pv, namesOurs: false }], theirs, () => true)).toMatchObject({ ok: false });
    const elsewhere = { ...pv, debitAccounts: ['946-0000'] };
    expect(companyTransferOf({ amountSen: 490400, words }, [elsewhere], theirs, () => true)).toMatchObject({ ok: true, voucher: { pvNumber: 'HC-HPV-2611-900' } });
    expect(companyTransferOf({ amountSen: 490400, words }, [elsewhere], theirs, never)).toMatchObject({ ok: false });
    expect(companyTransferOf({ amountSen: 490400, words }, [{ ...elsewhere, status: 'DRAFT' }], theirs, () => true)).toMatchObject({ ok: false });
  });
});

const account = (company_id: number, account_code: string, account_name = account_code): Row => ({ company_id, account_code, account_name, parent_code: null, is_active: true });
const payment = (id: string, over: Partial<Row>): Row => ({
  id, company_id: OWNER, so_doc_no: `B-SO-${id.toUpperCase()}`, paid_at: '2026-10-07', amount_sen: 100000, method: 'transfer', merchant_provider: null,
  online_type: 'Bank Transfer', approval_code: null, account_sheet: 'office', collected_by: null, created_by: null, ...over,
});
const receipt = (paymentId: string, jeNo: string, day: string, account_code: string, sen: number): { je: Row; lines: Row[] } => ({
  je: {
    id: `je-${paymentId}`, company_id: OWNER, je_no: jeNo, entry_date: day, source_type: 'SOPAY', source_doc_no: paymentId, posted: true, reversed: false,
    narration: `Payment on B-SO-${paymentId.toUpperCase()}`, total_debit_sen: sen, total_credit_sen: sen,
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
    mfg_sales_orders: ['t1', 't2', 'c1', 'c2'].map((id) => ({ doc_no: `B-SO-${id.toUpperCase()}`, company_id: OWNER, debtor_name: `Customer ${id}`, customer_id: `cust-${id}`, debtor_code: null, phone: null })),
    mfg_sales_order_payments: [
      payment('t1', { amount_sen: 200000 }),
      payment('t2', { paid_at: '2026-10-08', amount_sen: 150000 }),
      payment('c1', { paid_at: '2026-10-30', amount_sen: 300000, method: 'installment', merchant_provider: 'AEON', online_type: null, approval_code: 'A1001' }),
      payment('c2', { paid_at: '2026-10-30', amount_sen: 777700, method: 'installment', merchant_provider: 'AEON', online_type: null, approval_code: 'Q7' }),
    ],
    sales_invoice_payments: [], sales_invoices: [],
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
      { pv_id: 'pv900', company_id: HOLDER, line_no: 1, debit_account_code: '350-0070', amount_sen: 200000, description: 'REFUND TO 2990 (B-SO-T1)' },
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
    db.mfg_sales_orders!.push({ doc_no: 'B-SO-C3', company_id: OWNER, debtor_name: 'Customer c3', customer_id: 'cust-c3', debtor_code: null, phone: null });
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

  test('a swipe already given to a company with no books here is not this one\'s (owner 2026-12-21)', async () => {
    const { sb, db } = harness();
    db.acc_settlement_rows!.find((r) => r.id === 31)!.sold_by_account_code = '350-0010';
    const got = await mark(sb, ['c1']);
    expect(got.ok && got.marked.map((m) => [m.id, m.chargeKnown])).toEqual([['c1', false]]);
  });

  test("a line whose reference is another payment's approval code is never taken by a payment without it", async () => {
    const { sb, db } = harness();
    const c4 = receipt('c4', '2990-JE-2610-9006', '2026-10-30', '326-0000', 300000);
    db.mfg_sales_orders!.push({ doc_no: 'B-SO-C4', company_id: OWNER, debtor_name: 'Customer c4', customer_id: 'cust-c4', debtor_code: null, phone: null });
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
      'B-SO-T2: its entry 2990-JE-2610-9002 is matched on the 310-0020 statement, so the money reached this company\'s bank. Undo that match first if it is wrong.',
    ]);
    await mark(sb, ['t1']);
    const again = await mark(sb, ['t1']);
    expect(again.ok && again.refused.map((r) => r.message)).toEqual(['B-SO-T1: it is already marked as money another company holds.']);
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

  const backLater = (db: Record<string, Row[]>) => {
    db.mfg_sales_orders!.push({ doc_no: 'B-SO-0099', company_id: OWNER, debtor_name: 'Customer 0099', customer_id: 'cust-0099', debtor_code: null, phone: null });
    db.acc_bank_statements!.push({ id: 51, company_id: OWNER, account_code: '310-0020', period_from: '2026-11-16', period_to: '2026-12-31' });
    db.payment_vouchers!.push(
      { id: 'pv905', company_id: HOLDER, pv_number: 'HC-HPV-2611-905', status: 'POSTED', total_sen: 30000, notes: 'REFUND TO 2990 (B-SO-0099)' },
      { id: 'pv906', company_id: HOLDER, pv_number: 'HC-HPV-2612-906', status: 'POSTED', total_sen: 460400, notes: 'REFUND TO 2990 (B-SO-T1, B-SO-C1, B-SO-C2)' },
    );
    db.payment_voucher_lines!.push(
      { pv_id: 'pv905', company_id: HOLDER, line_no: 1, debit_account_code: '350-0070', amount_sen: 30000, description: 'REFUND TO 2990 (B-SO-0099)' },
      { pv_id: 'pv906', company_id: HOLDER, line_no: 1, debit_account_code: '946-0000', amount_sen: 460400, description: 'REFUND TO 2990' },
    );
    db.acc_bank_statement_lines!.push(
      { id: 705, statement_id: 51, company_id: OWNER, booked_on: '2026-11-20', amount_sen: 30000, state: 'OPEN', kind: 'OTHER', reference: 'HOUZS CENTURY SDN. BHD. HC-HPV-2611-905 REFUND TO 2990', description: 'Fund Transfer', posted_je_no: null },
      { id: 706, statement_id: 51, company_id: OWNER, booked_on: '2026-12-04', amount_sen: 460400, state: 'OPEN', kind: 'OTHER', reference: 'HOUZS CENTURY SDN. BHD. HC-HPV-2612-906 REFUND TO 2990', description: 'Fund Transfer', posted_je_no: null },
    );
  };
  const paidBackOf = (rows: Array<{ id: string; paidBack: unknown }>) => rows.map((r) => [r.id, r.paidBack]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const by906 = { pvNumber: 'HC-HPV-2612-906', on: '2026-12-04' };

  test('one voucher line on another account, paying the payments its remark names less money sent earlier for no payment, books itself and ticks them', async () => {
    const { sb, db } = harness();
    backLater(db);
    await mark(sb, ['t1', 'c1', 'c2']);
    const got = await bookCompanyTransfers(sb, OWNER, { statementIds: [51] });
    if (!got.ok) throw new Error(got.reason);
    expect(got.matched).toBe(2);
    expect(standing(db, 'COMPANYIN', 'COMPANYIN-706')).toEqual([['310-0020', 460400, 0], ['350-0110', 0, 460400]]);
    const list = await listMoneyAt(sb, OWNER);
    if (!list.ok) throw new Error(list.reason);
    expect(paidBackOf(list.rows)).toEqual([['c1', by906], ['c2', null], ['t1', by906]]);
    expect(list.holders.map((h) => [h.openSen, h.unmatchedReturns])).toEqual([[777700, []]]);
    expect(balance(db, '350-0110')).toBe(777700);
  });

  test('a Record journal naming the voucher counts as the transfer back; reversed, it does not', async () => {
    const { sb, db } = harness();
    backLater(db);
    await mark(sb, ['t1', 'c1', 'c2']);
    db.acc_bank_statement_lines!.find((l) => l.id === 706)!.state = 'POSTED';
    expect(await bookCompanyTransfers(sb, OWNER, { statementIds: [51] })).toMatchObject({ ok: true, matched: 1 });
    db.journal_entries!.push({
      id: 'je-rj', company_id: OWNER, je_no: '2990-JE-2612-9100', entry_date: '2026-12-04', source_type: 'MANUAL', source_doc_no: null, posted: true, reversed: false,
      narration: 'HOUZS CENTURY SDN. BHD. HC-HPV-2612-906 REFUND TO 2990 · FUND TRANSFER', total_debit_sen: 460400, total_credit_sen: 460400,
    });
    db.journal_entry_lines!.push(
      { journal_entry_id: 'je-rj', company_id: OWNER, line_no: 1, account_code: '310-0020', debit_sen: 460400, credit_sen: 0 },
      { journal_entry_id: 'je-rj', company_id: OWNER, line_no: 2, account_code: '350-0110', debit_sen: 0, credit_sen: 460400 },
    );
    const ticked = await listMoneyAt(sb, OWNER);
    if (!ticked.ok) throw new Error(ticked.reason);
    expect(paidBackOf(ticked.rows)).toEqual([['c1', by906], ['c2', null], ['t1', by906]]);
    expect(ticked.holders.map((h) => [h.openSen, h.unmatchedReturns])).toEqual([[777700, []]]);

    Object.assign(db.journal_entries!.find((e) => e.id === 'je-rj')!, { reversed: true, reversed_by_je: 'je-rj-rev' });
    db.journal_entries!.push({
      id: 'je-rj-rev', company_id: OWNER, je_no: '2990-JE-2612-9101', entry_date: '2026-12-04', source_type: 'MANUAL_REVERSAL', source_doc_no: null, posted: true, reversed: false,
      reversed_by_je: 'je-rj', narration: 'Reversal of 2990-JE-2612-9100', total_debit_sen: 460400, total_credit_sen: 460400,
    });
    db.journal_entry_lines!.push(
      { journal_entry_id: 'je-rj-rev', company_id: OWNER, line_no: 1, account_code: '310-0020', debit_sen: 0, credit_sen: 460400 },
      { journal_entry_id: 'je-rj-rev', company_id: OWNER, line_no: 2, account_code: '350-0110', debit_sen: 460400, credit_sen: 0 },
    );
    const undone = await listMoneyAt(sb, OWNER);
    if (!undone.ok) throw new Error(undone.reason);
    expect(paidBackOf(undone.rows)).toEqual([['c1', null], ['c2', null], ['t1', null]]);
    expect(undone.holders.map((h) => h.unmatchedReturns.map((l) => [l.pvNumber, l.amountSen]))).toEqual([[['HC-HPV-2611-905', 30000]]]);
  });

  test("a voucher naming none of 2990's orders, a loan say, never books itself, ticks nothing and is never netted off", async () => {
    const { sb, db } = harness();
    backLater(db);
    Object.assign(db.payment_vouchers!.find((p) => p.id === 'pv905')!, { notes: 'LOAN TO 2990' });
    Object.assign(db.payment_voucher_lines!.find((l) => l.pv_id === 'pv905')!, { description: 'LOAN TO 2990' });
    await mark(sb, ['t1', 'c1', 'c2']);
    expect(await bookCompanyTransfers(sb, OWNER, { statementIds: [51] })).toMatchObject({ ok: true, matched: 0 });
    expect(db.acc_bank_statement_lines!.filter((l) => l.statement_id === 51).map((l) => [l.id, l.state])).toEqual([[705, 'OPEN'], [706, 'OPEN']]);

    db.acc_bank_statement_lines!.find((l) => l.id === 705)!.state = 'POSTED';
    db.journal_entries!.push({
      id: 'je-loan', company_id: OWNER, je_no: '2990-JE-2611-9200', entry_date: '2026-11-20', source_type: 'MANUAL', source_doc_no: null, posted: true, reversed: false,
      narration: 'HOUZS CENTURY SDN. BHD. HC-HPV-2611-905 LOAN TO 2990', total_debit_sen: 30000, total_credit_sen: 30000,
    });
    db.journal_entry_lines!.push(
      { journal_entry_id: 'je-loan', company_id: OWNER, line_no: 1, account_code: '310-0020', debit_sen: 30000, credit_sen: 0 },
      { journal_entry_id: 'je-loan', company_id: OWNER, line_no: 2, account_code: '350-0110', debit_sen: 0, credit_sen: 30000 },
    );
    const list = await listMoneyAt(sb, OWNER);
    if (!list.ok) throw new Error(list.reason);
    expect(paidBackOf(list.rows)).toEqual([['c1', null], ['c2', null], ['t1', null]]);
    expect(list.holders.map((h) => h.unmatchedReturns.map((l) => [l.pvNumber, l.amountSen]))).toEqual([[['HC-HPV-2611-905', 30000]]]);
    expect(await bookCompanyTransfers(sb, OWNER, { statementIds: [51] })).toMatchObject({ ok: true, matched: 0 });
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
      rows: [{ id: 't1', docNo: 'B-SO-T1', customer: 'Customer t1', kind: 'transfer', owedSen: 200000, holder: 'Houzs Century', accountCode: '350-0110' }],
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
