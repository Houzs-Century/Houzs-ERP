/* The Forecast P&L's Performance view by department (owner 2026-12-11). Pinned, made-up
   figures: the choices are All departments then each department with anything in any month,
   in the columns' order (the no-department column the server always sends left out when
   empty); one department's month is its own part, a month it has nothing in is all zero.
   Typed over (owner 2026-12-15): what a box shows at rest, what leaving it saves, which
   departments the change is for, and which typed figures are departments' own rather than one
   typed on All departments and shared out. A company told apart by place (owner 2026-12-28): which
   companies are, the months shown, a place on its own sales and offered before it sells, and a figure
   typed on All departments kept as typed. The pages are ForecastPnl.test.tsx, ForecastPerformance.test.tsx
   and ForecastPlaces.test.tsx; the arithmetic is backend/tests/forecastTyped.test.ts and forecastPlaces.test.ts. */
import { describe, expect, test } from 'vitest';
import { withTyping } from '../../vendor/scm/lib/forecast-queries';
import { NO_PURCHASES, typedOn, type FairMonth, type ForecastAccount, type ForecastCell, type ForecastDepartments, type TypedLine } from '../../vendor/shared/forecast-pnl';
import {
  ALL_DEPARTMENTS, boxText, departmentChoices, departmentMonths, figureLines, performanceOn, performanceRange, placeMonths, typedByDepartments, typedCell, typingOf, viewOf, type OnActual, type ShownFigure,
} from './forecastPerformanceView';
import { PLACES, PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';

const ACCOUNTS: ForecastAccount[] = [
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'x' },
  { code: '900-W001', name: 'WAREHOUSE RENT', section: 'EXPENSES', type: 'x' },
];
const DEPTS: ForecastDepartments = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department' }],
  selling: 'exhibition',
  setupDismantle: null,
  lines: { '900-W001': { operation: 300_000 } },
  homes: { '900-S001': 'ga' },
  figures: [],
  between: [],
  salesShares: {},
  rebates: [],
  places: null,
};
const onActual = (grid: OnActual['grid']): OnActual => ({ grid, sup: {}, departments: {}, autoFill: {} });
const FAIRS: FairMonth[] = [{ month: '2026-12', events: 1, estimated: 0, amounts: { sales: 1_000_000 } }];

describe('the departments of the Performance view', () => {
  const months = departmentMonths(['2026-12', '2027-01'], onActual({ '2027-01': { '900-S001': { amtSen: 50_000 } } }), ACCOUNTS, NO_PURCHASES, FAIRS, new Set(), DEPTS, {});

  test('All departments, then each department with anything in any month, in the columns’ order', () => {
    expect(departmentChoices(Object.values(months), [])).toEqual([
      { value: ALL_DEPARTMENTS, label: 'All departments' },
      { value: 'exhibition', label: 'Exhibition' },
      { value: 'operation', label: 'Operation' },
      { value: 'ga', label: 'G&A' },
    ]);
  });

  test("a department's month is its own part; the company's sales stay what each % is of", () => {
    const dec = viewOf(months['2026-12']!, 'ga');
    expect(dec.lines).toEqual([]);
    expect(dec.salesSen).toBe(1_000_000);
    const jan = viewOf(months['2027-01']!, 'ga');
    expect(jan.lines.map((l) => [l.code, l.amountSen])).toEqual([['900-S001', 50_000]]);
    expect(jan.totals.netProfitSen).toBe(-50_000);
    expect(viewOf(months['2027-01']!, 'operation').lines.map((l) => [l.code, l.amountSen, l.keyed])).toEqual([['900-W001', 300_000, 'average']]);
  });

  test('All departments is the company: no charges between departments', () => {
    const all = viewOf(months['2026-12']!, ALL_DEPARTMENTS);
    expect(all.between).toEqual([]);
    expect(all.totals).toMatchObject({ tradingIncomeSen: 1_000_000, expensesSen: 300_000, betweenSen: 0, netProfitSen: 700_000 });
  });

  test('a department with no column in a month is all zero there', () => {
    const v = viewOf(months['2026-12']!, 'logistics');
    expect(v.fairs.every((x) => x.amountSen === 0)).toBe(true);
    expect(v.totals.netProfitSen).toBe(0);
  });

  test('a department typed for is offered, at zero too', () => {
    const typed = departmentMonths(['2027-01'], onActual({}), ACCOUNTS, NO_PURCHASES, [], new Set(), DEPTS, { '2027-01': { 'acc:900-S001': { ga: { amtSen: 0 } } } });
    expect(departmentChoices(Object.values(typed), []).map((c) => c.value)).toEqual([ALL_DEPARTMENTS, 'operation', 'ga']);
    expect(viewOf(typed['2027-01']!, 'ga').lines.map((l) => [l.code, l.amountSen, l.typed])).toEqual([['900-S001', 0, 'amount']]);
  });
});

