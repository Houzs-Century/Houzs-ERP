/* The running month's "still to come" (owner 2026-12-28 「做」: 当月 = 已经收付的 + 月底前还要收付的). Pinned, figure by
   figure: on the 1st the month pays what its forecast says; paying a bill moves it from Upcoming to Actual and the two
   together never change, whichever month the bill was due in; an estimate paid in full leaves Upcoming and one paid over
   adds nothing; a bill paid early is in Actual only; a bill of the month due in it is still to pay, one due later is
   covered by the month's figure; the orders to deliver from today on, a delivery date gone by left out and counted; an
   estimate says what was taken off it. Made-up names and figures. */
import { describe, expect, test } from 'vitest';
import type { DueBill, OpenOrder } from './cashflow-docs-forecast';
import type { CashLeg } from './cashflow-pnl-forecast';
import { purchasesStillPlanned, upcomingLegs, type ActualRow, type UpcomingInput } from './cashflow-upcoming';

const C = '2026-12';
const AP = { code: '400-0000', name: 'TRADE CREDITORS' };
const bill = (docNo: string, date: string, sen: number, code: string, over: Partial<DueBill> = {}): DueBill => ({
  supplierCode: '405-S001', supplier: 'Sample Hall', kind: 'API', docNo, date, dueDate: null, sen,
  plannedOn: null, term: { months: 1, flagged: false }, parts: [{ code, name: `Account ${code}`, sen }], ...over,
});
const leg = (code: string, sen: number, over: Partial<CashLeg> = {}): CashLeg => ({
  ym: C, fromYm: C, ref: null, source: 'pnl', flow: 'out', code, key: code, name: `Account ${code}`, sen, party: `Account ${code}`, who: null, note: 'Dec 2026 Forecast P&L', ...over,
});
const customers = (kind: 'DEP' | 'BAL', sen: number): CashLeg => leg('300-0000', sen, {
  flow: 'in', key: `300-0000:${kind}:FC`, name: 'Forecast sales', group: { id: kind, label: kind === 'DEP' ? 'Deposit' : 'Settlement' }, who: { kind: 'customer', code: 'FC' },
});
const row = (code: string, totalSen: number, over: Partial<ActualRow> = {}): ActualRow => ({ key: code, code, totalSen, ...over });
const order = (docNo: string, deliveryDate: string | null, balanceSen: number): OpenOrder => ({ docNo, soDate: '2026-11-02', customer: `Customer ${docNo}`, customerCode: null, balanceSen, deliveryDate });
const run = (over: Partial<UpcomingInput>) => upcomingLegs({
  currentYm: C, today: '2026-12-28', arCode: '300-0000', otherDebtorCode: '305-0000', ap: AP, purchaseCodes: new Set(['601-0001']),
  then: [], now: [], orders: [], soFar: { receipts: [], payments: [] }, pnl: [], payroll: [], typed: [], tf: [], general: null, ...over,
});
const lines = (legs: readonly CashLeg[]) => legs.map((l) => [l.key, l.ref, l.sen]);
const sum = (legs: readonly CashLeg[]): number => legs.reduce((n, l) => n + (l.flow === 'in' ? l.sen : -l.sen), 0);
const RENT = '900-R032';

