/* The Collection report's Methods & charges view (owner 2026-12-04: merchant charge 和
   collection combine — 这个人收了多少钱、多少 percent、用什么方式收; 按收钱日期). Pinned:
     • the order payments paid in the range, by the day paid, under the order's
       salesman (the typed agent when the order has none), most money first;
     • online, card and cash add up to the money in; the total is every row's;
     • a card payment's charge is its share of the merchant-report lines it was
       matched with: the line fee plus the line's share of the report's
       statement charge; lines matched together share one cost over their gross;
       one line paid by two payments splits by amount;
     • a payment matched to a card line is card money whatever it was keyed as;
       a card payment not matched yet has no charge and is counted as such;
     • a conversion between orders, an AutoCount import and a fair voucher
       (owed by its organiser, on VOUCHER RECEIVED) are not money in;
       a cancelled order's payment is money that came in, and says so;
     • another company's payments and matches are never read;
     • a bad range, a missing permission and no active company are refused.
   Real handler, fake PostgREST (fakeSb). */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { collectionMethodsReport } from '../src/scm/routes/accounting-collection-methods';
import { buildCollectionMethods, paymentCharges, type MethodReport } from '../src/scm/lib/collection-methods';

const GL_PERM = 'scm.payment_voucher.post';

const pay = (id: string, co: number, doc: string, paidAt: string, method: string, amount: number, extra: Partial<Row> = {}): Row => ({
  id, company_id: co, so_doc_no: doc, paid_at: paidAt, method, merchant_provider: null, installment_months: null, online_type: null, amount_sen: amount, ...extra,
});
const settlementRow = (id: number, co: number, batchId: number, acquirer: string, gross: number, fee: number, lead: number | null = null): Row => ({
  id, company_id: co, batch_id: batchId, acquirer_code: acquirer, gross_sen: gross, fee_sen: fee, matched_with_row_id: lead,
});
const match = (id: number, co: number, rowId: number, paymentId: string, amount: number): Row => ({
  id, company_id: co, settlement_row_id: rowId, payment_source: 'SOPAY', payment_id: paymentId, amount_sen: amount,
});

const world = () => fakeSb({
  mfg_sales_orders: [
    { doc_no: 'HC-SO-2611-001', company_id: 1, salesperson_id: 's-1', agent: 'Ann', status: 'CONFIRMED' },
    { doc_no: 'HC-SO-2611-002', company_id: 1, salesperson_id: 's-2', agent: 'Ben', status: 'DELIVERED' },
    { doc_no: 'HC-SO-2611-003', company_id: 1, salesperson_id: null, agent: 'Walk-in desk', status: 'CANCELLED' },
    { doc_no: '2990-SO-2611-001', company_id: 2, salesperson_id: 's-9', agent: 'Cara', status: 'CONFIRMED' },
  ],
  staff: [
    { id: 's-1', name: 'Ann Tan' },
    { id: 's-2', name: 'Ben Lim' },
    { id: 's-9', name: 'Cara Ong' },
  ],
  mfg_sales_order_payments: [
    pay('p1', 1, 'HC-SO-2611-001', '2026-11-03', 'cash', 50_000),
    pay('p2', 1, 'HC-SO-2611-001', '2026-11-05', 'transfer', 200_000, { online_type: 'DuitNow' }),
    pay('p3', 1, 'HC-SO-2611-001', '2026-11-07', 'merchant', 300_000, { merchant_provider: 'MBB' }),
    pay('p4', 1, 'HC-SO-2611-002', '2026-11-08', 'installment', 100_000, { merchant_provider: 'PBB', installment_months: 12 }),
    pay('p5', 1, 'HC-SO-2611-002', '2026-11-09', 'merchant', 80_000, { merchant_provider: 'AEON' }),
    pay('p6', 1, 'HC-SO-2611-002', '2026-11-10', 'transfer', 40_000, { online_type: 'Bank Transfer' }),
    pay('p7', 1, 'HC-SO-2611-003', '2026-11-11', 'cash', 10_000),
    pay('p8', 1, 'HC-SO-2611-001', '2026-10-31', 'cash', 999),
    pay('p9', 1, 'HC-SO-2611-001', '2026-11-12', 'converted', -5_000),
    pay('p10', 1, 'HC-SO-2611-001', '2026-11-12', 'imported', 7_000),
    pay('p11', 1, 'HC-SO-2611-001', '2026-11-13', 'transfer', 30_000, { online_type: 'Voucher' }),
    pay('p12', 1, 'HC-SO-2611-003', '2026-11-14', 'voucher', 25_000),
    pay('q1', 2, '2990-SO-2611-001', '2026-11-05', 'cash', 123_400),
  ],
  acc_settlement_batches: [
    { id: 1, company_id: 1, adjustment_sen: 0 },
    { id: 2, company_id: 1, adjustment_sen: 2_000 },
    { id: 3, company_id: 1, adjustment_sen: 0 },
    { id: 9, company_id: 2, adjustment_sen: 0 },
  ],
  acc_settlement_rows: [
    settlementRow(11, 1, 1, 'MBB', 300_000, 3_000),
    settlementRow(21, 1, 2, 'PBB', 60_000, 600),
    settlementRow(22, 1, 2, 'PBB', 40_000, 400, 21),
    settlementRow(23, 1, 2, 'PBB', 100_000, 1_000),
    settlementRow(31, 1, 3, 'AEON', 40_000, 2_000),
    settlementRow(91, 2, 9, 'MBB', 300_000, 99_999),
  ],
  acc_settlement_matches: [
    match(1, 1, 11, 'p3', 300_000),
    match(2, 1, 21, 'p4', 100_000),
    match(3, 1, 31, 'p6', 40_000),
    match(9, 2, 91, 'p3', 300_000),
  ],
});

