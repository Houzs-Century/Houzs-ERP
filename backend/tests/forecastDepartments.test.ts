/* The Forecast P&L's Performance view by department (owner 2026-12-11: 「是不是可以用这数据
   算回forecast performance 的每个department的pnl？」, his A — what the fairs do not carry at
   its last 3 months' average, a typed line wins — then 「做」). Pinned, with made-up figures:
     • the company's view: a line not keyed takes its 3-month average, a keyed line wins, a
       figure that is no account's counts at its average;
     • a supplier's rebates follow the month's own mattress & sofa cost, by its terms (owner
       2026-12-28): the goods bought from it as they were of that cost, a typed cost moving them,
       a typed figure in their place; a month with no fair has none; from the books' months, the
       shares they stand on;
     • by department: the fairs' lines are the selling department's, their setup and dismantle
       transport Setup & dismantle's; an average line is each department's own average; a
       keyed line is split by that account's averages, else goes to its own department; the
       charges are their rates of the fairs' sales excluding service, the trips their average;
       the departments add up to the company line by line and the charges come out even;
     • a whole amount split by weights adds up to it exactly;
     • the averages: All's columns over the window over 3, without what the fairs stand in for
       (the stand-in accounts, the orders' figures, the commission bills and merchandise) or
       an account the forecast has no line for; the rates as charged, the trips at their
       average; the window is the 3 whole months before this one; what moves with the sales, as a
       share of the selling department's sales excluding service.
   What Finance types over the view is forecastTyped.test.ts. The door over the Department P&L's
   own harness is in departmentPnl.test.ts. */
import { describe, expect, test } from 'vitest';
import {
  FAIR_LINES, NO_PURCHASES, departmentMonthFigures, performanceMonthFigures, splitByWeights,
  type CostRebate, type FairMonth, type ForecastAccount, type ForecastDepartments, type ForecastLines, type TypedMonth,
} from '../src/scm/shared/forecast-pnl';
import { averageWindow, forecastAverages, forecastBetween, rebatesOnCost, salesShares, teamAverages } from '../src/scm/lib/forecast-averages';
import type { DeptLines } from '../src/scm/lib/department-pnl';
import type { BetweenRow } from '../src/scm/lib/department-columns';
import type { RebateMonth, SupplierRebateRule } from '../src/scm/lib/supplier-rebates';

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES', section: 'SALES', type: 'INCOME' },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-A001', name: 'ADVERT', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-W001', name: 'WAREHOUSE RENT', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-N001', name: 'NEW LINE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const REPLACED = new Set(['500-0001', '900-R032']);
const FAIR: FairMonth = {
  month: '2027-01', events: 3, estimated: 2,
  amounts: { sales: 10_000_000, service: 200_000, cogs_matt_sofa: 4_000_000, rental: 800_000, transport_setup_dismantle: 150_000, commission: 1_300_000, merchandise: 200_000 },
};
const DEPTS: ForecastDepartments = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [
    { key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'logistics', label: 'Logistics' },
    { key: 'setupDismantle', label: 'Setup & dismantle' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
  ],
  selling: 'exhibition',
  setupDismantle: 'setupDismantle',
  lines: {
    '590-0000': { operation: 30_000 },
    '900-S001': { exhibition: 300_000, operation: 500_000, ga: 200_000 },
    '900-A001': { exhibition: 120_000 },
    '900-W001': { operation: 400_000 },
  },
  homes: { '590-0000': 'ga', '900-S001': 'none', '900-A001': 'exhibition', '900-W001': 'operation', '900-N001': 'logistics', '950-0000': 'ga' },
  figures: [{ id: 'estimate:S1', label: 'S1 estimate', block: 'otherIncome', column: 'exhibition', averageSen: 25_000 }],
  between: [
    { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, averageSen: 0 },
    { id: 'charge:operation', label: 'Operation', payer: 'exhibition', payee: 'operation', bp: 700, averageSen: 0 },
    { id: 'charge:logistics', label: 'Logistics', payer: 'operation', payee: 'logistics', bp: 300, averageSen: 0 },
    { id: 'charge:setupDismantle', label: 'Setup & dismantle', payer: 'exhibition', payee: 'setupDismantle', bp: 100, averageSen: 0 },
    { id: 'charge:trips', label: 'Trips', payer: 'setupDismantle', payee: 'logistics', bp: null, averageSen: 40_000 },
  ],
  salesShares: {},
  rebates: [],
  places: null,
};
/* Salary keyed: it wins over its average and is split by it (3:5:2); a new line keyed with no
   average goes to its own department; tax keyed as a % of the month's sales. */