describe('the costs of the running month', () => {
  const late = bill('API-1', '2026-09-20', 24_000, RENT, { dueDate: '2026-10-20' });
  const due = bill('API-2', '2026-11-15', 17_000, RENT, { dueDate: '2026-12-15' });
  const next = bill('API-3', '2026-11-25', 9_000, RENT, { dueDate: '2027-01-25' });
  const then = [late, due, next];
  const pnl = [leg(RENT, 100_000, { note: 'Dec 2026 fairs' })];

  test("on the 1st: the bills due this month, the rest of the month's figure, and the past-due bills on top of it", () => {
    const { legs } = run({ then, now: then, pnl });
    expect(lines(legs)).toEqual([['400-0000:LATE', 'API-1', 24_000], [RENT, 'API-2', 17_000], [RENT, null, 83_000]]);
    expect(legs[2]!.note).toBe('Estimate: RM 1,000.00 for the month, less RM 170.00 of bills still to pay · Dec 2026 fairs');
  });

  test('paying a bill moves it from Upcoming to Actual: the two together stay, whichever month the bill was due in', () => {
    const paidOn = (sen: number) => ({ receipts: [], payments: [row(RENT, sen)] });
    const whole = (now: DueBill[], paid: number): number => paid - sum(run({ then, now, pnl, soFar: paidOn(paid) }).legs);
    expect(whole(then, 0)).toBe(124_000);
    expect(whole([late, next], 17_000)).toBe(124_000);
    expect(whole([due, next], 24_000)).toBe(124_000);
    expect(whole([next], 41_000)).toBe(124_000);
    expect(whole([late, due], 9_000)).toBe(124_000 + 9_000);
    expect(whole([{ ...late, sen: 14_000 }, due, next], 10_000)).toBe(124_000);
  });

  test('what was paid without a bill, or on a bill of the month, comes off the figure; paid in full it leaves, paid over it adds nothing', () => {
    const left = (paid: number) => lines(run({ then: [], now: [], pnl, soFar: { receipts: [], payments: [row(RENT, paid)] } }).legs);
    expect(left(60_000)).toEqual([[RENT, null, 40_000]]);
    expect(left(100_000)).toEqual([]);
    expect(left(130_000)).toEqual([]);
    expect(run({ pnl, soFar: { receipts: [], payments: [row(RENT, 60_000)] } }).legs[0]!.note)
      .toBe('Estimate: RM 1,000.00 for the month, less RM 600.00 paid so far · Dec 2026 fairs');
    expect(run({ pnl }).legs[0]!.note).toBe('Estimate: RM 1,000.00 for the month, nothing paid so far · Dec 2026 fairs');
  });

  test("a bill of the month due in it is still to pay; one due next month is covered by the month's figure", () => {
    const own = bill('API-4', '2026-12-10', 30_000, RENT, { dueDate: '2026-12-30' });
    const later = bill('API-5', '2026-12-12', 50_000, RENT, { dueDate: '2027-01-12' });
    expect(lines(run({ now: [own, later], pnl }).legs)).toEqual([[RENT, 'API-4', 30_000], [RENT, null, 70_000]]);
  });

  test('the instalments and Capex & financing share the account with the forecast; a transfer between own banks is no payment', () => {
    const typed = [leg('460-0001', 40_000, { source: 'input', note: 'a third' }), leg('202-1000', 5_000, { source: 'input', note: 'keyed' }), leg('460-0002', 70_000, { source: 'input', flow: 'in', note: 'keyed' })];
    const { legs } = run({ typed, soFar: { receipts: [row('460-0002', 20_000)], payments: [row('460-0001', 40_000), row('202-1000', 5_000, { key: 'XFER:202-1000' })] } });
    expect(legs.map((l) => [l.flow, l.key, l.sen, l.note])).toEqual([
      ['in', '460-0002', 50_000, 'Estimate: RM 700.00 for the month, less RM 200.00 received so far · keyed'],
      ['out', '202-1000', 5_000, 'Estimate: RM 50.00 for the month, nothing paid so far · keyed'],
    ]);
  });

  test("a typed month's operating expense line stands for the costs with no figure: what the month spent on them comes off it, the bills owed when it began aside", () => {
    const OPEX = '900-O001';
    const owedBefore = bill('API-6', '2026-11-20', 20_000, '900-A015');
    const billOfTheMonth = bill('API-7', '2026-12-10', 6_000, '900-S001', { dueDate: '2026-12-30' });
    const books = {
      pnl: [leg(RENT, 30_000), leg(OPEX, 90_000)], then: [owedBefore], now: [billOfTheMonth],
      soFar: { receipts: [], payments: [row(RENT, 10_000), row('900-A015', 25_000), row(OPEX, 12_000), row('202-2000', 9_000)] },
    };
    const { legs } = run({ ...books, general: { code: OPEX, covers: new Set([OPEX, RENT, '900-A015', '900-S001']) } });
    expect(lines(legs)).toEqual([['900-S001', 'API-7', 6_000], [RENT, null, 20_000], [OPEX, null, 67_000]]);
    expect(legs[2]!.note).toBe('Estimate: RM 900.00 for the month, less RM 170.00 paid so far (RM 50.00 of it on costs with no figure of their own) and RM 60.00 of bills still to pay · Dec 2026 Forecast P&L');
    expect(lines(run(books).legs)).toEqual([['900-S001', 'API-7', 6_000], [RENT, null, 20_000], [OPEX, null, 78_000]]);
  });
});

