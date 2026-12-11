/* The Forecast P&L's Performance view by department (owner 2026-12-11). Pinned, made-up
   figures: the choices are All departments then each department with anything in any month,
   in the columns' order (the no-department column the server always sends left out when
   empty); one department's month is its own part, a month it has nothing in is all zero; with
   no departments read the company stands alone. The page is ForecastPnl.test.tsx. */
import { describe, expect, test } from 'vitest';
import type { FairMonth, ForecastAccount, ForecastDepartments } from '../../vendor/shared/forecast-pnl';
import { ALL_DEPARTMENTS, departmentChoices, departmentMonths, viewOf } from './forecastPerformanceView';

const ACCOUNTS: ForecastAccount[] = [
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'x' },
  { code: '900-W001', name: 'WAREHOUSE RENT', section: 'EXPENSES', type: 'x' },
];
const DEPTS: ForecastDepartments = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department' }],
  selling: 'exhibition',
  setupDismantle: null,
  lines: { '900-W001': { operation: 300_000 } },
  homes: { '900-S001': 'ga' },
  figures: [],
  between: [],
};
const FAIRS: FairMonth[] = [{ month: '2026-12', events: 1, estimated: 0, amounts: { sales: 1_000_000 } }];

describe('the departments of the Performance view', () => {
  const months = departmentMonths(['2026-12', '2027-01'], { '2027-01': { '900-S001': { amtSen: 50_000 } } }, {}, ACCOUNTS, FAIRS, new Set(), DEPTS);

  test('All departments, then each department with anything in any month, in the columns’ order', () => {
    expect(departmentChoices(Object.values(months))).toEqual([
      { value: ALL_DEPARTMENTS, label: 'All departments' },
      { value: 'exhibition', label: 'Exhibition' },
      { value: 'operation', label: 'Operation' },
      { value: 'ga', label: 'G&A' },
    ]);
  });

  test("a department's month is its own part; the company's sales stay what each % is of", () => {
    const dec = viewOf(months['2026-12']!, 'ga');
    expect(dec.lines).toEqual([]);
    expect(dec.salesSen).toBe(1_000_000);
    const jan = viewOf(months['2027-01']!, 'ga');
    expect(jan.lines.map((l) => [l.code, l.amountSen])).toEqual([['900-S001', 50_000]]);
    expect(jan.totals.netProfitSen).toBe(-50_000);
    expect(viewOf(months['2027-01']!, 'operation').lines.map((l) => [l.code, l.amountSen, l.keyed])).toEqual([['900-W001', 300_000, 'average']]);
  });

  test('All departments is the company: no charges between departments', () => {
    const all = viewOf(months['2026-12']!, ALL_DEPARTMENTS);
    expect(all.between).toEqual([]);
    expect(all.totals).toMatchObject({ tradingIncomeSen: 1_000_000, expensesSen: 300_000, betweenSen: 0, netProfitSen: 700_000 });
  });

  test('a department with no column in a month is all zero there', () => {
    const v = viewOf(months['2026-12']!, 'logistics');
    expect(v.fairs.every((x) => x.amountSen === 0)).toBe(true);
    expect(v.totals.netProfitSen).toBe(0);
  });

  test('no departments read: the company alone, no choice but All departments', () => {
    const alone = departmentMonths(['2026-12'], {}, {}, ACCOUNTS, FAIRS, new Set(), null);
    expect(alone['2026-12']!.departments).toEqual([]);
    expect(alone['2026-12']!.total.lines).toEqual([]);
    expect(departmentChoices(Object.values(alone))).toEqual([{ value: ALL_DEPARTMENTS, label: 'All departments' }]);
  });
});