test("the lines that are no account's, for the layout to place: what is averaged and every rebate the terms give, a rebate in both once", () => {
  const line = (kind: 'sponsor' | 'sales') => ({ id: `rebate:400-R001:${kind}`, label: `REBATE CO ${kind} rebate (estimate)`, kind });
  const rebate = { supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: [], sponsorOnBp: 9000, salesOnBp: 8000, costBp: 5000, displayBp: 0, lines: [line('sponsor'), line('sales')] };
  const averaged = [
    { id: 'income:hire', label: 'Hire', block: 'otherIncome' as const, column: 'operation', averageSen: 500 }, { id: 'income:hire', label: 'Hire', block: 'otherIncome' as const, column: 'ga', averageSen: 200 },
    { ...line('sponsor'), block: 'otherIncome' as const, column: 'exhibition', averageSen: 900 },
  ];
  expect(figureLines({ figures: averaged, rebates: [rebate] })).toEqual([
    { id: 'income:hire', label: 'Hire', block: 'otherIncome' }, { id: 'rebate:400-R001:sponsor', label: 'REBATE CO sponsor rebate (estimate)', block: 'otherIncome' },
    { id: 'rebate:400-R001:sales', label: 'REBATE CO sales rebate (estimate)', block: 'otherIncome' },
  ]);
  expect(figureLines(DEPTS)).toEqual([]);
});