describe("last month's payroll and other income", () => {
  test('one figure over its accounts: paid on one of them, the rest is still to pay', () => {
    const payroll = [leg('410-0010', 90_000, { source: 'books', fromYm: '2026-11' }), leg('410-0020', 10_000, { source: 'books', fromYm: '2026-11' })];
    expect(lines(run({ payroll, soFar: { receipts: [], payments: [row('410-0010', 80_000)] } }).legs)).toEqual([['410-0010', null, 18_000], ['410-0020', null, 2_000]]);
    expect(run({ payroll, soFar: { receipts: [], payments: [row('410-0010', 100_000)] } }).legs).toEqual([]);
  });

  test("other income: less what came in on it and on the other debtors' control", () => {
    const pnl = [leg('530-0000', 60_000, { flow: 'in' }), leg('531-0000', 40_000, { flow: 'in' })];
    const { legs } = run({ pnl, soFar: { receipts: [row('530-0000', 10_000), row('305-0000', 40_000)], payments: [] } });
    expect(legs.map((l) => [l.flow, l.key, l.sen])).toEqual([['in', '530-0000', 30_000], ['in', '531-0000', 20_000]]);
  });
});

describe("the customers' money", () => {
  const pnl = [customers('DEP', 100_000), customers('BAL', 80_000)];
  const got = (dep: number, bal: number) => ({
    receipts: [row('300-0000', dep, { key: '300-0000:DEP:CASH', group: { id: 'DEP' } }), row('300-0000', bal, { key: '300-0000:BAL:CASH', group: { id: 'BAL' } }), row('300-0000', -3_000, { key: '300-0000:REFUND' })],
    payments: [],
  });

  test('Deposit: the forecast less what came in, nothing once more did; Settlement: the orders to deliver from today to the month-end, topped up to the forecast', () => {
    const orders = [
      order('SO-1', '2026-12-28', 10_000), order('SO-2', '2026-12-31', 15_000), order('SO-3', '2026-12-27', 6_000), order('SO-4', '2026-11-03', 4_000),
      order('SO-5', '2027-01-02', 90_000), order('SO-6', null, 70_000), order('SO-7', '2026-12-29', 0),
    ];
    const { legs, passed } = run({ pnl, orders, soFar: got(30_000, 40_000) });
    expect(legs.map((l) => [l.key, l.ref, l.sen, l.group?.id])).toEqual([
      ['300-0000:DEP:FC', null, 70_000, 'DEP'], ['300-0000:BAL:ORD', 'SO-1', 10_000, 'BAL'], ['300-0000:BAL:ORD', 'SO-2', 15_000, 'BAL'], ['300-0000:BAL:FC', null, 15_000, 'BAL'],
    ]);
    expect(legs[3]!.note).toBe('Estimate: RM 800.00 for the month, less RM 400.00 received so far and RM 250.00 of open orders still to deliver · Dec 2026 Forecast P&L');
    expect(passed).toEqual({ orders: 2, sen: 10_000 });
    expect(lines(run({ pnl, orders, soFar: got(120_000, 79_000) }).legs)).toEqual([['300-0000:BAL:ORD', 'SO-1', 10_000], ['300-0000:BAL:ORD', 'SO-2', 15_000]]);
  });
});

