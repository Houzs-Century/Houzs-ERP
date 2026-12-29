/* The Forecast P&L's Actual of a company that sells in its showrooms, place by place (owner 2026-12-29: 「Actual forecast
   没有each showroom」). Pinned, with made-up figures:
     • telling a month apart never moves the company: its month is the one every report reads, and the places add up to it
       on every line and in every total;
     • a place's sales are the deposits of its own new orders, typed for it on the Performance view or its average, and the
       balances of its own earlier ones, at the company's rates; its purchases go by what it sells of their product;
     • a figure typed for one place is that place's alone, the others keeping theirs, in a month that takes its worked-out
       sales alone too; a % is of the place's own sales; a figure stored for the department they were in is given out to them;
     • each place is charged on its own sales excluding service;
     • a month kept while the places were one department is told apart, adding up to what was kept, a place whose sales are below
       nothing getting its part of a charge back; typing on a kept month moves no other line and keeps its charges;
     • a showroom closed since: what was typed for it counts no more, and its part of a month kept by place is in Others.
   The page is forecastActualView.test.ts and ForecastActualShowrooms.test.tsx in the frontend. */
import { describe, expect, test } from 'vitest';
import {
  NO_PURCHASES, monthFigures,
  type DepartmentGrid, type DepartmentLines, type DepartmentMonth, type ForecastAccount, type ForecastGrid, type ForecastLines, type SupplierGrid, type SupplierPurchases, type TypedGrid,
} from '../src/scm/shared/forecast-pnl';
import { effectiveForecast, type AutoInputs, type DriverGrid } from '../src/scm/shared/forecast-auto';
import { actualDepartmentMonth, withDepartments, type DepartmentShares } from '../src/scm/shared/forecast-departments';
import { sharesByMonth, type PlacesSold } from '../src/scm/shared/forecast-place-sold';
import { placeSales, sumOf, typedForOpen, typedPlaceSales } from '../src/scm/shared/forecast-places';
import { followsSales, pastMonth, type PastTyped } from '../src/scm/shared/forecast-past';

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '500-0002', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '503-0000', name: 'SERVICE INCOME', section: 'SALES', type: 'INCOME' },
  { code: '511-0000', name: 'ADJUSTMENTS', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0001'] },
  { code: '601-0002', name: 'PURCHASES OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0002'] },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-C001', name: 'COMMISSION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-F001', name: 'FAIR RENTAL', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R001', name: 'SHOP RENTAL', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const WINDOW = ['2026-10', '2026-11', '2026-12'];
const JAN = '2027-01';
const FEB = '2027-02';
const MAR = '2027-03';
const SELL = ['exhibition', 'east', 'west'];
const PAYING = [...SELL, 'others'];

