/* The Collection & merchant report's By salesman, Deposit and Balance views (owner
   2026-12-07: Collection balance = Cash flow settlement amount, Collection Deposit =
   Cash flow deposit; by the sales order's method, then the detail, several levels;
   then in one view by salesman, then the method, then the detail). Pinned:
     • the payments paid in the period, by the day paid, each Deposit or Balance by
       the Cash Flow's rule over every payment on its order (an earlier deposit
       makes the later pay-up Balance), so the views' totals are the Cash Flow's;
     • a payment sits under the method it was keyed with, then its bank and plan
       (card) or its transfer type, in the company's own names and order;
       Pinelabs is AEON's, PBB is Public's where the company lists Public;
     • a payment matched to a card line is card whatever it was keyed as; its
       charge is Merchant Recon's, the statement charge included; card money with
       no match is not matched yet; other money costs nothing;
     • a refund's row on the order is a Deposit refund, in the total, named by its
       voucher; a voucher, a conversion and AutoCount money are listed in no total;
       a cancelled order's money counts and says so;
     • under the line: a deposit whose order is paid less than the threshold by the
       period's end, each order once; the threshold and the salesman are the
       caller's, the salesman list is the period's whole;
     • By salesman: a salesman opens to the methods, a method to one detail level
       (a card's bank, its plan in the name), the detail to the payments; Deposit
       and Balance side by side, the money first; a salesman's money leaves out
       what is in no total; its totals are the Deposit and Balance views';
     • By salesman's collection rates (owner 2026-12-30: 根据 collection 的月份,
       根据订单的 amount, 要显示 sales amount): each side's money over the value of the
       orders it came in on, each order once whatever month it was taken in; a refund
       brings no order in; one payment for two orders counts both, a payment moved on
       whole only the order it went to, whenever it was moved;
     • another company's rows are never read; a bad range is refused; the
       permission gate answers at this end.
   Real handler, fake PostgREST (fakeSb). */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { collectionReport } from '../src/scm/routes/accounting-collection';
import { bankKeyOf, methodNames, paymentOrders, type OrderMoneyRow } from '../src/scm/lib/collection-money';

const CO = 2;
const OTHER = 1;
const GL_PERM = 'scm.payment_voucher.post';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

const so = (docNo: string, seller: string | null, totalSen: number, over: Row = {}): Row => ({
  company_id: CO, doc_no: docNo, so_date: '2026-06-01', status: 'CONFIRMED', debtor_name: `Customer of ${docNo}`,
  local_total_sen: totalSen, salesperson_id: seller, agent: null, ...over,
});
const pay = (id: string, docNo: string, amountSen: number, paidAt: string, method: string, extra: Row = {}): Row => ({
  id, company_id: CO, so_doc_no: docNo, amount_sen: amountSen, paid_at: paidAt, created_at: `${paidAt}T10:00:00+08:00`,
  method, merchant_provider: null, installment_months: null, online_type: null,
  refund_pv_id: null, converted_from_so_doc_no: null, converted_to_so_doc_no: null, is_deposit: false, ...extra,
});
const line = (id: number, co: number, batchId: number, acquirer: string, grossSen: number, feeSen: number): Row => ({
  id, company_id: co, batch_id: batchId, acquirer_code: acquirer, gross_sen: grossSen, fee_sen: feeSen, matched_with_row_id: null,
});
const match = (id: number, co: number, rowId: number, paymentId: string, amountSen: number): Row => ({
  id, company_id: co, settlement_row_id: rowId, payment_source: 'SOPAY', payment_id: paymentId, amount_sen: amountSen,
});
const option = (co: number, category: string, value: string, sortOrder: number, label = value, active = true): Row => ({
  id: `${co}-${category}-${value}`, company_id: co, category, value, label, sort_order: sortOrder, active,
});

