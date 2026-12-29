/* A month of the forecast as the P&L's layout prints it (owner 2026-12-29: 「PNL 大组拖着大组分类可以做了」), with made-up
   figures. Pinned: a line in another block counts there, turned round where that reads the other way, with what is typed on
   it and its suppliers; both totals and the gross profit follow, the net profit and the sales the % are of do not; a cost of
   the fairs goes where most of its accounts went, their sales and cost of goods nowhere; a line on no layout stays its own. */
import { describe, expect, test } from 'vitest';
import type { FairFigure, ForecastAccount, ForecastBlockKey, TypedMark } from '../../vendor/shared/forecast-pnl';
import type { LayoutItem } from '../../vendor/scm/lib/report-layout';
import type { MonthView } from './forecastPerformanceView';
import { printedTotals, printingOf, profileOf, unsigned, type FairsPlaced } from './forecastPrinted';
import { forecastBlocks } from './forecastRows';

const REBATE = 'rebate:400-R001:sponsor';
const ACCOUNTS: ForecastAccount[] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '599-0001', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-R031', name: 'HALL RENTAL', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R032', name: 'HALL DEPOSIT', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-W001', name: 'WATER', section: 'EXPENSES', type: 'EXPENSE' },
];
const placed = (...codes: string[]): LayoutItem[] => codes.map((code) => ({ kind: 'account', code }));
const OWN: Record<ForecastBlockKey, LayoutItem[]> = {
  tradingIncome: placed('500-0003'), costOfSales: placed('601-0003'), otherIncome: placed('599-0001', REBATE), expenses: placed('900-R031', '900-R032', '900-W001'), taxation: [],
};
/** The layout with these lines dragged to other blocks. */
const laid = (to: Partial<Record<ForecastBlockKey, string[]>>) => {
  const gone = new Set(Object.values(to).flat());
  const layout = Object.fromEntries(Object.entries(OWN).map(([b, items]) => [b, [...items.filter((it) => it.kind !== 'account' || !gone.has(it.code)), ...placed(...(to[b as ForecastBlockKey] ?? []))]]));
  return forecastBlocks(ACCOUNTS, [{ id: REBATE, label: 'Sponsor rebate', block: 'otherIncome' }], layout, 1);
};

const mark = (typed: TypedMark['typed'] = null) => ({ typed, bp: null });
const line = (code: string, block: ForecastBlockKey, amountSen: number): MonthView['lines'][number] =>
  ({ code, name: code, section: '', block, amountSen, basisSen: 100_000, keyed: 'amount', bySupplier: [], systemSen: amountSen, ...mark() });
const fair = (key: FairFigure['key'], block: ForecastBlockKey, amountSen: number): MonthView['fairs'][number] => ({ key, label: key, block, amountSen, systemSen: amountSen, ...mark() });
const MONTH: MonthView = {
  salesSen: 100_000, baseSen: 100_000, events: 1, estimated: 0,
  fairs: [fair('sales', 'tradingIncome', 90_000), fair('cogs_bedframe', 'costOfSales', 30_000), fair('rental', 'expenses', 8_000)],
  lines: [
    line('500-0003', 'tradingIncome', 10_000),
    { ...line('601-0003', 'costOfSales', 5_000), typed: 'percent', bp: 500, systemSen: 4_000, bySupplier: [{ supplierId: 's1', amountSen: 5_000, bp: 500, keyed: 'share', shareSen: 4_500 }] },
    line('599-0001', 'otherIncome', 1_000), { ...line('900-W001', 'expenses', 700), typed: 'amount', systemSen: 600, bp: 70 },
  ],
  figures: [{ id: REBATE, label: 'Sponsor rebate', block: 'otherIncome', amountSen: 400, systemSen: 400, ...mark() }],
  between: [{ id: 'charge:ga', label: 'G&A share', amountSen: -250, averaged: false }],
  totals: {
    tradingIncomeSen: 100_000, costOfSalesSen: 35_000, grossProfitSen: 65_000, otherIncomeSen: 1_400, expensesSen: 8_700, betweenSen: -250,
    profitBeforeTaxSen: 57_450, taxationSen: 0, netProfitSen: 57_450,
  },
};
const PROFILE: FairsPlaced['profile'] = { salesWeights: {}, bp: {}, averageSen: { '900-R031': 900, '900-R032': 100 }, rebates: [] };
const FAIRS: FairsPlaced = { standIns: { rental: ['360-0010', '900-R031', '900-R032'] }, profile: PROFILE };
const at = <T extends { block: ForecastBlockKey; amountSen: number }>(x: T | undefined) => [x?.block, x?.amountSen];

test("on the chart's own blocks nothing changes", () => {
  const on = printingOf(laid({}), FAIRS).month(MONTH);
  expect(on.totals).toEqual(MONTH.totals);
  expect(on.lines).toEqual(MONTH.lines.map((l) => ({ ...l, home: l.block })));
  expect(on.fairs).toEqual(MONTH.fairs.map((x) => ({ ...x, home: x.block })));
  expect([on.soldSen, on.salesSen, on.between]).toEqual([100_000, 100_000, MONTH.between]);
});

