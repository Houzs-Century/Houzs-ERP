import { describe, expect, test } from 'vitest';
import {
  NO_DRIVERS, addMonths, autoLines, autoRevenue, depositRateBp, effectiveForecast, effectiveMonth, isStockLine, lagShares, lineProfile,
  monthsFrom, salesHome, splitSales, undatedRateBp, type AutoInputs, type LineProfile,
} from '../src/scm/shared/forecast-auto';
import { NO_PURCHASES, monthFigures, type ForecastAccount } from '../src/scm/shared/forecast-pnl';

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES A', section: 'SALES', type: 'INCOME' },
  { code: '509-0000', name: 'DEPOSITS', section: 'SALES', type: 'INCOME' },
  { code: '511-0000', name: 'ADJUSTMENT', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
  { code: '600-0001', name: 'STOCKS AT THE BEGINNING OF YEAR', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '601-0001', name: 'PURCHASES A', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0001'], purchase: true },
  { code: '610-0001', name: 'DISCOUNT RECEIVED', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '590-0000', name: 'OTHER INCOME', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-C001', name: 'COMMISSION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R001', name: 'RENT', section: 'EXPENSES', type: 'EXPENSE' },
];

const PROFILE: LineProfile = {
  salesWeights: { '500-0001': 600, '509-0000': 500, '511-0000': -100 },
  bp: { '601-0001': 4000, '900-C001': 1000 },
  averageSen: { '900-R001': 30_000, '590-0000': 5_000 },
  rebates: [],
};

const base: AutoInputs = {
  current: '2026-04',
  remainingFraction: 0.5,
  window: ['2026-01', '2026-02', '2026-03'],
  horizon: ['2026-04', '2026-05', '2026-06'],
  history: {
    revenueByOrderMonth: [
      { month: '2026-01', orderMonth: '2026-01', sen: 40_000 },
      { month: '2026-02', orderMonth: '2026-02', sen: 60_000 },
      { month: '2026-03', orderMonth: '2026-03', sen: 100_000 },
      { month: '2025-12', orderMonth: '2025-12', sen: 999_999 },
      { month: '2026-02', orderMonth: '2025-10', sen: 10_000 },
      { month: '2026-03', orderMonth: '2025-11', sen: 30_000 },
      { month: '2026-03', orderMonth: '2025-12', sen: 99_999 },
      { month: '2026-04', orderMonth: '2026-02', sen: 7_000 },
      { month: '2026-04', orderMonth: '2026-04', sen: 3_000 },
      { month: '2026-04', orderMonth: null, sen: 500 },
    ],
    ordersByMonth: { '2026-01': 100_000, '2026-02': 100_000, '2026-03': 200_000, '2026-04': 50_000 },
    poolOwedAtStart: { '2026-01': 100_000, '2026-02': 100_000, '2026-03': 200_000 },
    lagSen: { '1': 60, '2': 40, none: 25 },
    openBook: { datedSen: { '2026-04': 1_000, '2026-05': 2_000, '2026-07': 9_999 }, undatedSen: 10_000, receivedNotBookedSen: 300 },
  },
  newOrders: { '2026-04': 100_000, '2026-05': 100_000, '2026-06': 100_000 },
  newOrdersFrom: 'performance',
  typedSales: {},
  profile: PROFILE,
};
const DRIVERS = { '2026-06': { newOrdersSen: 200_000, depositBp: null, undatedBp: 2_000 } };

describe('the rates, from the 3 finished months', () => {
  test('deposit share: what a month booked from its own orders over those orders, window months only', () => {
    expect(depositRateBp(base.window, base.history)).toBe(5_000);
    expect(depositRateBp(base.window, { ...base.history, ordersByMonth: {} })).toBeNull();
  });

  test('undated share: what orders older than 3 months booked over what they owed at each month start', () => {
    expect(undatedRateBp(base.window, base.history)).toBe(1_000);
    expect(undatedRateBp(base.window, { ...base.history, poolOwedAtStart: {} })).toBeNull();
  });

  test('delivery spread of dated orders adds up to the whole, and the share with no date', () => {
    expect(lagShares(base.history.lagSen)).toEqual({ lagBp: { '0': 0, '1': 6_000, '2': 4_000, '3': 0, '4': 0 }, undatedShareBp: 2_000 });
    const thirds = lagShares({ '0': 1, '1': 1, '2': 1 });
    expect(thirds.lagBp['0'] + thirds.lagBp['1'] + thirds.lagBp['2']).toBe(10_000);
    expect(lagShares({})).toEqual({ lagBp: { '0': 0, '1': 10_000, '2': 0, '3': 0, '4': 0 }, undatedShareBp: 0 });
  });

  test('months roll over the year end', () => {
    expect(addMonths('2026-11', 2)).toBe('2027-01');
    expect(addMonths('2027-01', -4)).toBe('2026-09');
    expect(monthsFrom('2026-11', 3)).toEqual(['2026-11', '2026-12', '2027-01']);
  });
});

describe('each worked-out month', () => {
  const r = autoRevenue(base, DRIVERS, {});
  const at = (m: string) => r.months.find((x) => x.month === m)!;

  test('the current month: deposits on the whole month, what was booked from earlier orders, open orders due, half the undated share', () => {
    expect(at('2026-04')).toMatchObject({
      newOrdersSen: 100_000, newOrdersTyped: false, depositBp: 5_000, depositSen: 50_000,
      bookedSen: 7_500, datedSen: 1_300, undatedSen: 500, newOrdersBalanceSen: 0, revenueSen: 59_300,
    });
  });

  test('a later month: open orders due then, the undated pool, the balances of earlier new orders', () => {
    expect(at('2026-05')).toMatchObject({ bookedSen: 0, datedSen: 2_000, undatedSen: 1_450, newOrdersBalanceSen: 12_000, revenueSen: 65_450 });
  });

  test('a typed driver wins and says so; the rest stays worked out', () => {
    expect(at('2026-06')).toMatchObject({
      newOrdersSen: 200_000, newOrdersTyped: true, depositBp: 5_000, depositTyped: false, undatedBp: 2_000, undatedTyped: true,
      depositSen: 100_000, undatedSen: 4_610, newOrdersBalanceSen: 32_000, revenueSen: 136_610,
    });
  });

  test('nothing to measure: no deposit, no undated share, the balances a month later', () => {
    const empty = autoRevenue({
      ...base,
      history: { revenueByOrderMonth: [], ordersByMonth: {}, poolOwedAtStart: {}, lagSen: {}, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 } },
    }, { '2026-04': NO_DRIVERS }, {});
    expect(empty.depositBp).toBeNull();
    expect(empty.undatedBp).toBeNull();
    expect(empty.months.map((m) => m.revenueSen)).toEqual([0, 100_000, 100_000]);
  });
});

describe('the lines of a worked-out month', () => {
  test('sales split by weights add up exactly, a negative line included; no weight: all on the first sales line', () => {
    const parts = splitSales(100_001, PROFILE.salesWeights, '500-0001');
    expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBe(100_001);
    expect(parts['511-0000']).toBe(-10_000);
    expect(splitSales(500, {}, salesHome(ACCS))).toEqual({ '500-0001': 500 });
    expect(splitSales(500, {}, null)).toEqual({});
    expect(splitSales(0, PROFILE.salesWeights, '500-0001')).toEqual({});
  });

  test('the lines that move with the sales take their share of them, the rest their average', () => {
    expect(autoLines(100_000, PROFILE, true, '500-0001')).toEqual({
      '500-0001': { amtSen: 60_000 }, '509-0000': { amtSen: 50_000 }, '511-0000': { amtSen: -10_000 },
      '601-0001': { amtSen: 40_000 }, '900-C001': { amtSen: 10_000 }, '900-R001': { amtSen: 30_000 }, '590-0000': { amtSen: 5_000 },
    });
  });

  test('a typed line wins; typed sales stand alone and the lines that move with the sales follow them', () => {
    const own = effectiveMonth({ '900-R001': { amtSen: 1 } }, 100_000, PROFILE, ACCS);
    expect(own['900-R001']).toEqual({ amtSen: 1 });
    expect(own['601-0001']).toEqual({ amtSen: 40_000 });
    const typedSales = effectiveMonth({ '500-0001': { amtSen: 200_000 }, '900-C001': { bp: 500 } }, 100_000, PROFILE, ACCS);
    expect(typedSales['509-0000']).toBeUndefined();
    expect(typedSales['511-0000']).toBeUndefined();
    expect(typedSales['601-0001']).toEqual({ amtSen: 80_000 });
    expect(typedSales['900-C001']).toEqual({ bp: 500 });
    expect(monthFigures(typedSales, {}, ACCS, NO_PURCHASES).totals.tradingIncomeSen).toBe(200_000);
  });
});

describe('the forecast as it counts', () => {
  test('worked-out months fill in, a month switched off keeps only what is typed, other months stay as typed', () => {
    const typed = {
      '2026-03': { '900-R001': { amtSen: 7 } },
      '2026-05': { '900-R001': { amtSen: 9 } },
      '2026-06': { '500-0001': { amtSen: 50_000 } },
    };
    const e = effectiveForecast(typed, { '2026-05': false }, {}, base, ACCS, {}, NO_PURCHASES);
    expect(Object.keys(e.grid).sort()).toEqual(['2026-03', '2026-04', '2026-05', '2026-06']);
    expect(e.grid['2026-03']).toEqual({ '900-R001': { amtSen: 7 } });
    expect(e.grid['2026-05']).toEqual({ '900-R001': { amtSen: 9 } });
    expect(e.autoMonths).toEqual(['2026-04', '2026-06']);
    const off = effectiveForecast({}, { '2026-04': false }, {}, base, ACCS, {}, NO_PURCHASES);
    expect(off.autoMonths).toEqual(['2026-05', '2026-06']);
    expect(off.grid['2026-04']).toBeUndefined();
    expect(monthFigures(e.grid['2026-04']!, {}, ACCS, NO_PURCHASES).salesSen).toBe(59_300);
    expect(e.timedSales).toEqual({ '2026-04': { depositSen: 50_000, balanceSen: 9_300 } });
  });

  describe("a month kept to what is typed whose places' sales are typed on Performance (owner 2026-12-28: 「actual forecast应该是根据我houzs的actual forecast算法一样去填」)", () => {
    const placed: AutoInputs = { ...base, newOrdersFrom: 'places', typedSales: { '2026-05': { '500-0001': 30_000, '509-0000': 10_000 } } };
    const RENT = { '900-R001': { amtSen: 9 }, '601-0001': { bp: 5_000 } };

    test('takes its worked-out sales, its new orders the typed ones alone, on the products as they are typed there, and nothing else worked out', () => {
      const e = effectiveForecast({ '2026-05': RENT }, { '2026-05': false }, {}, placed, ACCS, {}, NO_PURCHASES);
      expect(e.revenue?.months.map((r) => r.newOrdersSen)).toEqual([100_000, 40_000, 100_000]);
      expect(e.grid['2026-05']).toEqual({ ...RENT, '500-0001': { amtSen: 26_587 }, '509-0000': { amtSen: 8_863 } });
      expect(e.salesOnly).toEqual(['2026-05']);
      expect(e.autoMonths).toEqual(['2026-04', '2026-06']);
      expect(e.timedSales['2026-05']).toEqual({ depositSen: 20_000, balanceSen: 15_450 });
    });

    test('sales typed on Actual still win there, and a month with none typed on Performance stays as typed', () => {
      const own = { ...RENT, '500-0001': { amtSen: 80_000 } };
      expect(effectiveForecast({ '2026-05': own }, { '2026-05': false }, {}, placed, ACCS, {}, NO_PURCHASES)).toMatchObject({ grid: { '2026-05': own }, salesOnly: [] });
      expect(effectiveForecast({ '2026-06': RENT }, { '2026-06': false }, {}, placed, ACCS, {}, NO_PURCHASES)).toMatchObject({ grid: { '2026-06': RENT }, salesOnly: [] });
    });

    test('a worked-out month is worked out as ever, its new orders the ones given', () => {
      const e = effectiveForecast({ '2026-05': RENT }, {}, {}, placed, ACCS, {}, NO_PURCHASES);
      expect(e.revenue?.months.map((r) => r.newOrdersSen)).toEqual([100_000, 100_000, 100_000]);
      expect([e.salesOnly, e.autoMonths.includes('2026-05')]).toEqual([[], true]);
      expect(e.grid).toEqual(effectiveForecast({ '2026-05': RENT }, {}, {}, { ...placed, typedSales: {} }, ACCS, {}, NO_PURCHASES).grid);
    });
  });

  test('without the worked-out figures the grid is what is typed', () => {
    const typed = { '2026-05': { '900-R001': { amtSen: 9 } } };
    expect(effectiveForecast(typed, {}, {}, null, ACCS, {}, NO_PURCHASES)).toEqual({ grid: typed, revenue: null, autoMonths: [], salesOnly: [], timedSales: {}, rebates: {} });
  });
});

describe('the profile, from the window of the books', () => {
  test('sales weights, cost lines in basis points of the sales (a negative one too), commission follows, stock left out, averages by sign', () => {
    const p = lineProfile({
      accounts: ACCS, months: 3, follows: new Set(['900-C001']), rebates: [],
      drByAccount: { '500-0001': -600, '509-0000': -500, '511-0000': 100, '600-0001': 9_999, '601-0001': 400, '610-0001': -10, '900-C001': 100, '900-R001': 90, '590-0000': -30 },
    });
    expect(p.salesWeights).toEqual({ '500-0001': 600, '509-0000': 500, '511-0000': -100 });
    expect(p.bp).toEqual({ '601-0001': 4_000, '610-0001': -100, '900-C001': 1_000 });
    expect(p.averageSen).toEqual({ '900-R001': 30, '590-0000': 10 });
    expect(isStockLine(ACCS[3]!)).toBe(true);
    expect(isStockLine(ACCS[4]!)).toBe(false);
  });

  test('no sales in the window: what would move with them takes its average instead', () => {
    const p = lineProfile({ accounts: ACCS, months: 3, follows: new Set(['900-C001']), drByAccount: { '601-0001': 300, '900-C001': 30 }, rebates: [] });
    expect(p.bp).toEqual({});
    expect(p.averageSen).toEqual({ '601-0001': 100, '900-C001': 10 });
  });
});
