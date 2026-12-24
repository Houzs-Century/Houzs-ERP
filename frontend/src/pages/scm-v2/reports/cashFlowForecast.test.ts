import { describe, expect, it } from 'vitest';
import { FORECAST_LEGEND, fcKey, forecastColumns, forecastNote as noteOf, fpKey, isForecastKey, partiesInOrder, rollForecast } from './cashFlowForecast';
import type { CashFlowForecast, CollectedMonth } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import type { StatementColumn, StatementLine } from './statementColumns';

const report = (opening: number, inSen: number, outSen: number): RpReport => ({
  from: '', to: '', byParty: false, columns: [{ code: 'FORECAST', name: 'P&L forecast' }], opening: { FORECAST: opening },
  receipts: [], payments: [], entries: [], card: { takingsSen: 0, transitSen: 0, codes: [] },
  totals: { receipts: {}, payments: {}, closing: {}, openingTotalSen: opening, receiptsTotalSen: inSen, paymentsTotalSen: outSen, closingTotalSen: opening + inSen - outSen },
  layout: { stored: true, tree: [], inSen, outSen },
});
const forecast = (o: Partial<CashFlowForecast> = {}): CashFlowForecast => ({
  from: '2026-10', to: '2026-11', currentMonth: '2026-11',
  months: [
    { month: '2026-10', future: false, report: report(0, 100, 40) },
    { month: '2026-11', future: false, report: report(0, 200, 50) },
    { month: '2026-12', future: true, report: report(0, 10, 300) },
    { month: '2027-01', future: true, report: report(0, 0, 0) },
  ],
  measured: { from: '2026-08-01', to: '2026-10-31' },
  receiptMix: [{ kind: 'DEP', months: 0, pct: 100 }],
  flagged: [], nonCash: [], docs: null, tf: null, books: null,
  collection: { from: '2026-11', measured: null, months: [], fairs: false, reason: null },
  ...o,
});
const docs = (o: Partial<NonNullable<CashFlowForecast['docs']>> = {}): NonNullable<CashFlowForecast['docs']> => ({
  months: [
    { month: '2026-11', future: false, report: report(0, 700, 100) },
    { month: '2026-12', future: true, report: report(0, 50, 400) },
    { month: '2027-01', future: true, report: report(0, 0, 0) },
    { month: '2027-02', future: true, report: report(0, 0, 25) },
  ],
  asAt: '2026-11-01', undated: [], beyond: { orders: 0, orderSen: 0, bills: 0, billSen: 0 }, flagged: [],
  ...o,
});
const forecastNote = (f: CashFlowForecast): string => noteOf(f, false);
const MONTHS: StatementColumn[] = [
  { key: 'total', label: 'Total', kind: 'total', from: '2026-10-01', to: '2026-11-30', pct: true },
  { key: '2026-11', label: 'Nov 2026', sub: 'to 24/11/2026 *', kind: 'period', from: '2026-11-01', to: '2026-11-30', pct: true },
  { key: '2026-10', label: 'Oct 2026', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: true },
];