const BANK = { online_type: 'Bank Transfer' };
const SEPTEMBER_ORDERS: Row[] = [
  so('SO-21', A, 400_000), so('SO-22', A, 300_000), so('SO-23', A, 250_000, { status: 'CANCELLED' }), so('SO-24', A, 320_000),
  so('SO-25', B, 410_000), so('SO-26', B, 500_000), so('SO-27', B, 620_000), so('SO-28', B, 100_000), so('SO-29', B, 180_000),
  so('SO-30', B, 90_000), so('SO-31', null, 0, { agent: 'Walk-in Agent' }), so('SO-32', B, 100_000),
  { ...so('SO-25', B, 999_900), company_id: OTHER },
];
const SEPTEMBER_PAYMENTS: Row[] = [
  pay('q1', 'SO-21', 200_000, '2026-08-10', 'cash'), pay('q2', 'SO-21', 200_000, '2026-09-05', 'transfer', BANK),
  pay('q3', 'SO-22', 60_000, '2026-09-02', 'cash'), pay('q4', 'SO-22', 90_000, '2026-09-03', 'transfer', BANK),
  pay('q5', 'SO-23', 100_000, '2026-08-01', 'cash'), pay('q6', 'SO-23', -100_000, '2026-09-10', 'converted', { refund_pv_id: 'pv-1' }),
  pay('q8', 'SO-24', 160_000, '2026-08-20', 'cash'), pay('q7', 'SO-24', 370_000, '2026-09-12', 'transfer', BANK),
  pay('q9', 'SO-24', -210_000, '2026-09-12', 'converted', { converted_to_so_doc_no: 'SO-25', created_at: '2026-09-12T18:00:00+08:00' }),
  pay('q10', 'SO-25', 210_000, '2026-08-20', 'converted', { converted_from_so_doc_no: 'SO-24' }),
  pay('q11', 'SO-26', 310_000, '2026-09-15', 'cash'), pay('q12', 'SO-26', 250_000, '2026-09-15', 'cash', { created_at: '2026-09-15T11:00:00+08:00' }),
  pay('q13', 'SO-26', -310_000, '2026-09-20', 'converted', { converted_to_so_doc_no: 'SO-27' }),
  pay('q14', 'SO-28', 180_000, '2026-09-28', 'transfer', BANK), pay('q15', 'SO-28', -90_000, '2026-10-02', 'converted', { converted_to_so_doc_no: 'SO-29' }),
  pay('q16', 'SO-30', 45_000, '2026-09-01', 'imported'), pay('q17', 'SO-30', 10_000, '2026-09-09', 'voucher'),
  pay('q18', 'SO-31', 5_000, '2026-09-09', 'cash'), pay('q19', 'SO-32', 120_000, '2026-09-09', 'cash'),
];