describe('a box', () => {
  const at = (amountSen: number, typed: ShownFigure['typed'] = null, bp: number | null = null): ShownFigure => ({ amountSen, typed, bp, systemSen: 0 });
  const PLAIN = { income: false, turned: false };
  const INCOME = { income: true, turned: false };
  const TURNED = { income: false, turned: true };

  test('at rest: the amount, or its % of the sales to one decimal, a typed % as typed; empty with no figure, zero where zero was typed', () => {
    expect([boxText('amount', at(1_234_500), 10_000_000), boxText('percent', at(1_234_500), 10_000_000)]).toEqual(['12,345.00', '12.3%']);
    expect([boxText('amount', at(-5_000), 100_000), boxText('percent', at(-5_000), 100_000)]).toEqual(['(50.00)', '(5.0%)']);
    expect([4500, 1234, 1230, 12.5, 0, -50].map((bp) => boxText('percent', at(1, 'percent', bp), 100))).toEqual(['45.0%', '12.34%', '12.3%', '0.13%', '0.0%', '(0.5%)']);
    expect(boxText('percent', at(5_000, 'mixed', 4567), 10_000)).toBe('50.0%');
    expect([boxText('amount', undefined, 100), boxText('percent', at(0), 100), boxText('amount', at(0, 'amount'), 100), boxText('percent', at(5), 0)]).toEqual(['', '', '0.00', '']);
  });

  test('left: the amount or the % typed', () => {
    const rm = (text: string) => typedCell('amount', text, '1,980.00', at(198_000), PLAIN);
    expect(['2080', '2,080.50', ' 2 080.5 ', '0', '-0', '-50', '(1,234.00)'].map(rm)).toEqual([
      { amtSen: 208_000 }, { amtSen: 208_050 }, { amtSen: 208_050 }, { amtSen: 0 }, { amtSen: 0 }, { amtSen: -5_000 }, { amtSen: -123_400 },
    ]);
    const pct = (text: string) => typedCell('percent', text, '12.3%', at(198_000), PLAIN);
    expect(['45', '45%', '12.34', '0', '-1.5 %'].map(pct)).toEqual([{ bp: 4500 }, { bp: 4500 }, { bp: 1234 }, { bp: 0 }, { bp: -150 }]);
  });

  test('a % typed in the RM box is a %, never that many ringgit; the sales take no %', () => {
    expect(typedCell('amount', '45%', '1,980.00', at(198_000), PLAIN)).toEqual({ bp: 4500 });
    expect(typedCell('amount', '(1.5 %)', '1,980.00', at(198_000), PLAIN)).toEqual({ bp: -150 });
    expect(typedCell('amount', '45%', '1,980.00', at(198_000, 'percent', 4500), PLAIN)).toBeUndefined();
    expect(typedCell('amount', '45%', '1,980.00', at(198_000), INCOME)).toBe('bad');
    expect(typedCell('amount', '5%5', '1,980.00', at(198_000), PLAIN)).toBe('bad');
  });

  test('left as it was, or the same figure typed again: nothing; the same number on a figure nobody typed is typed', () => {
    expect(typedCell('amount', '1,980.00', '1,980.00', at(198_000), PLAIN)).toBeUndefined();
    expect(typedCell('amount', '1980', '1,980.00', at(198_000, 'amount', 10), PLAIN)).toBeUndefined();
    expect(typedCell('percent', '45', '45.0%', at(198_000, 'percent', 4500), PLAIN)).toBeUndefined();
    expect(typedCell('amount', '1980', '1,980.00', at(198_000), PLAIN)).toEqual({ amtSen: 198_000 });
    expect(typedCell('amount', '1980', '1,980.00', at(198_000, 'percent', 4500), PLAIN)).toEqual({ amtSen: 198_000 });
  });

  test('emptied: the typed figure off, nothing where none was typed', () => {
    expect(typedCell('amount', ' ', '1,980.00', at(198_000, 'percent', 4500), PLAIN)).toBeNull();
    expect(typedCell('percent', '%', '45.0%', at(198_000, 'amount', 4500), PLAIN)).toBeNull();
    expect(typedCell('amount', '', '1,980.00', at(198_000), PLAIN)).toBeUndefined();
  });

  test('no number: bad, and below zero on an income line too', () => {
    for (const text of ['abc', '1.2.3', '12.345', '1e5', '--5', '5-', '12345678901', '=5']) expect(typedCell('amount', text, '', at(0), PLAIN), text).toBe('bad');
    for (const text of ['abc', '12.345', '12345']) expect(typedCell('percent', text, '', at(0), PLAIN), text).toBe('bad');
    expect(typedCell('amount', '-5', '', at(0), INCOME)).toBe('bad');
    expect(typedCell('amount', '5', '', at(0), INCOME)).toEqual({ amtSen: 500 });
  });

  test('on a line that prints turned round, in another block, what is typed is its amount, in brackets or not; typed again it is the same', () => {
    expect(['500', '(500.00)', '-500'].map((text) => typedCell('amount', text, '(300.00)', at(-30_000), TURNED))).toEqual([{ amtSen: 50_000 }, { amtSen: 50_000 }, { amtSen: 50_000 }]);
    expect(['2%', '(2.0%)'].map((text) => typedCell('percent', text, '(1.0%)', at(-30_000), TURNED))).toEqual([{ bp: 200 }, { bp: 200 }]);
    expect(typedCell('amount', '300', '(300.00)', at(-30_000, 'amount', -100), TURNED)).toBeUndefined();
    expect(typedCell('percent', '1', '(1.0%)', at(-30_000, 'percent', -100), TURNED)).toBeUndefined();
    expect(typedCell('amount', '', '(300.00)', at(-30_000, 'amount', -100), TURNED)).toBeNull();
  });

  test("the change: a department's own; on All departments every department's share, and any other typed figure of the line off", () => {
    const typed = { '2027-01': { 'acc:900-W001': { ga: { amtSen: 5 }, operation: { bp: 1 } } } };
    const change = (dept: string, cell: Parameters<typeof typingOf>[5]) => typingOf(DEPTS, typed, dept, '2027-01', 'acc:900-W001', cell).cells;
    expect(change('ga', { bp: 100 })).toEqual({ ga: { bp: 100 } });
    expect(change('ga', null)).toEqual({ ga: null });
    expect(change(ALL_DEPARTMENTS, { amtSen: 900 })).toEqual({ ga: null, operation: { amtSen: 900 } });
    expect(change(ALL_DEPARTMENTS, null)).toEqual({ ga: null, operation: null });
    expect(typingOf(DEPTS, {}, ALL_DEPARTMENTS, '2027-02', 'acc:900-S001', { amtSen: 1 })).toEqual({ month: '2027-02', line: 'acc:900-S001', cells: { ga: { amtSen: 1 } } });
  });
});

