/* The Collection report's Deposit view by method (owner 2026-12-04: 点开 sales person
   就会看到他们用什么方式收钱，然后点开那个方式才看到订单; 也要能看到 charges). Pinned:
     • each salesman's deposit split by the method it came in by, in the
       company's order and under the company's own names; the methods' deposits
       add up to his deposit and their charges to his charges;
     • an order paid two ways is under each with its own part; an order with no
       deposit is under No deposit yet; a balance payment is no method's;
     • a payment matched to a card line is card whatever it was keyed as; an
       instalment is Installment whether keyed as that method or as Merchant
       with a plan; an old transfer with the Voucher sub-type is a Voucher;
     • the charge is Merchant Recon's, as Methods & charges reads it; card money
       not matched yet has none and is counted; other money costs nothing;
     • another company's matches and names are never read.
   Real handler, fake PostgREST (fakeSb); the grouping alone in the last block. */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { collectionReport } from '../src/scm/routes/accounting-collection';
import { depositMethods, depositPieces, methodNames } from '../src/scm/lib/collection-deposit-methods';

const CO = 2;
const OTHER = 1;
const GL_PERM = 'scm.payment_voucher.post';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

const so = (docNo: string, seller: string, totalSen: number): Row => ({
  company_id: CO, doc_no: docNo, so_date: '2026-07-10', status: 'CONFIRMED', debtor_name: `Customer of ${docNo}`,
  local_total_sen: totalSen, salesperson_id: seller, agent: null,
});
const pay = (id: string, docNo: string, amountSen: number, paidAt: string, method: string, extra: Row = {}): Row => ({
  id, company_id: CO, so_doc_no: docNo, amount_sen: amountSen, paid_at: paidAt, created_at: `${paidAt}T10:00:00+08:00`,
  method, merchant_provider: null, installment_months: null, online_type: null, ...extra,
});
const line = (id: number, co: number, batchId: number, acquirer: string, grossSen: number, feeSen: number): Row => ({
  id, company_id: co, batch_id: batchId, acquirer_code: acquirer, gross_sen: grossSen, fee_sen: feeSen, matched_with_row_id: null,
});
const match = (id: number, co: number, rowId: number, paymentId: string, amountSen: number): Row => ({
  id, company_id: co, settlement_row_id: rowId, payment_source: 'SOPAY', payment_id: paymentId, amount_sen: amountSen,
});
const option = (co: number, value: string, label: string, sortOrder: number, active = true): Row => ({
  id: `${co}-${value}`, company_id: co, category: 'payment_method', value, label, sort_order: sortOrder, active,
});

const world = () => fakeSb({
  mfg_sales_orders: [
    so('SO-1', A, 500_000), so('SO-2', A, 300_000), so('SO-3', A, 200_000), so('SO-8', A, 150_000),
    so('SO-4', B, 400_000), so('SO-5', B, 100_000), so('SO-6', B, 200_000), so('SO-7', B, 300_000),
  ],
  mfg_sales_order_payments: [
    pay('p1', 'SO-1', 150_000, '2026-07-10', 'merchant', { merchant_provider: 'GHL' }),
    pay('p2', 'SO-1', 50_000, '2026-07-10', 'cash'),
    pay('p3', 'SO-2', 300_000, '2026-07-11', 'installment', { merchant_provider: 'GHL', installment_months: 12 }),
    pay('p4', 'SO-8', 150_000, '2026-07-12', 'converted'),
    pay('p5', 'SO-4', 200_000, '2026-07-10', 'transfer'),
    pay('p6', 'SO-4', 50_000, '2026-07-10', 'merchant', { merchant_provider: 'AEON' }),
    pay('p7', 'SO-5', 60_000, '2026-07-10', 'transfer', { online_type: 'DuitNow' }),
    pay('p8', 'SO-5', 40_000, '2026-07-15', 'transfer', { online_type: 'Bank Transfer' }),
    pay('p9', 'SO-6', 100_000, '2026-07-10', 'transfer', { online_type: 'Voucher' }),
    pay('p10', 'SO-7', 300_000, '2026-07-10', 'merchant', { merchant_provider: 'MBB', installment_months: 6 }),
  ],
  acc_settlement_batches: [
    { id: 1, company_id: CO, adjustment_sen: 0 },
    { id: 2, company_id: CO, adjustment_sen: 0 },
    { id: 3, company_id: CO, adjustment_sen: 600 },
    { id: 9, company_id: OTHER, adjustment_sen: 0 },
  ],
  acc_settlement_rows: [
    line(11, CO, 1, 'GHL', 150_000, 1_800),
    line(12, CO, 1, 'GHL', 300_000, 12_000),
    line(13, CO, 2, 'HLB', 200_000, 2_400),
    line(14, CO, 3, 'MBB', 300_000, 9_000),
    line(91, OTHER, 9, 'GHL', 150_000, 99_999),
  ],
  acc_settlement_matches: [
    match(1, CO, 11, 'p1', 150_000),
    match(2, CO, 12, 'p3', 300_000),
    match(3, CO, 13, 'p5', 200_000),
    match(4, CO, 14, 'p10', 300_000),
    match(9, OTHER, 91, 'p6', 50_000),
  ],
  so_dropdown_options: [
    option(CO, 'Merchant', 'Merchant', 1), option(CO, 'Online', 'Bank transfer', 2),
    option(CO, 'Installment', 'Installment', 3), option(CO, 'Cash', 'Cash', 4),
    option(OTHER, 'Online', 'Bank transfer / DuitNow', 2),
  ],
  staff: [
    { id: A, name: 'Scarlett Chong Kar Yin', active: true },
    { id: B, name: 'Kah Wai', active: true },
  ],
});

