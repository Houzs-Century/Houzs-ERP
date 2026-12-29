/* A report laid again on a later layout is to the letter what the server answers when it is read on that one (owner
   2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」), its totals too where a line changed blocks on the P&L
   (2026-12-29: 「PNL 大组拖着大组分类可以做了」), the net profit what it was; one read on it already, or later, is the very
   same object. The pages themselves: ../ReportsArrange.test.tsx. Made-up accounts and amounts. */
import { describe, expect, test } from 'vitest';
import type { CashFlowForecast } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import { unitMonth, type AllTotals, type DepartmentView, type DepartmentsAll } from '../../../vendor/scm/lib/department-queries';
import type { PnlViewsPayload } from '../../../vendor/scm/lib/pnl-views-queries';
import type { Layout, LayoutItem } from '../../../vendor/scm/lib/report-layout';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import { eachPnlBlock, laidSum, layOutBlock, layOutCashRows, layOutPnl, pnlTotals, withCharges, type CashFlowRow, type LaidLine, type PnlBlock } from '../../../vendor/shared/report-laying';
import { allDepartmentsOn, balanceSheetOn, cashFlowOn, cashForecastOn, departmentOn, pnlOn, viewsOn, type LayoutFor } from './laidAgain';

const COMPANY = 1;
const OLD = '2026-12-01T00:00:00.000Z';
const NEW = '2026-12-15T04:00:00.000Z';

const at = (code: string): LayoutItem => ({ kind: 'account', code });
const line = (code: string, perColumn: readonly [number, number], columns: readonly [string, string]): LaidLine =>
  ({ code, name: `Name ${code}`, amountSen: perColumn[0] + perColumn[1], cells: { [columns[0]]: perColumn[0], [columns[1]]: perColumn[1] } });
/** The books of two columns, by the chart: departments, months, or a showroom's months. */
const booked = (columns: readonly [string, string]): Partial<Record<PnlBlock, LaidLine[]>> => ({
  tradingIncome: [line('500-0001', [700, 300], columns)], costOfSales: [line('601-0001', [200, 100], columns)], otherIncome: [line('599-0001', [50, 0], columns)],
  expenses: [line('900-A001', [40, 10], columns), line('900-R001', [0, 60], columns)], taxation: [line('950-0000', [5, 5], columns)],
});
const lay = (layout: Layout, base: number | null, columns: readonly [string, string]) => {
  const own = booked(columns);
  return layOutPnl(eachPnlBlock((b) => ({ lines: own[b] ?? [], figures: [] })), layout.blocks, COMPANY, base);
};
const sums = (laid: ReturnType<typeof lay>, cell: string | null) => pnlTotals((b) => laidSum(laid[b], cell));
const MONTHS = ['2026-12', '2026-11'] as const;
const FROM: Layout = { version: 1, blocks: { otherIncome: [at('599-0001')], expenses: [{ kind: 'category', id: 'pay', label: 'Pay', children: [at('900-A001')] }] } };
const TO: LayoutFor = {
  layout: {
    version: 1,
    blocks: { costOfSales: [at('900-R001'), at('601-0001'), at('599-0001')], otherIncome: [], expenses: [{ kind: 'category', id: 'pay', label: 'Pay', children: [at('950-0000'), at('900-A001')] }] },
  },
  companyId: COMPANY,
};
const statement = (layout: Layout, stored: boolean) => {
  const laid = lay(layout, 1_000, MONTHS);
  return { from: '2026-12-01', layout: { stored, asOf: OLD, baseSen: 1_000, ...laid }, totals: { ...sums(laid, null), untouched: 7 } };
};

const cashTree = (side: 'in' | 'out'): Layout => ({
  version: 1,
  blocks: { accounts: (['in', 'out'] as const).map((flow) => ({ kind: 'category' as const, id: flow, label: flow, flow, children: flow === side ? [{ kind: 'account' as const, code: '350-0000', flow: 'net' as const }] : [] })) },
});
const ON_IN = cashTree('in');
const ON_OUT: LayoutFor = { layout: cashTree('out'), companyId: COMPANY };
const money = (totalSen: number): CashFlowRow => ({ key: '350-0000', code: '350-0000', name: 'RELATED', cells: { BANK: totalSen }, totalSen });
const cash = (layout: Layout, asOf: string, stored = true, received = 90) => {
  const read = { columns: [{ code: 'BANK', name: 'Bank' }], receipts: [money(received)], payments: [money(30)] };
  const { nodes, inSen, outSen } = layOutCashRows(layout.blocks.accounts!, read, COMPANY);
  return { ...read, totals: { closingTotalSen: 60 }, layout: { stored, asOf, tree: nodes, inSen, outSen } } as unknown as RpReport;
};