describe('what departments typed themselves', () => {
  const three: ForecastDepartments = { ...DEPTS, lines: { '900-S001': { exhibition: 100_000, operation: 100_000, ga: 100_000 } } };
  const LINE = 'acc:900-S001';
  const own = (cells: TypedLine, d: ForecastDepartments = three) => typedByDepartments(d, { '2027-01': { [LINE]: cells } }, '2027-01', LINE);
  const onAll = (cell: ForecastCell, before: TypedLine = {}): TypedLine =>
    typedOn(withTyping({ '2027-01': { [LINE]: before } }, typingOf(three, { '2027-01': { [LINE]: before } }, ALL_DEPARTMENTS, '2027-01', LINE, cell)), '2027-01', LINE);

  test('nothing for a figure typed on All departments, an amount or a % that does not divide evenly', () => {
    for (const cell of [{ amtSen: 100 }, { amtSen: 1_000_001 }, { amtSen: 0 }, { amtSen: -7 }, { bp: 1000 }, { bp: 1234 }, { bp: 12.5 }, { bp: 1 }]) {
      const cells = onAll(cell, { none: { bp: 5 } });
      expect([Object.keys(cells), own(cells)], JSON.stringify(cell)).toEqual([['exhibition', 'operation', 'ga'], {}]);
    }
    expect([own({}), typedByDepartments(three, {}, '2027-01', LINE)]).toEqual([{}, {}]);
  });

  test("the departments' cells once one of them is its own", () => {
    const shared = onAll({ amtSen: 300_000 });
    const cells = { ...shared, ga: { amtSen: 100_001 } };
    expect(own(cells)).toEqual(cells);
    expect(own({ operation: { amtSen: 5 } })).toEqual({ operation: { amtSen: 5 } });
    expect(own({ ...shared, none: { amtSen: 0 } })).toEqual({ ...shared, none: { amtSen: 0 } });
    const percents = onAll({ bp: 1000 });
    expect(own({ ...percents, ga: { amtSen: 1 } })).toEqual({ ...percents, ga: { amtSen: 1 } });
    expect(own({ ...percents, ga: { bp: 334 } })).toEqual({ ...percents, ga: { bp: 334 } });
    const zeros = { exhibition: { amtSen: 0 }, operation: { amtSen: 0 } };
    expect(own(zeros)).toEqual(zeros);
  });

  test("on a line of one department, All departments' figure and that department's are one", () => {
    const fair = typedByDepartments(three, { '2027-01': { 'fair:sales': { exhibition: { amtSen: 9 } } } }, '2027-01', 'fair:sales');
    expect([fair, own({ ga: { bp: 200 } }, { ...DEPTS, lines: {} })]).toEqual([{}, {}]);
    expect(own({ operation: { bp: 200 } }, { ...DEPTS, lines: {} })).toEqual({ operation: { bp: 200 } });
  });
});