const world = () => fakeSb({
  mfg_sales_orders: [
    so('SO-1', A, 500_000),
    so('SO-2', A, 300_000),
    so('SO-3', B, 200_000),
    so('SO-4', B, 100_000),
    so('SO-5', B, 400_000),
    so('SO-6', A, 300_000),
    so('SO-7', null, 100_000, { agent: 'Walk-in Agent' }),
    so('SO-8', A, 150_000),
    so('SO-9', B, 100_000, { status: 'CANCELLED' }),
    so('SO-10', A, 100_000),
    { ...so('SO-1', A, 999_900), company_id: OTHER },
    ...SEPTEMBER_ORDERS,
  ],
  mfg_sales_order_payments: [
    pay('p1', 'SO-1', 150_000, '2026-07-02', 'merchant', { merchant_provider: 'MBB' }),
    pay('p2', 'SO-1', 50_000, '2026-07-02', 'cash'),
    pay('p15', 'SO-1', 10_000, '2026-08-01', 'cash'),                       // after the period: neither listed nor paid by its end
    pay('p3', 'SO-2', 150_000, '2026-06-20', 'transfer', { online_type: 'DuitNow' }),
    pay('p4', 'SO-2', 150_000, '2026-07-15', 'transfer', { online_type: 'Bank Transfer' }), // pays it up a later day: Balance
    pay('p5', 'SO-3', 200_000, '2026-07-10', 'merchant', { merchant_provider: 'Pinelabs', installment_months: 12 }),
    pay('p6', 'SO-4', 60_000, '2026-07-10', 'transfer'),                    // matched to a card line
    pay('p7', 'SO-5', 100_000, '2026-07-12', 'merchant', { merchant_provider: 'PBB' }),
    pay('p8', 'SO-6', 300_000, '2026-07-01', 'imported'),
    pay('p9', 'SO-6', -100_000, '2026-07-20', 'converted', { converted_to_so_doc_no: 'SO-7' }),
    pay('p10', 'SO-7', 100_000, '2026-07-20', 'converted', { converted_from_so_doc_no: 'SO-6' }),
    pay('p11', 'SO-8', 150_000, '2026-06-10', 'merchant', { merchant_provider: 'MBB' }),
    pay('p12', 'SO-8', -50_000, '2026-07-25', 'converted', { refund_pv_id: 'pv-1' }),
    pay('p13', 'SO-9', 20_000, '2026-07-05', 'voucher'),
    pay('p14', 'SO-10', 10_000, '2026-07-06', 'transfer', { online_type: 'Voucher' }),
    { ...pay('x1', 'SO-1', 777_700, '2026-07-10', 'cash'), company_id: OTHER },
    ...SEPTEMBER_PAYMENTS,
  ],
  payment_vouchers: [
    { id: 'pv-1', company_id: CO, pv_number: 'HRF-2607-001' },
    { id: 'pv-1x', company_id: OTHER, pv_number: 'NOT-OURS' },
  ],
  acc_settlement_batches: [
    { id: 1, company_id: CO, adjustment_sen: 0 },
    { id: 2, company_id: CO, adjustment_sen: 600 },
    { id: 3, company_id: CO, adjustment_sen: 0 },
    { id: 9, company_id: OTHER, adjustment_sen: 0 },
  ],
  acc_settlement_rows: [
    line(11, CO, 1, 'MBB', 150_000, 1_500),
    line(12, CO, 2, 'AEON', 200_000, 2_400),
    line(13, CO, 2, 'AEON', 100_000, 1_200),
    line(14, CO, 3, 'HLB', 60_000, 720),
    line(91, OTHER, 9, 'PBB', 100_000, 99_999),
  ],
  acc_settlement_matches: [
    match(1, CO, 11, 'p1', 150_000),
    match(2, CO, 12, 'p5', 200_000),
    match(3, CO, 14, 'p6', 60_000),
    match(9, OTHER, 91, 'p7', 100_000),
  ],
  so_dropdown_options: [
    option(CO, 'payment_method', 'Merchant', 1), option(CO, 'payment_method', 'Online', 2, 'Bank transfer / DuitNow'),
    option(CO, 'payment_method', 'Installment', 3, 'Installment', false), option(CO, 'payment_method', 'Cash', 4),
    option(CO, 'payment_method', 'Voucher', 5),
    option(CO, 'payment_merchant', 'MBB', 1), option(CO, 'payment_merchant', 'Public', 3), option(CO, 'payment_merchant', 'HLB', 4),
    option(CO, 'payment_merchant', 'Pinelabs', 9), option(CO, 'payment_merchant', 'AEON', 11),
    option(CO, 'installment_plan', '3 months', 2), option(CO, 'installment_plan', '12 months', 4), option(CO, 'installment_plan', 'One Shot', 7),
    option(CO, 'online_type', 'Bank Transfer', 1), option(CO, 'online_type', 'DuitNow', 4),
    option(OTHER, 'payment_method', 'Merchant', 1, 'Not ours'), option(OTHER, 'payment_merchant', 'PBB', 1),
  ],
  staff: [
    { id: A, name: 'Seller One', active: true },
    { id: B, name: 'Seller Two', active: true },
  ],
});

function harness(perms: readonly string[] = [GL_PERM]) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, world() as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Tester', permissions_set: perms } as never);
    c.set('allowedCompanyIds' as never, [1, 2] as never);
    await next();
  });
  app.get('/accounting/reports/collection', collectionReport as never);
  return app;
}
const read = async (qs: string, perms?: readonly string[]) => {
  const res = await harness(perms).request(`/accounting/reports/collection?${qs}`);
  return { status: res.status, body: await res.json() as any };
};
const JULY = 'from=2026-07-01&to=2026-07-31';

