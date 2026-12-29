/* The Forecast P&L's Performance view of a company that sells in its showrooms and at
   fairs (owner 2026-12-28: 「performance 要by each showroom + exhibition， 每个地方的sales
   不一样，each showroom 类似each event」). Pinned, with made-up figures:
     • nothing typed: every column at its 3-month average, the orders on their products' lines;
     • sales typed for a place: it sells what is typed alone that month, to the sen, as a fair does
       at Houzs, any other place its average; the cost of goods is each place's own share, the
       company's where it never sold the product; a month whose fairs sell nothing (0 typed for
       them) carries none of their costs;
     • what Finance typed on Actual counts here too: a % of the product's sales, its creditors,
       an amount or a % on any other line, a figure for one department;
     • a month kept to what is typed takes no average, but for the sales while none are typed;
     • typed on the view: a % for a place is of its own sales; a figure on All departments holds
       as typed while the places' sales move;
     • G&A is paid on each place's own sales excluding service, and it all adds up;
     • so are operating and logistics (owner 2026-12-29), at the month's rate, the second one once
       the company sells more than an amount: typed on Actual, they are given out by those sales, and
       transport typed there is inside the rate wherever a column pays it;
     • Actual's new orders are this view's sales, this company's alone: a place's typed ones or its
       own orders' average, the typed ones alone in a month kept to what is typed, the company's
       average month where none are typed; a month kept keeps what they came to; a month rebuilt
       takes none. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { LINE_ID, NO_PURCHASES, type ForecastAccount, type ForecastDepartments, type ForecastPlaces, type TypedMonth } from '../src/scm/shared/forecast-pnl';
import { newOrdersIn, type AutoHistory } from '../src/scm/shared/forecast-auto';
import { placeMonthFigures, placeSalesCodes, typedPlaceSales, typedPlaces, type PlaceMonthIn } from '../src/scm/shared/forecast-places';

const booksRead = vi.fn();
vi.mock('../src/scm/lib/forecast-auto-read', () => ({ readAutoHistory: (...a: unknown[]) => booksRead(...a) }));
const { clearAutoCache, loadAutoInputs, loadAutoInputsAsAt } = await import('../src/scm/lib/forecast-auto');
const { monthAsShown } = await import('../src/scm/lib/forecast-kept');

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '500-0003', name: 'SOFA', section: 'SALES', type: 'INCOME' },
  { code: '503-0000', name: 'SERVICE', section: 'SALES', type: 'INCOME' },
  { code: '509-0000', name: 'DEPOSITS', section: 'SALES', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASE BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0001'], purchase: true },
  { code: '601-0003', name: 'PURCHASE SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0003'], purchase: true },
  { code: '900-A014', name: 'ADVERTISING', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-N001', name: 'NEW LINE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R032', name: 'RENTAL - FAIRS', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R044', name: 'RENTAL - OFFICE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R048', name: 'RENTAL - NORTH', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const PLACES: ForecastPlaces = {
  opex: null,
  sell: ['exhibition', '11', '12'], fairs: 'exhibition', others: 'others', department: 'showroom', service: ['503-0000'],
  groups: { mattress: { sales: '500-0001', cost: '601-0001' }, sofa: { sales: '500-0003', cost: '601-0003' }, service: { sales: '503-0000', cost: '601-0001' } },
};
const paid = (payer: string) => ({ id: 'charge:ga', label: 'G&A', payer, payee: 'ga', bp: 800, averageSen: 0 });
const DEPTS: ForecastDepartments = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [
    { key: 'exhibition', label: 'Exhibition' }, { key: '11', label: 'North' }, { key: '12', label: 'South' }, { key: 'others', label: 'Others' },
    { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
  ],
  selling: 'exhibition', setupDismantle: null,
  lines: {
    '500-0001': { exhibition: 3_000_000, 11: 2_000_000 }, '500-0003': { exhibition: 5_000_000, 11: 10_000_000 }, '503-0000': { 11: 400_000 },
    '601-0001': { exhibition: 1_500_000, 11: 1_200_000 }, '601-0003': { exhibition: 3_000_000, 11: 4_500_000 },
    '900-A014': { exhibition: 200_000, others: 600_000 }, '900-R032': { exhibition: 900_000 }, '900-R044': { ga: 120_000 }, '900-R048': { 11: 800_000 },
  },
  homes: { '900-N001': 'others', '900-R032': 'others', '900-R044': 'ga', '900-R048': '11', '950-0000': 'none' },
  figures: [], between: ['exhibition', '11', '12', 'others'].map(paid), salesShares: {}, rebates: [], places: PLACES,
};
/* A month with no fair: 0 typed for Exhibition, on one product. */
const SOLD: TypedMonth = {
  [LINE_ID.account('500-0001')]: { 11: { amtSen: 5_000_000 }, 12: { amtSen: 1_000_000 } },
  [LINE_ID.account('500-0003')]: { exhibition: { amtSen: 0 }, 11: { amtSen: 20_000_000 }, 12: { amtSen: 4_000_000 } },
};
const sofaOf = (cells: TypedMonth[string]): TypedMonth => ({ [LINE_ID.account('500-0003')]: cells });
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;