/* Owner 2026-12-28: 「performance 要by each showroom + exhibition， 每个地方的sales 不一样，each showroom 类似each event」. */
describe('a company told apart by place', () => {
  const on = (grid: OnActual['grid'], autoFill: OnActual['autoFill'] = {}) => ({ ...onActual(grid), autoFill });
  const sofa = { '2026-12': { 'acc:500-0003': { 12: { amtSen: 4_000_000 } } } };
  const monthsOf = (actual: OnActual, typed = {}) => departmentMonths(['2026-12'], actual, PLACE_ACCOUNTS, NO_PURCHASES, [], new Set(), PLACE_DEPTS, typed);

  test('the showrooms before the fairs; a company that sells in neither way has no such view', () => {
    expect([{ sellsInShowrooms: true, sellsAtFairs: true }, { sellsAtFairs: true }, { sellsAtFairs: false, sellsInShowrooms: false }, {}].map(performanceOn)).toEqual(['places', 'fairs', null, null]);
  });

  test('every month of the year from this one, and any other keyed or typed in, inside the range', () => {
    const got = placeMonths(['2026-11', '2027-12'], '2026-12', performanceRange(['2026-11', '2027-12'], '2026-12'));
    expect([got.length, got[0], got.at(-1)]).toEqual([14, '2026-11', '2027-12']);
    expect(placeMonths([], '2026-12', performanceRange([], '2026-12'))).toHaveLength(12);
  });

  test('a place is a view on its own sales, one that never sold offered all the same; any other column on the company’s', () => {
    const month = monthsOf(on({}), sofa)['2026-12']!;
    expect([viewOf(month, '12'), viewOf(month, 'ga'), viewOf(month, ALL_DEPARTMENTS)].map((v) => [v.salesSen, v.baseSen])).toEqual([[4_000_000, 4_000_000], [24_400_000, 24_000_000], [24_400_000, 24_000_000]]);
    const empty = Object.values(monthsOf(on({})));
    expect([departmentChoices(empty, PLACES.sell), departmentChoices(empty, [])].map((c) => c.map((x) => x.label))).toEqual([
      ['All departments', 'Exhibition', 'North', 'South', 'Others', 'G&A'], ['All departments', 'Exhibition', 'North', 'Others', 'G&A'],
    ]);
  });

  test('a month switched off on Actual takes no average once a place’s sales are typed', () => {
    const rent = { '2026-12': { '900-R048': { amtSen: 700_000 } } };
    const at = (autoFill: OnActual['autoFill']) => monthsOf(on(rent, autoFill), sofa)['2026-12']!.total;
    expect([at({}).salesSen, at({ '2026-12': true }).salesSen, at({ '2026-12': false }).salesSen]).toEqual([24_400_000, 24_400_000, 4_000_000]);
    expect(at({ '2026-12': false }).lines.map((l) => l.code)).toEqual(['500-0003', '900-R048']);
  });

  test('typed on All departments a figure is kept as typed, the places’ own taken off; only those are their own', () => {
    const typed = { '2026-12': { 'acc:900-A014': { all: { amtSen: 1_600_000 }, 11: { bp: 500 } } } };
    const change = (dept: string, cell: ForecastCell | null) => typingOf(PLACE_DEPTS, typed, dept, '2026-12', 'acc:900-A014', cell).cells;
    expect(change(ALL_DEPARTMENTS, { bp: 300 })).toEqual({ 11: null, all: { bp: 300 } });
    expect(change(ALL_DEPARTMENTS, null)).toEqual({ 11: null, all: null });
    expect(change('12', { amtSen: 5 })).toEqual({ 12: { amtSen: 5 } });
    expect(typedByDepartments(PLACE_DEPTS, typed, '2026-12', 'acc:900-A014')).toEqual({ 11: { bp: 500 } });
    expect(typedByDepartments(PLACE_DEPTS, {}, '2026-12', 'acc:900-A014')).toEqual({});
  });
});
