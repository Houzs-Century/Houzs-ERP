/* The forecast's showrooms as the one Showroom they are (owner 2026-12-29: 「我希望是我点showroom然后才会有each showroom 给我填」), on a
   made-up company. Pinned: its parts, each showroom and then Others; one Showroom on the bar where the first of them stood; a
   month of those ticked, every line, charge and total added up to the sen, on the sales they have together; who pays whom in
   one name; what Others holds while it is not ticked. For Actual, which has them too (owner 2026-12-29: 「Actual forecast 没有
   each showroom」): what is a place, whose figures a page has, each place paying what the Showroom pays, and the Department P&L's
   page of the Showroom as that of the ones asked for. */
import { describe, expect, test } from 'vitest';
import type { DepartmentView, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { DepartmentShares } from '../../vendor/shared/forecast-departments';
import { placeMonthFigures } from '../../vendor/shared/forecast-places';
import { NO_PURCHASES, type DepartmentMonth, type TypedMonth } from '../../vendor/shared/forecast-pnl';
import { departmentChoices, viewOf } from './forecastPerformanceView';
import { PLACES, PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { asShown, chargesAsOne, chargesByPlace, isPlace, othersNotTicked, showroomChoices, showroomParts, showroomsRead, shownOn, withShowroomsAdded } from './forecastShowrooms';

const PARTS = showroomParts(PLACES, PLACE_DEPTS.columns)!;
const month = (typed: TypedMonth = {}): DepartmentMonth =>
  placeMonthFigures({ lines: {}, suppliers: {}, own: {}, typed, auto: true, accounts: PLACE_ACCOUNTS, purchases: NO_PURCHASES, d: PLACE_DEPTS, places: PLACES });
const added = (keys: string[], typed: TypedMonth = {}) => viewOf(withShowroomsAdded(month(typed), PARTS, keys, PLACE_ACCOUNTS), 'showroom');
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
    expect(['601-0001', '601-0003', '900-R048', '900-A014'].map((code) => line(code).basisSen)).toEqual([2_000_000, 14_000_000, 16_400_000, 16_400_000]);
  });

  test('a purchase line’s suppliers are added up too', () => {
    const at = month();
    const bought = (key: string, sup: string, sen: number) => {
      const d = at.departments.find((x) => x.key === key)!;
      return { ...d, lines: d.lines.map((l) => (l.code === '601-0003' ? { ...l, bySupplier: [...l.bySupplier, { supplierId: sup, amountSen: sen, bp: 40, keyed: 'share' as const, shareSen: sen }] } : l)) };
    };
    const departments = at.departments.map((d) => (d.key === '11' ? bought('11', 'sup-a', 300) : d.key === 'exhibition' ? bought('exhibition', 'sup-a', 50) : d));
    const south = { ...departments.find((d) => d.key === '12')!, lines: bought('11', 'sup-b', 20).lines.map((l) => ({ ...l, bySupplier: [...l.bySupplier, { supplierId: 'sup-a', amountSen: 5, bp: 1, keyed: 'share' as const, shareSen: 5 }] })) };
    const sum = viewOf(withShowroomsAdded({ ...at, departments: departments.map((d) => (d.key === '12' ? south : d)) }, PARTS, ['11', '12'], PLACE_ACCOUNTS), 'showroom');
    expect(sum.lines.find((l) => l.code === '601-0003')!.bySupplier.map((x) => [x.supplierId, x.amountSen, x.shareSen, x.bp])).toEqual([['sup-a', 305, 305, null], ['sup-b', 20, 20, null]]);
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

describe('on Actual', () => {
  const units = (...keys: string[]) => PARTS.units.filter((u) => keys.includes(u.key));

  test('a place: where the company sells, what names none, the showrooms added up; none for any other company', () => {
    expect(['exhibition', '11', 'others', 'showroom', 'ga', 'none', 'all'].map((on) => isPlace(PLACES, on))).toEqual([true, true, true, true, false, false, false]);
    expect(isPlace(null, 'showroom')).toBe(false);
  });

  test('whose figures a page has: its own and, for showrooms added up, each one’s; one alone, or any other page, its own', () => {
    expect([shownOn('showroom', { parts: PARTS, ticked: units('11', '12') }), shownOn('11', { parts: PARTS, ticked: units('11') }), shownOn('ga', null)]).toEqual([['showroom', '11', '12'], ['11'], ['ga']]);
    const at = month();
    expect(asShown(at, { parts: PARTS, ticked: units('11', '12') }, PLACE_ACCOUNTS)).toEqual(withShowroomsAdded(at, PARTS, ['11', '12'], PLACE_ACCOUNTS));
    for (const rooms of [null, { parts: PARTS, ticked: units('11') }]) expect(asShown(at, rooms, PLACE_ACCOUNTS)).toBe(at);
  });

  test('each place stands in front of the Showroom, and pays what it pays', () => {
    const shares: DepartmentShares = {
      months: [], selling: 'showroom', service: [], lines: {}, homes: {}, columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }],
      between: [{ id: 'charge:ga', label: 'G&A share', payer: 'showroom', payee: 'ga', bp: 800, averageSen: 0 }, { id: 'charge:x', label: 'X', payer: 'ga', payee: 'showroom', bp: null, averageSen: 5 }],
      places: { ...PLACES, columns: PLACE_DEPTS.columns.slice(0, 4), lines: {}, homes: {}, sold: null },
    };
    const got = chargesByPlace(shares);
    expect(got.columns.map((c) => c.label)).toEqual(['Exhibition', 'North', 'South', 'Others', 'Showroom', 'G&A']);
    expect(got.between.map((b) => [b.id, b.payer, b.payee])).toEqual([...['exhibition', '11', '12', 'others'].map((payer) => ['charge:ga', payer, 'ga']), ['charge:x', 'ga', 'showroom']]);
    expect(chargesByPlace({ ...shares, places: null })).toMatchObject({ columns: shares.columns, between: shares.between });
    expect(chargesAsOne(got, PARTS, 'ga').between.map((b) => b.payer)).toEqual(['exhibition', 'showroom', 'ga']);
  });

  test('the Department P&L’s page of the Showroom, as that of the ones asked for', () => {
    const [OCT, NOV] = ['2026-10', '2026-11'];
    const node = (id: string, cells: Record<string, number>, children: DeptNode[] = []): DeptNode => ({ kind: children.length > 0 ? 'category' : 'account', id, label: id, code: id, amountSen: 0, pct: null, cells, children });
    const made = (unit: string, m: string, sen: number) =>
      ({ unit, month: m, salesSen: sen, costOfSalesSen: sen / 2, grossSen: sen / 2, otherIncomeSen: 1, expensesSen: 10, taxationSen: 0, betweenSen: -sen / 10, baseSen: sen, netSen: sen / 2 + 1 - 10 - sen / 10 });
    const rent = node('900-R048', { [`11|${NOV}`]: 10, [`12|${NOV}`]: 4, [`others|${NOV}`]: 99, [`11|${OCT}`]: 7 });
    const view = {
      months: [OCT, NOV], label: 'Showroom', tree: {}, between: [], estimated: {}, perMonth: [],
      showrooms: {
        units: PARTS.units, estimated: { '900-R048': { [`12|${NOV}`]: 4, [`others|${NOV}`]: 1 } },
        tree: { tradingIncome: [], costOfSales: [], otherIncome: [], expenses: [node('group', { [`11|${NOV}`]: 10, [`12|${NOV}`]: 4 }, [rent])], taxation: [] },
        between: [node('charge:ga', { [`11|${NOV}`]: -20, [`12|${NOV}`]: -10, [`others|${NOV}`]: -5 })],
        perMonth: [made('11', OCT, 100), made('11', NOV, 200), made('12', NOV, 100), made('others', NOV, 40)],
      },
    } as unknown as DepartmentView;
    const got = showroomsRead(view, ['11', '12'])!;
    expect(got.tree.expenses.map((n) => [n.cells, n.children.map((c) => c.cells)])).toEqual([[{ [OCT]: 0, [NOV]: 14 }, [{ [OCT]: 7, [NOV]: 14 }]]]);
    expect([got.between[0]!.cells, got.estimated]).toEqual([{ [OCT]: 0, [NOV]: -30 }, { '900-R048': { [OCT]: 0, [NOV]: 4 } }]);
    expect(got.perMonth.map((m) => [m.month, m.salesSen, m.costOfSalesSen, m.grossSen, m.otherIncomeSen, m.expensesSen, m.betweenSen, m.baseSen, m.netSen]))
      .toEqual([[OCT, 100, 50, 50, 1, 10, -10, 100, 31], [NOV, 300, 150, 150, 2, 20, -30, 300, 102]]);
    expect(showroomsRead(view, ['12'])!.perMonth.map((m) => m.salesSen)).toEqual([0, 100]);
    expect(showroomsRead({ ...view, showrooms: null }, ['11'])).toBeNull();
  });
});