const sums = (n: any) => [n.label, n.payments, n.amountSen, n.chargeSen, n.notMatched, n.notMatchedSen, n.under];
const tree = (n: any): any => (n.children.length > 0 ? { [n.label]: n.children.map(tree) } : { [n.label]: n.lines.map((l: any) => l.id) });

describe('the Collection & merchant report', () => {
  test('the period\'s money by the day paid: Deposit and Balance by the Cash Flow\'s rule, each a total', async () => {
    const { status, body } = await read(JULY);
    expect(status).toBe(200);
    expect(body.thresholdPct).toBe(50);
    /* Deposit: the card and cash money, less the refund; SO-2's pay-up on a later day is Balance. */
    expect(sums(body.deposit.total)).toEqual(['Total', 6, 510_000, 5_020, 1, 100_000, 2]);
    expect(body.deposit.groups.map(sums)).toEqual([
      ['Merchant', 4, 510_000, 5_020, 1, 100_000, 2],
      ['Cash', 1, 50_000, 0, 0, 0, 1],
      ['Refunds', 1, -50_000, 0, 0, 0, 0],
    ]);
    expect(sums(body.balance.total)).toEqual(['Total', 1, 150_000, 0, 0, 0, 0]);
    expect(body.balance.groups.map(tree)).toEqual([{ 'Bank transfer / DuitNow': [{ 'Bank Transfer': ['p4'] }] }]);
    /* Out of the period, out of both views. */
    const ids = [body.deposit, body.balance].flatMap((v: any) => [...v.groups, ...v.outside]).flatMap(function all(n: any): string[] {
      return [...n.lines.map((l: any) => l.id), ...n.children.flatMap(all)];
    });
    expect(ids).not.toContain('p15');
    expect(ids).not.toContain('p3');
    expect(ids).not.toContain('x1');
  });

  test('method, then bank and plan or transfer type, in the company\'s own names and order', async () => {
    const { body } = await read(JULY);
    expect(body.deposit.groups.map(tree)).toEqual([
      { Merchant: [{ MBB: [{ 'One Shot': ['p1'] }] }, { Public: [{ 'One Shot': ['p7'] }] }, { HLB: [{ 'One Shot': ['p6'] }] }, { AEON: [{ '12 months': ['p5'] }] }] },
      { Cash: ['p2'] },
      { Refunds: ['p12'] },
    ]);
    const merchant = body.deposit.groups[0];
    const lineOf = (bank: string) => merchant.children.find((b: any) => b.label === bank).children[0].lines[0];
    /* Pinelabs is AEON's and PBB Public's; a transfer matched to a card line is card money. */
    expect(lineOf('AEON')).toMatchObject({ id: 'p5', note: 'keyed as Pinelabs' });
    expect(lineOf('Public')).toMatchObject({ id: 'p7', note: 'keyed as PBB' });
    expect(lineOf('HLB')).toMatchObject({ id: 'p6', note: 'keyed as Bank transfer / DuitNow' });
    expect(lineOf('MBB')).toMatchObject({ id: 'p1', note: '', salesperson: 'Seller One', customer: 'Customer of SO-1', paidOn: '2026-07-02' });
  });

  test('card money costs its share of Merchant Recon\'s lines; unmatched card money waits; other money costs nothing', async () => {
    const { body } = await read(JULY);
    const merchant = body.deposit.groups[0];
    const lineOf = (bank: string) => merchant.children.find((b: any) => b.label === bank).children[0].lines[0];
    /* The AEON line's fee 2,400 and its share of the report's 600 statement charge by gross (400). */
    expect(lineOf('AEON')).toMatchObject({ chargeSen: 2_800, chargePct: 1.4 });
    expect(lineOf('MBB')).toMatchObject({ chargeSen: 1_500, chargePct: 1 });
    expect(lineOf('HLB')).toMatchObject({ chargeSen: 720, chargePct: 1.2 });
    /* Another company's match never prices this one's payment. */
    expect(lineOf('Public')).toMatchObject({ chargeSen: null, chargePct: null });
    expect(merchant.chargePct).toBe(0.98);
    expect(body.deposit.groups[1].lines[0]).toMatchObject({ id: 'p2', chargeSen: 0, chargePct: null });
  });

  test('a refund is Deposit and in the total; a voucher, a conversion and AutoCount money are in no total', async () => {
    const { body } = await read(JULY);
    expect(body.deposit.groups[2].lines[0]).toMatchObject({ id: 'p12', amountSen: -50_000, note: 'Refunded by HRF-2607-001', orderPaidPct: null, under: false });
    expect(body.deposit.outside.map(sums)).toEqual([
      ['Voucher', 2, 30_000, 0, 0, 0, 0],
      ['Convert from another SO', 2, 0, 0, 0, 0, 0],
      ['From AutoCount', 1, 300_000, 0, 0, 0, 0],
    ]);
    const [voucher, convert] = body.deposit.outside;
    expect(voucher.lines.map((l: any) => [l.id, l.note])).toEqual([
      ['p13', 'order cancelled'],
      ['p14', 'keyed as Bank transfer / DuitNow · Voucher'],
    ]);
    expect(convert.lines.map((l: any) => [l.id, l.amountSen, l.note, l.salesperson])).toEqual([
      ['p9', -100_000, 'Moved to SO-7', 'Seller One'],
      ['p10', 100_000, 'From SO-6', 'Walk-in Agent'],
    ]);
    expect(body.balance.outside).toEqual([]);
  });

  test('under the line: a deposit whose order is paid less than the threshold by the period\'s end, each order once', async () => {
    const fifty = await read(JULY);
    const merchant = fifty.body.deposit.groups[0];
    const lineOf = (bank: string) => merchant.children.find((b: any) => b.label === bank).children[0].lines[0];
    /* SO-1: 2,000 of 5,000 by 31 July (the August payment does not count): under, under Merchant and Cash, once in the total. */
    expect(lineOf('MBB')).toMatchObject({ orderPaidPct: 40, under: true });
    expect(fifty.body.deposit.groups[1].lines[0]).toMatchObject({ orderPaidPct: 40, under: true });
    expect(lineOf('Public')).toMatchObject({ orderPaidPct: 25, under: true });
    expect(lineOf('HLB')).toMatchObject({ orderPaidPct: 60, under: false });
    expect(fifty.body.deposit.total.under).toBe(2);
    /* The Balance view marks nothing. */
    expect(fifty.body.balance.groups[0].children[0].lines[0]).toMatchObject({ orderPaidPct: null, under: false });

    const thirty = await read(`${JULY}&threshold=30`);
    expect(thirty.body.thresholdPct).toBe(30);
    expect(thirty.body.deposit.total.under).toBe(1);
    expect((await read(`${JULY}&threshold=abc`)).body.thresholdPct).toBe(50);
  });

  test('one salesman\'s money; the salesman list stays the period\'s whole', async () => {
    const { body } = await read(`${JULY}&salesperson=${B}`);
    expect(sums(body.deposit.total)).toEqual(['Total', 3, 360_000, 3_520, 1, 100_000, 1]);
    expect(body.balance.groups).toEqual([]);
    expect(body.deposit.outside.map((n: any) => n.label)).toEqual(['Voucher']);
    expect(body.salespeople).toEqual([{ id: A, name: 'Seller One' }, { id: B, name: 'Seller Two' }]);
  });

  test('By salesman: salesman, method, one detail level, payments; Deposit and Balance side by side, the totals the other views\'', async () => {
    const { body } = await read(JULY);
    const v = body.bySalesman;
    const named = (n: any) => (n.outside ? `${n.label} (in no total)` : n.label);
    const shape = (n: any): any => ({ [named(n)]: n.children.length > 0 ? n.children.map(shape) : n.lines.map((l: any) => l.id) });
    expect(v.groups.map(shape)).toEqual([
      { 'Seller Two': [{ Merchant: [{ Public: ['p7'] }, { HLB: ['p6'] }, { 'AEON · 12 months': ['p5'] }] }, { 'Voucher (in no total)': ['p13'] }] },
      { 'Seller One': [
        { Merchant: [{ MBB: ['p1'] }] }, { 'Bank transfer / DuitNow': [{ 'Bank Transfer': ['p4'] }] }, { Cash: ['p2'] }, { Refunds: ['p12'] },
        { 'Voucher (in no total)': ['p14'] }, { 'Convert from another SO (in no total)': ['p9'] }, { 'From AutoCount (in no total)': ['p8'] },
      ] },
      { 'Walk-in Agent': [{ 'Convert from another SO (in no total)': ['p10'] }] },
    ]);
    const money = (n: any) => [n.label, n.payments, n.depositSen, n.balanceSen, n.amountSen, n.chargeSen, n.notMatched, n.notMatchedSen, n.under];
    expect(v.groups.map(money)).toEqual([
      ['Seller Two', 3, 360_000, 0, 360_000, 3_520, 1, 100_000, 1],
      ['Seller One', 4, 150_000, 150_000, 300_000, 1_500, 0, 0, 1],
      ['Walk-in Agent', 0, 0, 0, 0, 0, 0, 0, 0],
    ]);
    expect(money(v.total)).toEqual(['Total', 7, 510_000, 150_000, 660_000, 5_020, 1, 100_000, 2]);
    expect([v.total.depositSen, v.total.balanceSen]).toEqual([body.deposit.total.amountSen, body.balance.total.amountSen]);
    expect(v.outside).toEqual([]);
    /* A transfer the order is paid up with is Balance; the charge and the under mark travel with the payment. */
    const sellerOne = v.groups[1];
    expect(sellerOne.children[1].children[0].lines[0]).toMatchObject({ id: 'p4', kind: 'balance', under: false });
    expect(sellerOne.children[0].children[0].lines[0]).toMatchObject({ id: 'p1', kind: 'deposit', chargeSen: 1_500, under: true });
    expect(sellerOne.children[4]).toMatchObject({ outside: true, payments: 1, depositSen: 10_000 });
    /* One salesman asked for: only that salesman. */
    expect((await read(`${JULY}&salesperson=${B}`)).body.bySalesman.groups.map((n: any) => n.label)).toEqual(['Seller Two']);
  });

  test('a bad range is refused, and the permission gate answers at this end', async () => {
    expect((await read('from=2026-07-31&to=2026-07-01')).status).toBe(400);
    expect((await read('from=July&to=2026-07-31')).status).toBe(400);
    expect((await read(JULY, ['scm.access'])).status).toBe(403);
  });
});