describe('a line in another block', () => {
  test('a cost among the income is turned round, with what is typed and its % ; both totals follow and no profit changes', () => {
    const on = printingOf(laid({ otherIncome: ['900-W001'] }), null).month(MONTH);
    expect(on.lines.find((l) => l.code === '900-W001')).toEqual({ ...MONTH.lines[3], block: 'otherIncome', home: 'expenses', amountSen: -700, systemSen: -600, bp: -70 });
    expect(on.totals).toEqual({ ...MONTH.totals, otherIncomeSen: 700, expensesSen: 8_000 });
  });

  test('a rebate and an income under Cost of sales take from it: the gross profit is more, the net profit the same', () => {
    const on = printingOf(laid({ costOfSales: ['599-0001', REBATE] }), null).month(MONTH);
    expect([at(on.lines.find((l) => l.code === '599-0001')), at(on.figures[0])]).toEqual([['costOfSales', -1_000], ['costOfSales', -400]]);
    expect(on.totals).toEqual({ ...MONTH.totals, costOfSalesSen: 33_600, otherIncomeSen: 0, grossProfitSen: 66_400 });
  });

  test('a purchase among the expenses reads as it did, its suppliers too; among the income all of it is turned', () => {
    const among = (block: ForecastBlockKey) => printingOf(laid({ [block]: ['601-0003'] }), null).month(MONTH);
    expect(among('expenses').lines[1]).toEqual({ ...MONTH.lines[1], block: 'expenses', home: 'costOfSales' });
    expect(among('expenses').totals).toEqual({ ...MONTH.totals, costOfSalesSen: 30_000, expensesSen: 13_700, grossProfitSen: 70_000 });
    expect(among('otherIncome').lines[1]!.bySupplier).toEqual([{ supplierId: 's1', amountSen: -5_000, bp: -500, keyed: 'share', shareSen: -4_500 }]);
  });

  test('sales among the other income: the gross profit is less, the net profit and what every % is of the same', () => {
    const on = printingOf(laid({ otherIncome: ['500-0003'] }), null).month(MONTH);
    expect(on.totals).toEqual({ ...MONTH.totals, tradingIncomeSen: 90_000, otherIncomeSen: 11_400, grossProfitSen: 55_000 });
    expect([on.soldSen, on.salesSen]).toEqual([100_000, 100_000]);
  });
});

describe("a fairs' line", () => {
  const rentalAt = (moved: string[], fairs: FairsPlaced = FAIRS) => at(printingOf(laid({ costOfSales: moved }), fairs).month(MONTH).fairs[2]);

  test('a cost goes with most of what its accounts come to; the lesser one alone leaves it, and so do two as large', () => {
    expect([rentalAt(['900-R031']), rentalAt(['900-R032']), rentalAt(['900-R031', '900-R032'])]).toEqual([['costOfSales', 8_000], ['expenses', 8_000], ['costOfSales', 8_000]]);
    expect(rentalAt(['900-R031'], { ...FAIRS, profile: { ...PROFILE!, averageSen: { '900-R031': 500, '900-R032': 500 } } })).toEqual(['expenses', 8_000]);
  });

  test('with no average known each account counts the same; with none of them on the chart it stays', () => {
    expect([rentalAt(['900-R031'], { ...FAIRS, profile: null }), rentalAt(['900-R031', '900-R032'], { ...FAIRS, profile: null })]).toEqual([['expenses', 8_000], ['costOfSales', 8_000]]);
    expect(rentalAt(['900-R031', '900-R032'], { standIns: { rental: ['360-0010'] }, profile: PROFILE })).toEqual(['expenses', 8_000]);
  });

  test('the sales and the cost of goods stand where they are, wherever the sales and purchase accounts are put', () => {
    const on = printingOf(laid({ otherIncome: ['500-0003', '601-0003'] }), { ...FAIRS, standIns: { sales: ['500-0003'], goods: ['601-0003'] } }).month(MONTH);
    expect(on.fairs.slice(0, 2).map(at)).toEqual([['tradingIncome', 90_000], ['costOfSales', 30_000]]);
  });
});

test('a figure and what is typed, as they print and back; a line on no layout is its own', () => {
  const on = printingOf(laid({ otherIncome: ['900-W001'] }), FAIRS);
  const [water, rent] = ['acc:900-W001', 'acc:599-0001'];
  expect([on.at(water), on.turned(water), on.sen(water, 700), on.cell(water, { bp: 70 }), on.cells(water, { ga: { amtSen: 700 }, operation: { bp: 5 } })])
    .toEqual(['otherIncome', true, -700, { bp: -70 }, { ga: { amtSen: -700 }, operation: { bp: -5 } }]);
  expect([on.at(rent), on.turned(rent), on.sen(rent, 700), on.cell(rent, { amtSen: 7 })]).toEqual(['otherIncome', false, 700, { amtSen: 7 }]);
  expect([on.at('acc:999-9999'), on.turned('acc:999-9999'), on.sen('acc:999-9999', 700)]).toEqual([null, false, 700]);
  expect([on.at('fair:rental'), on.at(`fig:${REBATE}`)]).toEqual(['expenses', 'otherIncome']);
  expect([unsigned({ amtSen: -5 }), unsigned({ bp: 7 })]).toEqual([{ amtSen: 5 }, { bp: 7 }]);
});

test('a period added up again from lines already as printed is what its months come to', () => {
  const on = printingOf(laid({ costOfSales: ['599-0001'], otherIncome: ['900-W001'] }), null).month(MONTH);
  const { grossProfitSen, profitBeforeTaxSen, netProfitSen, betweenSen, ...own } = MONTH.totals;
  const again = printedTotals(own, [...on.fairs, ...on.lines, ...on.figures]);
  expect([again.grossProfitSen, again.netProfitSen + betweenSen]).toEqual([on.totals.grossProfitSen, on.totals.netProfitSen]);
  expect([grossProfitSen + 1_000, netProfitSen, profitBeforeTaxSen]).toEqual([on.totals.grossProfitSen, on.totals.netProfitSen, on.totals.profitBeforeTaxSen]);
});

test("what the accounts come to lately is not known where the forecast could not work it out", () => {
  expect(profileOf({ auto: undefined })).toBeNull();
  expect(profileOf({ auto: { ok: false, reason: 'the orders could not be read' } })).toBeNull();
});
