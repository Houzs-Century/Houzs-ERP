/* What Actual shows for one choice of department (owner 2026-12-21), with made-up figures. Pinned: before how the lines
   are split is read, All departments shows the company's very figures it shows after; which of a line's two boxes holds
   what is typed; what a line's figure says on hover, typed or not, for a department or the company, to someone who may
   type and to someone who may not. */
import { describe, expect, test } from 'vitest';
import { effectiveForecast, type AutoInputs } from '../../vendor/shared/forecast-auto';
import type { DepartmentShares } from '../../vendor/shared/forecast-departments';
import type { ForecastAccount } from '../../vendor/shared/forecast-pnl';
import { actualByDepartment, companyAlone, fmtBp, lineBoxes, lineTitle, windowName, workedOut, type ActualLine } from './forecastActualView';
import { viewOf } from './forecastPerformanceView';

const SALES: ForecastAccount = { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' };
const GOODS: ForecastAccount = { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true };
const SALARY: ForecastAccount = { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' };
const ACCOUNTS = [SALES, GOODS, SALARY];
const WINDOW = ['2026-09', '2026-10', '2026-11'];
const SHARES: DepartmentShares = {
  months: WINDOW, columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }], selling: 'showroom', service: [],
  lines: { '900-S001': { showroom: 100, ga: 300 } }, homes: { '500-0003': 'showroom', '601-0003': 'showroom', '900-S001': 'ga' },
  between: [{ id: 'charge:ga', label: 'G&A share', payer: 'showroom', payee: 'ga', bp: 500, averageSen: 0 }],
};
const INPUTS: AutoInputs = {
  current: '2026-12', remainingFraction: 1, window: WINDOW, horizon: ['2026-12'],
  history: { revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 1 }], ordersByMonth: { '2026-09': 1 }, poolOwedAtStart: {}, lagSen: {}, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 } },
  newOrders: { '2026-12': 10_000 }, newOrdersFrom: 'average', profile: { salesWeights: { '500-0003': 1 }, bp: { '601-0003': 5250 }, averageSen: { '900-S001': 400 } },
};
const TYPED = { grid: { '2027-01': { '500-0003': { amtSen: 9_000 }, '601-0003': { bp: 5000 } } }, sup: { '2026-12': { '601-0003': { other: { amtSen: 100 } } } }, departments: {} };
const base = effectiveForecast(TYPED.grid, {}, {}, INPUTS, ACCOUNTS);

test('All departments is the same before and after how the lines are split is read', () => {
  const months = ['2026-12', '2027-01'];
  const split = actualByDepartment(months, base, TYPED, INPUTS, ACCOUNTS, SHARES);
  for (const m of months) {
    const { salesSen, lines, between, totals } = viewOf(split.months[m]!, 'all');
    expect(companyAlone(m, base, TYPED, ACCOUNTS), m).toEqual({ salesSen, lines, between, totals });
  }
  expect(split.timedSales).toEqual(base.timedSales);
  expect(split.timedSales).toHaveProperty('2026-12');
  expect(viewOf(split.months['2026-12']!, 'ga').totals).toMatchObject({ expensesSen: 300, betweenSen: 500, netProfitSen: 200 });
});