function harness() {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, world() as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Tester', permissions_set: [GL_PERM] } as never);
    c.set('allowedCompanyIds' as never, [1, 2] as never);
    await next();
  });
  app.get('/accounting/reports/collection', collectionReport as never);
  return app;
}
const read = async () => {
  const res = await harness().request('/accounting/reports/collection?from=2026-07-01&to=2026-07-31');
  return { status: res.status, body: await res.json() as any };
};
const brief = (m: any) => [m.label, m.orders, m.totalSen, m.depositSen, m.depositPct, m.belowCount, m.chargeSen, m.chargePct, m.notMatched];

describe('the Deposit view by method', () => {
  test('a salesman\'s deposit by method, in the company\'s order and names; the parts add up to his deposit and charges', async () => {
    const { status, body } = await read();
    expect(status).toBe(200);
    const [scarlett, kahWai] = body.rows;
    expect(scarlett).toMatchObject({ salesperson: 'Scarlett Chong Kar Yin', orders: 4, totalSen: 1_150_000, depositSen: 650_000, chargeSen: 13_800, chargePct: 2.12, notMatched: 0, notMatchedSen: 0 });
    expect(scarlett.methods.map(brief)).toEqual([
      ['Merchant', 1, 500_000, 150_000, 30, 1, 1_800, 1.2, 0],
      ['Installment', 1, 300_000, 300_000, 100, 0, 12_000, 4, 0],
      ['Cash', 1, 500_000, 50_000, 10, 1, 0, 0, 0],
      ['Converted between orders', 1, 150_000, 150_000, 100, 0, 0, 0, 0],
      ['No deposit yet', 1, 200_000, 0, 0, 1, 0, 0, 0],
    ]);
    expect(kahWai).toMatchObject({ salesperson: 'Kah Wai', depositSen: 710_000, chargeSen: 12_000, chargePct: 1.69, notMatched: 1, notMatchedSen: 50_000 });
    expect(kahWai.methods.map(brief)).toEqual([
      ['Merchant', 1, 400_000, 250_000, 62.5, 0, 2_400, 0.96, 1],
      ['Bank transfer', 1, 100_000, 60_000, 60, 0, 0, 0, 0],
      ['Installment', 1, 300_000, 300_000, 100, 0, 9_600, 3.2, 0],
      ['Voucher', 1, 200_000, 100_000, 50, 0, 0, 0, 0],
    ]);
    for (const row of body.rows) {
      expect(row.methods.reduce((s: number, m: any) => s + m.depositSen, 0)).toBe(row.depositSen);
      expect(row.methods.reduce((s: number, m: any) => s + m.chargeSen, 0)).toBe(row.chargeSen);
    }
    expect(body.totals).toMatchObject({ depositSen: 1_360_000, chargeSen: 25_800, chargePct: 1.9, notMatched: 1, methods: [] });
  });

  test('an order paid two ways is under each with its own part and names the other; no deposit is its own line', async () => {
    const { body } = await read();
    const scarlett = body.rows[0];
    const of = (label: string) => scarlett.methods.find((m: any) => m.label === label).sos;
    expect(of('Merchant')).toEqual([{ docNo: 'SO-1', depositSen: 150_000, depositPct: 30, chargeSen: 1_800, chargePct: 1.2, notMatched: 0, how: 'GHL', alsoBy: ['Cash'] }]);
    expect(of('Cash')).toEqual([{ docNo: 'SO-1', depositSen: 50_000, depositPct: 10, chargeSen: 0, chargePct: 0, notMatched: 0, how: '', alsoBy: ['Merchant'] }]);
    expect(of('Installment')).toEqual([expect.objectContaining({ docNo: 'SO-2', how: 'GHL · 12 months', chargeSen: 12_000, chargePct: 4 })]);
    expect(of('No deposit yet')).toEqual([{ docNo: 'SO-3', depositSen: 0, depositPct: 0, chargeSen: null, chargePct: null, notMatched: 0, how: '', alsoBy: [] }]);
  });

  test('a swipe keyed as transfer is Merchant, a plan under Merchant is Installment, an old Voucher sub-type is Voucher, a balance is no method\'s', async () => {
    const { body } = await read();
    const kahWai = body.rows[1];
    const of = (label: string) => kahWai.methods.find((m: any) => m.label === label).sos;
    expect(of('Merchant')).toEqual([{
      docNo: 'SO-4', depositSen: 250_000, depositPct: 62.5, chargeSen: 2_400, chargePct: 0.96, notMatched: 1,
      how: 'HLB · keyed as Bank transfer, AEON', alsoBy: [],
    }]);
    expect(of('Installment')).toEqual([expect.objectContaining({ docNo: 'SO-7', how: 'MBB · 6 months', chargeSen: 9_600 })]);
    expect(of('Voucher')).toEqual([expect.objectContaining({ docNo: 'SO-6', depositSen: 100_000, chargeSen: 0 })]);
    expect(of('Bank transfer')).toEqual([expect.objectContaining({ docNo: 'SO-5', depositSen: 60_000, how: 'DuitNow' })]);
  });
});