const NO_BOOK = { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 };
/* What each place sold a month on average, and what its orders from before January still owe. */
const SOLD: PlacesSold = {
  typed: {},
  averages: { '500-0001': { east: 60_000, exhibition: 30_000 }, '500-0002': { east: 20_000, exhibition: 10_000 }, '503-0000': { east: 2_000 } },
  books: {
    east: { bookedSen: 7_000, openBook: { ...NO_BOOK, datedSen: { [JAN]: 20_000, [FEB]: 10_000 } } },
    exhibition: { bookedSen: 0, openBook: { ...NO_BOOK, datedSen: { [JAN]: 12_000 }, undatedSen: 6_000 } },
  },
};
const HOMES = Object.fromEntries(ACCS.map((a) => [a.code, a.section === 'EXPENSES' || a.section === 'TAXATION' ? 'ga' : 'showroom']));
const SHARES: DepartmentShares = {
  months: WINDOW, columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
  selling: 'showroom', service: ['503-0000'],
  lines: {
    '500-0001': { showroom: 75_000 }, '500-0002': { showroom: 27_000 }, '503-0000': { showroom: 2_000 }, '511-0000': { showroom: -2_000 }, '601-0001': { showroom: 32_500 }, '601-0002': { showroom: 9_000 },
    '590-0000': { ga: 300 }, '900-C001': { showroom: 7_500 }, '900-F001': { showroom: 4_000 }, '900-R001': { showroom: 9_000 }, '900-S001': { showroom: 1_000, ga: 8_000 },
  },
  homes: HOMES, between: [{ id: 'charge:ga', label: 'G&A', payer: 'showroom', payee: 'ga', bp: 800, averageSen: 0 }],
  places: {
    sell: SELL, fairs: 'exhibition', others: 'others', department: 'showroom', homes: {}, sold: SOLD,
    columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'east', label: 'East showroom' }, { key: 'west', label: 'West showroom' }, { key: 'others', label: 'Others' }],
    lines: {
      '500-0001': { east: 50_000, exhibition: 25_000 }, '500-0002': { east: 18_000, exhibition: 9_000 }, '503-0000': { east: 2_000 }, '511-0000': { east: -1_500, others: -500 },
      '601-0001': { east: 20_000, exhibition: 12_500 }, '601-0002': { east: 9_000 }, '900-C001': { east: 5_000, exhibition: 2_500 }, '900-F001': { exhibition: 4_000 },
      '900-R001': { east: 6_000, west: 3_000 }, '900-S001': { exhibition: 1_000 },
    },
  },
};
/* The same company once West is closed: what it had is in Others. */
const WEST_CLOSED: DepartmentShares = {
  ...SHARES,
  places: { ...SHARES.places!, sell: ['exhibition', 'east'], columns: SHARES.places!.columns.filter((c) => c.key !== 'west'), lines: { ...SHARES.places!.lines, '900-R001': { east: 6_000, others: 3_000 } } },
};
const sumBy = (xs: readonly number[]): number => xs.reduce((s, v) => s + v, 0);
const added = (grids: ReadonlyArray<Record<string, number>>): Record<string, number> => grids.reduce<Record<string, number>>((o, g) => {
  for (const [k, v] of Object.entries(g)) o[k] = (o[k] ?? 0) + v;
  return o;
}, {});
/* The company's own figures over the same orders: every place's added up. */
const autoOf = (typed: TypedGrid): AutoInputs => {
  const typedSales = Object.fromEntries([JAN, FEB, MAR].flatMap((m) => { const at = typedPlaceSales(typed[m], ACCS); return Object.keys(at).length > 0 ? [[m, at]] : []; }));
  const books = Object.values(SOLD.books);
  return {
    current: JAN, remainingFraction: 1, window: WINDOW, horizon: [JAN, FEB, MAR],
    history: {
      revenueByOrderMonth: [{ month: '2026-12', orderMonth: '2026-12', sen: 34 }, { month: JAN, orderMonth: '2026-12', sen: sumBy(books.map((b) => b.bookedSen)) }],
      ordersByMonth: { '2026-12': 100 }, poolOwedAtStart: {}, lagSen: { 0: 50, 1: 50 },
      openBook: {
        datedSen: added(books.map((b) => b.openBook.datedSen)), undatedSen: sumBy(books.map((b) => b.openBook.undatedSen)),
        receivedNotBookedSen: sumBy(books.map((b) => b.openBook.receivedNotBookedSen)),
      },
    },
    newOrders: Object.fromEntries([JAN, FEB, MAR].map((m) => [m, sumBy([...placeSales({ typed: typed[m], averages: SOLD.averages, accounts: ACCS, auto: true }).values()].map(sumOf))])),
    newOrdersFrom: 'average', typedSales,
    profile: {
      salesWeights: { '500-0001': 75, '500-0002': 27, '503-0000': 2, '511-0000': -2 }, bp: { '601-0001': 3_186.3, '601-0002': 882.4, '900-C001': 735.3 },
      averageSen: { '590-0000': 300, '900-F001': 4_000, '900-R001': 9_000, '900-S001': 9_000 }, rebates: [],
    },
  };
};

