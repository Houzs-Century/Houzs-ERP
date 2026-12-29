/* The showrooms told apart (owner 2026-12-16: 「showroom PNL 我要可以单看一个showroom，或多个
   showroom」, 「penang fair 算exhibition吧？」). Figures, names and places are made up.
     • an order: its own link, its showroom's venue, a fair's venue on the fair's days, else Others;
     • a ledger line: the project written on it, the showroom its account is kept to, its
       department, a card fee's order, else Others (owner 2026-12-09: nothing is spread);
     • the charges between departments: each place's on its own sales, adding up to the company's;
     • the split and the one tree of the showrooms add up to the Showroom, month by month. */

import { describe, expect, test } from 'vitest';
import {
  OTHERS, addCharges, buildShowroomsView, fairOnIn, feeOf, parseShowroomAccounts, placeOfAll, placeOfOrder, placerOf, sellsInShowrooms, shareCharges,
  splitOfUnit, unitsOf, withExhibition,
} from './department-showrooms';
import { chargesOf } from './department-charges';
import { betweenRows } from './department-columns';
import { deptLines, splitEstimates, splitPnlLines, viewMonths, type DeptLinesInput, type DeptMonthSplit, type DeptOrders, type Place } from './department-pnl';
import { parsePlan, type DeptAccount } from './department-rows';
import type { ShowroomProject } from './showroom-project';
import { layOutPnl, type LaidNode } from '../../acc/report-layout';