describe('a line’s two boxes', () => {
  const line = (over: Partial<ActualLine>): ActualLine => ({
    code: '900-S001', name: 'SALARY', section: 'EXPENSES', block: 'expenses', amountSen: 400, bp: 40, basisSen: 100_000, keyed: 'amount', bySupplier: [], typed: null, systemSen: 400, ...over,
  });

  test('the one typed holds it, the other shows what it implies; typed both ways, both hold it; nothing typed, both show the figure', () => {
    const shown = { shownSen: 400, shownBp: 40 };
    expect(lineBoxes(line({}), { amtSen: 400 })).toEqual({ typed: 'amount', amountSen: 400, bp: null, ...shown });
    expect(lineBoxes(line({}), { bp: 40 })).toEqual({ typed: 'percent', amountSen: null, bp: 40, ...shown });
    expect(lineBoxes(line({ typed: 'percent' }), null)).toEqual({ typed: 'percent', amountSen: null, bp: 40, ...shown });
    expect(lineBoxes(line({ typed: 'mixed' }), { amtSen: 1 })).toEqual({ typed: 'mixed', amountSen: 400, bp: 40, ...shown });
    expect(lineBoxes(line({}), null)).toEqual({ typed: null, amountSen: null, bp: null, ...shown });
    expect(lineBoxes(undefined, null)).toEqual({ typed: null, amountSen: null, bp: null, shownSen: null, shownBp: null });
  });

  test('a % as it is written, and the months averaged', () => {
    expect([1250, 1200, 5, 0, -350].map(fmtBp)).toEqual(['12.5', '12', '0.05', '0', '-3.5']);
    expect([windowName(WINDOW), windowName([])]).toEqual(['Sep 2026 – Nov 2026', 'the 3 whole months before this one']);
  });

  const workedAt = workedOut(10_000, 10_000, INPUTS.profile, WINDOW, ACCOUNTS);
  test('worked out: a sales line’s part of the sales, a share of them, an average, or nothing', () => {
    expect(ACCOUNTS.map(workedAt)).toEqual([
      { sen: 10_000, how: 'Its part of the sales worked out above, as the books split them over Sep 2026 – Nov 2026.' },
      { sen: 5_250, how: "52.5% of the month's sales, as over Sep 2026 – Nov 2026." },
      { sen: 400, how: 'Its monthly average over Sep 2026 – Nov 2026.' },
    ]);
    expect(workedAt({ ...SALARY, code: '900-X001' })).toEqual({ sen: 0, how: 'Its monthly average over Sep 2026 – Nov 2026.' });
  });

  const says = (over: Partial<Parameters<typeof lineTitle>[0]>) =>
    lineTitle({ line: line({}), account: SALARY, dept: 'all', cell: null, cells: {}, companySen: 0, worked: null, shares: SHARES, canType: true, ...over });

  test('for the company: where it comes from, typed, typed for departments, both', () => {
    const worked = workedAt(SALARY);
    const own = { typed: 'amount' as const, systemSen: 500 };
    const cells = { ga: { amtSen: 1 }, showroom: { bp: 2 } };
    expect(says({ worked })).toBe('Its monthly average over Sep 2026 – Nov 2026.');
    expect(says({ worked, cell: { amtSen: 400 } })).toBe("Typed. The system's figure is 4.00. Empty the box to go back to it.");
    expect(says({ worked, cell: { amtSen: 400 }, canType: false })).toBe("Typed. The system's figure is 4.00.");
    expect(says({ worked: workedAt(SALES), account: SALES, cell: { amtSen: 400 } })).toBe("Typed. The system's figure is 100.00. Empty the month's sales lines to go back to it.");
    expect(says({ worked, line: line(own), cells })).toBe("Typed for Showroom, G&A. The system's figure is 5.00. Empty the box to go back to it.");
    expect(says({ line: line(own), cells: { ga: { amtSen: 1 } } })).toBe('Typed for G&A. Empty the box to take it off.');
    expect(says({ line: line(own), cells: { ga: { amtSen: 1 } }, cell: { amtSen: 500 } })).toBe('Typed for G&A, over the 5.00 typed for the company. Empty the box to take both off.');
    expect(says({ line: line(own), cells: { ga: { amtSen: 1 } }, cell: { amtSen: 500 }, canType: false })).toBe('Typed for G&A, over the 5.00 typed for the company.');
    expect([says({ cell: { amtSen: 400 } }), says({ line: undefined, worked })]).toEqual([null, null]);
  });

  test('for a department: its part of the company’s, all of it where nothing was booked, or typed', () => {
    expect(says({ dept: 'ga', companySen: 533 })).toBe("Its part of the company's 5.33, as the Department P&L's Actual split the line over Sep 2026 – Nov 2026.");
    expect(says({ dept: 'showroom', account: GOODS, companySen: 533 })).toBe("All of the company's: nothing was booked on the line over Sep 2026 – Nov 2026, so it goes to its own department.");
    expect(says({ dept: 'ga', line: line({ typed: 'percent', systemSen: 300 }) })).toBe("Typed. Its part of the company's figure is 3.00. Empty the box to go back to it.");
  });
});