describe('a later layout', () => {
  test('the P&L: each line in the block it now stands in, turned where that reads the other way, and the totals of them', () => {
    const [read, laid] = [statement(FROM, false), pnlOn(statement(FROM, false), TO)];
    expect(laid).toEqual(statement(TO.layout, true));
    expect([read.totals.grossProfitSen, laid.totals.grossProfitSen, read.totals.expensesSen, laid.totals.expensesSen]).toEqual([700, 690, 110, 60]);
    expect([read.totals.netProfitSen, laid.totals.netProfitSen]).toEqual([630, 630]);
    expect(pnlOn(laid, { layout: FROM, companyId: COMPANY })).toEqual(statement(FROM, true));
  });

  test("the Balance Sheet: a row's own block, whatever another says of it; each % of the assets", () => {
    const tree = (assets: string[]): Layout => ({ version: 1, blocks: { assets: assets.map(at), liabilities: [at('310-0010')] } });
    const read = (layout: Layout, stored: boolean) => {
      const block = (key: string, codes: string[]) => layOutBlock(layout.blocks[key] ?? [], codes.map((code) => ({ code, name: code, amountSen: 50 })), COMPANY, 100);
      return { layout: { stored, asOf: OLD, baseSen: 100, assets: block('assets', ['310-0010', '320-0000']), liabilities: block('liabilities', ['400-0000']), equity: block('equity', ['100-0000']) }, totals: { assetsSen: 100 } };
    };
    expect(balanceSheetOn(read(tree(['310-0010', '320-0000']), false), { layout: tree(['320-0000']), companyId: COMPANY })).toEqual(read(tree(['320-0000']), true));
  });

  test('the views side by side: Actual, Performance and the forecast where there is one', () => {
    const views = (layout: Layout, stored: boolean, forecast: boolean) =>
      ({ months: ['2026-12'], actual: statement(layout, stored), performance: statement(layout, stored), forecast: forecast ? statement(layout, stored) : null }) as unknown as PnlViewsPayload;
    expect(viewsOn(views(FROM, false, true), TO)).toEqual(views(TO.layout, true, true));
    expect(viewsOn(views(FROM, false, false), TO)).toEqual(views(TO.layout, true, false));
  });

  test('All departments: every column on its own, with what the departments charge each other in its profit', () => {
    const all = (layout: Layout) => {
      const blocks = lay(layout, null, ['exhibition', 'ga']);
      const totals: Record<string, AllTotals> = { exhibition: withCharges(sums(blocks, 'exhibition'), -30), ga: withCharges(sums(blocks, 'ga'), 30) };
      return { departments: ['ga'], blocks, totals } as unknown as DepartmentsAll;
    };
    const laid = allDepartmentsOn(all(FROM), TO);
    expect(laid).toEqual(all(TO.layout));
    expect([laid.totals.exhibition!.netProfitSen, laid.totals.ga!.netProfitSen]).toEqual([475, 155]);
    expect(['exhibition', 'ga'].map((key) => all(FROM).totals[key]!.netProfitSen)).toEqual([475, 155]);
  });

  test("a department's months, and each of its showrooms'", () => {
    const perMonth = (laid: ReturnType<typeof lay>, months: readonly string[], cellOf: (month: string) => string) => months.map((month) => {
      const t = sums(laid, cellOf(month));
      return {
        month, salesSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, grossSen: t.grossProfitSen, otherIncomeSen: t.otherIncomeSen, expensesSen: t.expensesSen, taxationSen: t.taxationSen,
        betweenSen: -4, baseSen: 900, netSen: t.netProfitSen - 4,
      };
    });
    const one = (layout: Layout, rooms: boolean) => {
      const tree = lay(layout, null, MONTHS);
      const inRoom = (month: string) => unitMonth('10', month);
      const roomTree = lay(layout, null, [inRoom(MONTHS[0]), inRoom(MONTHS[1])]);
      return {
        key: 'exhibition', tree, perMonth: perMonth(tree, MONTHS, (m) => m),
        showrooms: rooms ? { list: ['A'], tree: roomTree, perMonth: perMonth(roomTree, MONTHS, inRoom).map((m) => ({ unit: '10', ...m })) } : null,
      } as unknown as DepartmentView;
    };
    for (const rooms of [true, false]) expect(departmentOn(one(FROM, rooms), TO)).toEqual(one(TO.layout, rooms));
  });

  test("the Cash Flow: its tree and what each side comes to; its own totals as they were read", () => {
    const read = cash(ON_IN, OLD, false);
    expect([read.layout.inSen, read.layout.outSen]).toEqual([60, 0]);
    const laid = cashFlowOn(read, ON_OUT);
    expect(laid).toEqual(cash(ON_OUT.layout, OLD));
    expect([laid.layout.inSen, laid.layout.outSen, laid.totals.closingTotalSen]).toEqual([0, -60, 60]);
  });

  test("the Cash Flow's forecast: each of its reports by when that one was laid, and only those there are", () => {
    const forecast = (layout: Layout, more: boolean) => ({
      from: '2026-12', months: [{ month: '2026-12', future: false, report: cash(layout, OLD) }, { month: '2027-01', future: true, report: cash(ON_IN, NEW, true, 80) }],
      docs: more ? { asAt: '2026-12-15', months: [{ month: '2027-01', report: cash(layout, OLD, true, 70) }] } : null,
      current: more ? { month: '2026-12', upcoming: cash(layout, OLD, true, 50) } : null,
    }) as unknown as CashFlowForecast;
    const later = (asOf: string | undefined) => (asOf === NEW ? null : ON_OUT);
    for (const more of [true, false]) expect(cashForecastOn(forecast(ON_IN, more), later)).toEqual(forecast(ON_OUT.layout, more));
  });
});

test('no later one: what was read is given as it is', () => {
  const [one, report] = [statement(FROM, false), cash(ON_IN, OLD)];
  const [views, all, dept] = [{ actual: one } as unknown as PnlViewsPayload, { blocks: {} } as unknown as DepartmentsAll, { tree: {} } as unknown as DepartmentView];
  const sheet = { layout: { baseSen: null, assets: [], liabilities: [], equity: [] } };
  expect(pnlOn(one, null)).toBe(one);
  expect(balanceSheetOn(sheet, null)).toBe(sheet);
  expect(cashFlowOn(report, null)).toBe(report);
  expect(viewsOn(views, null)).toBe(views);
  expect(allDepartmentsOn(all, null)).toBe(all);
  expect(departmentOn(dept, null)).toBe(dept);
  const forecast = { months: [{ report }], docs: null, current: null } as unknown as CashFlowForecast;
  expect(cashForecastOn(forecast, () => null).months[0]!.report).toBe(report);
});