const SHOP = parsePlan({ departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom', operation: 'showroom', logistics: 'showroom' } });
const FAIRS = parsePlan({ departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } });

const room = (id: number, venue: string | null, over: Partial<ShowroomProject & { live: boolean }> = {}): ShowroomProject & { live: boolean } =>
  ({ id, companyId: 2, venue, venueNames: venue ? [venue] : [], startDate: '2026-06-01', endDate: null, live: true, ...over });
const EAST = room(10, 'Store East', { venueNames: ['Store East', 'old east'] });
const WEST = room(11, 'Store West', { startDate: '2026-09-15' });
const SHUT = room(12, 'Store South', { live: false });
const { units, unitOf } = unitsOf([EAST, WEST, SHUT]);

const EXHIBITION: Place = { dept: 'exhibition', unit: null };
const at = (unit: string): Place => ({ dept: 'showroom', unit });

describe('the places', () => {
  test("a company selling in its showrooms, with no Exhibition of its own; it gets one in front", () => {
    expect([sellsInShowrooms(SHOP), sellsInShowrooms(FAIRS)]).toEqual([true, false]);
    expect(sellsInShowrooms({ ...SHOP, departments: ['exhibition', 'showroom', 'ga'] })).toBe(false);
    expect(withExhibition(SHOP)).toEqual({ ...SHOP, departments: ['exhibition', 'showroom', 'ga'] });
  });

  test('its showrooms by venue, Others last; one archived or cancelled counts in Others', () => {
    expect(units).toEqual([{ key: '10', label: 'Store East' }, { key: '11', label: 'Store West' }, { key: OTHERS, label: 'Others' }]);
    expect([...unitOf]).toEqual([[10, '10'], [11, '11'], [12, OTHERS]]);
    expect(unitsOf([room(13, null)]).units[0]).toEqual({ key: '13', label: 'Project 13' });
  });
});

describe('where an order was sold', () => {
  const fairs = [{ venue: 'Fair Hall', startDate: '2026-10-01', endDate: '2026-10-04' }, { venue: 'One Day Hall', startDate: '2026-11-02', endDate: null }];
  const placeOf = (o: { project_id?: number | null; venue?: string | null; so_date?: string }) =>
    placeOfOrder({ project_id: o.project_id ?? null, venue: o.venue ?? null, so_date: o.so_date ?? '2026-10-02', company_id: 2 }, { showrooms: [EAST, WEST], unitOf, fairs });

  test("linked to a project: that showroom, or Exhibition — another company's fair too, whatever its venue says", () => {
    expect(placeOf({ project_id: 11, venue: 'Store East' })).toEqual(at('11'));
    expect(placeOf({ project_id: 500, venue: 'Store East' })).toEqual(EXHIBITION);
    expect(placeOf({ project_id: 12 })).toEqual(at(OTHERS));
  });

  test("unlinked: the showroom at its venue, under a former name too, from the day it opened", () => {
    expect(placeOf({ venue: ' STORE EAST ' })).toEqual(at('10'));
    expect(placeOf({ venue: 'Old East' })).toEqual(at('10'));
    expect(placeOf({ venue: 'Store West', so_date: '2026-09-15' })).toEqual(at('11'));
    expect(placeOf({ venue: 'Store West', so_date: '2026-09-14' })).toEqual(at(OTHERS));
  });

  test("unlinked at one of the company's fairs on its days: Exhibition; any other day or place: Others", () => {
    expect(placeOf({ venue: 'fair hall', so_date: '2026-10-04' })).toEqual(EXHIBITION);
    expect(placeOf({ venue: 'Fair Hall', so_date: '2026-10-05' })).toEqual(at(OTHERS));
    expect(placeOf({ venue: 'One Day Hall', so_date: '2026-11-02' })).toEqual(EXHIBITION);
    expect(placeOf({ venue: 'One Day Hall', so_date: '2026-11-03' })).toEqual(at(OTHERS));
    expect(placeOf({ venue: null })).toEqual(at(OTHERS));
  });
});

describe('where a ledger line counts', () => {
  test("a card fee's journal names the report line or the payment it was charged on", () => {
    expect(feeOf('SETTLE-41')).toEqual({ of: 'report', id: 41 });
    expect(feeOf('SETTLEAT-7')).toEqual({ of: 'heldElsewhere', id: 7 });
    expect(feeOf('SETTLEAT-7-FEE')).toEqual({ of: 'heldElsewhere', id: 7 });
    expect(['SETTLECHARGE-3', 'SETTLE-41-FEE', 'PV-12', '', null, undefined].map(feeOf)).toEqual([null, null, null, null, null, null]);
    expect(placeOfAll([at('10'), at('10')])).toEqual(at('10'));
    expect(placeOfAll([at('10'), EXHIBITION])).toEqual(at(OTHERS));
    expect(placeOfAll([])).toEqual(at(OTHERS));
  });

  const place = placerOf({
    unitOf,
    projectOfLine: new Map([['east', 10], ['fair', 500], ['shut', 12], ['released', 10]]),
    unitOfAccount: new Map([['900-R001', '10']]),
    placeOfFee: new Map([['SETTLE-1', at('11')], ['SETTLE-2', EXHIBITION]]),
    fairOn: fairOnIn([{ startDate: '2026-09-28', endDate: '2026-10-04' }, { startDate: '2026-12-24', endDate: null }, { startDate: null, endDate: null }]),
  });
  const line = (lineId: string, over: { day?: string; sourceType?: string; sourceDocNo?: string } = {}) => ({ lineId, day: '2026-10-15', ...over });

  test("the project written on it comes first, from a G&A account too; an estimate's line goes as the line it copies", () => {
    expect(place('900-A001', line('east'), 'showroom')).toEqual(at('10'));
    expect(place('900-P001', line('fair'), 'ga')).toEqual(EXHIBITION);
    expect(place('900-R001', line('fair'), 'showroom')).toEqual(EXHIBITION);
    expect(place('900-A001', line('shut'), 'showroom')).toEqual(at(OTHERS));
    expect(place('900-A001', line('est:2026-11:east', { day: '2026-11-15' }), 'showroom')).toEqual(at('10'));
  });

  test('nothing is estimated for Exhibition in a month with no fair on; a bill that comes in then is still its own', () => {
    for (const month of ['2026-10', '2026-12']) expect(place('900-A001', line(`est:${month}:fair`, { day: `${month}-15` }), 'showroom')).toEqual(EXHIBITION);
    const november = { day: '2026-11-15' };
    expect(place('900-A001', line('est:2026-11:fair', november), 'showroom')).toEqual(at(OTHERS));
    expect(place('900-P001', line('est:2026-11:fair', november), 'ga')).toEqual({ dept: 'ga', unit: null });
    expect(place('900-R001', line('est:2026-11:fair', november), 'showroom')).toEqual(at('10'));
    expect(place('900-T009', line('est:2026-11:fee', { ...november, sourceDocNo: 'SETTLE-2' }), 'showroom')).toEqual(at(OTHERS));
    expect(place('900-T009', line('est:2026-11:fee', { ...november, sourceDocNo: 'SETTLE-1' }), 'showroom')).toEqual(at('11'));
    expect(place('900-A001', line('fair', november), 'showroom')).toEqual(EXHIBITION);
  });

  test("then the showroom its account is kept to, what no line explains too; then its department; then a card fee's order; else Others", () => {
    expect(place('900-R001', line('plain'), 'showroom')).toEqual(at('10'));
    expect(place('900-R001', null, 'ga')).toEqual(at('10'));
    expect(place('900-P001', line('plain'), 'ga')).toEqual({ dept: 'ga', unit: null });
    expect(place('900-P001', line('plain'), 'none')).toEqual({ dept: 'none', unit: null });
    expect(place('900-T009', line('fee', { sourceDocNo: 'SETTLE-1' }), 'showroom')).toEqual(at('11'));
    expect(place('900-T009', line('fee', { sourceDocNo: 'SETTLE-2' }), 'showroom')).toEqual(EXHIBITION);
    expect(place('900-T009', line('fee', { sourceDocNo: 'SETTLE-9' }), 'showroom')).toEqual(at(OTHERS));
    expect(place('900-A001', null, 'showroom')).toEqual(at(OTHERS));
  });

  test("the commission release stands in Others, as the bills that take its place do, whatever is written on it", () => {
    for (const sourceType of ['COMMREL', 'COMMREL_REVERSAL']) {
      expect(place('900-R001', line('released', { sourceType }), 'showroom')).toEqual(at(OTHERS));
      expect(place('900-R001', line('released', { sourceType }), 'ga')).toEqual({ dept: 'ga', unit: null });
    }
  });

  test('the accounts kept to a showroom, as stored; anything unusable is none', () => {
    expect([...parseShowroomAccounts({ ' 900-r001 ': 10, '900-R002': '11', '900-R003': 0, '900-R004': 'x', '': 4, '900-R005': 1.5 })]).toEqual([['900-R001', 10], ['900-R002', 11]]);
    expect([null, [], 'x', 5].map((x) => parseShowroomAccounts(x).size)).toEqual([0, 0, 0, 0]);
  });
});

describe("each place's part of the charges between departments", () => {
  const months = ['2026-10', '2026-11'];
  const rates = { gaBp: 333, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 200 };
  const payees = { ga: true, operation: true, logistics: true, setupDismantle: true };
  const bases: Array<[string, [number, number]]> = [['exhibition', [101, 77_777]], ['10', [5_555, 33]], ['11', [49, 10_101]], [OTHERS, [0, -1_234]]];
  const places = bases.map(([key, [oct, nov]]) => ({ key, base: new Map([['2026-10', oct], ['2026-11', nov]]) }));
  const opexBp = new Map([['2026-10', 1_600], ['2026-11', 1_400]]);

  test("on its own sales, together the company's charges to the sen", () => {
    const got = shareCharges({ months, rates, payees, basis: 'performance', opexBp, places });
    expect([...got.keys()]).toEqual(['exhibition', '10', '11', OTHERS]);
    expect(got.get('exhibition')!.map((m) => [m.month, m.baseSen, m.ga, m.opex])).toEqual([['2026-10', 101, 3, 16], ['2026-11', 77_777, 2_590, 10_889]]);
    const company = chargesOf({ months, rates, payees, basis: 'performance', opexBp, base: new Map([['2026-10', 5_705], ['2026-11', 86_677]]) });
    expect(addCharges([...got.values()])).toEqual(company);
    expect(addCharges([])).toEqual([]);
  });
});

describe('the Showroom split into its showrooms', () => {
  const months = ['2026-10', '2026-11'];
  const acc = (account_code: string, account_name: string, department_row: string | null): DeptAccount =>
    ({ account_code, account_name, account_type: 'EXPENSE', is_active: true, logistics_row: null, department_row });
  const chart = new Map([acc('900-A001', 'ADVERTISEMENT', 'showroom'), acc('900-P001', 'PRINTING', 'ga'), acc('900-R001', 'RENT', 'showroom')].map((a) => [a.account_code, a] as const));
  const leg = (accountCode: string, lineId: string, debitSen: number) => ({ accountCode, lineId, day: '2026-10-15', notes: null, debitSen, creditSen: 0 });
  const place = placerOf({ unitOf, projectOfLine: new Map([['w', 11], ['f', 500], ['p', 10]]), unitOfAccount: new Map([['900-R001', '10']]), placeOfFee: new Map(), fairOn: () => true });
  const october = new Map([
    ['900-A001', [leg('900-A001', 'w', 700), leg('900-A001', 'f', 200), leg('900-A001', 'x', 90)]],
    ['900-P001', [leg('900-P001', 'p', 30), leg('900-P001', 'g', 400)]],
    ['900-R001', [leg('900-R001', 'r', 5_000)]],
  ]);
  const rentCopy = [leg('900-R001', 'est:2026-11:r', 5_000)];
  const november = new Map([['900-A001', [leg('900-A001', 'w', 60), { ...leg('900-A001', 'x2', 0), creditSen: 60 }]], ['900-R001', rentCopy]]);
  const blocksOf = (legsOf: typeof october) => splitPnlLines({
    lines: {
      tradingIncome: [], costOfSales: [], otherIncome: [], taxation: [],
      expenses: [...legsOf].map(([code, legs]) => ({ code, name: chart.get(code)!.account_name ?? '', amountSen: legs.reduce((a, l) => a + l.debitSen - l.creditSen, 0) })),
    },
    chart, payroll: new Set(), mixed: new Set(), legsOf, plan: SHOP, place, trade: false,
  });
  const est = splitEstimates({
    estimates: [{ code: '900-R001', sen: 5_000 }], chart, payroll: new Set(), mixed: new Set(), legsOf: new Map([['900-R001', rentCopy]]), plan: SHOP, place,
  }).get('900-R001')!;
  const nov = blocksOf(november);
  const split: DeptMonthSplit[] = [
    { month: '2026-10', blocks: blocksOf(october) },
    { month: '2026-11', blocks: { ...nov, expenses: nov.expenses.map((l) => (l.code === '900-R001' ? { ...l, est: est.cells, estUnits: est.units } : l)) } },
  ];

  test('every line adds up over the departments, and the Showroom over its showrooms', () => {
    const of = (m: number, code: string) => split[m]!.blocks.expenses.find((l) => l.code === code)!;
    expect(of(0, '900-A001')).toMatchObject({ cells: { showroom: 790, exhibition: 200 }, units: { 11: 700, [OTHERS]: 90 } });
    expect(of(0, '900-P001')).toMatchObject({ cells: { showroom: 30, ga: 400 }, units: { 10: 30 } });
    expect(of(1, '900-A001')).toMatchObject({ cells: { showroom: 0 }, units: { 11: 60, [OTHERS]: -60 } });
    expect(est).toEqual({ cells: { showroom: 5_000, ga: 0, none: 0 }, units: { 10: 5_000 } });
  });

  const ordersOf = (oct: number, nov2: number): DeptOrders => ({
    months: months.map((month, i) => ({
      month, groups: [{ key: 'sofa', label: 'Sofa', salesSen: [oct, nov2][i]!, cogsSen: Math.round([oct, nov2][i]! / 2) }], orders: { counted: 1, notDelivered: i }, commission: null,
    })),
    commission: null,
  });
  const bases = new Map([['10', new Map([['2026-10', 10_000], ['2026-11', 20_000]])], ['11', new Map([['2026-10', 4_000], ['2026-11', 0]])], [OTHERS, new Map<string, number>()]]);
  const rates = { gaBp: 800, operationBp: 0, logisticsBp: 0, setupDismantleBp: 0, merchandiseBp: 0 };
  const charges = shareCharges({
    months, rates, payees: { ga: true, operation: false, logistics: false, setupDismantle: false }, basis: 'performance', opexBp: new Map(), places: units.map((u) => ({ key: u.key, base: bases.get(u.key)! })),
  });
  const inputOf = (unit: string | null, orders: DeptOrders, own: Parameters<typeof betweenRows>[0]['charges']): DeptLinesInput => ({
    dept: 'showroom', months, split: unit === null ? split : splitOfUnit(split, unit), moved: new Set(), orders, merchandise: null,
    between: betweenRows({ charges: own, rates, selling: 'showroom', trips: null }), rebates: null, booth: null, opex: null, teams: null,
  });
  const lines = new Map([
    ['10', deptLines(inputOf('10', ordersOf(10_000, 20_000), charges.get('10')!))], ['11', deptLines(inputOf('11', ordersOf(4_000, 0), charges.get('11')!))],
    [OTHERS, deptLines(inputOf(OTHERS, ordersOf(0, 0), charges.get(OTHERS)!))],
  ]);
  const whole = deptLines(inputOf(null, ordersOf(14_000, 20_000), addCharges([...charges.values()])));
  const view = buildShowroomsView({ units, lines, whole, months, bases, layout: {}, companyId: 2 });
  const leaves = (ns: readonly LaidNode[]): LaidNode[] => ns.flatMap((n) => (n.children.length > 0 ? leaves(n.children) : [n]));

  test("one tree, each figure by showroom and month; a cost moved between showrooms shows in both", () => {
    expect(leaves(view.tree.expenses).map((n) => [n.code, n.cells])).toEqual([
      ['900-A001', { '11|2026-10': 700, '11|2026-11': 60, 'others|2026-10': 90, 'others|2026-11': -60 }],
      ['900-P001', { '10|2026-10': 30 }],
      ['900-R001', { '10|2026-10': 5_000, '10|2026-11': 5_000 }],
    ]);
    expect(view.tree.tradingIncome.map((n) => [n.id, n.cells, n.amountSen])).toEqual([['order:sofa', { '10|2026-10': 10_000, '10|2026-11': 20_000, '11|2026-10': 4_000 }, 34_000]]);
    expect(view.between.map((n) => [n.id, n.cells])).toEqual([['charge:ga', { '10|2026-10': -800, '10|2026-11': -1_600, '11|2026-10': -320 }]]);
    expect(view.estimated).toEqual({ '900-R001': { '10|2026-11': 5_000 } });
    expect(view.orders['10']).toEqual({ counted: 2, notDelivered: 1 });
  });

  test("a supplier rebate stands where the P&L's tree places it, one figure by showroom and month", () => {
    const id = 'rebate:S1:sponsor';
    const having = (input: DeptLinesInput, cells: Record<string, number>): DeptLinesInput => ({ ...input, rebates: [{ id, label: 'S1 sponsor rebate', cells }] });
    const placed = buildShowroomsView({
      units, months, bases, companyId: 2, whole: deptLines(having(inputOf(null, ordersOf(14_000, 20_000), addCharges([...charges.values()])), { '2026-10': 90, '2026-11': 40 })),
      lines: new Map([
        ['10', deptLines(having(inputOf('10', ordersOf(10_000, 20_000), charges.get('10')!), { '2026-10': 50, '2026-11': 40 }))],
        ['11', deptLines(having(inputOf('11', ordersOf(4_000, 0), charges.get('11')!), { '2026-10': 40 }))],
      ]),
      layout: { otherIncome: [{ kind: 'category', id: 'cat:r', label: 'Rebates', children: [{ kind: 'account', code: id }] }] },
    });
    expect(placed.tree.otherIncome.map((n) => [n.label, n.amountSen, n.children.map((c) => [c.id, c.label, c.cells])])).toEqual([
      ['Rebates', 130, [[id, 'S1 sponsor rebate', { '10|2026-10': 50, '10|2026-11': 40, '11|2026-10': 40 }]]],
    ]);
  });

  test("a line the P&L's layout has in another block counts there in every showroom's months; each net profit is the same (owner 2026-12-28: 「P&L 也要能随便拖」)", () => {
    const at = (code: string) => ({ kind: 'account' as const, code });
    const codes = view.tree.expenses.flatMap((n) => (n.children.length > 0 ? n.children : [n])).map((n) => n.code!);
    const moved = buildShowroomsView({ units, lines, whole, months, bases, layout: { costOfSales: codes.map(at) }, companyId: 2 });
    expect(moved.tree.expenses).toEqual([]);
    for (const [i, m] of moved.perMonth.entries()) {
      const was = view.perMonth[i]!;
      expect(m).toEqual({ ...was, costOfSalesSen: was.costOfSalesSen + was.expensesSen, grossSen: was.grossSen - was.expensesSen, expensesSen: 0 });
    }
  });

  test('the showrooms add up to the Showroom, month by month', () => {
    for (const m of viewMonths({ tree: layOutPnl(whole.blocks, {}, 2, null), between: whole.between, cell: (x) => x }, months, null)) {
      const own = view.perMonth.filter((x) => x.month === m.month);
      expect(own.map((x) => x.unit)).toEqual(['10', '11', OTHERS]);
      for (const k of ['salesSen', 'costOfSalesSen', 'grossSen', 'otherIncomeSen', 'expensesSen', 'taxationSen', 'betweenSen', 'netSen'] as const) {
        expect(own.reduce((a, x) => a + x[k], 0), `${m.month} ${k}`).toBe(m[k]);
      }
    }
    expect(view.perMonth[0]).toMatchObject({ unit: '10', month: '2026-10', baseSen: 10_000, netSen: 10_000 - 5_000 - 5_030 - 800 });
  });
});
