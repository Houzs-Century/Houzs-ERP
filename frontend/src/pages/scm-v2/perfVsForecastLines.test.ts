/* Performance beside the Forecast's Performance, All departments (owner 2026-12-04: 「这个没有办法看
   performance vs forecast performance?」, then 「可以，做」). Performance is the All departments Total
   on orders (DepartmentPnl.fixture.json `all`); Forecast Performance the Forecast P&L's Performance
   view over the same months, made up here. Pinned:
     • Forecast Performance adds the view's months up — the fairs' lines, Finance's other lines, the
       lines the fairs stand in for left out — and a period with no fair and no grid month has none;
     • on a fairs' line Performance puts the product groups (service apart) and the accounts the
       line stands in for; one sitting in another block stays an account there;
     • the rows: each block's fairs' lines, the forecast's rows, what only Performance has, its
       total — every figure on one row, so each side's rows add up to its totals;
     • each % of that side's own sales; the difference Performance less Forecast Performance, none
       where a period has no forecast; by month every cell under its period;
     • profit before tax and Taxation only when something is taxed;
     • a line not keyed takes its 3-month average (owner 2026-12-11), a keyed one keeps its figure;
       a figure that is no account's (a supplier's rebate) stands where the layout puts it, one row
       with Performance's own estimate of it;
     • what Finance typed over the view counts as the view shows it (owner 2026-12-15), a month
       with nothing but a typed figure too;
     • a company told apart by place (owner 2026-12-28): a forecast every month from this one on, no
       fairs' lines, each product group on the accounts it sells and costs on;
     • a line the layout has in another block (owner 2026-12-29: 「PNL 大组拖着大组分类可以做了」)
       stands and counts there on both sides, a fairs' line with the accounts it stands in for; each
       side's rows still add up to its totals, its profit and what every % is of stay. */

import { describe, expect, test } from 'vitest';
import { FAIR_LINES, NO_PURCHASES, standInCodes, type FairMonth, type FairStandIns, type ForecastAccount, type ForecastDepartments, type ForecastGrid } from '../../vendor/shared/forecast-pnl';
import type { DepartmentsAll, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { Layout } from '../../vendor/scm/lib/report-layout';
import type { MonthlyLine } from '../../vendor/scm/lib/report-monthly';
import fixture from './DepartmentPnl.fixture.json';
import type { OnActual } from './forecastPerformanceView';
import { PLACES, PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { printingOf } from './forecastPrinted';
import { forecastBlocks, type ForecastBlock } from './forecastRows';
import { fairLineHint, forecastSideOf, monthsIn, perfSideOf, perfVsForecastLines, type PerfForecastRead } from './perfVsForecastLines';
import { allDepartmentsOn } from './reports/laidAgain';

const perf = fixture.all as unknown as DepartmentsAll;

const STAND_INS: FairStandIns = {
  sales: ['501-0000'], goods: ['601-0000'], setup: ['900-B003'], transport_setup_dismantle: ['900-T031'], merchandise: ['900-T009'],
};
const acc = (code: string, name: string, section: string, purchase = false): ForecastAccount => ({ code, name, section, type: 'x', ...(purchase ? { purchase } : {}) });
const ACCOUNTS: ForecastAccount[] = [
  acc('501-0000', 'SALES', 'SALES'),
  acc('601-0000', 'PURCHASE', 'COST OF GOODS SOLD', true),
  acc('599-0000', 'ADDITIONAL INCOME', 'OTHER INCOMES'),
  acc('900-B003', 'BOOTH SET UP', 'EXPENSES'),
  acc('900-D100', 'DIRECTOR REMUNERATION', 'EXPENSES'),
  acc('900-R005', 'WAREHOUSE - (BELAKONG)', 'EXPENSES'),
  acc('900-S100', 'STAFF SALARIES & OVERTIME', 'EXPENSES'),
  acc('900-T009', 'MERCHANT CHARGES', 'EXPENSES'),
  acc('900-T031', 'TRANSPORT FAIR', 'EXPENSES'),
];
const BLOCKS = forecastBlocks(ACCOUNTS, [], {
  expenses: [
    { kind: 'category', id: 'pl:staff', label: 'STAFF COSTS', children: [{ kind: 'account', code: '900-D100' }, { kind: 'account', code: '900-S100' }] },
    { kind: 'account', code: '900-R005' },
  ],
}, 1);
const GRID: ForecastGrid = {
  '2026-09': { '900-S100': { amtSen: 500_000 }, '900-R005': { bp: 1000 }, '501-0000': { amtSen: 9_999_999 } },
  '2026-10': { '900-S100': { amtSen: 500_000 } },
};
const FAIRS: FairMonth[] = [{
  month: '2026-09', events: 2, estimated: 1,
  amounts: { sales: 3_000_000, service: 100_000, cogs_matt_sofa: 600_000, cogs_bedframe: 400_000, setup: 300_000, commission: 150_000 },
}];
const REPLACED = standInCodes(STAND_INS);
const DEPTS: ForecastDepartments = {
  months: ['2026-06', '2026-07', '2026-08'], columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'ga', label: 'G&A' }],
  selling: 'exhibition', setupDismantle: null, lines: {}, homes: {}, figures: [], between: [], salesShares: {}, rebates: [], places: null,
};
const TODAY = '2026-12-04';
const onActual = (grid: ForecastGrid): OnActual => ({ grid, sup: {}, departments: {}, autoFill: {} });
const side = (months: string[]) => forecastSideOf(months, onActual(GRID), ACCOUNTS, NO_PURCHASES, FAIRS, REPLACED, DEPTS, {}, TODAY);
const read = (period: string | null, months: string[]): PerfForecastRead => ({ period, perf, forecast: side(months) });