describe('the P&L forecast beside the months', () => {
  it('Total first; the later months newest first, forecast alone; then each month Actual | P&L forecast under its name', () => {
    const cols = forecastColumns(MONTHS, forecast());
    expect(cols.map((c) => [c.key, c.group?.label ?? '', c.label, c.mark ?? ''])).toEqual([
      ['total', '', 'Total', ''],
      ['fp:2027-01', 'Jan 2027', 'P&L forecast', 'violet'], ['fp:2026-12', 'Dec 2026', 'P&L forecast', 'violet'],
      ['2026-11', 'Nov 2026', 'Actual', 'petrol'], ['fp:2026-11', 'Nov 2026', 'P&L forecast', 'violet'],
      ['2026-10', 'Oct 2026', 'Actual', 'petrol'], ['fp:2026-10', 'Oct 2026', 'P&L forecast', 'violet'],
    ]);
    expect(cols[3]!.group).toEqual({ key: '2026-11', label: 'Nov 2026', sub: 'to 24/11/2026 *' });
    expect(cols[1]!).toMatchObject({ from: '2027-01-01', to: '2027-01-31' });
    expect(isForecastKey(fpKey('2026-10'))).toBe(true);
    expect(isForecastKey('2026-10')).toBe(false);
  });

  it("each of a month's columns has its own % of the side's total, as the Actual's months do (owner 2026-12-21)", () => {
    expect(forecastColumns(MONTHS, forecast({ docs: docs() })).filter((c) => !c.pct).map((c) => c.key)).toEqual([]);
  });

  it("a month of the range starts from its own actual b/f; a later month from the forecast c/f before it; a month whose actual is not read runs on too", () => {
    const rolled = rollForecast(forecast(), { '2026-10': report(1_000, 0, 0), '2026-11': report(5_000, 0, 0) });
    expect(Object.entries(rolled).map(([k, r]) => [k, r.totals.openingTotalSen, r.totals.closingTotalSen, r.opening.FORECAST])).toEqual([
      ['fp:2026-10', 1_000, 1_060, 1_000],
      ['fp:2026-11', 5_000, 5_150, 5_000],
      ['fp:2026-12', 5_150, 4_860, 5_150],
      ['fp:2027-01', 4_860, 4_860, 4_860],
    ]);
    expect(rollForecast(forecast(), {})['fp:2026-11']!.totals.openingTotalSen).toBe(60);
  });

  it('the note says the receipts mix, the non-cash lines and at most twelve suppliers without a term', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ id: `s${i}`, code: `400-${i}`, name: `Supplier ${String(i).padStart(2, '0')}` }));
    const note = forecastNote(forecast({
      receiptMix: [{ kind: 'DEP', months: 0, pct: 55.5 }, { kind: 'BAL', months: 2, pct: 44.5 }],
      nonCash: [{ code: '900-D001', name: 'DEPRECIATION' }],
      flagged: many,
    }));
    expect(note).toContain('as the customers paid from Aug 2026 to Oct 2026: 55.5% as deposits in the order month, 44.5% as settlements 2 months after.');
    expect(note).toContain('Each supplier’s part of a purchase line is paid after its payment term; Other, a supplier without a term and a line no supplier billed lately, a month later.');
    expect(note).toContain('Left out as moving no cash: 900-D001 DEPRECIATION.');
    expect(note).toContain('(14): Supplier 00,');
    expect(note).toContain('Supplier 11 and 2 more.');
    expect(note).not.toContain('Supplier 12');
    expect(forecastNote(forecast())).not.toContain('No payment term');
    expect(forecastNote(forecast())).not.toContain('Orders & bills');
  });

  const measured = { from: '2026-08-01', to: '2026-10-31', depositSen: 636, ordersSen: 1000, settlementSen: 340, salesSen: 1000, depositBp: 6360, settlementBp: 3400 };
  const month = (ym: string, o: Partial<CollectedMonth> = {}): CollectedMonth => ({
    month: ym, newOrdersSen: 100, onTypedSales: false, depositBp: 6360, depositTyped: false, depositSen: 64, salesSen: 100, settlementBp: 3400, settlementTyped: false, settlementSen: 34, ...o,
  });

  it('from the current month on: the collection rates it used, a typed one named; any other month by the mix; the fairs on their own delays', () => {
    const note = forecastNote(forecast({
      collection: { from: '2026-11', measured, months: [month('2026-11'), month('2026-12', { depositBp: 5000, depositTyped: true }), month('2027-01')], fairs: true, reason: null },
    }));
    expect(note).toContain("From Nov 2026 the customers' money comes in the month itself: the deposits are the month's new orders times the deposit rate, the settlements the month's Forecast P&L sales times the settlement rate.");
    expect(note).toContain("The rates are the actual Cash Flow's from Aug 2026 to Oct 2026: deposits 63.6% of the orders taken, settlements 34.0% of the P&L's sales; typed in Collection rates: Dec 2026 deposits 50.0%.");
    expect(note).toContain("Any other month's sales come in as the customers paid from Aug 2026 to Oct 2026: 100% as deposits in the order month.");
    expect(note).toContain('the commission and the setup & dismantle transport a month later, the booth setup two months later.');
    expect(note).not.toContain('Sales come in as');
  });

  it("the months whose typed sales stand for their new orders, as runs (owner 2026-12-22: 「有的话就跟着手打这些」); none, nothing said", () => {
    const typed = (ym: string) => month(ym, { onTypedSales: true });
    const note = forecastNote(forecast({
      collection: { from: '2026-12', measured, months: [typed('2026-12'), typed('2027-01'), typed('2027-02'), month('2027-03'), typed('2027-04'), typed('2027-12'), typed('2028-01')], fairs: false, reason: null },
    }));
    expect(note).toContain("Where the Forecast P&L's sales are typed (Dec 2026 to Feb 2027, Apr 2027, Dec 2027 to Jan 2028), those sales stand for the month's new orders.");
    expect(forecastNote(forecast({ collection: { from: '2026-12', measured, months: [month('2026-12')], fairs: false, reason: null } }))).not.toContain('those sales stand for');
  });

  it('every month by the rates and no fairs: neither the mix nor the fairs are said', () => {
    const all = forecastNote(forecast({
      collection: { from: '2026-10', measured, months: ['2026-10', '2026-11', '2026-12', '2027-01'].map((ym) => month(ym)), fairs: false, reason: null },
    }));
    expect(all).not.toContain('as the customers paid');
    expect(all).not.toContain("The fairs' costs");
  });

  it('the rates not used: the mix, and why; a server without the rates (the minutes a release takes): the mix', () => {
    expect(forecastNote(forecast({ collection: { from: '2026-11', measured: null, months: [], fairs: false, reason: 'the Forecast P&L was worked out over other months' } })))
      .toContain('Sales come in as the customers paid from Aug 2026 to Oct 2026: 100% as deposits in the order month. The collection rates are not used: the Forecast P&L was worked out over other months.');
    expect(forecastNote(forecast({ collection: null }))).toContain('Sales come in as the customers paid from Aug 2026 to Oct 2026: 100% as deposits in the order month.');
  });
});

