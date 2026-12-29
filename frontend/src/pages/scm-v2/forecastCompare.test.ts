/* Actual beside the forecast (owner 2026-12-22: 「我发现我有一点难做actual pnl 和 forecast PNL compare，especially
   month-by-month」, then 「做」 to the picture of it): the columns each month gone by and this month take, a month of
   Actual as the table reads a month (the company's from its P&L, a department's from its page on the Department P&L, a
   purchase line by supplier as billed) and Actual less the forecast; a line the layout has in another block is back in its
   own (owner 2026-12-29), as the forecast's months are. The page is pinned in ForecastBeside.test.tsx. */

import { describe, expect, test } from 'vitest';
import type { DepartmentView, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { ActualPnl } from '../../vendor/scm/lib/forecast-queries';
import type { ForecastAccount, SupplierPurchases } from '../../vendor/shared/forecast-pnl';
import { layOutPnlAgain, type LayoutItem } from '../../vendor/shared/report-laying';
import {
  COMPARE_LEGEND, actualKey, boughtBy, columnOf, companyActual, compareColumns, departmentActual, differenceKey, differenceView, keptTitle, pastMonths, sharedBy,
  type ActualMonth, type PastMonth,
} from './forecastCompare';
import type { MonthView } from './forecastPerformanceView';

const ACCOUNTS: ForecastAccount[] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0003'] },
  { code: '900-E001', name: 'EPF', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
];
const lines = (v: MonthView) => v.lines.map((l) => [l.code, l.block, l.amountSen, l.basisSen]);
const suppliers = (v: MonthView, code: string) => v.lines.find((l) => l.code === code)?.bySupplier.map((x) => [x.supplierId, x.amountSen]);

describe('the columns', () => {
  test('a column says what it holds and of which month', () => {
    expect([actualKey('2026-11'), differenceKey('2026-11')].map(columnOf)).toEqual([{ kind: 'actual', month: '2026-11' }, { kind: 'difference', month: '2026-11' }]);
    expect(columnOf('2026-11')).toEqual({ kind: 'forecast', month: '2026-11' });
  });

  test('the months gone by: the last 3 finished ones, or those of the dates picked, at most 12 back', () => {
    expect(pastMonths('2026-12', '', '')).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(pastMonths('2027-01', '', '')).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(pastMonths('2026-12', '2026-10-01', '2027-03-31')).toEqual(['2026-10', '2026-11']);
    expect(pastMonths('2026-12', '2024-01-01', '2026-02-28')).toEqual(['2025-12', '2026-01', '2026-02']);
    expect(pastMonths('2026-12', '2027-01-01', '2027-06-30')).toEqual([]);
  });

  const past: PastMonth[] = [
    { month: '2026-09', kept: null, typed: false },
    { month: '2026-10', kept: { keptOn: '2026-12-23', rebuilt: true }, typed: false },
    { month: '2026-11', kept: { keptOn: '2026-11-01', rebuilt: false }, typed: false },
  ];
  const at = { past, ahead: ['2026-12', '2027-01'], current: '2026-12', today: '2026-12-22', showPct: false, typing: false, tools: () => null };

  test('each month gone by as Actual | Forecast | Difference, Actual alone where nothing was kept or typed; this month to today; the Total the months ahead; a line closes each month, a soft one parts its columns', () => {
    const { columns, scopes } = compareColumns(at);
    expect(columns.map((c) => [c.key, c.group ?? '', c.label, c.sub ?? ''])).toEqual([
      ['T', '', 'Total', 'Dec 2026 – Jan 2027'],
      ['A:2026-09', 'Sep 2026', 'Actual', ''],
      ['A:2026-10', 'Oct 2026', 'Actual', ''], ['2026-10', 'Oct 2026', 'Forecast', 'rebuilt'], ['D:2026-10', 'Oct 2026', 'Difference', ''],
      ['A:2026-11', 'Nov 2026', 'Actual', ''], ['2026-11', 'Nov 2026', 'Forecast', 'kept 2026/11/01'], ['D:2026-11', 'Nov 2026', 'Difference', ''],
      ['A:2026-12', 'Dec 2026', 'Actual', 'to 2026/12/22'], ['2026-12', 'Dec 2026', 'Forecast', ''], ['D:2026-12', 'Dec 2026', 'Difference', ''],
      ['2027-01', '', 'Jan 2027', ''],
    ]);
    expect([scopes.get('T'), scopes.get('A:2026-09'), scopes.get('2026-10')]).toEqual([['2026-12', '2027-01'], ['A:2026-09'], ['2026-10']]);
    expect(columns.filter((c) => c.edge).map((c) => c.key)).toEqual(['T', 'A:2026-09', 'D:2026-10', 'D:2026-11', 'D:2026-12']);
    expect(columns.filter((c) => c.softEdge).map((c) => c.key)).toEqual(['A:2026-10', '2026-10', 'A:2026-11', '2026-11', 'A:2026-12', '2026-12']);

    /* Owner 2026-12-22 「帮我用颜色区分吧，pnl 那边也是」: every forecast column purple, every difference grey, Actual and Total plain. */
    expect(columns.map((c) => c.tint ?? null)).toEqual([
      null, null, null, 'forecast', 'difference', null, 'forecast', 'difference', null, 'forecast', 'difference', 'forecast',
    ]);
    expect(COMPARE_LEGEND.map((it) => [it.label, it.tint])).toEqual([['Actual', null], ['Forecast', 'forecast'], ['Difference', 'difference']]);

    const alone = compareColumns({ ...at, past: past.slice(0, 1), ahead: ['2026-12'] });
    expect(alone.columns.map((c) => c.key)).toEqual(['A:2026-09', 'A:2026-12', '2026-12', 'D:2026-12']);
    expect(alone.columns.filter((c) => c.edge).map((c) => c.key)).toEqual(['A:2026-09', 'D:2026-12']);
  });

  /* Owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」. */
  test('to someone who may type, each month gone by has its Forecast, one with none kept too, as wide as the others and with its own tools; its heading says it was typed over', () => {
    const forecasts = (columns: ReturnType<typeof compareColumns>['columns']) => columns.filter((c) => c.tint === 'forecast').map((c) => [c.key, c.sub ?? '', c.width, c.widthKey, c.tools ?? null]);
    const typing = compareColumns({ ...at, typing: true, tools: (m) => `tools of ${m}` });
    expect(typing.columns.slice(1, 4).map((c) => c.key)).toEqual(['A:2026-09', '2026-09', 'D:2026-09']);
    expect(forecasts(typing.columns)).toEqual([
      ['2026-09', 'none kept', 140, 'month', 'tools of 2026-09'], ['2026-10', 'rebuilt', 140, 'month', 'tools of 2026-10'], ['2026-11', 'kept 2026/11/01', 140, 'month', 'tools of 2026-11'],
      ['2026-12', '', 140, 'month', 'tools of 2026-12'], ['2027-01', '', 140, 'month', 'tools of 2027-01'],
    ]);
    expect(forecasts(compareColumns({ ...at, showPct: true }).columns).slice(0, 2)).toEqual([['2026-10', 'rebuilt', 172, 'kept', null], ['2026-11', 'kept 2026/11/01', 172, 'kept', null]]);
    const over = compareColumns({ ...at, past: past.map((p) => ({ ...p, typed: true })) });
    expect(forecasts(over.columns).slice(0, 3).map(([key, sub]) => [key, sub])).toEqual([['2026-09', 'as typed'], ['2026-10', 'typed over'], ['2026-11', 'typed over']]);
  });

  test('a month gone by says how its forecast came to be', () => {
    expect(keptTitle({ month: '2026-10', kept: { keptOn: '2026-12-23', rebuilt: true }, typed: false }))
      .toBe('Rebuilt as at 2026/10/01: worked out from the books and the orders as they stood that day, nothing typed.');
    expect(keptTitle({ month: '2026-12', kept: { keptOn: '2026-12-01', rebuilt: false }, typed: false })).toBe('The forecast as it stood on 2026/12/01, kept that day.');
    expect(keptTitle({ month: '2026-11', kept: null, typed: true })).toBe('The forecast as typed for this month: none was kept on its 1st.');
    expect(keptTitle({ month: '2026-09', kept: null, typed: false })).toBe('No forecast was kept for this month.');
  });
});

describe('a purchase line by supplier', () => {
  const BOUGHT: SupplierPurchases = { months: ['2026-10', '2026-11'], lines: { '601-0003': { 'sup-a': { '2026-11': 4_000_000 }, 'sup-b': { '2026-10': 900_000 } } } };

  test('what each supplier billed it that month, the rest of the line Other', () => {
    expect(boughtBy(BOUGHT, '601-0003', '2026-11', 6_000_000).map((x) => [x.supplierId, x.amountSen, x.keyed])).toEqual([['sup-a', 4_000_000, 'share'], ['other', 2_000_000, 'share']]);
    expect(boughtBy(BOUGHT, '601-0003', '2026-10', 900_000).map((x) => x.supplierId)).toEqual(['sup-b']);
    expect(boughtBy(null, '601-0003', '2026-11', 500).map((x) => [x.supplierId, x.amountSen])).toEqual([['other', 500]]);
    expect(boughtBy(BOUGHT, '601-0003', '2026-11', 3_000_000).map((x) => [x.supplierId, x.amountSen])).toEqual([['sup-a', 4_000_000], ['other', -1_000_000]]);
  });

  test("a department's part of the line goes to the suppliers at the company's shares", () => {
    const company = boughtBy(BOUGHT, '601-0003', '2026-11', 6_000_000);
    expect(sharedBy(company, 3_000_000).map((x) => [x.supplierId, x.amountSen])).toEqual([['sup-a', 2_000_000], ['other', 1_000_000]]);
    expect(sharedBy([], 3_000_000)).toEqual([]);
  });
});

const PNL: ActualPnl = {
  tradingIncome: [{ code: '500-0003', name: 'SALES OF SOFA', amountSen: 10_000_000 }, { code: '500-0009', name: 'OLD SALES', amountSen: 50_000 }],
  costOfSales: [{ code: '601-0003', name: 'PURCHASE OF SOFA', amountSen: 6_000_000 }],
  otherIncome: [],
  expenses: [{ code: '900-S001', name: 'SALARY', amountSen: 1_000_000 }],
  taxation: [],
  totals: {
    tradingIncomeSen: 10_050_000, costOfSalesSen: 6_000_000, grossProfitSen: 4_050_000, otherIncomeSen: 0, expensesSen: 1_000_000,
    profitBeforeTaxSen: 3_050_000, taxationSen: 0, netProfitSen: 3_050_000,
  },
  estimates: [{ code: '900-S001', name: 'SALARY', ym: '2026-11', sen: 400_000, fromYm: '2026-10', partly: true, release: null }],
};
const BOUGHT_NOV: SupplierPurchases = { months: ['2026-11'], lines: { '601-0003': { 'sup-a': { '2026-11': 4_000_000 } } } };

describe("the company's Actual, from its P&L", () => {
  test('each account the forecast lists a line, a purchase line of its own group’s sales and by supplier; what it does not list apart; the P&L’s totals', () => {
    const got = companyActual('2026-11', PNL, ACCOUNTS, BOUGHT_NOV);
    expect(lines(got.view)).toEqual([
      ['500-0003', 'tradingIncome', 10_000_000, 10_050_000],
      ['601-0003', 'costOfSales', 6_000_000, 10_000_000],
      ['900-S001', 'expenses', 1_000_000, 10_050_000],
    ]);
    expect(suppliers(got.view, '601-0003')).toEqual([['sup-a', 4_000_000], ['other', 2_000_000]]);
    expect(got.others).toEqual({ tradingIncome: 50_000 });
    expect(got.view.salesSen).toBe(10_050_000);
    expect(got.view.totals).toEqual({
      tradingIncomeSen: 10_050_000, costOfSalesSen: 6_000_000, grossProfitSen: 4_050_000, otherIncomeSen: 0, expensesSen: 1_000_000,
      betweenSen: 0, profitBeforeTaxSen: 3_050_000, taxationSen: 0, netProfitSen: 3_050_000,
    });
  });

  test('an estimate says so in the P&L’s words; a booked figure says nothing', () => {
    const got = companyActual('2026-11', PNL, ACCOUNTS, BOUGHT_NOV);
    expect(got.says['900-S001']).toBe("Includes an estimate, not posted: the payroll teams with nothing recorded yet show last month's amount (Nov 2026: 4,000.00, Oct 2026's amount).");
    expect(got.says['500-0003']).toBeUndefined();
  });
});

const node = (n: Pick<DeptNode, 'id' | 'label'> & Partial<DeptNode>): DeptNode => ({ kind: 'account', amountSen: 0, pct: null, children: [], ...n });
const DEPT: Pick<DepartmentView, 'tree' | 'between' | 'perMonth' | 'estimated' | 'teams' | 'releaseEstimate' | 'commissionStandIn' | 'boothSetup'> = {
  tree: {
    tradingIncome: [],
    costOfSales: [node({ id: 'a:601-0003', label: 'PURCHASE OF SOFA', code: '601-0003', cells: { '2026-11': 3_000_000 } })],
    otherIncome: [],
    expenses: [
      node({
        kind: 'category', id: 'c:pay', label: 'Pay', children: [
          node({ id: 'team:FINANCE', key: 'team:FINANCE', label: 'Finance', code: '900-S001', cells: { '2026-11': 500_000 } }),
          node({ id: 'a:900-S001', label: 'SALARY', code: '900-S001', cells: { '2026-11': 300_000 } }),
          node({ id: 'a:900-E001', label: 'EPF', code: '900-E001', cells: { '2026-11': 60_000 } }),
        ],
      }),
      node({ kind: 'subtotal', id: 'sub', label: 'Subtotal', cells: { '2026-11': 860_000 } }),
      node({ id: 'a:900-X999', label: 'OLD COST', code: '900-X999', cells: { '2026-11': 7_000 } }),
    ],
    taxation: [],
  },
  between: [node({ id: 'charge:ga', label: 'G&A share', cells: { '2026-11': 600_000 } })],
  perMonth: [{ month: '2026-11', salesSen: 0, costOfSalesSen: 3_000_000, grossSen: -3_000_000, otherIncomeSen: 0, expensesSen: 867_000, taxationSen: 0, betweenSen: 600_000, baseSen: 9_000_000, netSen: -3_267_000 }],
  estimated: { 'team:FINANCE': { '2026-11': 100_000 } },
  teams: [{
    team: 'FINANCE', label: 'Finance', lines: [
      { lineId: 'l1', day: '2026-11-28', accountCode: '900-E001', notes: 'Finance', amountSen: 40_000 },
      { lineId: 'l2', day: '2026-11-28', accountCode: '900-S001', notes: 'Finance', amountSen: 360_000 },
      { lineId: 'l0', day: '2026-10-28', accountCode: '900-S001', notes: 'Finance', amountSen: 999 },
    ],
  }],
  releaseEstimate: null, commissionStandIn: null, boothSetup: null,
};

describe("a department's Actual, from its page on the Department P&L", () => {
  const company = (m: string): ActualMonth | undefined => (m === '2026-11' ? companyActual(m, PNL, ACCOUNTS, BOUGHT_NOV) : undefined);

  test('its part of each line, the HQ teams’ pay back on the accounts it was booked on, of the company’s sales; what the forecast does not list apart', () => {
    const got = departmentActual(DEPT, ['2026-11'], ACCOUNTS, company, false)['2026-11']!;
    expect(lines(got.view)).toEqual([
      ['601-0003', 'costOfSales', 3_000_000, 10_000_000],
      ['900-E001', 'expenses', 100_000, 10_050_000],
      ['900-S001', 'expenses', 760_000, 10_050_000],
    ]);
    expect(got.teams).toEqual({ 'team:FINANCE': 500_000 });
    expect(got.others).toEqual({ expenses: 7_000 });
    expect(got.view.salesSen).toBe(10_050_000);
    expect(suppliers(got.view, '601-0003')).toEqual([['sup-a', 2_000_000], ['other', 1_000_000]]);
  });

  test('the charges between departments, its own totals, and an estimate in the Department P&L’s words', () => {
    const got = departmentActual(DEPT, ['2026-11'], ACCOUNTS, company, false)['2026-11']!;
    expect(got.view.between).toEqual([{ id: 'charge:ga', label: 'G&A share', amountSen: 600_000, averaged: false }]);
    expect(got.view.totals).toEqual({
      tradingIncomeSen: 0, costOfSalesSen: 3_000_000, grossProfitSen: -3_000_000, otherIncomeSen: 0, expensesSen: 867_000,
      betweenSen: 600_000, profitBeforeTaxSen: -3_267_000, taxationSen: 0, netProfitSen: -3_267_000,
    });
    expect(got.view.baseSen).toBe(9_000_000);
    expect(got.says).toEqual({ '900-S001': "Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Nov 2026: 1,000.00, Oct 2026's amount)." });
  });

  /* Owner 2026-12-29: a showroom, or the fairs, told apart as places. */
  test('a place’s % is of its own sales, a purchase line’s of the product’s there', () => {
    const sold = node({ id: 'a:500-0003', label: 'SALES OF SOFA', code: '500-0003', cells: { '2026-11': 4_000_000 } });
    const unlisted = node({ id: 'a:500-X999', label: 'OLD SALES', code: '500-X999', cells: { '2026-11': 100_000 } });
    const got = departmentActual({ ...DEPT, tree: { ...DEPT.tree, tradingIncome: [sold, unlisted] } }, ['2026-11'], ACCOUNTS, company, true)['2026-11']!;
    expect(lines(got.view)).toEqual([
      ['500-0003', 'tradingIncome', 4_000_000, 4_100_000], ['601-0003', 'costOfSales', 3_000_000, 4_000_000], ['900-E001', 'expenses', 100_000, 4_100_000], ['900-S001', 'expenses', 760_000, 4_100_000],
    ]);
    expect(got.view.salesSen).toBe(4_100_000);
    expect(lines(departmentActual(DEPT, ['2026-11'], ACCOUNTS, company, true)['2026-11']!.view)[0]).toEqual(['601-0003', 'costOfSales', 3_000_000, 0]);
  });

  test("lines the layout has in other blocks are back in their own, the HQ teams' pay and what the forecast does not list too: the month is the same to the letter", () => {
    const placed = (...codes: string[]): LayoutItem[] => codes.map((code) => ({ kind: 'account', code }));
    const moved = { ...DEPT, tree: layOutPnlAgain(DEPT.tree, { tradingIncome: placed('900-E001'), otherIncome: placed('900-S001', '900-X999'), expenses: placed('601-0003') }, 1, null) };
    expect(moved.tree.otherIncome.map((n) => [n.key, n.home, n.cells])).toEqual(expect.arrayContaining([['team:FINANCE', 'expenses', { '2026-11': -500_000 }]]));
    expect(moved.tree.costOfSales).toEqual([]);
    const [got, own] = [moved, DEPT].map((view) => departmentActual(view, ['2026-11'], ACCOUNTS, company, false)['2026-11']!);
    const sorted = (m: ActualMonth) => ({ ...m, view: { ...m.view, lines: [...m.view.lines].sort((a, b) => (a.code < b.code ? -1 : 1)) } });
    expect(sorted(got!)).toEqual(sorted(own!));
  });

  test('the commission estimated by its release says so', () => {
    const released = { ...DEPT, estimated: { '900-S001': { '2026-11': 50_000 } }, releaseEstimate: { code: '900-S001', standIn: [] } };
    expect(departmentActual(released, ['2026-11'], ACCOUNTS, company, false)['2026-11']!.says['900-S001'])
      .toBe('Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far (Nov 2026: 500.00).');
  });
});

describe('Actual less the forecast', () => {
  test('line by line, supplier by supplier, charge by charge and in every total; no % of anything', () => {
    const actual = departmentActual(DEPT, ['2026-11'], ACCOUNTS, (m) => companyActual(m, PNL, ACCOUNTS, BOUGHT_NOV), false)['2026-11']!.view;
    const forecast: MonthView = {
      ...actual,
      lines: [
        { ...actual.lines[0]!, amountSen: 2_500_000, bySupplier: [{ supplierId: 'sup-a', amountSen: 2_500_000, bp: null, keyed: 'amount', shareSen: 0 }] },
        { ...actual.lines[2]!, amountSen: 700_000 },
        { ...actual.lines[2]!, code: '900-A001', name: 'ADVERT', amountSen: 50_000 },
      ],
      between: [{ id: 'charge:ga', label: 'G&A share', amountSen: 500_000, averaged: true }],
      totals: { ...actual.totals, costOfSalesSen: 2_500_000, netProfitSen: -2_000_000 },
    };
    const d = differenceView(actual, forecast);
    expect(d.lines.map((l) => [l.code, l.amountSen, l.basisSen])).toEqual([['601-0003', 500_000, 0], ['900-E001', 100_000, 0], ['900-S001', 60_000, 0], ['900-A001', -50_000, 0]]);
    expect(suppliers(d, '601-0003')).toEqual([['sup-a', -500_000], ['other', 1_000_000]]);
    expect(d.between).toEqual([{ id: 'charge:ga', label: 'G&A share', amountSen: 100_000, averaged: false }]);
    expect([d.totals.costOfSalesSen, d.totals.netProfitSen, d.totals.expensesSen, d.salesSen]).toEqual([500_000, -1_267_000, 0, 0]);
    expect(differenceView(actual, actual).lines).toEqual([]);
  });

  test('a purchase line the forecast did not share out to its suppliers has its difference on the line alone', () => {
    const actual = companyActual('2026-11', PNL, ACCOUNTS, BOUGHT_NOV).view;
    const bought = actual.lines.find((l) => l.code === '601-0003')!;
    const forecast: MonthView = { ...actual, lines: [{ ...bought, amountSen: 2_500_000, bySupplier: [] }] };
    const d = differenceView(actual, forecast).lines.find((l) => l.code === '601-0003')!;
    expect([d.amountSen, d.bySupplier]).toEqual([bought.amountSen - 2_500_000, []]);
    expect(suppliers(differenceView(actual, { ...actual, lines: [{ ...bought, amountSen: 0, bySupplier: [] }] }), '601-0003'))
      .toEqual(bought.bySupplier.map((x) => [x.supplierId, x.amountSen]));
  });
});