describe('By salesman\'s collection rates', () => {
  const SEPTEMBER = 'from=2026-09-01&to=2026-09-30';
  const rates = (n: any) => [n.label, n.depositSalesSen, n.depositSen, n.depositPct, n.balanceSalesSen, n.balanceSen, n.balancePct];
  const linesOf = (n: any): any[] => [...n.lines, ...n.children.flatMap(linesOf)];
  const september = async () => (await read(SEPTEMBER)).body.bySalesman;

  test('each side\'s money over the value of the orders it came in on, whatever month they were taken in', async () => {
    const v = await september();
    expect(v.groups.map(rates)).toEqual([
      ['Seller Two', 1_500_000, 860_000, 57.3, 0, 0, null],
      ['Seller One', 300_000, 50_000, 16.7, 1_130_000, 570_000, 50.4],
      ['Walk-in Agent', 0, 5_000, null, 0, 0, null],
    ]);
    expect(rates(v.total)).toEqual(['Total', 1_800_000, 915_000, 50.8, 1_130_000, 570_000, 50.4]);
    const { body } = await read(JULY);
    expect(rates(body.bySalesman.groups[1])).toEqual(['Seller One', 500_000, 150_000, 30, 300_000, 150_000, 50]);
  });

  test('an order paid twice in the period counts once for the salesman, and in full under each method; a refund lowers the deposit and brings no order in', async () => {
    const one = (await september()).groups[1];
    expect(one.children.filter((n: any) => !n.outside).map(rates)).toEqual([
      ['Bank transfer / DuitNow', 300_000, 90_000, 30, 1_130_000, 570_000, 50.4],
      ['Cash', 300_000, 60_000, 20, 0, 0, null],
      ['Refunds', 0, -100_000, null, 0, 0, null],
    ]);
    expect(linesOf(one).find((l) => l.id === 'q6')).toMatchObject({ salesSen: null, salesPct: null, note: 'Refunded by HRF-2607-001 · order cancelled' });
  });

  test('one payment for two orders counts both and names the other; one moved on whole counts only the order it went to; a later move counts too', async () => {
    const v = await september();
    const line = (id: string) => v.groups.flatMap(linesOf).find((l: any) => l.id === id);
    expect(line('q2')).toMatchObject({ kind: 'balance', salesSen: 400_000, salesPct: 50, note: '' });
    expect(line('q7')).toMatchObject({ kind: 'balance', salesSen: 730_000, salesPct: 50.7, note: 'part moved to SO-25' });
    expect(line('q11')).toMatchObject({ kind: 'deposit', salesSen: 620_000, salesPct: 50, note: 'all moved to SO-27' });
    expect(line('q12')).toMatchObject({ kind: 'deposit', salesSen: 500_000, salesPct: 50, note: '' });
    expect(line('q14')).toMatchObject({ kind: 'deposit', salesSen: 280_000, salesPct: 64.3, note: 'part moved to SO-29' });
    expect(line('q19')).toMatchObject({ salesSen: 100_000, salesPct: 120 });
    for (const id of ['q9', 'q16', 'q17']) expect(line(id)).toMatchObject({ salesSen: null, salesPct: null });
  });

  test('a move comes out of the payment of exactly that much, else the latest with enough left, never one paid after it', () => {
    const row = (id: string, day: string, amountSen: number, movedTo: string | null = null): OrderMoneyRow =>
      ({ id, docNo: 'SO-A', day, createdAt: `${day}T10:00:00`, amountSen, movedTo });
    const orders = (rows: OrderMoneyRow[]) => Object.fromEntries(paymentOrders(rows));
    expect(orders([row('a', '2026-09-01', 300), row('b', '2026-09-02', 900), row('m', '2026-09-03', -300, 'SO-B')]))
      .toEqual({ a: ['SO-B'], b: ['SO-A'] });
    expect(orders([row('a', '2026-09-01', 800), row('b', '2026-09-02', 900), row('c', '2026-09-02', 100), row('m', '2026-09-03', -300, 'SO-B')]))
      .toEqual({ a: ['SO-A'], b: ['SO-A', 'SO-B'], c: ['SO-A'] });
    expect(orders([row('a', '2026-09-01', 800), row('m', '2026-09-03', -300, 'SO-B'), row('b', '2026-09-10', 300)]))
      .toEqual({ a: ['SO-A', 'SO-B'], b: ['SO-A'] });
    expect(orders([row('a', '2026-09-01', 600), row('m1', '2026-09-03', -300, 'SO-B'), row('m2', '2026-09-03', -300, 'SO-C')]))
      .toEqual({ a: ['SO-B', 'SO-C'] });
    expect(orders([row('a', '2026-09-01', 200), row('m', '2026-09-03', -300, 'SO-B'), row('r', '2026-09-04', -200)]))
      .toEqual({ a: ['SO-A'] });
  });
});

describe('the names the report goes by', () => {
  test('a method is the company\'s own label and place, on or off; the app\'s otherwise', () => {
    const names = methodNames([
      { value: 'Online', label: 'Bank transfer', sort_order: 2, active: true },
      { value: 'Installment', label: 'Installment', sort_order: 3, active: false },
    ]);
    expect(['transfer', 'installment', 'cash', 'converted', 'imported', 'refund'].map(names.labelOf))
      .toEqual(['Bank transfer', 'Installment', 'Cash', 'Convert from another SO', 'From AutoCount', 'Refunds']);
    expect(names.rankOf('transfer')).toBeLessThan(names.rankOf('installment'));
    expect(names.rankOf('refund')).toBeLessThan(names.rankOf('converted'));
  });

  test('one bank, one key: Pinelabs is AEON (owner 2026-10-21), PBB is Public', () => {
    expect(['Pinelabs', 'AEON', 'PBB', 'Public', ' public bank ', 'MBB', 'GHL'].map(bankKeyOf))
      .toEqual(['aeon', 'aeon', 'public', 'public', 'public', 'mbb', 'ghl']);
  });
});
