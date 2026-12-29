/* The Forecast P&L's Actual view by department (owner 2026-12-21: 「然后actual P&L 也要有
   department P&L，总之forecast performance P&L有的actual这里也要有哦」). Pinned, with made-up figures:
     • a line split by department: each one's own 3-month average, what the line is above or below
       them shared out by their size, adding up to it to the sen;
     • a figure typed for one department stands in place of that department's part and counts in
       the company's month, the others keep theirs; typed sales are that department's sales, and
       what moves with the sales follows them;
     • the departments added up are the company's month as every report reads it (monthFigures),
       line by line and in every total; the charges between them come out even;
     • a month with nothing typed for a department counts exactly as it did;
     • a purchase line's suppliers, by what was bought from each lately (his 「要，自动填」), add up
       to the line on every department's page;
     • a supplier's rebates follow the month's purchases with what is typed for a department in them; a
       department's own figure on their line stands in place of its part;
     • what may be typed: a department of the company, an account on the P&L, a month on the grid.
   The shares over the Department P&L's own harness and the doors are in departmentPnl.test.ts; the
   reports that read the forecast in cashFlowForecast.test.ts and accountingDashboard.test.ts. */
import { describe, expect, test } from 'vitest';
import {
  NO_PURCHASES, departmentMonthFigures, inheritUnderLines, monthFigures, validateDepartments,
  type DepartmentGrid, type DepartmentLines, type ForecastAccount, type ForecastDepartments, type ForecastGrid, type ForecastLines, type SupplierGrid, type SupplierPurchases,
} from '../src/scm/shared/forecast-pnl';
import { effectiveForecast, type AutoInputs, type EffectiveForecast, type LineRebate } from '../src/scm/shared/forecast-auto';
import { actualDepartmentMonth, departmentParts, withDepartments, type DepartmentShares } from '../src/scm/shared/forecast-departments';

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '503-0000', name: 'SERVICE INCOME', section: 'SALES', type: 'INCOME' },
  { code: '511-0000', name: 'ADJUSTMENTS', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0001'] },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '591-0000', name: 'SPONSORSHIP', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-C001', name: 'COMMISSION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-N001', name: 'NEW LINE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const SHARES: DepartmentShares = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [
    { key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'logistics', label: 'Logistics' },
    { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
  ],
  selling: 'exhibition',
  service: ['503-0000'], places: null,
  lines: {
    '500-0001': { exhibition: 9_000, ga: 1_000 }, '503-0000': { exhibition: 500 }, '511-0000': { exhibition: -1_500, ga: 500 },
    '601-0001': { exhibition: 4_000 }, '590-0000': { operation: 300, ga: -100 },
    '900-C001': { exhibition: 700, ga: 300 }, '900-S001': { exhibition: 300, operation: 500, ga: 200 },
  },
  homes: {
    '500-0001': 'exhibition', '503-0000': 'exhibition', '511-0000': 'exhibition', '601-0001': 'exhibition', '590-0000': 'ga', '591-0000': 'exhibition',
    '900-C001': 'exhibition', '900-N001': 'logistics', '900-S001': 'none', '950-0000': 'ga',
  },
  between: [
    { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, averageSen: 0 },
    { id: 'charge:operation', label: 'Operation', payer: 'exhibition', payee: 'operation', bp: 700, averageSen: 0 },
    { id: 'charge:trips', label: 'Trips', payer: 'operation', payee: 'logistics', bp: null, averageSen: 40 },
  ],
};
/* One worked-out month, 2027-01, all of whose sales are its deposits: 20,000 of new orders at 50%. */
const AUTO: AutoInputs = {
  current: '2027-01', remainingFraction: 1, window: SHARES.months, horizon: ['2027-01', '2027-02'],
  history: {
    revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 50 }], ordersByMonth: { '2026-09': 100 }, poolOwedAtStart: {}, lagSen: {},
    openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
  },
  newOrders: { '2027-01': 20_000, '2027-02': 0 }, newOrdersFrom: 'average', typedSales: {},
  profile: { salesWeights: { '500-0001': 100, '503-0000': 5, '511-0000': -5 }, bp: { '601-0001': 4000, '900-C001': 1000 }, averageSen: { '590-0000': 200, '900-S001': 1_000 }, rebates: [] },
};
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;
const HAND = '2026-12';