const LINES: ForecastLines = { '900-S001': { amtSen: 1_100_000 }, '900-N001': { amtSen: 50_000 }, '950-0000': { bp: 200 } };
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;

describe('the company\'s Performance view takes the 3-month averages', () => {
  test("a line not keyed is at its average, a keyed one as keyed; a figure that is no account's at its average", () => {
    const p = performanceMonthFigures(LINES, {}, ACCS, NO_PURCHASES, FAIR, REPLACED, DEPTS);
    expect(p.salesSen).toBe(10_200_000);
    expect(p.lines.map((l) => [l.code, l.keyed, l.amountSen])).toEqual([
      ['590-0000', 'average', 30_000], ['900-S001', 'amount', 1_100_000], ['900-A001', 'average', 120_000],
      ['900-W001', 'average', 400_000], ['900-N001', 'amount', 50_000], ['950-0000', 'percent', 204_000],
    ]);
    expect(p.figures).toEqual([{ id: 'estimate:S1', label: 'S1 estimate', block: 'otherIncome', amountSen: 25_000 }]);
    expect(p.totals).toEqual({
      tradingIncomeSen: 10_200_000, costOfSalesSen: 4_000_000, grossProfitSen: 6_200_000, otherIncomeSen: 55_000,
      expensesSen: 4_120_000, profitBeforeTaxSen: 2_135_000, taxationSen: 204_000, netProfitSen: 1_931_000,
    });
  });

  test('with no averages only the keyed lines count, as before', () => {
    const p = performanceMonthFigures(LINES, {}, ACCS, NO_PURCHASES, FAIR, REPLACED, null);
    expect(p.lines.map((l) => l.code)).toEqual(['900-S001', '900-N001', '950-0000']);
    expect(p.figures).toEqual([]);
  });

  test('the fairs carry no transport fee line', () => {
    expect(FAIR_LINES.map((l) => l.key)).not.toContain('transport_fee');
  });
});