const month = (given: Partial<PlaceMonthIn> = {}) => {
  const got = placeMonthFigures({ lines: {}, suppliers: {}, own: {}, typed: {}, auto: true, accounts: ACCS, purchases: NO_PURCHASES, d: DEPTS, places: PLACES, ...given });
  const dept = (key: string) => got.departments.find((d) => d.key === key)!;
  const line = (code: string, key?: string) => (key ? dept(key) : got.total).lines.find((l) => l.code === code);
  const by = (code: string) => Object.fromEntries(got.departments.flatMap((d) => d.lines.filter((l) => l.code === code).map((l) => [d.key, l.amountSen])));
  for (const k of TOTAL_KEYS) expect(got.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(got.total.totals[k]);
  expect(got.departments.reduce((s, d) => s + d.totals.betweenSen, 0)).toBe(0);
  for (const l of got.total.lines) expect(Object.values(by(l.code)).reduce((s, v) => s + v, 0), l.code).toBe(l.amountSen);
  return { ...got, dept, line, by, sen: (code: string, key?: string) => line(code, key)?.amountSen };
};

describe('nothing typed', () => {
  test('every column stands at its own 3-month average, the orders on the lines of their products', () => {
    const got = month();
    expect(got.by('500-0001')).toEqual({ exhibition: 3_000_000, 11: 2_000_000 });
    expect(got.by('601-0003')).toEqual({ exhibition: 3_000_000, 11: 4_500_000 });
    expect(got.by('900-A014')).toEqual({ exhibition: 200_000, others: 600_000 });
    expect(got.line('500-0003')).toMatchObject({ amountSen: 15_000_000, keyed: 'average', typed: null, systemSen: 15_000_000 });
    expect(got.total.salesSen).toBe(20_400_000);
  });

  test('G&A is paid on each place\'s own sales, the service left out', () => {
    const got = month();
    const paidBy = (key: string) => got.dept(key).between.map((b) => b.amountSen);
    expect(got.baseSen).toBe(20_000_000);
    expect([paidBy('exhibition'), paidBy('11'), paidBy('12'), paidBy('others')]).toEqual([[-640_000], [-960_000], [], []]);
    expect(got.dept('ga').between).toEqual([{ id: 'charge:ga', label: 'G&A', amountSen: 1_600_000, averaged: false }]);
    /* What names no place sells nothing here: its % are of the company's sales, and it pays on none. */
    expect(got.ownSales).toEqual({
      exhibition: { salesSen: 8_000_000, baseSen: 8_000_000 }, 11: { salesSen: 12_400_000, baseSen: 12_000_000 }, 12: { salesSen: 0, baseSen: 0 }, others: { salesSen: 20_400_000, baseSen: 0 },
    });
  });
});

describe('sales typed for the places', () => {
  test('a place with any typed sells what is typed for it alone, any other its 3-month average', () => {
    const south = month({ typed: sofaOf({ 12: { amtSen: 4_000_000 } }) });
    expect(south.by('500-0003')).toEqual({ exhibition: 5_000_000, 11: 10_000_000, 12: 4_000_000 });
    expect([south.by('500-0001'), south.by('503-0000'), south.total.salesSen]).toEqual([{ exhibition: 3_000_000, 11: 2_000_000 }, { 11: 400_000 }, 24_400_000]);
    expect(south.line('500-0003', '11')).toMatchObject({ typed: null, keyed: 'average' });
    expect(south.line('500-0003', '12')).toMatchObject({ typed: 'amount', systemSen: 0 });
    /* North's sofa typed: its bedding and service are no longer its averages. */
    const north = month({ typed: sofaOf({ 11: { amtSen: 20_000_000 } }) });
    expect([north.by('500-0003'), north.by('500-0001'), north.line('503-0000')]).toEqual([{ exhibition: 5_000_000, 11: 20_000_000 }, { exhibition: 3_000_000 }, undefined]);
    expect(north.line('500-0001')).toMatchObject({ amountSen: 3_000_000, typed: null, keyed: 'average', systemSen: 5_000_000 });
  });

  test('typed for every place, the month is the typed ones, to the sen', () => {
    const got = month({ typed: SOLD });
    expect(got.total.salesSen).toBe(30_000_000);
    expect(got.by('500-0003')).toEqual({ exhibition: 0, 11: 20_000_000, 12: 4_000_000 });
    expect(got.line('503-0000')).toBeUndefined();
    expect(got.line('500-0003', '11')).toMatchObject({ typed: 'amount', systemSen: 10_000_000 });
    expect(got.line('500-0003', '12')).toMatchObject({ typed: 'amount', systemSen: 0 });
    expect(got.line('500-0003')).toMatchObject({ typed: 'amount', systemSen: 15_000_000, basisSen: 30_000_000 });
  });

  test('the cost of goods is each place\'s own share of what it sells, the company\'s at a place that never sold it', () => {
    const got = month({ typed: SOLD });
    expect(got.by('601-0001')).toEqual({ 11: 3_000_000, 12: 540_000 });
    expect(got.by('601-0003')).toEqual({ 11: 9_000_000, 12: 2_000_000 });
    expect(got.line('601-0003', '12')).toMatchObject({ basisSen: 4_000_000, bp: 5000, keyed: 'average', typed: null });
    /* One with none typed keeps the average of its costs too. */
    const south = month({ typed: sofaOf({ 12: { amtSen: 4_000_000 } }) });
    expect([south.by('601-0003'), south.by('601-0001')]).toEqual([{ exhibition: 3_000_000, 11: 4_500_000, 12: 2_000_000 }, { exhibition: 1_500_000, 11: 1_200_000 }]);
  });

  test('0 typed for the fairs is a month with no fair, which carries none of their costs; with some sales, or none typed for them, it does', () => {
    expect(month({ typed: sofaOf({ 12: { amtSen: 4_000_000 } }) }).by('900-R032')).toEqual({ exhibition: 900_000 });
    const none = month({ typed: SOLD });
    expect(none.line('900-R032')).toBeUndefined();
    expect(none.by('900-A014')).toEqual({ others: 600_000 });
    expect(none.dept('exhibition').totals.netProfitSen).toBe(0);
    const fair = month({ typed: { ...SOLD, [LINE_ID.account('500-0003')]: { exhibition: { amtSen: 1_000_000 } } } });
    expect(fair.by('900-R032')).toEqual({ exhibition: 900_000 });
    expect(fair.by('601-0003')).toEqual({ exhibition: 600_000 });
    expect(fair.by('900-A014')).toEqual({ exhibition: 200_000, others: 600_000 });
  });

  test('typedPlaceSales adds a month\'s typed sales up by product, typedPlaces names whose they are; a % or another line is none of them', () => {
    expect(typedPlaces(SOLD, ACCS)).toEqual(new Set(['exhibition', '11', '12']));
    expect(typedPlaces({ [LINE_ID.account('900-A014')]: { others: { amtSen: 5 } }, [LINE_ID.account('500-0001')]: { 11: { bp: 100 } } }, ACCS)).toEqual(new Set());
    expect(typedPlaceSales(SOLD, ACCS)).toEqual({ '500-0001': 6_000_000, '500-0003': 24_000_000 });
    expect(typedPlaceSales({ [LINE_ID.account('900-A014')]: { others: { amtSen: 5 } }, [LINE_ID.account('500-0001')]: { 11: { bp: 100 } } }, ACCS)).toEqual({});
    expect(typedPlaceSales(undefined, ACCS)).toEqual({});
    expect([...placeSalesCodes(PLACES)]).toEqual(['500-0001', '500-0003', '503-0000']);
  });
});

describe('what Actual has typed counts here too', () => {
  test('a purchase line: its % of the product\'s sales, or its creditors, given out by the places\' sales of it', () => {
    const got = month({
      typed: SOLD, lines: { '601-0001': { bp: 5500 } },
      suppliers: { '601-0003': { s1: { bp: 3000 }, s2: { amtSen: 1_200_000 } } },
    });
    expect(got.by('601-0001')).toEqual({ 11: 2_750_000, 12: 550_000 });
    expect(got.line('601-0001')).toMatchObject({ amountSen: 3_300_000, bp: 5500, keyed: 'percent' });
    expect(got.by('601-0003')).toEqual({ 11: 7_000_000, 12: 1_400_000 });
    expect(got.line('601-0003')).toMatchObject({ amountSen: 8_400_000, keyed: 'suppliers' });
    expect(got.line('601-0003')!.bySupplier.map((s) => s.amountSen)).toEqual([7_200_000, 1_200_000]);
  });

  test('any other line: an amount or a % of all the sales, given out by the usual shares, the fairs\' left out with no fair', () => {
    const got = month({ typed: SOLD, lines: { '900-A014': { bp: 100 }, '900-R048': { amtSen: 700_000 }, '900-N001': { amtSen: 40_000 }, '900-R032': { amtSen: 90_000 }, '950-0000': { amtSen: 10_000 } } });
    expect(got.by('900-A014')).toEqual({ others: 300_000 });
    expect(got.by('900-R048')).toEqual({ 11: 700_000 });
    expect(got.by('900-N001')).toEqual({ others: 40_000 });
    expect(got.by('900-R032')).toEqual({ exhibition: 90_000 });
    expect(got.by('950-0000')).toEqual({ none: 10_000 });
    expect(got.line('900-A014', 'others')).toMatchObject({ keyed: 'percent', typed: null, basisSen: 30_000_000 });
  });

  test('sales typed on Actual are not the places\': the averages stand', () => {
    expect(month({ lines: { '500-0003': { amtSen: 99_000_000 } } }).total.salesSen).toBe(20_400_000);
  });

  test('a figure for one department: G&A\'s stays there, the showrooms\' goes over the places by what each has', () => {
    const got = month({ own: { '900-A014': { ga: { amtSen: 50_000 }, showroom: { amtSen: 400_000 } }, '900-N001': { showroom: { bp: 100 } } } });
    expect(got.by('900-A014')).toEqual({ exhibition: 100_000, others: 300_000, ga: 50_000 });
    expect(got.by('900-N001')).toEqual({ others: 204_000 });
    expect(got.line('900-A014')).toMatchObject({ amountSen: 450_000, keyed: 'amount' });
  });

  test('a creditor typed on the line wins over a figure for one department', () => {
    const got = month({ typed: SOLD, own: { '601-0003': { showroom: { amtSen: 1 } } }, suppliers: { '601-0003': { s1: { bp: 5000 } } } });
    expect(got.sen('601-0003')).toBe(12_000_000);
  });
});

describe('a month kept to what is typed', () => {
  test('one place typed is the whole month: no other place adds its average', () => {
    const got = month({ auto: false, typed: sofaOf({ 12: { amtSen: 4_000_000 } }) });
    expect([got.total.salesSen, got.by('500-0003'), got.total.lines.map((l) => l.code)]).toEqual([4_000_000, { 12: 4_000_000 }, ['500-0003']]);
  });

  test('takes no average: the typed sales and the typed lines alone, down to the profit', () => {
    const got = month({ auto: false, typed: SOLD, lines: { '601-0001': { bp: 6000 }, '601-0003': { bp: 5000 }, '900-R048': { amtSen: 800_000 }, '900-R044': { amtSen: 100_000 } } });
    expect(got.total.lines.map((l) => l.code)).toEqual(['500-0001', '500-0003', '601-0001', '601-0003', '900-R044', '900-R048']);
    expect(got.total.totals).toMatchObject({ tradingIncomeSen: 30_000_000, costOfSalesSen: 15_600_000, expensesSen: 900_000, netProfitSen: 13_500_000 });
  });

  test('with no place\'s sales typed it still opens on the orders\' average', () => {
    const got = month({ auto: false });
    expect(got.total.salesSen).toBe(20_400_000);
    expect(got.total.totals.expensesSen).toBe(0);
    expect(got.line('601-0001')).toBeUndefined();
  });
});

describe('typed on the view', () => {
  const acc = (code: string, cells: TypedMonth[string]): TypedMonth => ({ ...SOLD, [LINE_ID.account(code)]: cells });

  test('a % for a place is of its own sales, of the product\'s there on a purchase line; at Others and G&A of all the sales', () => {
    const got = month({ typed: { ...acc('601-0003', { 12: { bp: 6000 } }), ...acc('900-A014', { 12: { bp: 200 }, others: { bp: 100 }, ga: { bp: 50 } }) } });
    expect(got.line('601-0003', '12')).toMatchObject({ amountSen: 2_400_000, bp: 6000, typed: 'percent', systemSen: 2_000_000 });
    expect(got.by('601-0003')).toEqual({ 11: 9_000_000, 12: 2_400_000 });
    expect(got.by('900-A014')).toEqual({ others: 300_000, 12: 100_000, ga: 150_000 });
    expect(got.line('900-A014')).toMatchObject({ amountSen: 550_000, bp: 183, typed: 'percent', systemSen: 600_000 });
  });

  test('a figure on All departments is given out as the line usually is and holds while the sales move', () => {
    const typed = acc('601-0003', { all: { amtSen: 6_000_000 } });
    const got = month({ typed });
    expect(got.by('601-0003')).toEqual({ 11: 5_000_000, 12: 1_000_000 });
    expect(got.line('601-0003')).toMatchObject({ amountSen: 6_000_000, bp: 2500, typed: 'amount', systemSen: 11_000_000 });
    expect(got.line('601-0003', '11')).toMatchObject({ typed: null, systemSen: 5_000_000 });
    const moved = month({ typed: { ...typed, [LINE_ID.account('500-0003')]: { exhibition: { amtSen: 0 }, 11: { amtSen: 5_000_000 }, 12: { amtSen: 15_000_000 } } } });
    expect(moved.by('601-0003')).toEqual({ 11: 1_500_000, 12: 4_500_000 });
  });

  test('a % on All departments is of all the sales and stays as typed; a place typed after it takes the place of its part', () => {
    const whole = month({ typed: acc('900-A014', { all: { bp: 150 } }) });
    expect(whole.line('900-A014')).toMatchObject({ amountSen: 450_000, bp: 150, typed: 'percent' });
    expect(whole.by('900-A014')).toEqual({ others: 450_000 });
    const both = month({ typed: acc('900-A014', { all: { bp: 150 }, 11: { amtSen: 30_000 } }) });
    expect(both.by('900-A014')).toEqual({ others: 450_000, 11: 30_000 });
    expect(both.line('900-A014')).toMatchObject({ amountSen: 480_000, typed: 'mixed', systemSen: 600_000 });
  });

  test('a figure of nothing stands: the line reads 0 and goes back to what it was once cleared', () => {
    const got = month({ typed: acc('900-A014', { all: { amtSen: 0 } }) });
    expect(got.line('900-A014')).toMatchObject({ amountSen: 0, typed: 'amount', systemSen: 600_000 });
    expect(got.by('900-A014')).toEqual({});
  });
});

describe("operating and logistics at the month's rate (owner 2026-12-29: 「应该是用percentage的16%， above 400k 14%」)", () => {
  const OPEX = '900-O001';
  const TRANSPORT = '900-T006';
  const cost = (code: string, name: string): ForecastAccount => ({ code, name, section: 'EXPENSES', type: 'EXPENSE' });
  const at = (given: Partial<PlaceMonthIn> = {}) => month({
    accounts: [...ACCS, cost(OPEX, 'OPERATING'), cost(TRANSPORT, 'TRANSPORT')],
    places: { ...PLACES, opex: { code: OPEX, covers: ['900-T004', TRANSPORT], rateBp: 1600, above: { sen: 40_000_000, bp: 1400 } } },
    d: { ...DEPTS, lines: { ...DEPTS.lines, [OPEX]: { exhibition: 1_000, 11: 2_000 } }, homes: { ...DEPTS.homes, [OPEX]: 'others', [TRANSPORT]: 'others' } }, ...given,
  });
  const selling = (north: number, south: number): TypedMonth => sofaOf({ exhibition: { amtSen: 0 }, 11: { amtSen: north }, 12: { amtSen: south } });

  test('each place pays it on its own sales excluding service, not at its average', () => {
    const got = at();
    expect(got.by(OPEX)).toEqual({ exhibition: 1_280_000, 11: 1_920_000 });
    expect([got.line(OPEX), got.line(OPEX, '11')].map((l) => [l!.keyed, l!.typed])).toEqual([['average', null], ['average', null]]);
    expect(at({ typed: SOLD }).by(OPEX)).toEqual({ 11: 4_000_000, 12: 800_000 });
  });

  test('a month above the amount pays the second rate on all of it; exactly the amount, still the first', () => {
    expect(at({ typed: selling(35_000_000, 5_000_000) }).by(OPEX)).toEqual({ 11: 5_600_000, 12: 800_000 });
    expect(at({ typed: selling(35_000_000, 5_000_100) }).by(OPEX)).toEqual({ 11: 4_900_000, 12: 700_014 });
  });

  test('typed on Actual, the company’s figure stands, each place’s part by its own sales', () => {
    const amount = at({ typed: SOLD, lines: { [OPEX]: { amtSen: 6_000_000 } } });
    expect([amount.by(OPEX), amount.line(OPEX)!.keyed]).toEqual([{ 11: 5_000_000, 12: 1_000_000 }, 'amount']);
    expect(at({ typed: SOLD, lines: { [OPEX]: { bp: 1200 } } }).by(OPEX)).toEqual({ 11: 3_000_000, 12: 600_000 });
    expect(at({ auto: false, typed: SOLD, lines: { [OPEX]: { bp: 1200 } } }).by(OPEX)).toEqual({ 11: 3_000_000, 12: 600_000 });
  });

  test('typed on the view for a place it stands there; a month kept to what is typed has none of its own', () => {
    const typed = { ...SOLD, [LINE_ID.account(OPEX)]: { 12: { bp: 1000 } } };
    const got = at({ typed });
    expect(got.by(OPEX)).toEqual({ 11: 4_000_000, 12: 500_000 });
    expect(got.line(OPEX, '12')).toMatchObject({ typed: 'percent', systemSen: 800_000 });
    expect(at({ auto: false, typed: SOLD }).line(OPEX)).toBeUndefined();
  });

  test('transport typed on Actual is inside the rate; it stands once operating is typed there too, in a month kept to what is typed, or typed on the view', () => {
    const lines = { [TRANSPORT]: { amtSen: 900_000 } };
    const plain = ({ departments, total }: ReturnType<typeof at>) => ({ departments, total });
    expect(plain(at({ typed: SOLD, lines }))).toEqual(plain(at({ typed: SOLD })));
    const both = at({ typed: SOLD, lines: { ...lines, [OPEX]: { amtSen: 6_000_000 } } });
    expect([both.by(OPEX), both.by(TRANSPORT)]).toEqual([{ 11: 5_000_000, 12: 1_000_000 }, { others: 900_000 }]);
    const kept = at({ auto: false, typed: SOLD, lines });
    expect([kept.line(OPEX), kept.by(TRANSPORT)]).toEqual([undefined, { others: 900_000 }]);
    const here = at({ typed: { ...SOLD, [LINE_ID.account(TRANSPORT)]: { 12: { amtSen: 50_000 } } }, lines });
    expect([here.by(OPEX), here.by(TRANSPORT)]).toEqual([{ 11: 4_000_000, 12: 800_000 }, { 12: 50_000 }]);
  });

  test('operating typed on Actual for one place, or for the department they are all in: transport typed there stands with it, any other column’s is inside its rate', () => {
    const north = at({ typed: SOLD, own: { [OPEX]: { 11: { amtSen: 1_000_000 } }, [TRANSPORT]: { 11: { amtSen: 70_000 }, 12: { amtSen: 30_000 }, ga: { amtSen: 5_000 } } } });
    expect([north.by(OPEX), north.by(TRANSPORT)]).toEqual([{ 11: 1_000_000, 12: 800_000 }, { 11: 70_000 }]);
    const all = at({ own: { [OPEX]: { showroom: { amtSen: 2_000_000 } }, [TRANSPORT]: { showroom: { amtSen: 40_000 }, exhibition: { amtSen: 60_000 }, ga: { amtSen: 5_000 } } } });
    expect([all.by(OPEX), all.by(TRANSPORT)]).toEqual([{ exhibition: 800_000, 11: 1_200_000 }, { exhibition: 60_000, others: 40_000 }]);
  });
});

test('what was typed for a showroom closed since counts no more, here or on Actual', () => {
  const plain = ({ departments, total }: ReturnType<typeof month>) => ({ departments, total });
  const gone = { 13: { amtSen: 9_000_000 } };
  const typed: TypedMonth = { ...SOLD, [LINE_ID.account('500-0003')]: { ...SOLD[LINE_ID.account('500-0003')], ...gone }, [LINE_ID.account('900-R048')]: gone };
  expect(plain(month({ typed, own: { '900-R044': gone } }))).toEqual(plain(month({ typed: SOLD })));
  expect(plain(month({ typed: sofaOf(gone), auto: false }))).toEqual(plain(month({ auto: false })));
});

describe("Actual worked out from it", () => {
  const CO = 2;
  const HISTORY: AutoHistory = {
    revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 3_000_000 }, { month: '2026-10', orderMonth: '2026-10', sen: 1_500_000 }],
    ordersByMonth: { '2026-09': 6_000_000, '2026-10': 3_000_000, '2026-11': 0 }, poolOwedAtStart: {}, lagSen: {},
    openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
  };
  const typed = (month: string, code: string, department: string, amount_sen: number | null, over: Row = {}): Row => ({
    company_id: CO, month, line: LINE_ID.account(code), department, amount_sen, pct_bp: amount_sen === null ? 100 : null, ...over,
  });
  /* The window's orders, what a month took of them being HISTORY's: North's, the fair's at project 20, a cancelled one. */
  const order = (doc_no: string, so_date: string, project_id: number, status = 'CONFIRMED'): Row => ({ company_id: CO, doc_no, so_date, project_id, venue: null, status, delivery_fee_sen: 0 });
  const item = (doc_no: string, item_group: string, total_sen: number): Row => ({ company_id: CO, doc_no, item_group, item_code: 'X-1', qty: 1, total_sen, unit_cost_sen: 0, line_cost_sen: 0, cancelled: false });
  const bound = (group_code: string, sales_account: string, purchase_account: string): Row => ({ company_id: CO, group_code, sales_account, purchase_account, sales_return_account: null });
  const projects = () => {
    const rows = (sql: string) => {
      if (sql.includes('project_venue_former_names')) return [];
      if (sql.includes('p.company_id = ?')) return [['11', 'North', 1], ['12', 'South', 1], ['13', 'Closed', 0]].map(([id, venue, live]) => ({ id, companyid: CO, venue, startdate: '2026-06-01', enddate: null, live }));
      return [{ id: 20, venue: 'Fair Hall', start_date: '2026-10-01', end_date: '2026-10-05', status: 'confirmed' }];
    };
    return { prepare: vi.fn((sql: string) => ({ bind: () => ({ all: async () => ({ results: rows(sql) }) }) })) };
  };
  const plan = (company_id: number, selling: string): Row => ({
    company_id, plan: { departments: [selling, 'ga'], selling, folds: selling === 'showroom' ? { exhibition: 'showroom' } : {} }, charges: null, supplier_rebates: null,
  });
  const books = () => fakeSb({
    acc_department_settings: [plan(CO, 'showroom'), plan(3, 'ga')], accounts: [],
    acc_item_group_accounts: [bound('MATTRESS', '500-0001', '601-0001'), bound('SOFA', '500-0003', '601-0003')],
    mfg_sales_orders: [order('SO-N', '2026-09-10', 11), order('SO-F', '2026-10-03', 20), order('SO-X', '2026-10-04', 11, 'CANCELLED')],
    mfg_sales_order_items: [item('SO-N', 'SOFA', 4_500_000), item('SO-N', 'MATTRESS', 1_500_000), item('SO-F', 'SOFA', 3_000_000), item('SO-X', 'SOFA', 88_000_000)],
    acc_forecast_performance: [
      typed('2027-01', '500-0003', '11', 20_000_000), typed('2027-01', '500-0003', '12', 4_000_000), typed('2027-01', '500-0001', '11', 6_000_000), typed('2027-01', '900-A014', 'others', 90_000),
      typed('2027-02', '900-A014', 'others', null), typed('2027-03', '500-0003', 'exhibition', 0),
      typed('2027-01', '500-0003', '13', 8_000_000), typed('2027-02', '500-0003', '13', 9_000_000),
      typed('2027-02', '500-0003', '11', 77_000_000, { company_id: 1 }), typed('2027-02', '500-0003', '11', 55_000_000, { company_id: 3 }),
    ],
  });
  beforeEach(() => {
    clearAutoCache();
    booksRead.mockReset().mockResolvedValue({ ok: true, history: HISTORY, drByAccount: { '500-0001': -3_000_000, '500-0003': -1_500_000 } });
  });
  const inputsOf = async (companyId: number, DB: unknown = projects()) => {
    const got = await loadAutoInputs({ DB } as never, books(), companyId, ACCS, '2026-12-28');
    if (!got.ok) throw new Error(got.reason);
    return got.inputs;
  };

  test("a month's new orders are each place's typed sales, else its average, nothing typed at all the company's average; a closed showroom's count no more, another company's are not read", async () => {
    const inputs = await inputsOf(CO);
    expect(inputs.newOrdersFrom).toBe('places');
    /* January: North and South typed at 300,000.00, the fairs' 10,000.00 a month beside them; March: no fair, North's 20,000.00. */
    expect(['2026-12', '2027-01', '2027-02', '2027-03'].map((m) => inputs.newOrders[m])).toEqual([3_000_000, 31_000_000, 3_000_000, 2_000_000]);
    expect(inputs.typedSales).toEqual({ '2027-01': { '500-0001': 6_000_000, '500-0003': 24_000_000 }, '2027-03': { '500-0003': 0 } });
  });

  test('in a month kept to what is typed they are the typed ones alone; with none typed, the average', async () => {
    const inputs = await inputsOf(CO);
    const of = (autoFill: Record<string, boolean>) => ['2026-12', '2027-01', '2027-03'].map((m) => newOrdersIn(inputs, autoFill, m));
    expect(of({ '2026-12': true })).toEqual([3_000_000, 31_000_000, 2_000_000]);
    expect(of({ '2026-12': false, '2027-01': false, '2027-03': false })).toEqual([3_000_000, 30_000_000, 0]);
  });

  test("the places' orders are read once a minute, and not at all with no sales typed; one that cannot be read says so", async () => {
    const db = projects();
    await inputsOf(CO, db);
    const asked = db.prepare.mock.calls.length;
    await inputsOf(CO, db);
    expect([asked > 0, db.prepare.mock.calls.length]).toEqual([true, asked]);
    clearAutoCache();
    await expect(inputsOf(CO, null)).rejects.toThrow('the showrooms: the projects are not reachable from here');
    const none = books();
    const typedLines = await none.from('acc_forecast_performance').delete().eq('company_id', CO);
    expect(typedLines.error).toBeNull();
    expect(await loadAutoInputs({} as never, none, CO, ACCS, '2026-12-28')).toMatchObject({ ok: true, inputs: { typedSales: {}, newOrders: { '2027-01': 3_000_000 } } });
  });

  test('a company that sells neither at fairs nor in showrooms keeps its average, whatever is stored', async () => {
    const inputs = await inputsOf(3);
    expect([inputs.newOrdersFrom, inputs.typedSales, inputs.newOrders['2027-02']]).toEqual(['average', {}, 3_000_000]);
  });

  test('a month gone by rebuilt as at its 1st takes the average: what was typed came later', async () => {
    const got = await loadAutoInputsAsAt({} as never, books(), CO, ACCS, '2027-01', { from: '2026-10-01', to: '2026-12-31', months: ['2026-10', '2026-11', '2026-12'] });
    expect(got.ok && [got.inputs.typedSales, got.inputs.newOrders]).toEqual([{}, { '2027-01': 1_000_000 }]);
  });

  test('a month kept to what is typed is kept with the sales it takes and what they were worked out from', async () => {
    const inputs = await inputsOf(CO);
    const RENT = { '900-R048': { amtSen: 700_000 } };
    const shares = { months: DEPTS.months, columns: [{ key: 'showroom', label: 'Showroom' }], selling: 'showroom', lines: {}, homes: {}, between: [], service: [] };
    const kept = monthAsShown('2027-01', ACCS, { grid: { '2027-01': RENT }, suppliers: {}, drivers: {}, autoFill: { '2027-01': false }, departments: {} }, inputs, shares, NO_PURCHASES);
    /* Half of its 300,000.00 of new orders is booked as deposits (45,000.00 booked of 90,000.00 ordered); December's orders bring their balance in January. */
    expect(kept.revenue).toMatchObject({ month: '2027-01', newOrdersSen: 30_000_000, depositSen: 15_000_000, newOrdersBalanceSen: 1_500_000 });
    const of = (code: string) => kept.figures.total.lines.find((l) => l.code === code)?.amountSen;
    expect([of('500-0001'), of('500-0003'), of('900-R048')]).toEqual([3_300_000, 13_200_000, 700_000]);
    expect(kept.figures.total.lines).toHaveLength(3);
  });
});