function harness(companyId: number | null, perms: readonly string[] = [GL_PERM]) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, world() as never);
    if (companyId != null) c.set('companyId' as never, companyId as never);
    c.set('houzsUser' as never, { name: 'Tester', permissions_set: perms } as never);
    if (companyId != null) c.set('allowedCompanyIds' as never, [1, 2] as never);
    await next();
  });
  app.get('/accounting/reports/collection-methods', collectionMethodsReport as never);
  return app;
}
const read = async (qs: string, companyId: number | null = 1, perms?: readonly string[]) => {
  const res = await harness(companyId, perms).request(`/accounting/reports/collection-methods?${qs}`);
  return { status: res.status, body: await res.json() as MethodReport & { error?: string } };
};
const NOV = 'from=2026-11-01&to=2026-11-30';
const sellerOf = (r: MethodReport, name: string) => r.rows.find((x) => x.salesperson === name);

describe('the Collection report, Methods & charges', () => {
  test('money in by the day paid, per salesman, online + card + cash, most money first; the total is every row', async () => {
    const { status, body } = await read(NOV);
    expect(status).toBe(200);
    expect(body.rows.map((r) => r.salesperson)).toEqual(['Ann Tan', 'Ben Lim', 'Walk-in desk']);
    expect(sellerOf(body, 'Ann Tan')).toMatchObject({ salespersonId: 's-1', payments: 3, collectedSen: 550_000, onlineSen: 200_000, cardSen: 300_000, cashSen: 50_000, chargeSen: 3_000, chargePct: 0.55 });
    expect(sellerOf(body, 'Ben Lim')).toMatchObject({ payments: 3, collectedSen: 220_000, onlineSen: 0, cardSen: 220_000, cashSen: 0, chargeSen: 4_000, chargePct: 1.82, notMatched: 1, notMatchedSen: 80_000 });
    expect(sellerOf(body, 'Walk-in desk')).toMatchObject({ salespersonId: null, collectedSen: 10_000, cashSen: 10_000 });
    expect(body.totals).toMatchObject({ payments: 7, collectedSen: 780_000, onlineSen: 200_000, cardSen: 520_000, cashSen: 60_000, chargeSen: 7_000, chargePct: 0.9, notMatched: 1 });
    for (const r of [...body.rows, body.totals]) expect(r.onlineSen + r.cardSen + r.cashSen).toBe(r.collectedSen);
  });

  test('a card payment costs its lines\' fee and statement-charge share; a swipe keyed as online is card; one not matched has no charge yet', async () => {
    const { body } = await read(NOV);
    const ben = sellerOf(body, 'Ben Lim')!;
    const byId = new Map(ben.list.map((p) => [p.id, p]));
    expect(byId.get('p4')).toMatchObject({ channel: 'card', how: 'Instalment · PBB · 12 months', chargeSen: 2_000 });
    expect(byId.get('p5')).toMatchObject({ channel: 'card', how: 'Card · AEON', chargeSen: null });
    expect(byId.get('p6')).toMatchObject({ channel: 'card', how: 'Card · AEON · keyed as online', chargeSen: 2_000 });
    const ann = sellerOf(body, 'Ann Tan')!;
    expect(ann.list.map((p) => [p.id, p.channel, p.how, p.chargeSen])).toEqual([
      ['p1', 'cash', 'Cash', 0],
      ['p2', 'online', 'Online · DuitNow', 0],
      ['p3', 'card', 'Card · MBB', 3_000],
    ]);
  });

  test('conversions, AutoCount imports and fair vouchers are not money in, outside the range is not read, a cancelled order\'s money is in and marked', async () => {
    const { body } = await read(NOV);
    const ids = body.rows.flatMap((r) => r.list.map((p) => p.id));
    expect(ids).not.toContain('p8');
    expect(ids).not.toContain('p9');
    expect(ids).not.toContain('p10');
    expect(ids).not.toContain('p11');
    expect(ids).not.toContain('p12');
    expect(sellerOf(body, 'Walk-in desk')!.list).toEqual([expect.objectContaining({ id: 'p7', orderCancelled: true })]);
  });

  test('another company\'s payments and matches are never read', async () => {
    const one = await read(NOV, 1);
    expect(one.body.rows.flatMap((r) => r.list.map((p) => p.id))).not.toContain('q1');
    expect(sellerOf(one.body, 'Ann Tan')!.list.find((p) => p.id === 'p3')!.chargeSen).toBe(3_000);
    const two = await read(NOV, 2);
    expect(two.body.rows.map((r) => [r.salesperson, r.collectedSen])).toEqual([['Cara Ong', 123_400]]);
  });

  test('one salesman only', async () => {
    const { body } = await read(`${NOV}&salesperson=s-2`);
    expect(body.rows.map((r) => r.salesperson)).toEqual(['Ben Lim']);
    expect(body.totals.collectedSen).toBe(220_000);
  });

  test('a bad range, a missing permission and no active company are refused', async () => {
    expect((await read('from=2026-11-30&to=2026-11-01')).status).toBe(400);
    expect((await read('from=nov&to=2026-11-30')).status).toBe(400);
    expect((await read(NOV, 1, [])).status).toBe(403);
    expect((await read(NOV, null)).status).toBe(409);
  });
});