type World = { typed: ForecastGrid; departments: DepartmentGrid; suppliers: SupplierGrid; purchases: SupplierPurchases; autoFill: Record<string, boolean>; inputs: AutoInputs | null };
const world = (over: Partial<World>) => {
  const w: World = { typed: {}, departments: {}, suppliers: {}, purchases: NO_PURCHASES, autoFill: {}, inputs: null, ...over };
  const base = effectiveForecast(w.typed, w.autoFill, {}, w.inputs, ACCS, w.suppliers, w.purchases);
  const counted = withDepartments(base, w.typed, w.departments, w.suppliers, w.inputs, ACCS, w.purchases, SHARES);
  return {
    base, counted,
    month: (m: string) => actualDepartmentMonth(counted.grid[m] ?? {}, w.suppliers[m] ?? {}, w.departments[m] ?? {}, counted.usual[m] ?? {}, ACCS, w.purchases, SHARES),
    reports: (m: string) => monthFigures(counted.grid[m] ?? {}, w.suppliers[m] ?? {}, ACCS, w.purchases),
  };
};
type Month = ReturnType<ReturnType<typeof world>['month']>;
const dept = (got: Month, key: string) => got.departments.find((d) => d.key === key)!;
const lineOf = (got: Month, code: string, key?: string) => {
  const l = (key ? dept(got, key) : got.total).lines.find((x) => x.code === code);
  return l ? [l.amountSen, l.typed, l.systemSen] : null;
};
const byLine = (got: Month, code: string) => Object.fromEntries(got.departments.flatMap((d) => d.lines.filter((l) => l.code === code).map((l) => [d.key, l.amountSen])));
const addsUp = (got: Month, reports: ReturnType<typeof monthFigures>) => {
  expect(got.total.totals).toEqual(reports.totals);
  expect(got.total.salesSen).toBe(reports.salesSen);
  expect(got.total.lines.map((l) => [l.code, l.amountSen])).toEqual(reports.lines.map((l) => [l.code, l.amountSen]));
  for (const k of TOTAL_KEYS) expect(got.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(got.total.totals[k]);
  expect(got.departments.reduce((s, d) => s + d.totals.betweenSen, 0)).toBe(0);
  for (const l of got.total.lines) expect(got.departments.reduce((s, d) => s + d.lines.filter((x) => x.code === l.code).reduce((a, x) => a + x.amountSen, 0), 0), l.code).toBe(l.amountSen);
};

describe("a line's figure by department", () => {
  test("at the 3-month average, each department's own average; above or below it, the difference by their size; to the sen", () => {
    const usual = { exhibition: 300, operation: 500, ga: 200 };
    expect(departmentParts(1_000, usual, 'none')).toEqual(usual);
    expect(departmentParts(2_000, usual, 'none')).toEqual({ exhibition: 600, operation: 1_000, ga: 400 });
    expect(departmentParts(101, { a: 1, b: 1, c: 1 }, 'none')).toEqual({ a: 34, b: 34, c: 33 });
    for (const sen of [1, -1, 7, 999, -123_457, 987_654_321]) {
      expect(Object.values(departmentParts(sen, usual, 'none')).reduce((s, v) => s + v, 0), String(sen)).toBe(sen);
    }
  });

  test('departments of both signs keep theirs at the average; none with an average: all of it to its own; nothing: nothing', () => {
    expect(departmentParts(200, { operation: 300, ga: -100 }, 'ga')).toEqual({ operation: 300, ga: -100 });
    expect(departmentParts(600, { operation: 300, ga: -100 }, 'ga')).toEqual({ operation: 600 });
    expect(departmentParts(50, undefined, 'logistics')).toEqual({ logistics: 50 });
    expect(departmentParts(50, { ga: 0 }, 'logistics')).toEqual({ logistics: 50 });
    expect(departmentParts(0, { operation: 300, ga: -100 }, 'ga')).toEqual({});
  });
});

describe('a month typed by hand', () => {
  const LINES: ForecastLines = {
    '500-0001': { amtSen: 100_000 }, '503-0000': { amtSen: 5_000 }, '511-0000': { amtSen: -1_000 }, '601-0001': { bp: 4_000 },
    '900-S001': { amtSen: 2_000 }, '900-N001': { bp: 100 }, '950-0000': { amtSen: 500 },
  };

  test('with nothing typed for a department it counts exactly as it did, and is split down to each one\'s profit', () => {
    const w = world({ typed: { [HAND]: LINES } });
    expect(w.counted).toEqual({ ...w.base, usual: {} } satisfies EffectiveForecast & { usual: object });
    expect(w.reports(HAND)).toEqual(monthFigures(LINES, {}, ACCS, NO_PURCHASES));
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(got.departments.map((d) => d.key)).toEqual(['exhibition', 'operation', 'logistics', 'ga', 'none']);
    expect(byLine(got, '500-0001')).toEqual({ exhibition: 90_000, ga: 10_000 });
    expect(byLine(got, '511-0000')).toEqual({ exhibition: -1_500, ga: 500 });
    expect(byLine(got, '601-0001')).toEqual({ exhibition: 40_000 });
    expect(byLine(got, '900-S001')).toEqual({ exhibition: 600, operation: 1_000, ga: 400 });
    /* No average: its own department; 1% of the month's 104,000 of sales. */
    expect(byLine(got, '900-N001')).toEqual({ logistics: 1_040 });
    expect(byLine(got, '950-0000')).toEqual({ ga: 500 });
    expect(got.total.lines.every((l) => l.typed === null)).toBe(true);
  });

  test("the charges between departments: each rate of the selling department's sales without the service, the trips at their average", () => {
    const got = world({ typed: { [HAND]: LINES } }).month(HAND);
    /* Exhibition's sales of 90,000 less its adjustments of 1,500, without the 5,000 of service. */
    expect(got.baseSen).toBe(88_500);
    expect(dept(got, 'exhibition').between.map((b) => [b.id, b.amountSen])).toEqual([['charge:ga', -7_080], ['charge:operation', -6_195]]);
    expect(dept(got, 'operation').between.map((b) => [b.id, b.amountSen, b.averaged])).toEqual([['charge:operation', 6_195, false], ['charge:trips', -40, true]]);
    expect(dept(got, 'exhibition').totals).toMatchObject({ tradingIncomeSen: 93_500, costOfSalesSen: 40_000, expensesSen: 600, betweenSen: -13_275, profitBeforeTaxSen: 39_625, netProfitSen: 39_625 });
    expect(dept(got, 'ga').totals).toMatchObject({ tradingIncomeSen: 10_500, expensesSen: 400, betweenSen: 7_080, profitBeforeTaxSen: 17_180, taxationSen: 500, netProfitSen: 16_680 });
  });

  test('typed for one department: that department has it, the others keep theirs, the company and every report follow', () => {
    const w = world({ typed: { [HAND]: LINES }, departments: { [HAND]: { '900-S001': { operation: { amtSen: 1_700 } } } } });
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(lineOf(got, '900-S001', 'operation')).toEqual([1_700, 'amount', 1_000]);
    expect(lineOf(got, '900-S001', 'ga')).toEqual([400, null, 400]);
    expect(lineOf(got, '900-S001')).toEqual([2_700, 'amount', 2_000]);
    expect(w.reports(HAND).totals.expensesSen).toBe(monthFigures(LINES, {}, ACCS, NO_PURCHASES).totals.expensesSen + 700);
  });

  test("a % is of the company's sales, a purchase line's of its own group's; typed for several, All departments shows it to the sen", () => {
    const w = world({
      typed: { [HAND]: LINES },
      departments: { [HAND]: { '900-S001': { operation: { bp: 100 } }, '601-0001': { exhibition: { bp: 3_000 }, ga: { bp: 500 } }, '900-N001': { exhibition: { bp: 33 }, operation: { bp: 33 }, ga: { bp: 34 }, logistics: { bp: 0 } } } },
    });
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(lineOf(got, '900-S001', 'operation')).toEqual([1_040, 'percent', 1_000]);
    expect(lineOf(got, '601-0001', 'exhibition')).toEqual([30_000, 'percent', 40_000]);
    expect(lineOf(got, '601-0001', 'ga')).toEqual([5_000, 'percent', 0]);
    expect(got.total.lines.find((l) => l.code === '601-0001')).toMatchObject({ amountSen: 35_000, bp: 3_500, typed: 'percent' });
    expect(got.total.lines.find((l) => l.code === '900-N001')).toMatchObject({ amountSen: 1_040, bp: 100, typed: 'percent' });
    expect(lineOf(got, '900-N001', 'logistics')).toEqual([0, 'percent', 1_040]);
  });

  test('typed on a line All departments has nothing on, below zero, and zero itself', () => {
    const w = world({ typed: { [HAND]: LINES }, departments: { [HAND]: { '590-0000': { ga: { amtSen: -30 } }, '900-C001': { operation: { amtSen: 90 } }, '950-0000': { ga: { amtSen: 0 } } } } });
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(lineOf(got, '590-0000')).toEqual([-30, 'amount', 0]);
    expect(byLine(got, '900-C001')).toEqual({ operation: 90 });
    expect(lineOf(got, '950-0000', 'ga')).toEqual([0, 'amount', 500]);
    expect(w.reports(HAND).totals.taxationSen).toBe(0);
  });

  test("sales typed for one department replace its part of the typed sales; the %s of the sales follow", () => {
    const w = world({ typed: { [HAND]: LINES }, departments: { [HAND]: { '500-0001': { ga: { amtSen: 0 } } } } });
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(byLine(got, '500-0001')).toEqual({ exhibition: 90_000, ga: 0 });
    expect(got.total.salesSen).toBe(94_000);
    expect(lineOf(got, '601-0001')).toEqual([36_000, null, 36_000]);
    expect(lineOf(got, '900-N001')).toEqual([940, null, 940]);
  });

  test("a line split by supplier, shared by two departments: each has every supplier at its share of the line, to the sen", () => {
    const split = (suppliers: Record<string, { amtSen: number } | { bp: number }>) => {
      const got = actualDepartmentMonth(LINES, { '601-0001': suppliers }, {}, {}, ACCS, NO_PURCHASES, { ...SHARES, lines: { ...SHARES.lines, '601-0001': { exhibition: 3_000, ga: 1_000 } } });
      return Object.fromEntries(got.departments.flatMap((d) => d.lines.filter((l) => l.code === '601-0001').map((l) => {
        expect(l.bySupplier.reduce((s, x) => s + x.amountSen, 0)).toBe(l.amountSen);
        return [d.key, l.bySupplier.map((x) => [x.supplierId, x.amountSen, x.bp, x.keyed])];
      })));
    };
    expect(split({ 'sup-a': { amtSen: 1_000 }, other: { bp: 1_000 } })).toEqual({
      exhibition: [['sup-a', 750, 75, 'amount'], ['other', 7_500, 750, 'percent']],
      ga: [['sup-a', 250, 25, 'amount'], ['other', 2_500, 250, 'percent']],
    });
    expect(split({ 'sup-a': { amtSen: -300 }, 'sup-b': { amtSen: -101 }, other: { amtSen: 0 } })).toEqual({
      exhibition: [['sup-a', -225, -23, 'amount'], ['sup-b', -76, -8, 'amount'], ['other', 0, 0, 'amount']],
      ga: [['sup-a', -75, -8, 'amount'], ['sup-b', -25, -3, 'amount'], ['other', 0, 0, 'amount']],
    });
  });

  test("a line split by supplier stays its suppliers' sum: what is typed for a department on it does not count", () => {
    const suppliers = { [HAND]: { '601-0001': { 'sup-a': { amtSen: 1_000 }, other: { bp: 1_000 } } } };
    const w = world({ typed: { [HAND]: LINES }, suppliers, departments: { [HAND]: { '601-0001': { exhibition: { amtSen: 7 } } } } });
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(w.reports(HAND)).toEqual(monthFigures(LINES, suppliers[HAND]!, ACCS, NO_PURCHASES));
    expect(got.total.lines.find((l) => l.code === '601-0001')).toMatchObject({ amountSen: 11_000, keyed: 'suppliers', typed: null });
    expect(byLine(got, '601-0001')).toEqual({ exhibition: 11_000 });
    expect(dept(got, 'exhibition').lines.find((l) => l.code === '601-0001')!.bySupplier).toEqual(got.total.lines.find((l) => l.code === '601-0001')!.bySupplier);
  });

  test("the suppliers of a line nobody split, by what was bought from each lately, add up to it on every department's page and follow what is typed for one", () => {
    const purchases: SupplierPurchases = { months: ['2026-09', '2026-10', '2026-11'], lines: { '601-0001': { 'sup-a': { '2026-09': 100, '2026-11': 100 }, 'sup-b': { '2026-10': 100 } } } };
    const suppliersOn = (got: Month, key?: string) =>
      (key ? dept(got, key) : got.total).lines.find((l) => l.code === '601-0001')?.bySupplier.map((s) => [s.supplierId, s.amountSen, s.keyed]);
    const plain = world({ typed: { [HAND]: LINES }, purchases });
    addsUp(plain.month(HAND), plain.reports(HAND));
    expect(plain.reports(HAND).totals).toEqual(monthFigures(LINES, {}, ACCS, NO_PURCHASES).totals);
    expect(suppliersOn(plain.month(HAND))).toEqual([['sup-a', 26_667, 'share'], ['sup-b', 13_333, 'share']]);
    const w = world({ typed: { [HAND]: LINES }, purchases, departments: { [HAND]: { '601-0001': { ga: { amtSen: 5_000 } } } } });
    const got = w.month(HAND);
    addsUp(got, w.reports(HAND));
    expect(byLine(got, '601-0001')).toEqual({ exhibition: 40_000, ga: 5_000 });
    expect(suppliersOn(got)).toEqual([['sup-a', 30_000, 'share'], ['sup-b', 15_000, 'share']]);
    expect(suppliersOn(got, 'exhibition')).toEqual([['sup-a', 26_667, 'share'], ['sup-b', 13_333, 'share']]);
    expect(suppliersOn(got, 'ga')).toEqual([['sup-a', 3_333, 'share'], ['sup-b', 1_667, 'share']]);
  });

  test('an account no longer on the P&L and a month off the grid count nothing', () => {
    const w = world({ typed: { [HAND]: LINES }, departments: { [HAND]: { '900-X999': { ga: { amtSen: 9 } } } } });
    expect(w.reports(HAND)).toEqual(monthFigures(LINES, {}, ACCS, NO_PURCHASES));
    addsUp(w.month(HAND), w.reports(HAND));
  });
});

describe('a worked-out month', () => {
  const on = { inputs: AUTO };

  test('at the averages, each department shows its own; nothing typed for one: the sales, their deposits and every line as worked out', () => {
    const w = world(on);
    expect(w.counted).toEqual({ ...w.base, usual: {} });
    expect(w.counted.timedSales['2027-01']).toEqual({ depositSen: 10_000, balanceSen: 0 });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect(byLine(got, '900-S001')).toEqual({ exhibition: 300, operation: 500, ga: 200 });
    expect(byLine(got, '590-0000')).toEqual({ operation: 300, ga: -100 });
  });

  test("typed for a department over the worked-out figure; emptied, back to it; the month's sales still worked out", () => {
    const w = world({ ...on, departments: { '2027-01': { '900-S001': { ga: { amtSen: 900 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect(byLine(got, '900-S001')).toEqual({ exhibition: 300, operation: 500, ga: 900 });
    expect(lineOf(got, '900-S001')).toEqual([1_700, 'amount', 1_000]);
    expect(w.counted.timedSales).toEqual(w.base.timedSales);
    expect(w.counted.grid['2027-02']).toEqual(w.base.grid['2027-02']);
  });

  test("a department that types a sales line has its typed sales alone; the others keep theirs; the cost, the commission and the charges follow", () => {
    const w = world({ ...on, departments: { '2027-01': { '500-0001': { exhibition: { amtSen: 50_000 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    /* Worked out: 10,000 of bedding, 500 of service, 500 less in adjustments (Exhibition's 1,125 less, G&A's 625 more).
       Exhibition's own service and adjustments give way. */
    expect(byLine(got, '500-0001')).toEqual({ exhibition: 50_000, ga: 1_000 });
    expect(byLine(got, '503-0000')).toEqual({});
    expect(byLine(got, '511-0000')).toEqual({ ga: 625 });
    expect(got.total.salesSen).toBe(51_625);
    expect(got.total.lines.find((l) => l.code === '601-0001')!.amountSen).toBe(20_650);
    expect(got.total.lines.find((l) => l.code === '900-C001')!.amountSen).toBe(5_163);
    expect(dept(got, 'exhibition').between.find((b) => b.id === 'charge:ga')!.amountSen).toBe(-4_000);
    /* No longer the worked-out sales, so not their deposits either: the month is paid as typed sales are. */
    expect(w.counted.timedSales).toEqual({ '2027-02': w.base.timedSales['2027-02'] });
  });

  test('sales typed for a department with no part of them add to the worked-out ones, which stay paid as worked out', () => {
    const w = world({ ...on, departments: { '2027-01': { '500-0001': { operation: { amtSen: 700 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect(byLine(got, '500-0001')).toEqual({ exhibition: 9_000, ga: 1_000, operation: 700 });
    expect(got.total.salesSen).toBe(10_700);
    expect(w.counted.timedSales['2027-01']).toEqual({ depositSen: 10_000, balanceSen: 0 });
  });

  test("a sales line typed on All departments is the month's whole sales; one department's part of it typed again", () => {
    const w = world({ ...on, typed: { '2027-01': { '500-0001': { amtSen: 20_000 } } }, departments: { '2027-01': { '500-0001': { ga: { amtSen: 5 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect(byLine(got, '500-0001')).toEqual({ exhibition: 18_000, ga: 5 });
    expect([got.total.lines.some((l) => l.code === '503-0000'), w.counted.timedSales['2027-01']]).toEqual([false, undefined]);
  });

  test('switched off, the month is what is typed, departments included', () => {
    const w = world({ ...on, typed: { '2027-01': {} }, autoFill: { '2027-01': false }, departments: { '2027-01': { '900-S001': { ga: { amtSen: 900 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect(got.total.lines.map((l) => [l.code, l.amountSen])).toEqual([['900-S001', 900]]);
  });

  describe("switched off with its places' sales typed on Performance, it takes its worked-out sales (owner 2026-12-28)", () => {
    const placed: AutoInputs = { ...AUTO, newOrdersFrom: 'places', typedSales: { '2027-01': { '500-0001': 20_000 } } };
    const off = { inputs: placed, typed: { '2027-01': { '900-S001': { amtSen: 1_000 } } }, autoFill: { '2027-01': false } };

    test('with a department typing any other line they stand; what is typed for it counts beside them', () => {
      const w = world({ ...off, departments: { '2027-01': { '900-S001': { ga: { amtSen: 900 } } } } });
      const got = w.month('2027-01');
      addsUp(got, w.reports('2027-01'));
      expect([got.total.salesSen, byLine(got, '900-S001')]).toEqual([10_000, { exhibition: 300, operation: 500, ga: 900 }]);
      expect([w.counted.salesOnly, w.counted.timedSales['2027-01']]).toEqual([['2027-01'], { depositSen: 10_000, balanceSen: 0 }]);
    });

    test('a department typing a sales line: what is typed counts, as in any month switched off', () => {
      const w = world({ ...off, departments: { '2027-01': { '500-0001': { ga: { amtSen: 4_000 } } } } });
      const got = w.month('2027-01');
      addsUp(got, w.reports('2027-01'));
      expect([got.total.salesSen, byLine(got, '500-0001')]).toEqual([4_000, { ga: 4_000 }]);
      expect([w.counted.salesOnly, w.counted.timedSales['2027-01']]).toEqual([[], undefined]);
    });
  });
});

/* The month's bedding purchases are worked out at 4,000, three quarters of them from the supplier, whose rebate is 10%. */
describe("a supplier's rebates in a worked-out month", () => {
  const REBATE: LineRebate = {
    supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1000, salesTiers: [], sponsorOnBp: 10_000, salesOnBp: 0, supplierId: 'sup-r', account: '591-0000', goods: ['601-0001'],
  };
  const on = {
    inputs: { ...AUTO, profile: { ...AUTO.profile, rebates: [REBATE] } },
    purchases: { months: ['2026-09', '2026-10', '2026-11'], lines: { '601-0001': { 'sup-r': { '2026-09': 300 }, 'sup-x': { '2026-10': 100 } } } } satisfies SupplierPurchases,
  };
  const given = (w: ReturnType<typeof world>, m = '2027-01') => w.counted.rebates[m]?.map((r) => [r.goodsSen, r.sponsorSen, r.lineSen]);

  test('are their line\'s own department\'s; a purchase typed for any department moves them, the other months as they were', () => {
    const plain = world(on);
    addsUp(plain.month('2027-01'), plain.reports('2027-01'));
    expect([byLine(plain.month('2027-01'), '591-0000'), given(plain)]).toEqual([{ exhibition: 300 }, [[3_000, 300, 300]]]);
    const w = world({ ...on, departments: { '2027-01': { '601-0001': { ga: { amtSen: 4_000 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect([byLine(got, '601-0001'), byLine(got, '591-0000'), given(w)]).toEqual([{ exhibition: 4_000, ga: 4_000 }, { exhibition: 600 }, [[6_000, 600, 600]]]);
    expect(w.counted.rebates['2027-02']).toEqual(plain.counted.rebates['2027-02']);
    expect(w.counted.grid['2027-02']).toEqual(plain.counted.grid['2027-02']);
  });

  test("a department's own figure on their line is in place of its part, the rest following the purchases; typed on All departments, it stays", () => {
    const w = world({ ...on, departments: { '2027-01': { '591-0000': { exhibition: { amtSen: 7 } } } } });
    const got = w.month('2027-01');
    addsUp(got, w.reports('2027-01'));
    expect([lineOf(got, '591-0000'), given(w)]).toEqual([[7, 'amount', 300], [[3_000, 300, 300]]]);
    const beside = world({ ...on, departments: { '2027-01': { '601-0001': { ga: { amtSen: 4_000 } }, '591-0000': { operation: { amtSen: 50 } } } } });
    addsUp(beside.month('2027-01'), beside.reports('2027-01'));
    expect(byLine(beside.month('2027-01'), '591-0000')).toEqual({ exhibition: 600, operation: 50 });
    const typed = world({ ...on, typed: { '2027-01': { '591-0000': { amtSen: 90 } } }, departments: { '2027-01': { '601-0001': { ga: { amtSen: 4_000 } } } } });
    addsUp(typed.month('2027-01'), typed.reports('2027-01'));
    expect([byLine(typed.month('2027-01'), '591-0000'), given(typed)]).toEqual([{ exhibition: 90 }, [[6_000, 600, 600]]]);
  });
});

describe('what may be typed for one department', () => {
  const GRID: ForecastGrid = { [HAND]: {} };
  const DEPTS = new Set(['exhibition', 'ga']);
  const check = (raw: unknown) => validateDepartments(raw, GRID, ACCS, DEPTS);

  test('an amount or a % on a department of the company, one below zero too; a line or a month left with none is dropped', () => {
    const cells: DepartmentLines = { '900-S001': { exhibition: { bp: 150 }, ga: { amtSen: -5 } }, '500-0001': { ga: { amtSen: 0 } } };
    expect(check({ [HAND]: { ...cells, '900-N001': {} } })).toEqual({ ok: true, departments: { [HAND]: cells } });
    expect(check({ [HAND]: { '900-N001': {} } })).toEqual({ ok: true, departments: {} });
  });

  test('anything else is refused by the name of its box', () => {
    const refused: Array<[unknown, string, RegExp]> = [
      [[], 'departments', /keyed YYYY-MM/],
      [{ '2027-01': {} }, '2027-01', /not on the grid/],
      [{ [HAND]: { '900-X999': { ga: { amtSen: 1 } } } }, `${HAND} 900-X999`, /not an account/],
      [{ [HAND]: { '900-S001': { showroom: { amtSen: 1 } } } }, `${HAND} 900-S001 showroom`, /not a department of this company/],
      [{ [HAND]: { '500-0001': { ga: { bp: 100 } } } }, `${HAND} 500-0001 ga percent`, /./],
      [{ [HAND]: { '900-S001': { ga: { amtSen: 1.5 } } } }, `${HAND} 900-S001 ga amount`, /./],
      [{ [HAND]: { '900-S001': { ga: { bp: 1, amtSen: 1 } } } }, `${HAND} 900-S001 ga`, /./],
    ];
    for (const [raw, cell, reason] of refused) {
      const got = check(raw);
      expect(got, JSON.stringify(raw)).toMatchObject({ ok: false, cell });
      expect((got as { reason: string }).reason).toMatch(reason);
    }
  });

  test("a new month starts from each department's %, its amounts blank", () => {
    expect(inheritUnderLines({ '900-S001': { exhibition: { bp: 150 }, ga: { amtSen: 5 } }, '900-N001': { ga: { amtSen: 9 } } })).toEqual({ '900-S001': { exhibition: { bp: 150 } } });
  });
});

/* A line Finance typed for one department on Actual is Finance's figure for that department on Performance too, as a line
   typed for the company already is. */
describe("Performance's departments", () => {
  const PERF: ForecastDepartments = { ...SHARES, setupDismantle: null, figures: [], salesShares: {}, rebates: [], places: null };
  const fairs = { month: HAND, events: 1, estimated: 0, amounts: { sales: 50_000 } };
  const month = (lines: ForecastLines, own: DepartmentLines, suppliers = {}) => departmentMonthFigures(lines, suppliers, own, ACCS, NO_PURCHASES, fairs, new Set(['500-0001']), PERF, {});
  const of = (got: ReturnType<typeof month>, code: string) => Object.fromEntries(got.departments.flatMap((d) => d.lines.filter((l) => l.code === code).map((l) => [d.key, [l.amountSen, l.keyed]])));

  test("stands in place of that department's average or its part of the company's line, not marked as typed there", () => {
    expect(of(month({}, { '900-S001': { ga: { amtSen: 900 } } }), '900-S001')).toEqual({ exhibition: [300, 'average'], operation: [500, 'average'], ga: [900, 'amount'] });
    const keyed = month({ '900-S001': { amtSen: 2_000 } }, { '900-S001': { ga: { bp: 200 } } });
    expect(of(keyed, '900-S001')).toEqual({ exhibition: [600, 'amount'], operation: [1_000, 'amount'], ga: [1_000, 'amount'] });
    expect(keyed.total.lines.find((l) => l.code === '900-S001')).toMatchObject({ amountSen: 2_600, typed: null, systemSen: 2_600 });
    expect(keyed.departments.reduce((s, d) => s + d.totals.netProfitSen, 0)).toBe(keyed.total.totals.netProfitSen);
  });

  test("not on a line the fairs stand in for, nor on one split by supplier", () => {
    expect(month({}, { '500-0001': { ga: { amtSen: 9 } } })).toEqual(month({}, {}));
    const suppliers = { '601-0001': { other: { amtSen: 70 } } };
    expect(month({}, { '601-0001': { ga: { amtSen: 9 } } }, suppliers)).toEqual(month({}, {}, suppliers));
  });
});