describe('the Orders & bills column beside them', () => {
  it('from the current month on: each month Actual | Orders & bills | P&L forecast; a later month its forecasts alone, a month only one reaches with that one', () => {
    const cols = forecastColumns(MONTHS, forecast({ docs: docs() }));
    expect(cols.map((c) => [c.key, c.group?.label ?? '', c.label, c.mark ?? ''])).toEqual([
      ['total', '', 'Total', ''],
      ['fc:2027-02', 'Feb 2027', 'Orders & bills', 'blue'],
      ['fc:2027-01', 'Jan 2027', 'Orders & bills', 'blue'], ['fp:2027-01', 'Jan 2027', 'P&L forecast', 'violet'],
      ['fc:2026-12', 'Dec 2026', 'Orders & bills', 'blue'], ['fp:2026-12', 'Dec 2026', 'P&L forecast', 'violet'],
      ['2026-11', 'Nov 2026', 'Actual', 'petrol'], ['fc:2026-11', 'Nov 2026', 'Orders & bills', 'blue'], ['fp:2026-11', 'Nov 2026', 'P&L forecast', 'violet'],
      ['2026-10', 'Oct 2026', 'Actual', 'petrol'], ['fp:2026-10', 'Oct 2026', 'P&L forecast', 'violet'],
    ]);
    /* Owner 2026-12-22 「帮我用颜色区分吧」: each forecast washed in its colour down the column, Actual and Total plain. */
    expect(Object.fromEntries(cols.map((c) => [c.key, c.tint ?? null]))).toMatchObject({
      total: null, 'fc:2027-02': 'orders', 'fp:2027-01': 'forecast', '2026-11': null, 'fc:2026-11': 'orders', 'fp:2026-11': 'forecast', '2026-10': null,
    });
    expect(FORECAST_LEGEND.map((it) => [it.label, it.tint])).toEqual([['Actual', null], ['Orders & bills', 'orders'], ['P&L forecast', 'forecast']]);
    expect(cols[1]!).toMatchObject({ from: '2027-02-01', to: '2027-02-28', group: { key: '2027-02', label: 'Feb 2027', sub: 'Forecast only' } });
    expect(isForecastKey(fcKey('2026-11'))).toBe(true);
  });

  it('each forecast rolls on its own: Orders & bills from the current month’s actual b/f, then its own c/f', () => {
    const rolled = rollForecast(forecast({ docs: docs() }), { '2026-10': report(1_000, 0, 0), '2026-11': report(5_000, 0, 0) });
    expect(['fc:2026-11', 'fc:2026-12', 'fc:2027-01', 'fc:2027-02'].map((k) => [k, rolled[k]!.totals.openingTotalSen, rolled[k]!.totals.closingTotalSen])).toEqual([
      ['fc:2026-11', 5_000, 5_600], ['fc:2026-12', 5_600, 5_250], ['fc:2027-01', 5_250, 5_250], ['fc:2027-02', 5_250, 5_225],
    ]);
    expect(rolled['fp:2026-12']!.totals.openingTotalSen).toBe(5_150);
  });

  it('the note says what the column holds, the orders in no month by year, what falls after the last month, the bills timed without a term', () => {
    const note = forecastNote(forecast({ docs: docs({
      undated: [{ year: '2025', orders: 2, sen: 7_000_00 }, { year: '2026', orders: 1, sen: 1_000_00 }],
      beyond: { orders: 1, orderSen: 5_000_00, bills: 3, billSen: 12_34 },
      flagged: ['Beta Supplies'],
    }) }));
    expect(note.startsWith('Orders & bills: the money already in hand.')).toBe(true);
    expect(note).toContain('one whose delivery date had passed is in Nov 2026 on its own row.');
    expect(note).toContain('Open orders with no delivery date, in no month (3): 2 ordered in 2025, RM 7,000.00; 1 ordered in 2026, RM 1,000.00.');
    expect(note).toContain('Delivery after the last month shown: 1 open order, RM 5,000.00.');
    expect(note).toContain('Due after the last month shown: 3 bills, RM 12.34.');
    expect(note).toContain('Bills timed a month later for want of a payment term (1): Beta Supplies.');
    expect(forecastNote(forecast({ docs: docs() }))).not.toContain('in no month');
  });

  it('what the books add is said: the bills owed on the 1st, last month’s payroll, the instalments where nothing is keyed (owner 2026-12-18)', () => {
    const note = forecastNote(forecast({ books: { asAt: '2026-11-01', bills: 3, billSen: 1_500_00, payrollMonth: '2026-10', payrollSen: 900_00, instalments: 2, instalmentSen: 250_00 } }));
    expect(note).toContain('From the books: the supplier bills owed when Nov 2026 began (3, RM 1,500.00), each on its planned day, else its due date, else its payment term, one already past that in Nov 2026 on its own row, a month\'s other costs less the bills already counted on the same account; Oct 2026\'s payroll (RM 900.00) in Nov 2026.');
    expect(note).toContain('Loan, hire-purchase and tax instalments (2 accounts, RM 250.00 a month): a third of what the bank paid from Aug 2026 to Oct 2026, in every month Capex & financing keys nothing for them.');
    expect(forecastNote(forecast({ books: { asAt: '2026-11-01', bills: 0, billSen: 0, payrollMonth: '2026-10', payrollSen: 0, instalments: 0, instalmentSen: 0 } }))).not.toContain('instalments (');
    expect(forecastNote(forecast())).not.toContain('From the books');
  });

  it('the trade-finance plan is said: what is owed, when it is repaid, the suppliers it pays, the interest line left out', () => {
    const note = forecastNote(forecast({ tf: {
      facilities: [{ code: '460-0009', lender: 'SAMPLE BANK', tenorDays: 60, rateBp: 67, owedNowSen: 200_000, suppliers: ['Alpha Trading'] }],
      interestLeftOut: [{ code: '900-L004', name: 'LOAN INTEREST' }],
    } }));
    expect(note).toContain('Trade finance (SAMPLE BANK): RM 2,000.00 owed today, each draw repaid on the due date typed on its payment voucher, else 2 months after it, with the interest typed there, else 0.67% of the draw; its planned draws pay Alpha Trading.');
    expect(note).toContain("The Forecast P&L's 900-L004 LOAN INTEREST is left out: the interest comes with each repayment.");
    expect(forecastNote(forecast({ tf: { facilities: [{ code: '460-0009', lender: 'B', tenorDays: 30, rateBp: 0, owedNowSen: 0, suppliers: [] }], interestLeftOut: [] } })))
      .toContain('Trade finance (B): RM 0.00 owed today, each draw repaid on the due date typed on its payment voucher, else a month after it, with the interest typed there, else 0.00% of the draw.');
  });
});