describe('what card money cost, line by line', () => {
  test('one line paid by two payments splits its cost by amount', () => {
    const charges = paymentCharges(
      [{ id: 1, leadId: null, acquirer: 'MBB', grossSen: 10_000, feeSen: 250, statementShareSen: 50 }],
      [{ rowId: 1, paymentId: 'a', amountSen: 6_000 }, { rowId: 1, paymentId: 'b', amountSen: 4_000 }],
    );
    expect(charges.get('a')).toEqual({ chargeSen: 180, acquirer: 'MBB' });
    expect(charges.get('b')).toEqual({ chargeSen: 120, acquirer: 'MBB' });
  });

  test('a line with no gross costs nothing rather than dividing by zero', () => {
    const charges = paymentCharges([{ id: 1, leadId: null, acquirer: 'GHL', grossSen: 0, feeSen: 5_400, statementShareSen: 0 }], [{ rowId: 1, paymentId: 'a', amountSen: 0 }]);
    expect(charges.get('a')).toEqual({ chargeSen: 0, acquirer: 'GHL' });
  });

  test('an empty period is an empty report with zero totals', () => {
    const r = buildCollectionMethods('2026-11-01', '2026-11-30', [], new Map());
    expect(r.rows).toEqual([]);
    expect(r.totals).toMatchObject({ payments: 0, collectedSen: 0, chargeSen: 0, chargePct: 0 });
  });
});