describe('by department', () => {
  const got = departmentMonthFigures(LINES, {}, {}, ACCS, NO_PURCHASES, FAIR, REPLACED, DEPTS, {});
  const dept = (key: string) => got.departments.find((d) => d.key === key)!;
  const fairsOf = (key: string) => Object.fromEntries(dept(key).fairs.filter((x) => x.amountSen !== 0).map((x) => [x.key, x.amountSen]));
  const linesOf = (key: string) => dept(key).lines.map((l) => [l.code, l.keyed, l.amountSen]);
  const betweenOf = (key: string) => dept(key).between.map((b) => [b.id, b.amountSen]);

  test('in the columns\' order; the fairs\' lines are the selling department\'s, the setup and dismantle transport Setup & dismantle\'s', () => {
    expect(got.departments.map((d) => d.key)).toEqual(['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga', 'none']);
    expect(fairsOf('exhibition')).toEqual({ sales: 10_000_000, service: 200_000, cogs_matt_sofa: 4_000_000, rental: 800_000, commission: 1_300_000, merchandise: 200_000 });
    expect(fairsOf('setupDismantle')).toEqual({ transport_setup_dismantle: 150_000 });
    for (const k of ['operation', 'logistics', 'ga', 'none']) expect(fairsOf(k), k).toEqual({});
  });

  test('an average is each department\'s own; a keyed line is split by the averages, else goes home; a figure that is no account\'s to its department', () => {
    expect(linesOf('exhibition')).toEqual([['900-S001', 'amount', 330_000], ['900-A001', 'average', 120_000]]);
    expect(linesOf('operation')).toEqual([['590-0000', 'average', 30_000], ['900-S001', 'amount', 550_000], ['900-W001', 'average', 400_000]]);
    expect(linesOf('logistics')).toEqual([['900-N001', 'amount', 50_000]]);
    expect(linesOf('ga')).toEqual([['900-S001', 'amount', 220_000], ['950-0000', 'percent', 204_000]]);
    expect(linesOf('none')).toEqual([]);
    expect(dept('exhibition').figures.map((f) => [f.id, f.amountSen])).toEqual([['estimate:S1', 25_000]]);
  });

  test('the charges: each rate of the fairs\' sales excluding service, the trips at their average, paid and received', () => {
    expect(betweenOf('exhibition')).toEqual([['charge:ga', -800_000], ['charge:operation', -700_000], ['charge:setupDismantle', -100_000]]);
    expect(betweenOf('operation')).toEqual([['charge:operation', 700_000], ['charge:logistics', -300_000]]);
    expect(betweenOf('logistics')).toEqual([['charge:logistics', 300_000], ['charge:trips', 40_000]]);
    expect(betweenOf('setupDismantle')).toEqual([['charge:setupDismantle', 100_000], ['charge:trips', -40_000]]);
    expect(betweenOf('ga')).toEqual([['charge:ga', 800_000]]);
    expect(dept('logistics').between.find((b) => b.id === 'charge:trips')?.averaged).toBe(true);
    expect(got.baseSen).toBe(10_000_000);
  });

  test('each department\'s profit is after the charges; the departments add up to the company, the charges come out even', () => {
    expect(dept('exhibition').totals).toEqual({
      tradingIncomeSen: 10_200_000, costOfSalesSen: 4_000_000, grossProfitSen: 6_200_000, otherIncomeSen: 25_000,
      expensesSen: 2_750_000, betweenSen: -1_600_000, profitBeforeTaxSen: 1_875_000, taxationSen: 0, netProfitSen: 1_875_000,
    });
    expect(dept('operation').totals).toMatchObject({ otherIncomeSen: 30_000, expensesSen: 950_000, betweenSen: 400_000, profitBeforeTaxSen: -520_000 });
    expect(dept('ga').totals).toMatchObject({ expensesSen: 220_000, betweenSen: 800_000, profitBeforeTaxSen: 580_000, taxationSen: 204_000, netProfitSen: 376_000 });
    for (const k of TOTAL_KEYS) expect(got.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(got.total.totals[k]);
    expect(got.departments.reduce((s, d) => s + d.totals.betweenSen, 0)).toBe(0);
    for (const l of got.total.lines) {
      expect(got.departments.reduce((s, d) => s + d.lines.filter((x) => x.code === l.code).reduce((a, x) => a + x.amountSen, 0), 0), l.code).toBe(l.amountSen);
    }
  });

  test('a keyed line on an account its department has no column for yet opens one', () => {
    const lone = departmentMonthFigures({ '900-N001': { amtSen: 9_000 } }, {}, {}, ACCS, NO_PURCHASES, null, REPLACED, { ...DEPTS, lines: {}, figures: [], homes: { '900-N001': 'hire' } }, {});
    expect(lone.departments.find((d) => d.key === 'hire')?.lines.map((l) => [l.code, l.amountSen])).toEqual([['900-N001', 9_000]]);
    expect(lone.departments.find((d) => d.key === 'hire')?.totals.netProfitSen).toBe(-9_000);
  });
});

/* The fairs' mattress & sofa cost is 4,000,000; half of it was bought from the supplier, the sponsor rebate given on 90% of
   that and the sales rebate on 80%, 5% of display discount beside them. */
describe("a supplier's rebates follow the month's mattress & sofa cost", () => {
  const REBATE: CostRebate = {
    supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: [{ fromSen: 1_000_000, bp: 200 }, { fromSen: 3_000_000, bp: 400 }], sponsorOnBp: 9000, salesOnBp: 8000, costBp: 5000, displayBp: 500,
    lines: (['sponsor', 'sales', 'display'] as const).map((kind) => ({ id: `rebate:400-R001:${kind}`, label: `REBATE CO ${kind}`, kind })),
  };
  const WITH: ForecastDepartments = { ...DEPTS, rebates: [REBATE] };
  const month = (typed: TypedMonth, fair: FairMonth | null = FAIR, d = WITH) => departmentMonthFigures(LINES, {}, {}, ACCS, NO_PURCHASES, fair, REPLACED, d, typed);
  const rebates = (got: ReturnType<typeof month>, key?: string) =>
    Object.fromEntries((key ? got.departments.find((x) => x.key === key)! : got.total).figures.filter((f) => f.id.startsWith('rebate:')).map((f) => [f.id.split(':')[2], f.amountSen]));

  test("each on its own line of the selling department's other income, beside the averages; the departments still add up to the company", () => {
    const got = month({});
    expect(rebates(got, 'exhibition')).toEqual({ sponsor: 216_000, sales: 32_000, display: 100_000 });
    expect(rebates(got)).toEqual(rebates(got, 'exhibition'));
    for (const d of got.departments) if (d.key !== 'exhibition') expect(rebates(got, d.key), d.key).toEqual({});
    const without = month({}, FAIR, DEPTS);
    expect(got.total.totals.otherIncomeSen - without.total.totals.otherIncomeSen).toBe(348_000);
    expect(got.total.totals.netProfitSen - without.total.totals.netProfitSen).toBe(348_000);
    for (const k of TOTAL_KEYS) expect(got.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(got.total.totals[k]);
  });

  test("a cost typed for the month moves them, by amount or as a % of its sales, past a tier too; the sales alone do not", () => {
    expect(rebates(month({ 'fair:cogs_matt_sofa': { exhibition: { amtSen: 8_000_000 } } }))).toEqual({ sponsor: 432_000, sales: 128_000, display: 200_000 });
    expect(rebates(month({ 'fair:cogs_matt_sofa': { exhibition: { bp: 1_000 } } }))).toEqual({ sponsor: 55_080, display: 25_500 });
    const typedSales = month({ 'fair:sales': { exhibition: { amtSen: 20_000_000 } }, 'fair:cogs_matt_sofa': { exhibition: { amtSen: 4_000_000 } } });
    expect([typedSales.total.salesSen, rebates(typedSales)]).toEqual([20_200_000, { sponsor: 216_000, sales: 32_000, display: 100_000 }]);
  });

  test('a rebate typed stands in place of the one worked out, which it goes back to; a month with no fair has none', () => {
    const got = month({ 'fig:rebate:400-R001:sponsor': { exhibition: { amtSen: 7 } } });
    expect(got.total.figures.find((f) => f.id === 'rebate:400-R001:sponsor')).toMatchObject({ amountSen: 7, typed: 'amount', systemSen: 216_000 });
    expect(rebates(got)).toMatchObject({ sales: 32_000, display: 100_000 });
    expect(rebates(month({}, null))).toEqual({});
  });
});

describe('splitByWeights', () => {
  test('the parts add up exactly, the largest remainders first, a tie to the first', () => {
    expect(splitByWeights(100, { a: 1, b: 1, c: 1 }, 'h')).toEqual({ a: 34, b: 33, c: 33 });
    expect(splitByWeights(-100, { a: 1, b: 1, c: 1 }, 'h')).toEqual({ a: -34, b: -33, c: -33 });
    expect(splitByWeights(10, { a: 1, b: 2 }, 'h')).toEqual({ a: 3, b: 7 });
    expect(splitByWeights(90, { a: 100, b: -50 }, 'h')).toEqual({ a: 60, b: 30 });
    expect(splitByWeights(1, { a: 1, b: 1, c: 1 }, 'h')).toEqual({ a: 1 });
  });

  test('no weight: all of it home; nothing: nothing', () => {
    expect(splitByWeights(90, undefined, 'h')).toEqual({ h: 90 });
    expect(splitByWeights(90, { a: 0 }, 'h')).toEqual({ h: 90 });
    expect(splitByWeights(0, { a: 1 }, 'h')).toEqual({});
  });

  test('large amounts still add up to the sen', () => {
    const parts = splitByWeights(987_654_321_07, { a: 123_456_789, b: 987_654_321, c: 555_555_555, d: 1 }, 'h');
    expect(Object.values(parts).reduce((s, v) => s + v, 0)).toBe(987_654_321_07);
  });
});

const block = (lines: DeptLines['blocks']['expenses']['lines'] = [], figures: DeptLines['blocks']['expenses']['figures'] = []) => ({ lines, figures });
const deptLines = (b: Partial<DeptLines['blocks']>): DeptLines => ({
  blocks: { tradingIncome: block(), costOfSales: block(), otherIncome: block(), expenses: block(), taxation: block(), ...b },
  between: [], estimated: {}, orders: null,
});
const line = (code: string, cells: Record<string, number>) => ({ code, name: code, cells, amountSen: Object.values(cells).reduce((a, b) => a + b, 0) });
const figure = (id: string, cells: Record<string, number>) => ({
  kind: 'account' as const, id, key: id, label: id, pct: null, children: [], cells, amountSen: Object.values(cells).reduce((a, b) => a + b, 0),
});
const WINDOW = ['2026-09', '2026-10', '2026-11'];

describe('the averages, from All\'s columns over the window', () => {
  test('each line and figure over the 3 months, to the sen; without what the fairs stand in for or an account the forecast has no line for', () => {
    const got = forecastAverages({
      months: WINDOW,
      carried: new Set(['900-R032', '900-C003', '900-T009', '900-A001', '900-S001', '590-0000']),
      replaced: new Set(['900-R032']),
      columns: [
        {
          key: 'exhibition',
          skip: new Set(['900-C003', '900-T009']),
          lines: deptLines({
            tradingIncome: block([], [figure('order:bedframe', { '2026-09': 9_000_000 })]),
            costOfSales: block([], [figure('order:bedframe', { '2026-09': 4_000_000 })]),
            otherIncome: block([], [figure('estimate:S1', { '2026-09': 300, '2026-10': 0, '2026-11': 0 })]),
            expenses: block([
              line('900-R032', { '2026-09': 600 }), line('900-C003', { '2026-09': 900 }), line('900-T009', { '2026-09': 90 }),
              line('900-A001', { '2026-08': 999, '2026-09': 100, '2026-10': 200, '2026-11': 1 }), line('900-X999', { '2026-09': 300 }),
            ]),
          }),
        },
        {
          key: 'operation',
          skip: new Set(),
          lines: deptLines({
            otherIncome: block([line('590-0000', { '2026-10': -5 })]),
            expenses: block([line('900-S001', { '2026-09': 150, '2026-10': 150, '2026-11': 150 }), line('900-A001', { '2026-09': 1 })]),
          }),
        },
      ],
    });
    expect(got.lines).toEqual({ '900-A001': { exhibition: 100 }, '900-S001': { operation: 150 }, '590-0000': { operation: -2 } });
    expect(got.figures).toEqual([{ id: 'estimate:S1', label: 'estimate:S1', block: 'otherIncome', column: 'exhibition', averageSen: 100 }]);
  });

  test('the charges: every rated row as charged, the trips at their average over the window', () => {
    const rated: BetweenRow[] = [
      { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, months: { nominal: 800 } },
      { id: 'charge:operation', label: 'Operation', payer: 'exhibition', payee: 'operation', bp: 700, months: { nominal: 700 } },
    ];
    const read: BetweenRow[] = [
      { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, months: { '2026-09': 1 } },
      { id: 'charge:trips', label: 'Trips', payer: 'setupDismantle', payee: 'logistics', bp: null, months: { '2026-08': 99_999, '2026-09': 30_000, '2026-11': 60_000 } },
    ];
    expect(forecastBetween(rated, read, WINDOW)).toEqual([
      { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, averageSen: 0 },
      { id: 'charge:operation', label: 'Operation', payer: 'exhibition', payee: 'operation', bp: 700, averageSen: 0 },
      { id: 'charge:trips', label: 'Trips', payer: 'setupDismantle', payee: 'logistics', bp: null, averageSen: 30_000 },
    ]);
  });

  test("G&A's HQ teams: each one's part of each payroll account over the window, estimates in it, to the sen", () => {
    const part = (team: 'FINANCE' | 'HR', code: string, month: string, sen: number, estimate = false) => ({ team, code, month, sen, estimate });
    const got = teamAverages([
      part('HR', '900-S001', '2026-10', 300), part('FINANCE', '900-S001', '2026-09', 100), part('FINANCE', '900-S001', '2026-11', 101, true),
      part('FINANCE', '900-E001', '2026-10', 31), part('FINANCE', '900-S001', '2026-08', 9_999), part('HR', '900-E001', '2026-10', 1),
    ], WINDOW);
    expect(got).toEqual([
      { key: 'team:FINANCE', label: 'Finance team · salary, EPF, SOCSO, EIS, allowance', code: '900-E001', averageSen: 10 },
      { key: 'team:FINANCE', label: 'Finance team · salary, EPF, SOCSO, EIS, allowance', code: '900-S001', averageSen: 67 },
      { key: 'team:HR', label: expect.stringContaining('salary, EPF, SOCSO, EIS, allowance'), code: '900-S001', averageSen: 100 },
    ]);
  });

  test('what moves with the sales: the cost by product group, the commission and the merchandise, of the sales excluding service over the window', () => {
    const selling = (sales: number) => ({
      commission: '900-C003', merchandise: '900-T009',
      lines: deptLines({
        tradingIncome: block([], [figure('order:bedframe', { '2026-09': sales }), figure('order:sofa', { '2026-08': 9_999, '2026-10': sales }), figure('order:service', { '2026-09': 700 })]),
        costOfSales: block([], [figure('order:bedframe', { '2026-09': 1_200 }), figure('order:sofa', { '2026-10': 2_000 }), figure('order:mattress', { '2026-11': 1_000 }), figure('order:dining', { '2026-08': 5 })]),
        expenses: block([line('900-C003', { '2026-09': 666, '2026-11': 667 }), line('900-T009', { '2026-09': 200 }), line('900-R032', { '2026-09': 5_000 })]),
      }),
    });
    expect(salesShares(WINDOW, selling(5_000))).toEqual({ cogs_matt_sofa: 3000, cogs_bedframe: 1200, commission: 1333, merchandise: 200 });
    expect(salesShares(WINDOW, selling(3_000)).commission).toBe(2221.6667);
    expect(salesShares(WINDOW, selling(0))).toEqual({});
  });

  test("a supplier's rebates against the mattress & sofa cost of the window: what was bought from it, and what each rebate was given on", () => {
    const rule: SupplierRebateRule = { supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, namedWords: ['ALPHA'], accessoryWords: [], salesTiers: [{ fromSen: 100, bp: 200 }], displayDiscountBp: 4000 };
    const bought = (month: string, over: Partial<RebateMonth>): RebateMonth => ({
      month, purchasesSen: 0, namedSen: 0, accessorySen: 0, sponsorBaseSen: 0, sponsorSen: 0, displayNotesSen: 0, displaySetSen: 0, salesBaseSen: 0, salesBp: 0, salesSen: 0, poDisplayLines: 0, poDisplaySen: 0, ...over,
    });
    const months = [
      bought('2026-09', { purchasesSen: 4_400, accessorySen: 400, sponsorBaseSen: 3_500, salesBaseSen: 4_000, poDisplaySen: 150 }),
      bought('2026-10', { purchasesSen: 1_100, accessorySen: 100, sponsorBaseSen: 1_000, salesBaseSen: 1_000, poDisplaySen: 100 }), bought('2026-11', {}),
    ];
    const selling = (cost: number) => ({
      lines: deptLines({ costOfSales: block([], [
        figure('order:mattress', { '2026-08': 99_999, '2026-09': cost }), figure('order:sofa', { '2026-10': cost }), figure('order:bedframe', { '2026-09': 77_777 }),
      ]) }),
    });
    const [got] = rebatesOnCost(WINDOW, selling(5_000), [{ rule, months }]);
    expect(got).toMatchObject({ supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: rule.salesTiers, sponsorOnBp: 9000, salesOnBp: 10_000, costBp: 5000, displayBp: 500 });
    expect(got!.lines.map((l) => [l.id, l.kind, l.label.slice(0, 32)])).toEqual([
      ['rebate:400-R001:sponsor', 'sponsor', 'REBATE CO sponsor rebate (estima'], ['rebate:400-R001:sales', 'sales', 'REBATE CO sales rebate (estimate'], ['rebate:400-R001:display', 'display', 'REBATE CO display discount (esti'],
    ]);
    expect(rebatesOnCost(WINDOW, selling(0), [{ rule, months }])[0]).toMatchObject({ costBp: 0 });
    expect(rebatesOnCost(WINDOW, selling(5_000), [{ rule, months: months.slice(2) }])[0]).toMatchObject({ sponsorOnBp: 0, salesOnBp: 0, costBp: 0, displayBp: 0 });
  });

  test('the window: the 3 whole months before this one, across a year end', () => {
    expect(averageWindow('2026-12-11')).toEqual({ from: '2026-09-01', to: '2026-11-30', months: ['2026-09', '2026-10', '2026-11'] });
    expect(averageWindow('2027-01-03')).toEqual({ from: '2026-10-01', to: '2026-12-31', months: ['2026-10', '2026-11', '2026-12'] });
    expect(averageWindow('2026-03-31')).toEqual({ from: '2025-12-01', to: '2026-02-28', months: ['2025-12', '2026-01', '2026-02'] });
  });
});