describe('the grouping alone', () => {
  const names = methodNames([{ value: 'Online', label: 'Bank transfer', sort_order: 2 }, { value: 'Installment', label: 'Installment', sort_order: 9 }]);

  test('the company\'s names and places, the app\'s for a method it does not list', () => {
    expect(['merchant', 'transfer', 'installment', 'cash', 'voucher', 'converted', 'imported', 'cheque', 'none'].map(names.labelOf)).toEqual([
      'Merchant', 'Bank transfer', 'Installment', 'Cash', 'Voucher', 'Converted between orders', 'From AutoCount', 'Cheque', 'No deposit yet',
    ]);
    const order = ['none', 'imported', 'cheque', 'installment', 'cash', 'transfer', 'merchant'].sort((a, b) => names.rankOf(a) - names.rankOf(b));
    expect(order).toEqual(['merchant', 'transfer', 'cash', 'installment', 'cheque', 'imported', 'none']);
  });

  test('AutoCount money matched to a card line is Merchant and says so', () => {
    const pieces = depositPieces(
      [{ id: 'x', docNo: 'SO-X', amountSen: 10_000, method: 'imported', provider: null, months: null, onlineType: null }],
      new Map([['x', { chargeSen: 120, acquirer: 'GHL' }]]), names.labelOf,
    );
    expect(pieces).toEqual([{ docNo: 'SO-X', method: 'merchant', how: 'GHL · from AutoCount', amountSen: 10_000, chargeSen: 120 }]);
  });

  test('money converted in and out again leaves the order with no deposit', () => {
    const pieces = depositPieces([
      { id: 'in', docNo: 'SO-Y', amountSen: 50_000, method: 'converted', provider: null, months: null, onlineType: null },
      { id: 'out', docNo: 'SO-Y', amountSen: -50_000, method: 'converted', provider: null, months: null, onlineType: null },
    ], new Map(), names.labelOf);
    const rows = depositMethods([{ docNo: 'SO-Y', totalSen: 100_000, belowThreshold: true }], new Map([['SO-Y', pieces]]), names);
    expect(rows.map((r) => [r.method, r.orders, r.depositSen, r.belowCount])).toEqual([['none', 1, 0, 1]]);
  });
});