const line = (lines: MonthlyLine[], id: string): MonthlyLine => {
  const l = lines.find((x) => x.id === id);
  if (!l) throw new Error(`no line ${id}`);
  return l;
};
const printingOn = (blocks: readonly ForecastBlock[], standIns = STAND_INS) => printingOf(blocks, { standIns, profile: null });
const tableOf = (reads: PerfForecastRead[], blocks: readonly ForecastBlock[] = BLOCKS) => perfVsForecastLines(reads, blocks, STAND_INS, null, printingOn(blocks));
const amounts = (l: MonthlyLine) => Object.fromEntries(Object.entries(l.cells).map(([k, c]) => [k, c!.amountSen]));

describe('Forecast Performance over a period', () => {
  test("the view's months added up: the fairs' lines and Finance's other lines, a % one of the month's fair sales; what the fairs stand in for left out", () => {
    const f = side(['2026-09', '2026-10'])!;
    expect(f.fairs).toEqual({ sales: 3_000_000, service: 100_000, cogs_matt_sofa: 600_000, cogs_bedframe: 400_000, setup: 300_000, commission: 150_000 });
    expect(f.lines).toEqual({ '900-S100': { block: 'expenses', sen: 1_000_000 }, '900-R005': { block: 'expenses', sen: 310_000 } });
    expect(f.totals).toEqual({
      tradingIncomeSen: 3_100_000, costOfSalesSen: 1_000_000, grossProfitSen: 2_100_000, otherIncomeSen: 0,
      expensesSen: 1_760_000, profitBeforeTaxSen: 340_000, taxationSen: 0, netProfitSen: 340_000,
    });
  });

  test('a period with no fair starting and no month on the grid has none', () => {
    expect(side(['2026-11', '2026-12'])).toBeNull();
    expect(side(['2026-10'])!.totals.netProfitSen).toBe(-500_000);
    expect(monthsIn('2026-11-01', '2027-02-28')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
});

describe('Performance on the same rows', () => {
  test("the product groups on the fairs' lines, service apart; the accounts the fairs stand in for on theirs; the rest by code", () => {
    const p = perfSideOf(perf, STAND_INS, null, printingOn(BLOCKS));
    expect(p.fairs).toEqual({ sales: 4_300_000, cogs_bedframe: 1_000_000, cogs_matt_sofa: 700_000, setup: 850_000, merchandise: 86_000, transport_setup_dismantle: 62_000 });
    expect(p.rest.get('expenses|900-S100')).toEqual({ label: '900-S100 · STAFF SALARIES & OVERTIME', code: '900-S100', sen: 517_000 });
    expect(p.rest.has('expenses|900-B003')).toBe(false);
    const service: DeptNode = { kind: 'account', id: 'order:service', key: 'order:service', label: 'Service / transport income', amountSen: 9, pct: null, cells: { exhibition: 9, total: 9 }, children: [] };
    const dining: DeptNode = { ...service, id: 'order:dining', key: 'order:dining', label: 'Dining', cells: { total: 4 } };
    const withMore = { ...perf, blocks: { ...perf.blocks, tradingIncome: [...perf.blocks.tradingIncome, service], costOfSales: [...perf.blocks.costOfSales, dining] } };
    expect(perfSideOf(withMore, STAND_INS, null, printingOn(BLOCKS)).fairs).toMatchObject({ sales: 4_300_000, service: 9, cogs_other: 4 });
  });

  test('an account the fairs stand in for that sits in another block stays an account of that block', () => {
    const p = perfSideOf(perf, { rental: ['599-0000'] }, null, printingOn(BLOCKS, { rental: ['599-0000'] }));
    expect(p.fairs.rental).toBeUndefined();
    expect(p.rest.get('otherIncome|599-0000')?.sen).toBe(111_000);
  });
});

describe('the table', () => {
  const lines = tableOf([read(null, ['2026-09', '2026-10'])]);

  test("each block: its fairs' lines, the forecast's rows, what only Performance has, its total; then the profits", () => {
    expect(lines.filter((l) => l.depth === 0).map((l) => l.id)).toEqual([
      'blk:tradingIncome', 'tot:tradingIncome', 'blk:costOfSales', 'tot:costOfSales', 'net:gross',
      'blk:otherIncome', 'tot:otherIncome', 'blk:expenses', 'tot:expenses', 'net:net',
    ]);
    const expenses = lines.slice(lines.findIndex((l) => l.id === 'blk:expenses') + 1, lines.findIndex((l) => l.id === 'tot:expenses'));
    expect(expenses.map((l) => `${l.depth} ${l.label}`)).toEqual([
      '1 Fair costs', '2 Booth setup', '2 Transport: setup & dismantle', '2 Commission', '2 Merchandise',
      '1 STAFF COSTS', '2 900-D100 · DIRECTOR REMUNERATION', '2 900-S100 · STAFF SALARIES & OVERTIME',
      '1 900-R005 · WAREHOUSE - (BELAKONG)',
      '1 Only in Performance', '2 900-A004 · ADVERTISEMENT - MANAGEMENT FEES', '2 900-P001 · PRINTING & STATIONERY',
      '2 900-R004 · WAREHOUSE - (PENANG)', '2 900-R009 · SHOW ROOM (KELANA JAYA)',
      '2 900-T005 · TRANSPORT (PNG, PERLIS, KEDAH, KELATAN, TERENGGANU, PAHANG)', '2 900-U014 · UPKEEP OF LORI - VRH 9058',
    ]);
    expect(line(lines, 'expenses|acc:900-S100')).toMatchObject({ kind: 'row', code: '900-S100' });
    expect(lines.some((l) => l.code === '900-B003' || l.code === '501-0000')).toBe(false);
    const sales = lines.slice(1, lines.findIndex((l) => l.id === 'tot:tradingIncome')).map((l) => l.label);
    expect(sales).toEqual(['Sales and service', 'Sales', 'Service charges']);
  });

  test('Performance, Forecast Performance and the difference; each % of its own side’s sales', () => {
    expect(line(lines, 'fair:setup').cells).toEqual({
      performance: { amountSen: 850_000, pct: 19.8 }, forecast: { amountSen: 300_000, pct: 9.7 }, 'performance-forecast': { amountSen: 550_000, pct: null },
    });
    expect(amounts(line(lines, 'fair:commission'))).toEqual({ forecast: 150_000, 'performance-forecast': -150_000 });
    expect(amounts(line(lines, 'fair:sales'))).toEqual({ performance: 4_300_000, forecast: 3_000_000, 'performance-forecast': 1_300_000 });
    expect(amounts(line(lines, 'expenses|pl:staff'))).toEqual({ performance: 927_000, forecast: 1_000_000, 'performance-forecast': -73_000 });
    expect(amounts(line(lines, 'expenses|acc:900-R005'))).toEqual({ performance: 540_000, forecast: 310_000, 'performance-forecast': 230_000 });
    expect(amounts(line(lines, 'otherIncome|acc:599-0000'))).toEqual({ performance: 111_000, 'performance-forecast': 111_000 });
    expect(amounts(line(lines, 'net:gross'))).toEqual({ performance: 2_600_000, forecast: 2_100_000, 'performance-forecast': 500_000 });
    expect(amounts(line(lines, 'net:net'))).toEqual({ performance: -337_500, forecast: 340_000, 'performance-forecast': -677_500 });
    expect(line(lines, 'blk:expenses').cells).toEqual({});
  });

  test("every figure on one row: each side's rows add up to its block totals", () => {
    for (const block of ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses']) {
      const from = lines.findIndex((l) => l.id === `blk:${block}`);
      const to = lines.findIndex((l) => l.id === `tot:${block}`);
      const top = lines.slice(from + 1, to).filter((l) => l.depth === 1);
      for (const key of ['performance', 'forecast']) {
        const sum = top.reduce((s, l) => s + (l.cells[key]?.amountSen ?? 0), 0);
        expect(sum, `${block} ${key}`).toBe(lines[to]!.cells[key]?.amountSen ?? 0);
      }
    }
  });

  test('a period with no forecast: its Performance alone, no difference', () => {
    const none = tableOf([read(null, ['2026-11'])]);
    expect(amounts(line(none, 'fair:setup'))).toEqual({ performance: 850_000 });
    expect(line(none, 'expenses|acc:900-S100').cells).toEqual({ performance: { amountSen: 517_000, pct: 12 } });
  });

  test('by month every cell is under its period', () => {
    const by = tableOf([read('total', ['2026-09', '2026-10']), read('2026-10', ['2026-10'])]);
    expect(Object.keys(line(by, 'expenses|acc:900-S100').cells).sort()).toEqual([
      '2026-10:forecast', '2026-10:performance', '2026-10:performance-forecast', 'total:forecast', 'total:performance', 'total:performance-forecast',
    ]);
    expect(line(by, 'fair:setup').cells['2026-10:forecast']).toBeUndefined();
  });

  test('profit before tax and Taxation only when something is taxed', () => {
    const tax: DeptNode = { kind: 'account', id: 'acc:950-0000', key: '950-0000', code: '950-0000', label: '950-0000 · TAXATION', amountSen: 9, pct: null, cells: { total: 9 }, children: [] };
    const taxed = tableOf([{ ...read(null, ['2026-09']), perf: { ...perf, blocks: { ...perf.blocks, taxation: [tax] } } }]);
    expect(taxed.filter((l) => l.depth === 0).map((l) => l.id).slice(-5)).toEqual(['tot:expenses', 'net:pbt', 'blk:taxation', 'tot:taxation', 'net:net']);
    expect(lines.some((l) => l.id === 'net:pbt')).toBe(false);
  });

  test("a fairs' line says what each side puts on it", () => {
    const at = (key: string) => FAIR_LINES.find((l) => l.key === key)!;
    expect(fairLineHint(at('sales'), STAND_INS)).toBe("Performance: the sales orders' sales by product group, service apart; 501-0000 as on Performance. Forecast Performance: the fairs' forecasts.");
    expect(fairLineHint(at('cogs_other'), STAND_INS)).toMatch(/dining, service and other cost; 601-0000 as on Performance/);
    expect(fairLineHint(at('rental'), STAND_INS)).toBe("Performance: none. Forecast Performance: the fairs' forecasts.");
  });
});

describe('the 3-month averages', () => {
  const AVERAGES: ForecastDepartments = {
    ...DEPTS,
    lines: { '900-D100': { ga: 200_000 }, '900-S100': { operation: 999 } },
    figures: [{ id: 'rebate:s1:volume', label: 'Supplier rebate (estimate)', block: 'otherIncome', column: 'exhibition', averageSen: 30_000 }],
  };
  const averaged = (months: string[]) => forecastSideOf(months, onActual(GRID), ACCOUNTS, NO_PURCHASES, FAIRS, REPLACED, AVERAGES, {}, TODAY);

  test('a figure typed over the view stands in place of the average and of the fairs; a month with only a typed figure counts', () => {
    const typed = {
      '2026-09': { 'acc:900-D100': { ga: { amtSen: 70_000 } }, 'fair:setup': { exhibition: { amtSen: 100_000 } } },
      '2026-12': { 'acc:900-D100': { operation: { amtSen: 1_000 } } },
    };
    const f = forecastSideOf(['2026-09', '2026-12'], onActual(GRID), ACCOUNTS, NO_PURCHASES, FAIRS, REPLACED, AVERAGES, typed, TODAY)!;
    expect(f.lines['900-D100']?.sen).toBe(70_000 + 200_000 + 1_000);
    expect(f.fairs.setup).toBe(100_000);
    expect(forecastSideOf(['2026-12'], onActual({}), ACCOUNTS, NO_PURCHASES, [], REPLACED, AVERAGES, {}, TODAY)).toBeNull();
  });

  test("a line not keyed takes its average each month, a keyed one keeps its figure; a figure no account carries is added up by id", () => {
    const f = averaged(['2026-09', '2026-10'])!;
    const spent = (sen: number) => ({ block: 'expenses', sen });
    expect(f.lines).toEqual({ '900-S100': spent(1_000_000), '900-R005': spent(310_000), '900-D100': spent(400_000) });
    expect(f.figures).toEqual({ 'rebate:s1:volume': { block: 'otherIncome', sen: 60_000 } });
    expect(f.totals).toMatchObject({ otherIncomeSen: 60_000, expensesSen: 2_160_000, profitBeforeTaxSen: 0, netProfitSen: 0 });
  });

  describe("a supplier's rebate beside Performance's own estimate of it", () => {
    const REBATE = { id: 'rebate:s1:volume', label: 'Supplier rebate (estimate)', block: 'otherIncome' as const };
    const node: DeptNode = { kind: 'account', id: REBATE.id, key: REBATE.id, label: REBATE.label, amountSen: 25_000, pct: null, cells: { total: 25_000 }, children: [] };
    const t = perf.totals.total!;
    const withRebate = (otherIncome: DeptNode[]): DepartmentsAll => ({
      ...perf,
      blocks: { ...perf.blocks, otherIncome },
      totals: { ...perf.totals, total: { ...t, otherIncomeSen: t.otherIncomeSen + 25_000, profitBeforeTaxSen: t.profitBeforeTaxSen + 25_000, netProfitSen: t.netProfitSen + 25_000 } },
    });
    const group: DeptNode = { ...node, kind: 'category', id: 'pl:rebates', key: 'pl:rebates', label: 'SUPPLIER REBATES', children: [node] };
    const placed = { otherIncome: [{ kind: 'category' as const, id: 'pl:rebates', label: 'SUPPLIER REBATES', children: [{ kind: 'account' as const, code: REBATE.id }] }] };
    const laid = (otherIncome: DeptNode[], layout: Parameters<typeof forecastBlocks>[2]) =>
      tableOf([{ period: null, perf: withRebate(otherIncome), forecast: averaged(['2026-09', '2026-10']) }], forecastBlocks(ACCOUNTS, [REBATE], layout, 1));
    const others = (l: MonthlyLine[]) => l.slice(l.findIndex((x) => x.id === 'blk:otherIncome') + 1, l.findIndex((x) => x.id === 'tot:otherIncome'));
    const unplaced = laid([...perf.blocks.otherIncome, node], {});

    test('placed on the layout: in its group, one row for both sides', () => {
      const l = laid([...perf.blocks.otherIncome, group], placed);
      expect(others(l).map((x) => `${x.depth} ${x.label}`)).toEqual(['1 SUPPLIER REBATES', '2 Supplier rebate (estimate)', '1 Unassigned', '2 599-0000 · ADDITIONAL INCOME']);
      for (const id of ['otherIncome|pl:rebates', `otherIncome|${REBATE.id}`]) expect(amounts(line(l, id)), id).toEqual({ performance: 25_000, forecast: 60_000, 'performance-forecast': -35_000 });
    });

    test('not placed: under Unassigned with the accounts', () => {
      expect(others(unplaced).map((x) => `${x.depth} ${x.label}`)).toEqual(['1 Unassigned', '2 599-0000 · ADDITIONAL INCOME', '2 Supplier rebate (estimate)']);
    });

    test("one the forecast has no line for is Performance's alone", () => {
      const l = tableOf([{ period: null, perf: withRebate([...perf.blocks.otherIncome, node]), forecast: side(['2026-09']) }]);
      expect(others(l).map((x) => x.label)).toEqual(['Unassigned', '599-0000 · ADDITIONAL INCOME', 'Only in Performance', 'Supplier rebate (estimate)']);
    });

    test("each side's rows still add up", () => {
      expect(amounts(line(unplaced, 'expenses|acc:900-D100'))).toEqual({ performance: 410_000, forecast: 400_000, 'performance-forecast': 10_000 });
      for (const block of ['otherIncome', 'expenses']) {
        const top = unplaced.slice(unplaced.findIndex((l) => l.id === `blk:${block}`) + 1, unplaced.findIndex((l) => l.id === `tot:${block}`)).filter((l) => l.depth === 1);
        for (const key of ['performance', 'forecast']) {
          expect(top.reduce((s, l) => s + (l.cells[key]?.amountSen ?? 0), 0), `${block} ${key}`).toBe(line(unplaced, `tot:${block}`).cells[key]?.amountSen ?? 0);
        }
      }
    });
  });
});

describe('a line the layout has in another block', () => {
  const at = (code: string) => ({ kind: 'account' as const, code });
  const layout: Layout = {
    version: 1,
    blocks: { tradingIncome: [at('501-0000')], costOfSales: [at('601-0000'), at('900-B003'), at('599-0000'), at('900-P001')], otherIncome: [at('900-R005')], expenses: [at('900-S100')], taxation: [] },
  };
  const blocks = forecastBlocks(ACCOUNTS, [], layout.blocks, 1);
  const before = tableOf([read(null, ['2026-09', '2026-10'])]);
  const after = tableOf([{ ...read(null, ['2026-09', '2026-10']), perf: allDepartmentsOn(perf, { layout, companyId: 1 }) }], blocks);
  const [now, was] = [(id: string) => amounts(line(after, id)), (id: string) => amounts(line(before, id))];

  test('stands there on both sides, taking from a cost or an income as that block reads; one only Performance has too', () => {
    expect([was('expenses|acc:900-R005').performance, was('expenses|acc:900-R005').forecast]).toEqual([540_000, 310_000]);
    expect(now('otherIncome|acc:900-R005')).toEqual({ performance: -540_000, forecast: -310_000, 'performance-forecast': -230_000 });
    expect(now('costOfSales|acc:599-0000')).toEqual({ performance: -111_000, 'performance-forecast': -111_000 });
    expect(after.filter((l) => l.home).map((l) => [l.id, l.home])).toEqual([['costOfSales|acc:599-0000', 'otherIncome'], ['otherIncome|acc:900-R005', 'expenses']]);
    expect(after.some((l) => l.id === 'costOfSales|only:costOfSales|900-P001')).toBe(true);
    expect(after.some((l) => l.id === 'expenses|only:expenses|900-P001')).toBe(false);
  });

  test("a fairs' line goes with the accounts it stands in for, under a group of its own there", () => {
    const from = after.findIndex((l) => l.id === 'fairs:costOfSales:expenses');
    expect(after.slice(from, from + 2).map((l) => l.label)).toEqual(['Fair costs', 'Booth setup']);
    expect(after.findIndex((l) => l.id === 'blk:costOfSales')).toBeLessThan(from);
    expect(after.findIndex((l) => l.id === 'tot:costOfSales')).toBeGreaterThan(from);
    expect(now('fair:setup')).toEqual(was('fair:setup'));
    expect(now('fair:commission')).toEqual(was('fair:commission'));
    expect(now('fairs:expenses').forecast).toBe(150_000);
  });

  test("the totals follow, the net profit stays; each side's rows still add up to them", () => {
    expect(now('net:net')).toEqual(was('net:net'));
    const setup = was('fair:setup');
    expect(now('net:gross').forecast).toBe(was('net:gross').forecast! - setup.forecast!);
    expect(now('net:gross').performance).toBe(was('net:gross').performance! - setup.performance! - was('expenses|only:expenses|900-P001').performance! + 111_000);
    for (const block of ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses']) {
      const rows = after.slice(after.findIndex((l) => l.id === `blk:${block}`) + 1, after.findIndex((l) => l.id === `tot:${block}`)).filter((l) => l.depth === 1);
      for (const key of ['performance', 'forecast']) expect(rows.reduce((s, l) => s + (l.cells[key]?.amountSen ?? 0), 0), `${block} ${key}`).toBe(line(after, `tot:${block}`).cells[key]?.amountSen ?? 0);
    }
  });

  test('every % stays of the sales each side made, wherever they stand', () => {
    const elsewhere: Layout = { version: 1, blocks: { ...layout.blocks, tradingIncome: [], expenses: [at('900-S100'), at('501-0000')] } };
    const moved = tableOf([{ ...read(null, ['2026-09']), perf: allDepartmentsOn(perf, { layout: elsewhere, companyId: 1 }) }], forecastBlocks(ACCOUNTS, [], elsewhere.blocks, 1));
    const same = tableOf([read(null, ['2026-09'])]);
    for (const id of ['expenses|acc:900-S100', 'fair:setup', 'net:net']) expect(Object.values(line(moved, id).cells).map((c) => c!.pct), id).toEqual(Object.values(line(same, id).cells).map((c) => c!.pct));
  });
});

describe('a company told apart by place', () => {
  const sofa = { '2027-01': { 'acc:500-0003': { exhibition: { amtSen: 0 }, 11: { amtSen: 20_000_000 }, 12: { amtSen: 4_000_000 } } } };
  const placeBlocks = forecastBlocks(PLACE_ACCOUNTS, [], {}, 2);
  const printing = printingOf(placeBlocks, null);
  const over = (months: string[]) => forecastSideOf(months, onActual({}), PLACE_ACCOUNTS, NO_PURCHASES, [], new Set(), PLACE_DEPTS, sofa, TODAY);
  const order = (block: string, group: string, sen: number): DeptNode =>
    ({ kind: 'account', id: `order:${block}:${group}`, key: `order:${group}`, label: group, amountSen: sen, pct: null, cells: { total: sen }, children: [] });
  const booked: DeptNode = { ...order('expenses', 'x', 700_000), id: 'acc:900-A014', key: '900-A014', code: '900-A014', label: '900-A014 · ADVERTISING' };
  const t = perf.totals.total!;
  const orders: DepartmentsAll = {
    ...perf,
    blocks: {
      tradingIncome: [order('tradingIncome', 'mattress', 3_000_000), order('tradingIncome', 'bedframe', 1_000_000), order('tradingIncome', 'sofa', 16_000_000)],
      costOfSales: [order('costOfSales', 'mattress', 1_800_000), order('costOfSales', 'sofa', 8_000_000)], otherIncome: [], expenses: [booked], taxation: [],
    },
    totals: { total: { ...t, tradingIncomeSen: 20_000_000, costOfSalesSen: 9_800_000, grossProfitSen: 10_200_000, otherIncomeSen: 0, expensesSen: 700_000, profitBeforeTaxSen: 9_500_000, taxationSen: 0, netProfitSen: 9_500_000 } },
  };

  test('every month from this one on has a forecast, typed or not; one gone by with nothing keyed has none', () => {
    expect(over(['2026-10', '2026-11'])).toBeNull();
    expect(over(['2026-11', '2026-12'])!.totals.tradingIncomeSen).toBe(20_400_000);
    expect(over(['2027-01'])).toMatchObject({ fairs: {}, lines: { '500-0003': { block: 'tradingIncome', sen: 24_000_000 }, '601-0003': { block: 'costOfSales', sen: 11_000_000 } }, totals: { tradingIncomeSen: 24_000_000 } });
  });

  test('each product group stands on its accounts, beside the places’ sales and their cost; no fairs’ line', () => {
    const side = perfSideOf(orders, {}, PLACES, printing);
    expect(side.fairs).toEqual({});
    expect([...side.rest].map(([at, x]) => [at, x.sen])).toEqual([
      ['tradingIncome|500-0001', 4_000_000], ['tradingIncome|500-0003', 16_000_000], ['costOfSales|601-0001', 1_800_000], ['costOfSales|601-0003', 8_000_000], ['expenses|900-A014', 700_000],
    ]);
    const lines = perfVsForecastLines([{ period: null, perf: orders, forecast: over(['2027-01']) }], placeBlocks, {}, PLACES, printing);
    expect(lines.some((l) => l.id.startsWith('fair:'))).toBe(false);
    expect(amounts(line(lines, 'tradingIncome|acc:500-0003'))).toEqual({ performance: 16_000_000, forecast: 24_000_000, 'performance-forecast': -8_000_000 });
    expect(amounts(line(lines, 'tradingIncome|acc:500-0001'))).toEqual({ performance: 4_000_000, 'performance-forecast': 4_000_000 });
    expect(amounts(line(lines, 'costOfSales|acc:601-0003'))).toEqual({ performance: 8_000_000, forecast: 11_000_000, 'performance-forecast': -3_000_000 });
  });

  test('a product group with no account of its own stays a line of Performance alone', () => {
    const more = { ...orders, blocks: { ...orders.blocks, tradingIncome: [order('tradingIncome', 'curtain', 5)] } };
    expect([...perfSideOf(more, {}, PLACES, printing).rest].slice(0, 1)).toEqual([['tradingIncome|order:tradingIncome:curtain', { label: 'curtain', code: null, sen: 5 }]]);
  });
});
