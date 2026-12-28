/* A report laid again on a later layout is to the letter what the server answers when it is read on that one (owner
   2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」); one read on it already, or later, is the very same object.
   The pages themselves: ../ReportsArrange.test.tsx. Made-up accounts and amounts. */
import { describe, expect, test } from 'vitest';
import type { CashFlowForecast } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import type { DepartmentView, DepartmentsAll } from '../../../vendor/scm/lib/department-queries';
import type { PnlViewsPayload } from '../../../vendor/scm/lib/pnl-views-queries';
import type { Layout } from '../../../vendor/scm/lib/report-layout';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import { layOutBlock, layOutCashRows, type CashFlowRow, type LaidLine } from '../../../vendor/shared/report-laying';
import { allDepartmentsOn, cashFlowOn, cashForecastOn, departmentOn, statementOn, viewsOn, type LayoutFor } from './laidAgain';

const COMPANY = 1;
const OLD = '2026-12-01T00:00:00.000Z';
const NEW = '2026-12-15T04:00:00.000Z';

const LINES: LaidLine[] = [{ code: '900-A001', name: 'ADVERT', amountSen: 40 }, { code: '900-R001', name: 'RENTAL', amountSen: 60 }];
const pnlTree = (codes: string[]): Layout => ({ version: 1, blocks: { expenses: [{ kind: 'category', id: 'pay', label: 'Pay', children: codes.map((code) => ({ kind: 'account', code })) }] } });
const FROM = pnlTree(['900-A001']);
const TO: LayoutFor = { layout: pnlTree(['900-R001', '900-A001']), companyId: COMPANY };
const blocks = (layout: Layout, base: number | null) => ({ expenses: layOutBlock(layout.blocks.expenses!, LINES, COMPANY, base), taxation: layOutBlock([], [], COMPANY, base) });
const statement = (layout: Layout, stored: boolean) => ({ from: '2026-12-01', layout: { stored, asOf: OLD, baseSen: 1_000, ...blocks(layout, 1_000) }, totals: { expensesSen: 100 } });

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
  test("a statement's blocks, each % of its own base, said to be on a saved layout", () => {
    expect(statementOn(statement(FROM, false), TO)).toEqual(statement(TO.layout, true));
  });

  test('the views side by side: Actual, Performance and the forecast where there is one', () => {
    const views = (layout: Layout, stored: boolean, forecast: boolean) =>
      ({ months: ['2026-12'], actual: statement(layout, stored), performance: statement(layout, stored), forecast: forecast ? statement(layout, stored) : null }) as unknown as PnlViewsPayload;
    expect(viewsOn(views(FROM, false, true), TO)).toEqual(views(TO.layout, true, true));
    expect(viewsOn(views(FROM, false, false), TO)).toEqual(views(TO.layout, true, false));
  });

  test("All departments, and a department with its showrooms or without", () => {
    const all = (layout: Layout) => ({ departments: ['ga'], blocks: blocks(layout, null) }) as unknown as DepartmentsAll;
    expect(allDepartmentsOn(all(FROM), TO)).toEqual(all(TO.layout));
    const one = (layout: Layout, places: boolean) => ({ key: 'ga', tree: blocks(layout, null), showrooms: places ? { list: ['A'], tree: blocks(layout, null) } : null }) as unknown as DepartmentView;
    for (const places of [true, false]) expect(departmentOn(one(FROM, places), TO)).toEqual(one(TO.layout, places));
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
  expect(statementOn(one, null)).toBe(one);
  expect(cashFlowOn(report, null)).toBe(report);
  expect(viewsOn(views, null)).toBe(views);
  expect(allDepartmentsOn(all, null)).toBe(all);
  expect(departmentOn(dept, null)).toBe(dept);
  const forecast = { months: [{ report }], docs: null, current: null } as unknown as CashFlowForecast;
  expect(cashForecastOn(forecast, () => null).months[0]!.report).toBe(report);
});