type World = {
  performance: TypedGrid; typed: ForecastGrid; departments: DepartmentGrid; suppliers: SupplierGrid; purchases: SupplierPurchases; autoFill: Record<string, boolean>; drivers: DriverGrid; shares: DepartmentShares;
};
const world = (over: Partial<World>) => {
  const w: World = { performance: {}, typed: {}, departments: {}, suppliers: {}, purchases: NO_PURCHASES, autoFill: {}, drivers: {}, shares: SHARES, ...over };
  const open = new Set(w.shares.places?.sell ?? SELL);
  const inputs = autoOf(Object.fromEntries(Object.entries(w.performance).map(([m, typed]) => [m, typedForOpen(typed, open)])));
  const d: DepartmentShares = w.shares.places ? { ...w.shares, places: { ...w.shares.places, sold: { ...SOLD, typed: w.performance } } } : w.shares;
  const base = effectiveForecast(w.typed, w.autoFill, w.drivers, inputs, ACCS, w.suppliers, w.purchases);
  const counted = withDepartments(base, w.typed, w.departments, w.suppliers, inputs, ACCS, w.purchases, d);
  const sharesOf = sharesByMonth(d, base, inputs, ACCS);
  return {
    base, counted,
    month: (m: string) => actualDepartmentMonth(counted.grid[m] ?? {}, w.suppliers[m] ?? {}, w.departments[m] ?? {}, counted.usual[m] ?? {}, ACCS, w.purchases, sharesOf(m)),
    reports: (m: string) => monthFigures(counted.grid[m] ?? {}, w.suppliers[m] ?? {}, ACCS, w.purchases),
  };
};
const dept = (got: DepartmentMonth, key: string) => got.departments.find((d) => d.key === key)!;
const byPlace = (got: DepartmentMonth, code: string) => Object.fromEntries(got.departments.flatMap((d) => d.lines.filter((l) => l.code === code).map((l) => [d.key, l.amountSen])));
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;
const addsUp = (got: DepartmentMonth, reports: ReturnType<typeof monthFigures>) => {
  expect(got.total.totals).toEqual(reports.totals);
  expect(got.total.lines.map((l) => [l.code, l.amountSen])).toEqual(reports.lines.map((l) => [l.code, l.amountSen]));
  for (const k of TOTAL_KEYS) expect(got.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(got.total.totals[k]);
  expect(got.departments.reduce((s, d) => s + d.totals.betweenSen, 0)).toBe(0);
  for (const l of got.total.lines) expect(sumBy(Object.values(byPlace(got, l.code))), l.code).toBe(l.amountSen);
  expect(got.departments.map((d) => d.key)).not.toContain('showroom');
};

const PERFORMANCE: TypedGrid = { [JAN]: { 'acc:500-0001': { east: { amtSen: 80_000 }, west: { amtSen: 20_000 } }, 'acc:500-0002': { west: { amtSen: 40_000 } } } };
const BY_HAND: ForecastLines = {
  '601-0001': { bp: 4_000 }, '601-0002': { bp: 3_500 }, '900-C001': { bp: 700 }, '900-F001': { amtSen: 100 }, '900-S001': { amtSen: 10_000 }, '900-R001': { amtSen: 9_000 },
};
/* January as Finance keeps it: Auto off, its sales typed for the places on the Performance view. */
const KEPT_TO_TYPED = { performance: PERFORMANCE, autoFill: { [JAN]: false }, typed: { [JAN]: BY_HAND } } satisfies Partial<World>;
const salesOf = (got: DepartmentMonth) => Object.fromEntries(SELL.map((key) => [key, dept(got, key).totals.tradingIncomeSen]));

describe('a month told apart by place', () => {
  const WORLDS: Record<string, Partial<World>> = {
    'worked out': {}, 'worked out, its sales typed on Performance': { performance: PERFORMANCE }, 'kept to what is typed': KEPT_TO_TYPED,
    'the new orders typed': { drivers: { [JAN]: { newOrdersSen: 200_000, depositBp: 5_000, undatedBp: 1_000 } } },
    'typed for the company, its sales too': { typed: { [JAN]: { ...BY_HAND, '500-0001': { amtSen: 99_999 }, '511-0000': { amtSen: -1_234 } } } },
    'with nothing but a line by hand': { autoFill: { [JAN]: false, [FEB]: false }, typed: { [FEB]: { '900-S001': { amtSen: 7 }, '601-0001': { amtSen: 501 } } } },
    'G&A has sales and purchases of its own': { shares: { ...SHARES, lines: { ...SHARES.lines, '500-0002': { showroom: 27_000, ga: 9_000 }, '601-0002': { showroom: 9_000, ga: 2_000 } } } },
    'sales typed for G&A': { departments: { [JAN]: { '500-0002': { ga: { amtSen: 5_000 } } } } },
  };

  test.each(Object.entries(WORLDS))('%s: the company and every other department are as they were, and the places add up to their one', (_, over) => {
    const w = world(over);
    const before = world({ ...over, shares: { ...(over.shares ?? SHARES), places: null } });
    expect({ ...w.counted, usual: null }).toEqual({ ...before.counted, usual: null });
    for (const m of [JAN, FEB, MAR]) {
      const [got, was] = [w.month(m), before.month(m)];
      addsUp(got, w.reports(m));
      expect(got.total).toEqual(was.total);
      for (const key of ['ga', 'none']) expect(dept(got, key).lines).toEqual(dept(was, key).lines);
      for (const l of dept(was, 'showroom').lines) expect(sumBy(PAYING.map((key) => byPlace(got, l.code)[key] ?? 0)), l.code).toBe(l.amountSen);
      expect(Math.abs(sumBy(PAYING.map((key) => dept(got, key).totals.betweenSen)) - dept(was, 'showroom').totals.betweenSen)).toBeLessThanOrEqual(PAYING.length);
    }
  });

  test("each place sells the deposits of its own new orders and the balances of its own earlier ones, at the company's rates", () => {
    const w = world(KEPT_TO_TYPED);
    const january = w.base.revenue!.months[0]!;
    expect([january.depositBp, january.revenueSen]).toEqual([3_400, 132_800]);
    /* Half of a new order's balance comes the month after: 34% + 33% of its orders, and what the books have of the earlier ones. */
    expect(salesOf(w.month(JAN))).toEqual({ exhibition: 12_000, east: 80_000 * 0.67 + 7_000 + 20_000, west: 60_000 * 0.67 });
    expect(byPlace(w.month(JAN), '500-0002').east).toBeUndefined();
  });

  test('a place no sales are typed for sells its average, in a month kept to what is typed only while no place has any', () => {
    expect(salesOf(world({ performance: PERFORMANCE }).month(JAN)).exhibition).toBeGreaterThan(12_000 + 40_000 * 0.6);
    expect(salesOf(world(KEPT_TO_TYPED).month(JAN)).exhibition).toBe(12_000);
    const off = world({ autoFill: { [JAN]: false }, typed: { [JAN]: { '500-0001': { amtSen: 100_000 } } } }).month(JAN);
    expect(salesOf(off)).toMatchObject({ west: 0 });
    expect(salesOf(off).exhibition).toBeGreaterThan(30_000);
  });

  test('one place with every order is the company', () => {
    const alone: PlacesSold = {
      typed: {}, averages: Object.fromEntries(Object.entries(SOLD.averages).map(([code, at]) => [code, { east: sumBy(Object.values(at)) }])),
      books: { east: { bookedSen: 7_000, openBook: { datedSen: { [JAN]: 32_000, [FEB]: 10_000 }, undatedSen: 6_000, receivedNotBookedSen: 0 } } },
    };
    const inputs = autoOf({});
    const base = effectiveForecast({}, {}, {}, inputs, ACCS, {}, NO_PURCHASES);
    const d = sharesByMonth<DepartmentShares>({ ...SHARES, places: { ...SHARES.places!, sold: alone } }, base, inputs, ACCS)(FEB);
    const got = actualDepartmentMonth(base.grid[FEB]!, {}, {}, {}, ACCS, NO_PURCHASES, d);
    for (const code of ['500-0001', '500-0002', '503-0000', '601-0001', '601-0002']) {
      expect(byPlace(got, code), code).toEqual({ east: got.total.lines.find((l) => l.code === code)!.amountSen });
    }
  });

  test('its purchases go by what each place sells of the product, any other line by its usual shares; the fairs that take no orders have none of them', () => {
    const got = world(KEPT_TO_TYPED).month(JAN);
    expect([byPlace(got, '500-0002'), byPlace(got, '601-0002')]).toEqual([{ exhibition: 5_113, west: 32_830 }, { exhibition: 1_790, west: 11_490 }]);
    expect(byPlace(got, '900-R001')).toEqual({ east: 6_000, west: 3_000 });
    expect([byPlace(got, '900-F001'), byPlace(got, '900-C001')]).toEqual([{ exhibition: 100 }, { east: 9_296 }]);
    const withFairs = world({ ...KEPT_TO_TYPED, performance: { [JAN]: { ...PERFORMANCE[JAN], 'acc:500-0001': { exhibition: { amtSen: 1_000 } } } } }).month(JAN);
    expect(Object.keys(byPlace(withFairs, '900-C001'))).toEqual(['exhibition', 'east']);
  });

  test('a line no place had anything of goes to the showroom Finance keeps its account to, else to Others', () => {
    const lines = Object.fromEntries(Object.entries(SHARES.places!.lines).filter(([code]) => code !== '900-R001' && code !== '900-F001'));
    const w = world({ typed: { [JAN]: { '900-R001': { amtSen: 500 }, '900-F001': { amtSen: 70 } } }, shares: { ...SHARES, places: { ...SHARES.places!, lines, homes: { '900-R001': 'west' } } } });
    const got = w.month(JAN);
    expect([byPlace(got, '900-R001'), byPlace(got, '900-F001')]).toEqual([{ west: 500 }, { others: 70 }]);
    addsUp(got, w.reports(JAN));
  });

  test("each place is charged on its own sales excluding service, and its % is of them; G&A is paid once by them all", () => {
    const got = world({}).month(JAN);
    const east = dept(got, 'east');
    const service = byPlace(got, '503-0000').east!;
    expect(got.ownSales.east).toEqual({ salesSen: east.totals.tradingIncomeSen, baseSen: east.totals.tradingIncomeSen - service });
    expect(east.between.map((b) => [b.id, b.amountSen])).toEqual([['charge:ga', -Math.round(got.ownSales.east!.baseSen * 0.08)]]);
    expect(dept(got, 'ga').between).toHaveLength(1);
    expect(got.baseSen).toBe(sumBy(PAYING.map((key) => got.ownSales[key]!.baseSen)));
    const rental = east.lines.find((l) => l.code === '900-R001')!;
    expect([rental.basisSen, rental.bp]).toEqual([east.totals.tradingIncomeSen, Math.round((6_000 / east.totals.tradingIncomeSen) * 10_000)]);
    const bought = east.lines.find((l) => l.code === '601-0001')!;
    expect(bought.basisSen).toBe(byPlace(got, '500-0001').east);
  });
});

describe('a figure typed for one place', () => {
  const plain = world(KEPT_TO_TYPED);
  const typedFor = (cells: DepartmentLines, over: Partial<World> = KEPT_TO_TYPED) => {
    const w = world({ ...over, departments: { [JAN]: cells } });
    const got = w.month(JAN);
    addsUp(got, w.reports(JAN));
    return { w, got };
  };

  test("stands in place of its part and counts in the company's; the others keep theirs", () => {
    const { got } = typedFor({ '900-R001': { west: { amtSen: 5_000 } }, '900-F001': { west: { amtSen: 250 } } });
    expect([byPlace(got, '900-R001'), byPlace(got, '900-F001')]).toEqual([{ east: 6_000, west: 5_000 }, { exhibition: 100, west: 250 }]);
    expect(got.total.lines.find((l) => l.code === '900-R001')).toMatchObject({ amountSen: 11_000, typed: 'amount', systemSen: 9_000 });
    expect(dept(got, 'west').lines.find((l) => l.code === '900-R001')).toMatchObject({ typed: 'amount', systemSen: 3_000 });
    expect(salesOf(got)).toEqual(salesOf(plain.month(JAN)));
  });

  test("a % is of the place's own sales, a purchase line's of the product's there; G&A's of the company's", () => {
    const { got } = typedFor({ '900-R001': { west: { bp: 1_000 } }, '601-0002': { west: { bp: 5_000 } }, '900-S001': { ga: { bp: 1_000 }, exhibition: { amtSen: 0 } } });
    expect(byPlace(got, '900-R001')).toEqual({ east: 6_000, west: 4_020 });
    expect(byPlace(got, '601-0002').west).toBe(Math.round(byPlace(got, '500-0002').west! / 2));
    expect(byPlace(got, '900-S001')).toEqual({ exhibition: 0, ga: 13_280 });
    expect(dept(got, 'west').lines.find((l) => l.code === '900-R001')).toMatchObject({ typed: 'percent', bp: 1_000 });
  });

  test("sales typed for it are its sales alone, the other places' standing, in a month that takes its worked-out sales alone too", () => {
    for (const over of [KEPT_TO_TYPED, { performance: PERFORMANCE }] satisfies Array<Partial<World>>) {
      const before = salesOf(world(over).month(JAN));
      const { w, got } = typedFor({ '500-0001': { west: { amtSen: 50_000 } } }, over);
      expect(salesOf(got)).toEqual({ ...before, west: 50_000 });
      expect(byPlace(got, '500-0002').west).toBeUndefined();
      expect(byPlace(got, '601-0002').west).toBeUndefined();
      expect(w.counted.timedSales[JAN]).toBeUndefined();
      expect(w.counted.timedSales[FEB]).toEqual(w.base.timedSales[FEB]);
    }
    const { got } = typedFor({ '500-0001': { west: { amtSen: 50_000 } } });
    expect(byPlace(got, '601-0001').west).toBe(20_000);
    expect(byPlace(got, '900-C001')).toEqual({ east: Math.round(got.total.salesSen * 0.07) });
  });

  test("a figure stored for the department they were in is given out to them as they share the line, a place's own in its stead", () => {
    const { got } = typedFor({ '900-R001': { showroom: { amtSen: 900 } } });
    expect(byPlace(got, '900-R001')).toEqual({ east: 600, west: 300 });
    expect(got.total.lines.find((l) => l.code === '900-R001')).toMatchObject({ amountSen: 900, typed: 'amount', systemSen: 9_000 });
    expect(byPlace(typedFor({ '900-R001': { showroom: { amtSen: 900 }, west: { amtSen: 1 } } }).got, '900-R001')).toEqual({ east: 600, west: 1 });
    expect(byPlace(typedFor({ '900-R001': { showroom: { bp: 100 } } }).got, '900-R001')).toEqual({ east: 885, west: 443 });
    expect(typedFor({ '900-R001': { showroom: { amtSen: 0 } } }).got.total.lines.find((l) => l.code === '900-R001')?.amountSen).toBe(0);
    const sales = typedFor({ '500-0001': { showroom: { amtSen: 100_000 } } }).got;
    expect([sales.total.salesSen, sales.total.lines.some((l) => l.code === '500-0002')]).toEqual([100_000, false]);
  });

  test("a purchase line with a supplier typed stays its suppliers' sum, each place with its part of every supplier", () => {
    const purchases: SupplierPurchases = { months: WINDOW, lines: { '601-0001': { 'sup-a': { '2026-11': 300 }, 'sup-b': { '2026-12': 100 } } } };
    const { got } = typedFor({ '601-0001': { west: { amtSen: 9 } } }, { ...KEPT_TO_TYPED, purchases, suppliers: { [JAN]: { '601-0001': { 'sup-a': { amtSen: 40_000 } } } } });
    const line = got.total.lines.find((l) => l.code === '601-0001')!;
    expect([line.keyed, line.amountSen]).toEqual(['suppliers', 40_000 + Math.round(94_857 * 0.4 * 0.25)]);
    for (const id of ['sup-a', 'sup-b']) {
      const parts = got.departments.flatMap((d) => d.lines.filter((l) => l.code === '601-0001').flatMap((l) => l.bySupplier.filter((x) => x.supplierId === id)));
      expect(Math.abs(sumBy(parts.map((x) => x.amountSen)) - line.bySupplier.find((x) => x.supplierId === id)!.amountSen)).toBeLessThanOrEqual(parts.length);
    }
    for (const d of got.departments) for (const l of d.lines.filter((x) => x.code === '601-0001')) expect(sumBy(l.bySupplier.map((x) => x.amountSen))).toBe(l.amountSen);
  });

  test('one for a showroom closed since counts no more, its sales on Performance neither', () => {
    const forWest: DepartmentLines = { '900-R001': { west: { amtSen: 5_000 } }, '900-S001': { west: { bp: 1_000 } }, '500-0001': { west: { amtSen: 50_000 } } };
    const eastAlone: TypedGrid = { [JAN]: { 'acc:500-0001': { east: { amtSen: 80_000 } } } };
    for (const over of [KEPT_TO_TYPED, {}] satisfies Array<Partial<World>>) {
      const never = world({ ...over, performance: eastAlone, shares: WEST_CLOSED });
      const { w, got } = typedFor(forWest, { ...over, performance: PERFORMANCE, shares: WEST_CLOSED });
      expect(got).toEqual(never.month(JAN));
      expect(w.counted).toEqual(never.counted);
    }
  });
});

/* December as it was kept on its 1st, while Actual had one Showroom. */
describe('a month kept while the places were one department', () => {
  const THEN: DepartmentShares = { ...SHARES, places: null, lines: { '900-S001': { showroom: 1_000, ga: 8_000 } }, homes: { ...HOMES, '900-C001': 'showroom' } };
  const LINES: ForecastLines = {
    '500-0001': { amtSen: 90_001 }, '500-0002': { amtSen: 30_000 }, '503-0000': { amtSen: 1_000 }, '511-0000': { amtSen: -400 }, '601-0001': { amtSen: 35_003 }, '601-0002': { amtSen: 9_000 },
    '590-0000': { amtSen: 300 }, '900-C001': { amtSen: 8_007 }, '900-S001': { amtSen: 9_000 },
  };
  const PURCHASES: SupplierPurchases = { months: WINDOW, lines: { '601-0001': { 'sup-a': { '2026-11': 300 }, 'sup-b': { '2026-12': 100 } } } };
  const KEPT = actualDepartmentMonth(LINES, {}, {}, {}, ACCS, PURCHASES, THEN);
  const at = { accounts: ACCS, follows: followsSales(autoOf({})), shares: SHARES, purchases: NO_PURCHASES };
  const month = (t: Partial<PastTyped>, kept: DepartmentMonth | null = KEPT) => pastMonth(kept, { lines: {}, suppliers: {}, departments: {}, ...t }, at);
  const plainOf = (m: DepartmentMonth) => m.departments.map((d) => [d.key, d.totals, d.between, d.lines.map((l) => [l.code, l.amountSen, l.bySupplier.map((x) => [x.supplierId, x.amountSen])])]);

  test('is told apart, every figure kept the places\' added up', () => {
    expect(KEPT.departments.map((d) => d.key)).toEqual(['showroom', 'ga', 'none']);
    const got = month({});
    expect(got.departments.map((d) => d.key)).toEqual([...PAYING, 'ga', 'none']);
    expect(got.total.lines.map((l) => [l.code, l.amountSen])).toEqual(KEPT.total.lines.map((l) => [l.code, l.amountSen]));
    addsUp(got, monthFigures(LINES, {}, ACCS, PURCHASES));
    expect([dept(got, 'ga').totals, dept(got, 'none').totals]).toEqual([dept(KEPT, 'ga').totals, dept(KEPT, 'none').totals]);
    const whole = dept(KEPT, 'showroom').totals;
    for (const k of [...TOTAL_KEYS, 'betweenSen'] as const) expect(sumBy(PAYING.map((key) => dept(got, key).totals[k])), k).toBe(whole[k]);
    expect(byPlace(got, '500-0001')).toEqual({ exhibition: 30_000, east: 60_001 });
    /* Its bedding cost the fairs half of what they sold it for lately, the showroom 40%. */
    expect(byPlace(got, '601-0001')).toEqual({ exhibition: 13_463, east: 21_540 });
    expect(byPlace(got, '900-C001')).toEqual({ exhibition: 2_669, east: 5_338 });
    expect(got.ownSales.east).toEqual({ salesSen: dept(got, 'east').totals.tradingIncomeSen, baseSen: dept(got, 'east').totals.tradingIncomeSen - 1_000 });
  });

  test("goods for a place that sells none go by its usual share too, and a product's no place had any of as the places sell it", () => {
    const { '601-0002': _, ...lines } = SHARES.places!.lines;
    const shares: DepartmentShares = { ...SHARES, places: { ...SHARES.places!, lines: { ...lines, '601-0001': { east: 20_000, exhibition: 12_500, others: 2_500 } } } };
    const got = pastMonth(KEPT, { lines: {}, suppliers: {}, departments: {} }, { ...at, shares });
    expect([byPlace(got, '500-0001').others, byPlace(got, '601-0001')]).toEqual([undefined, { exhibition: 12_501, east: 20_002, others: 2_500 }]);
    expect([byPlace(got, '500-0002'), byPlace(got, '601-0002')]).toEqual([{ exhibition: 10_000, east: 20_000 }, { exhibition: 3_000, east: 6_000 }]);
    addsUp(got, got.total);
  });

  test('typed at the very figure a place had, it is still the month as told apart to the sen; a place\'s own figure moves that place alone', () => {
    const got = month({});
    for (const code of ['900-C001', '601-0001', '500-0001']) {
      expect(plainOf(month({ departments: { [code]: { east: { amtSen: byPlace(got, code).east! } } } })), code).toEqual(plainOf(got));
    }
    const moved = month({ departments: { '900-C001': { east: { amtSen: 1 } } } });
    expect(byPlace(moved, '900-C001')).toEqual({ exhibition: 2_669, east: 1 });
    const sold = month({ departments: { '500-0002': { west: { amtSen: 60_000 } } } });
    expect(byPlace(sold, '500-0002')).toEqual({ exhibition: 10_000, east: 20_000, west: 60_000 });
    expect(byPlace(sold, '601-0002').west).toBeGreaterThan(byPlace(sold, '601-0002').east!);
    expect(dept(sold, 'west').between.map((b) => b.amountSen)).toEqual([-4_800]);
    addsUp(sold, sold.total);
  });

  test("a place whose sales are below nothing gets its part of the charge back, and typing on the month keeps every charge", () => {
    const discounts: DepartmentShares = { ...SHARES, places: { ...SHARES.places!, lines: { ...SHARES.places!.lines, '511-0000': { others: -2_000 } } } };
    const chargesOf = (lines: ForecastLines, t: Partial<PastTyped>) => {
      const kept = actualDepartmentMonth(lines, {}, {}, {}, ACCS, NO_PURCHASES, THEN);
      return pastMonth(kept, { lines: {}, suppliers: {}, departments: {}, ...t }, { ...at, shares: discounts }).departments.map((d) => d.totals.betweenSen);
    };
    const sold: ForecastLines = { '500-0001': { amtSen: 90_000 }, '511-0000': { amtSen: -6_000 } };
    expect(chargesOf(sold, {})).toEqual([-2_400, -4_800, 0, 480, 6_720, 0]);
    expect(chargesOf(sold, { lines: { '900-F001': { amtSen: 100 } } })).toEqual([-2_400, -4_800, 0, 480, 6_720, 0]);
    for (const t of [{}, { lines: { '900-F001': { amtSen: 100 } } }] satisfies Array<Partial<PastTyped>>) expect(chargesOf({ '511-0000': { amtSen: -6_000 } }, t)).toEqual([0, 0, 0, 480, -480, 0]);
  });

  test('one kept by place is as it was kept, and one nothing was kept for is split by the averages', () => {
    const byItself = month({}, month({}));
    expect(plainOf(byItself)).toEqual(plainOf(month({})));
    const typed = month({ lines: { '500-0001': { amtSen: 9_000 }, '601-0001': { bp: 5_000 }, '900-R001': { amtSen: 900 } } }, null);
    expect([byPlace(typed, '500-0001'), byPlace(typed, '900-R001')]).toEqual([{ exhibition: 3_000, east: 6_000 }, { east: 600, west: 300 }]);
    expect(Object.keys(byPlace(typed, '601-0001'))).toEqual(['exhibition', 'east']);
  });
});

/* January as it was kept by place, with goods on display bought for Others, which sells none. */
describe('a month kept by place', () => {
  const ON_DISPLAY: DepartmentLines = { '601-0002': { others: { amtSen: 5_000 } } };
  const keptWith = (cells: DepartmentLines) => world({ ...KEPT_TO_TYPED, departments: { [JAN]: cells } }).month(JAN);
  const KEPT = keptWith(ON_DISPLAY);
  const month = (departments: DepartmentLines, shares: DepartmentShares = SHARES, kept: DepartmentMonth = KEPT) =>
    pastMonth(kept, { lines: {}, suppliers: {}, departments }, { accounts: ACCS, follows: followsSales(autoOf({})), shares, purchases: NO_PURCHASES });
  const chargesOf = (m: DepartmentMonth) => m.departments.map((d) => [d.key, d.totals.betweenSen]);
  const onOneLine: DepartmentLines = { '900-S001': { ga: { amtSen: 1 } } };

  test.each<[string, DepartmentLines]>([
    ['sold none of the product', ON_DISPLAY], ['took more of it back than it sold', { ...ON_DISPLAY, '500-0002': { others: { amtSen: -2_000 } } }],
  ])('typed on one line, every other stays where it was: goods for a place that %s too', (_, cells) => {
    const kept = keptWith(cells);
    const got = month(onOneLine, SHARES, kept);
    expect(byPlace(got, '900-S001')).toEqual({ ...byPlace(kept, '900-S001'), ga: 1 });
    expect([byPlace(kept, '500-0002').others, byPlace(kept, '601-0002').others]).toEqual([cells['500-0002'] ? -2_000 : undefined, 5_000]);
    for (const { code } of kept.total.lines.filter((l) => l.code !== '900-S001')) expect(byPlace(got, code), code).toEqual(byPlace(kept, code));
    expect(chargesOf(got)).toEqual(chargesOf(kept));
  });

  test("a place that sold next to nothing pays the company's rate on what is typed for it since", () => {
    const kept = keptWith({ '500-0001': { others: { amtSen: 40 } } });
    const got = month({ '500-0001': { others: { amtSen: 100_000 } } }, SHARES, kept);
    expect([kept, got].map((m) => dept(m, 'others').totals.betweenSen)).toEqual([-3, -8_000]);
  });

  test('a showroom closed since is in Others, its sales, goods, costs and charge, as the books have it; what was typed for it counts no more', () => {
    const got = month({}, WEST_CLOSED);
    addsUp(got, KEPT.total);
    expect(got.departments.map((d) => d.key)).toEqual(['exhibition', 'east', 'others', 'ga', 'none']);
    for (const { code } of KEPT.total.lines) {
      const { west = 0, others = 0, ...rest } = byPlace(KEPT, code);
      expect(byPlace(got, code), code).toEqual(west + others === 0 ? rest : { ...rest, others: west + others });
    }
    const [west, others] = [KEPT.ownSales.west!, KEPT.ownSales.others!];
    expect(got.ownSales.others).toEqual({ salesSen: KEPT.total.totals.tradingIncomeSen, baseSen: west.baseSen + others.baseSen });
    expect(got.ownSales.west).toBeUndefined();
    const charged = dept(KEPT, 'west').totals.betweenSen + dept(KEPT, 'others').totals.betweenSen;
    expect([charged < 0, dept(got, 'others').between.map((b) => [b.id, b.amountSen])]).toEqual([true, [['charge:ga', charged]]]);
    expect(chargesOf(month(onOneLine, WEST_CLOSED))).toEqual(chargesOf(got));
    expect(month({ '900-R001': { west: { amtSen: 9 } } }, WEST_CLOSED).total.totals).toEqual(got.total.totals);
  });
});