describe('suppliers and trade finance', () => {
  const supplier = { supplierCode: '400-A001', supplier: 'Alpha Trading', kind: 'PI' as const };
  const purchase = (ym: string, sen: number, code = '400-A001') => leg('601-0001', sen, { ym, party: 'Alpha Trading', who: { kind: 'supplier', code } });

  test('a bill paid this month but due later is in Actual only; one still owed waits for its month', () => {
    const early = bill('PI-1', '2026-11-20', 40_000, '601-0001', { ...supplier, dueDate: '2027-01-20' });
    expect(run({ then: [early], now: [], soFar: { receipts: [], payments: [row('601-0001', 40_000)] } }).legs).toEqual([]);
    expect(run({ then: [early], now: [early] }).legs).toEqual([]);
  });

  test("the planned purchases less the supplier's bills of the month that are paid or due in it, in this month and the later ones alike", () => {
    const beta = { supplierCode: '400-B001', supplier: 'Beta Supplies', kind: 'PI' as const };
    const now = [
      bill('PI-3', '2026-12-06', 8_000, '601-0001', { ...supplier, term: { months: 0, flagged: false } }),
      bill('PI-4', '2026-11-06', 5_000, '601-0001', supplier),
      bill('PI-5', '2026-12-05', 12_000, '601-0001', beta),
    ];
    const billed = (code: string, who: string): number => (code !== '601-0001' ? 0 : who === '400-A001' ? 38_000 : who === '400-B001' ? 50_000 : 0);
    const planned = [
      purchase(C, 60_000), purchase('2027-01', 90_000, '400-B001'), purchase('2027-01', 70_000, '400-C001'),
      { ...purchase('2027-02', 90_000, '400-B001'), fromYm: '2027-01' }, leg('601-0001', 4_000, { ym: '2027-01' }), leg(RENT, 9_000),
    ];
    const left = purchasesStillPlanned(planned, { currentYm: C, purchaseCodes: new Set(['601-0001']), now, billed });
    expect(left.map((l) => [l.ym, l.code, l.who?.code ?? null, l.sen])).toEqual([
      [C, '601-0001', '400-A001', 22_000], ['2027-01', '601-0001', '400-B001', 52_000], ['2027-01', '601-0001', '400-C001', 70_000],
      ['2027-02', '601-0001', '400-B001', 90_000], ['2027-01', '601-0001', null, 4_000], [C, RENT, null, 9_000],
    ]);
    expect(left[0]!.note).toBe('Dec 2026 Forecast P&L · less RM 380.00 of its bills of the month, paid or due in it');
    expect(lines(run({ then: [now[1]!], now, pnl: left }).legs)).toEqual([['601-0001', 'PI-3', 8_000], ['601-0001', 'PI-4', 5_000], ['601-0001', null, 22_000], [RENT, null, 9_000]]);
    const allBilled = purchasesStillPlanned([purchase(C, 30_000)], { currentYm: C, purchaseCodes: new Set(['601-0001']), now, billed });
    expect(allBilled).toEqual([]);
  });

  test("a supplier's rebate off the month's purchases stays as planned, before or after the figure its bills come off", () => {
    const rebate = purchase('2027-02', -6_000);
    const planned = { ...purchase('2027-02', 60_000), fromYm: C };
    const left = (legs: CashLeg[]) => purchasesStillPlanned(legs, { currentYm: C, purchaseCodes: new Set(['601-0001']), now: [], billed: () => 38_000 }).map((l) => [l.sen, l.note]);
    const kept = [-6_000, 'Dec 2026 Forecast P&L'];
    const less = [22_000, 'Dec 2026 Forecast P&L · less RM 380.00 of its bills of the month, paid or due in it'];
    expect([left([planned, rebate]), left([rebate, planned])]).toEqual([[less, kept], [kept, less]]);
  });

  test("the month's trade finance plan as it is; nothing of another month", () => {
    const tf = [leg('460-0009', 30_000, { source: 'tf', flow: 'in', key: '460-0009:PLAN' }), leg('460-0009', 10_000, { source: 'tf' }), leg('460-0009', 30_000, { source: 'tf', ym: '2027-02' })];
    expect(run({ tf, pnl: [leg(RENT, 5_000, { ym: '2027-01' })] }).legs.map((l) => [l.flow, l.key, l.sen])).toEqual([['in', '460-0009:PLAN', 30_000], ['out', '460-0009', 10_000]]);
  });
});