/* Owner 2026-12-21: the forecast also by debtor / creditor. */
describe('by debtor / creditor', () => {
  const row = (id: string, label: string, code: string, depth = 2): StatementLine => ({ id, label, code, kind: 'row', depth, cells: {} });
  const plain = (id: string, kind: StatementLine['kind']): StatementLine => ({ id, label: id, kind, depth: 1, cells: {} });

  it('the parties of a control account in name order, whichever column brought them; every other line where it was', () => {
    const lines = [
      plain('cat', 'category'), row('c', 'Charlie · AR', '300-0000'), row('a', 'alpha · AR', '300-0000'), row('b10', 'Bravo 10 · AR', '300-0000'), row('b9', 'BRAVO 9 · AR', '300-0000'),
      row('z', 'Zulu · AP', '400-0000'), row('y', 'Yankee · OTHER', '405-0000'), row('x', 'Xray · OTHER', '405-0000'), row('deep', 'Alpha · OTHER', '405-0000', 3),
      plain('tot', 'total'), row('r', '900-R001 · RENTAL', '900-R001'), row('l', '900-L001 · LEGAL', '900-L001'),
    ];
    expect(partiesInOrder(lines).map((l) => l.id)).toEqual(['cat', 'a', 'b9', 'b10', 'c', 'z', 'x', 'y', 'deep', 'tot', 'r', 'l']);
    expect(partiesInOrder([])).toEqual([]);
  });

  it('the note says whose row each figure is on, and no longer speaks of a row for what is late', () => {
    const f = forecast({ docs: docs(), books: { asAt: '2026-11-01', bills: 3, billSen: 1_500_00, payrollMonth: '2026-10', payrollSen: 900_00, instalments: 0, instalmentSen: 0 } });
    const note = noteOf(f, true);
    expect(note.startsWith("By debtor / creditor: an order's balance is on its customer's row, a bill and a supplier's part of a purchase on the supplier's;")).toBe(true);
    expect(note).toContain('one whose delivery date had passed is in Nov 2026.');
    expect(note).toContain('a bill already past that is in Nov 2026.');
    expect(note).toContain('one already past that in Nov 2026, a month');
    expect(note).not.toContain('on its own row');
    expect(noteOf(f, false)).not.toContain('By debtor / creditor');
  });
});
