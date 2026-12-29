/* What the departments charge each other (owner 2026-11-25). Figures are made up.
     • the rates, each of the selling department's sales excluding service, every month;
     • a company pays only the departments it has: Logistics only through Operation;
     • merchandise in Performance only;
     • operating and logistics at the rate each month is given, none where it has none (owner 2026-12-29);
     • the stored accounts, checked; the service group's sales accounts, the shared
       returns account left in. */

import { describe, expect, test } from 'vitest';
import { chargesOf, parseChargeAccounts, serviceAccountsOf } from './department-charges';

const rates = { gaBp: 500, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 200 };
const all = { ga: true, operation: true, logistics: true, setupDismantle: true };
const base = new Map([['2026-09', 1_000_000], ['2026-10', 333]]);
const none = new Map<string, number>();

describe('the charges, month by month', () => {
  test('each rate of the month\'s sales excluding service, rounded to the sen', () => {
    const [sep, oct] = chargesOf({ months: ['2026-09', '2026-10'], base, rates, payees: all, basis: 'performance', opexBp: new Map([['2026-09', 1_400], ['2026-10', 1_600]]) });
    expect(sep).toEqual({ month: '2026-09', baseSen: 1_000_000, ga: 50_000, operation: 70_000, logistics: 30_000, setupDismantle: 10_000, merchandise: 20_000, opex: 140_000 });
    expect(oct).toEqual({ month: '2026-10', baseSen: 333, ga: 17, operation: 23, logistics: 10, setupDismantle: 3, merchandise: 7, opex: 53 });
  });

  test('Actual has no merchandise; a month with no sales charges nothing', () => {
    const [sep, nov] = chargesOf({ months: ['2026-09', '2026-11'], base, rates, payees: all, basis: 'actual', opexBp: none });
    expect([sep!.merchandise, sep!.opex]).toEqual([0, 0]);
    expect(nov).toEqual({ month: '2026-11', baseSen: 0, ga: 0, operation: 0, logistics: 0, setupDismantle: 0, merchandise: 0, opex: 0 });
  });

  test('a company pays only the departments it has; Logistics only through Operation', () => {
    const [ga] = chargesOf({ months: ['2026-09'], base, rates, payees: { ga: true, operation: false, logistics: false, setupDismantle: false }, basis: 'actual', opexBp: none });
    expect(ga).toMatchObject({ ga: 50_000, operation: 0, logistics: 0, setupDismantle: 0 });
    const [noOp] = chargesOf({ months: ['2026-09'], base, rates, payees: { ga: true, operation: false, logistics: true, setupDismantle: true }, basis: 'actual', opexBp: none });
    expect(noOp).toMatchObject({ operation: 0, logistics: 0, setupDismantle: 10_000 });
  });
});

describe('what the company keeps', () => {
  test('the stored accounts, checked: codes trimmed, upper-cased, once each; a bad rate is none', () => {
    expect(parseChargeAccounts({ merchandiseBp: 200, merchandise: [' 900-t009 ', '900-T009'], setupDismantle: ['900-T030', null, ''] }))
      .toEqual({ merchandiseBp: 200, merchandise: ['900-T009'], setupDismantle: ['900-T030'] });
    expect(parseChargeAccounts({ merchandiseBp: 2.5 })).toEqual({ merchandiseBp: 0, merchandise: [], setupDismantle: [] });
    expect(parseChargeAccounts(null)).toEqual({ merchandiseBp: 0, merchandise: [], setupDismantle: [] });
  });

  test("the service group's sales accounts; the returns account every group shares stays in", () => {
    expect([...serviceAccountsOf([
      { group_code: 'BEDFRAME', sales_account: '500-0001', sales_return_account: '510-0000' },
      { group_code: 'SERVICE', sales_account: '503-0000', sales_return_account: '510-0000' },
      { group_code: 'SOFA', sales_account: '500-0003', sales_return_account: '510-0000' },
    ])]).toEqual(['503-0000']);
  });
});
