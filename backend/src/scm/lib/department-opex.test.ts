/* Operating and logistics in Performance at a rate (owner 2026-12-29: 「应该不是用actual的吧，应该是用percentage的16%， above
   400k 14%」). Pinned, with made-up accounts: which accounts the rate stands in for — its own, the ones Finance names with every
   account under them, less those the chart gives another department; that a company with an Operation department has no such
   rule; the month's rate by what the company sold, exactly the amount still the first; the line's words and its working. */
import { describe, expect, test } from 'vitest';
import type { PerformanceSettings } from '../../acc/performance-pnl';
import { chargesOpex, opexRateBp } from '../shared/opex-rate';
import { coveredBeside, deptOpexOf, opexRates, opexRuleOf, opexTermsOf, opexWorking } from './department-opex';
import type { DepartmentPlan } from './department-rows';

const at = (account_code: string, parent_code: string | null, over: { logistics_row?: string; department_row?: string } = {}) =>
  ({ account_code, parent_code, logistics_row: null, department_row: null, ...over });
const CHART = [
  at('900-O001', null, { department_row: 'operation' }), at('900-T004', null), at('900-T005', '900-T004', { logistics_row: 'outsource_pg' }), at('900-T006', '900-T004', { department_row: 'op_rental_kl' }),
  at('900-T007', '900-T006'), at('900-T030', '900-T004', { department_row: 'exhibition' }), at('900-T008', null, { department_row: 'ga' }),
];
const SET: PerformanceSettings = { rateBp: 1_600, account: '900-O001', also: ['900-T004'], above: { sen: 40_000_000, bp: 1_400 } };
const shop: DepartmentPlan = { departments: ['showroom', 'ga'], selling: 'showroom', folds: {} };
const rule = (over: Partial<PerformanceSettings> = {}) => opexRuleOf({ ...SET, ...over }, shop, CHART)!;

describe('the accounts it stands in for', () => {
  test('its own and the ones named with all under them, less what the chart gives another department', () => {
    expect([...coveredBeside(SET, CHART)].sort()).toEqual(['900-T004', '900-T005', '900-T006', '900-T007']);
    expect([...rule().codes].sort()).toEqual(['900-O001', '900-T004', '900-T005', '900-T006', '900-T007']);
    expect([...coveredBeside({ also: [] }, CHART), ...coveredBeside({ also: ['900-T008'] }, CHART)]).toEqual([]);
  });

  test('a company with an Operation department charges by its own rates', () => {
    expect(opexRuleOf(SET, { departments: ['exhibition', 'operation', 'ga'], selling: 'exhibition', folds: {} }, CHART)).toBeNull();
  });
});

describe('the rate of a month', () => {
  test('goes by what the whole company sold: up to the amount the first, above it the second for all of it', () => {
    expect([0, 39_999_999, 40_000_000, 40_000_001, 90_000_000].map((sen) => opexRateBp(SET, sen))).toEqual([1_600, 1_600, 1_600, 1_400, 1_400]);
    expect(opexRateBp({ rateBp: 1_600, above: null }, 90_000_000)).toBe(1_600);
    expect([...opexRates(SET, new Map([['2026-10', 12_000_000], ['2026-11', 52_000_000]]))]).toEqual([['2026-10', 1_600], ['2026-11', 1_400]]);
  });

  test('0% and no second rate charges nothing: the bills stand as booked', () => {
    expect([{ rateBp: 0, above: null }, { rateBp: 1, above: null }, { rateBp: 0, above: { sen: 1, bp: 1_400 } }].map(chargesOpex)).toEqual([false, true, true]);
    expect([opexTermsOf(rule()), opexTermsOf(rule({ rateBp: 0, above: null }))])
      .toEqual([{ code: '900-O001', covers: ['900-T004', '900-T005', '900-T006', '900-T007'], rateBp: 1_600, above: { sen: 40_000_000, bp: 1_400 } }, null]);
    expect(deptOpexOf(rule({ rateBp: 0, above: null }), [{ month: '2026-10', opex: 0 }])).toBeNull();
  });
});

describe('its words', () => {
  test('the line names both rates in every column and month alike, with what the column pays', () => {
    const paid = [{ month: '2026-10', opex: 1_920_000 }, { month: '2026-11', opex: 7_280_000 }];
    expect(deptOpexOf(rule(), paid)).toMatchObject({
      code: '900-O001', name: 'Operating & logistics', label: 'Operating & logistics — 16%, above 400k 14%', cells: { '2026-10': 1_920_000, '2026-11': 7_280_000 },
    });
    expect(deptOpexOf(rule({ rateBp: 1_625, above: null }), [])).toMatchObject({ label: 'Operating & logistics — 16.25%', cells: {} });
    expect(deptOpexOf(rule({ above: { sen: 40_000_050, bp: 1_400 } }), [])!.label).toBe('Operating & logistics — 16%, above RM 400,000.50 14%');
  });

  test("a month's working says its rate, the sales it is of and, at the second rate, why", () => {
    expect(opexWorking(SET, 1_000_000, 12_000_000)).toBe('16% of sales excluding service, RM 10,000.00');
    expect(opexWorking(SET, 1_000_000, 52_000_000)).toBe('14% of sales excluding service, RM 10,000.00 (the company sold RM 520,000.00 that month, above RM 400,000)');
  });
});
