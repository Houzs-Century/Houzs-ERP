/* The forecast's showrooms as the one Showroom they are (owner 2026-12-29: 「我希望是我点showroom然后才会有each showroom 给我填」), on a
   made-up company. Pinned: its parts, each showroom and then Others; one Showroom on the bar where the first of them stood; a
   month of those ticked, every line, charge and total added up to the sen, on the sales they have together; who pays whom in
   one name; what Others holds while it is not ticked. */
import { describe, expect, test } from 'vitest';
import { placeMonthFigures } from '../../vendor/shared/forecast-places';
import { NO_PURCHASES, type DepartmentMonth, type TypedMonth } from '../../vendor/shared/forecast-pnl';
import { departmentChoices, viewOf } from './forecastPerformanceView';
import { PLACES, PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { chargesAsOne, othersNotTicked, showroomChoices, showroomParts, withShowroomsAdded } from './forecastShowrooms';

const PARTS = showroomParts(PLACES, PLACE_DEPTS.columns)!;
const month = (typed: TypedMonth = {}): DepartmentMonth =>
  placeMonthFigures({ lines: {}, suppliers: {}, own: {}, typed, auto: true, accounts: PLACE_ACCOUNTS, purchases: NO_PURCHASES, d: PLACE_DEPTS, places: PLACES });
const added = (keys: string[], typed: TypedMonth = {}) => viewOf(withShowroomsAdded(month(typed), PARTS, keys), 'showroom');
const amounts = (v: ReturnType<typeof added>) => Object.fromEntries(v.lines.map((l) => [l.code, l.amountSen]));

test('the parts: each showroom, then Others; none for a company that tells none apart', () => {
  expect(PARTS).toEqual({ key: 'showroom', label: 'Showroom', units: [{ key: '11', label: 'North' }, { key: '12', label: 'South' }, { key: 'others', label: 'Others' }] });
  expect(showroomParts(PLACES, [...PLACE_DEPTS.columns, { key: 'showroom', label: 'Shops' }])!.label).toBe('Shops');
  expect(showroomParts(null, PLACE_DEPTS.columns)).toBeNull();
});

test('the bar: one Showroom where the first of them stood; nothing changed for any other company', () => {
  const choices = departmentChoices([month()], PLACES.sell);
  expect(choices.map((c) => c.label)).toEqual(['All departments', 'Exhibition', 'North', 'South', 'Others', 'G&A']);
  expect(showroomChoices(choices, PARTS).map((c) => [c.value, c.label])).toEqual([['all', 'All departments'], ['exhibition', 'Exhibition'], ['showroom', 'Showroom'], ['ga', 'G&A']]);
  expect(showroomChoices(choices, null)).toEqual(choices);
});

describe('those ticked, added up', () => {
  test('one alone is itself', () => {
    const [sum, own] = [added(['11']), viewOf(month(), '11')];
    expect([amounts(sum), sum.salesSen, sum.baseSen, sum.totals]).toEqual([amounts(own as typeof sum), own.salesSen, own.baseSen, own.totals]);
    expect(sum.between).toEqual(own.between);
  });

  test('every line, charge and total of theirs, on the sales they have together; Exhibition is not in it', () => {
    const typed = { 'acc:500-0003': { 12: { amtSen: 4_000_000 } }, 'acc:900-R048': { 11: { bp: 1000 }, 12: { amtSen: 50_000 } } } as const;
    const v = added(['11', '12', 'others'], typed);
    expect(amounts(v)).toEqual({
      '500-0001': 2_000_000, '500-0003': 14_000_000, '503-0000': 400_000, '601-0001': 1_200_000, '601-0003': 6_500_000, '900-A014': 600_000, '900-R048': 1_290_000,
    });
    expect([v.salesSen, v.baseSen, v.between.map((b) => [b.id, b.amountSen])]).toEqual([16_400_000, 16_000_000, [['charge:ga', -1_280_000]]]);
    expect(v.totals.netProfitSen).toBe(16_400_000 - 7_700_000 - 1_890_000 - 1_280_000);
    const line = (code: string) => v.lines.find((l) => l.code === code)!;
    expect([line('900-R048').typed, line('900-R048').systemSen, line('900-R048').bp, line('500-0003').typed, line('500-0001').typed]).toEqual(['mixed', 800_000, null, 'amount', null]);
    expect([line('601-0003').basisSen, line('900-R048').basisSen]).toEqual([14_000_000, 12_400_000 + 4_000_000]);
  });

  test('none ticked is nothing', () => {
    const v = added([]);
    expect([v.lines, v.between, v.salesSen, v.baseSen, v.totals.netProfitSen]).toEqual([[], [], 0, 0, 0]);
  });
});

test('who pays whom: the Showroom as one, but on a showroom’s own page', () => {
  const payers = (dept: string) => chargesAsOne(PLACE_DEPTS, PARTS, dept).between.map((b) => b.payer);
  expect([payers('ga'), payers('showroom'), payers('all')]).toEqual([['exhibition', 'showroom'], ['exhibition', 'showroom'], ['exhibition', 'showroom']]);
  expect(payers('11')).toEqual(['exhibition', '11', '12', 'others']);
  expect(chargesAsOne(PLACE_DEPTS, null, 'ga')).toBe(PLACE_DEPTS);
});

test('what Others holds is told while it is not ticked', () => {
  const [north, others] = [PARTS.units[0]!, PARTS.units[2]!];
  expect(othersNotTicked([month(), undefined, month()], [north])).toEqual({ salesSen: 0, costOfSalesSen: 0, expensesSen: 1_200_000, otherIncomeSen: 0 });
  expect([othersNotTicked([month()], [north, others]), othersNotTicked([], [north])]).toEqual([null, null]);
});
