/* What Actual shows for one choice of department (owner 2026-12-21), with made-up figures. Pinned: before how the lines
   are split is read, All departments shows the company's very figures it shows after; which of a line's two boxes holds
   what is typed; what a line's figure says on hover, typed or not, for a department or the company, to someone who may
   type and to someone who may not; the same for a supplier's figure under a purchase line, and in the panel it opens;
   the same again in a month gone by (owner 2026-12-23), where an emptied box goes back to the forecast kept; how a
   supplier's rebates come to the line they are on, and the sales of a month switched off whose places' sales are
   typed on Performance (owner 2026-12-28). */
import { describe, expect, test } from 'vitest';
import { effectiveForecast, type AutoInputs, type MonthRebate } from '../../vendor/shared/forecast-auto';
import type { DepartmentShares } from '../../vendor/shared/forecast-departments';
import type { ForecastAccount, SupplierFigure, SupplierPurchases } from '../../vendor/shared/forecast-pnl';
import {
  actualByDepartment, companyAlone, fmtBp, keptAt, lineBoxes, lineTitle, pastSupplierTitle, pastTitle, supplierHow, supplierTitle, windowName, workedOut, workedSales, type ActualLine,
} from './forecastActualView';
import { viewOf } from './forecastPerformanceView';

const SALES: ForecastAccount = { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' };
const GOODS: ForecastAccount = { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true };
const SALARY: ForecastAccount = { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' };
const ACCOUNTS = [SALES, GOODS, SALARY];
const WINDOW = ['2026-09', '2026-10', '2026-11'];
const SHARES: DepartmentShares = {
  months: WINDOW, columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }], selling: 'showroom', service: [], places: null,
  lines: { '900-S001': { showroom: 100, ga: 300 } }, homes: { '500-0003': 'showroom', '601-0003': 'showroom', '900-S001': 'ga' },
  between: [{ id: 'charge:ga', label: 'G&A share', payer: 'showroom', payee: 'ga', bp: 500, averageSen: 0 }],
};
const BY_PLACE: DepartmentShares = {
  ...SHARES,
  places: {
    sell: ['exhibition', '11'], fairs: 'exhibition', others: 'others', department: 'showroom', homes: {}, lines: { '500-0003': { 11: 1 }, '900-S001': { 11: 60, others: 40 } },
    columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: '11', label: 'North' }, { key: 'others', label: 'Others' }], sold: { typed: {}, averages: {}, books: {} },
  },
};
const INPUTS: AutoInputs = {
  current: '2026-12', remainingFraction: 1, window: WINDOW, horizon: ['2026-12'],
  history: { revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 1 }], ordersByMonth: { '2026-09': 1 }, poolOwedAtStart: {}, lagSen: {}, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 } },
  newOrders: { '2026-12': 10_000 }, newOrdersFrom: 'average', typedSales: {}, profile: { salesWeights: { '500-0003': 1 }, bp: { '601-0003': 5250 }, averageSen: { '900-S001': 400 }, rebates: [] },
};
const PURCHASES: SupplierPurchases = { months: WINDOW, lines: { '601-0003': { 'sup-a': { '2026-09': 100_000, '2026-11': 200_000 }, 'sup-b': { '2026-10': 100_000 } } } };
const TYPED = { grid: { '2027-01': { '500-0003': { amtSen: 9_000 }, '601-0003': { bp: 5000 } } }, sup: { '2026-12': { '601-0003': { other: { amtSen: 100 } } } }, departments: {} };
const base = effectiveForecast(TYPED.grid, {}, {}, INPUTS, ACCOUNTS, TYPED.sup, PURCHASES);

test('All departments is the same before and after how the lines are split is read', () => {
  const months = ['2026-12', '2027-01'];
  const split = actualByDepartment(months, base, TYPED, INPUTS, ACCOUNTS, PURCHASES, SHARES);
  for (const m of months) {
    expect(companyAlone(m, base, TYPED, ACCOUNTS, PURCHASES), m).toEqual({ ...viewOf(split.months[m]!, 'all'), baseSen: 0 });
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

  const workedAt = workedOut(10_000, 10_000, INPUTS.profile, [], WINDOW, ACCOUNTS);
  test('worked out: a sales line’s part of the sales, a share of them, an average, or nothing', () => {
    expect(ACCOUNTS.map(workedAt)).toEqual([
      { sen: 10_000, how: 'Its part of the sales worked out above, as the books split them over Sep 2026 – Nov 2026.' },
      { sen: 5_250, how: "52.5% of the month's sales, as over Sep 2026 – Nov 2026." },
      { sen: 400, how: 'Its monthly average over Sep 2026 – Nov 2026.' },
    ]);
    expect(workedAt({ ...SALARY, code: '900-X001' })).toEqual({ sen: 0, how: 'Its monthly average over Sep 2026 – Nov 2026.' });
  });

  /* Owner 2026-12-28: a showrooms company's month switched off takes its sales from what is typed for its places. */
  test('a month switched off whose places’ sales are typed: its sales lines alone are worked out, by those sales', () => {
    const BEDDING = { ...SALES, code: '500-0001' };
    const at = workedSales(10_000, { '500-0003': 60_000, '500-0001': 20_000 }, [BEDDING, ...ACCOUNTS]);
    const how = "Its part of the sales worked out above, by the products' sales typed on Performance.";
    expect([SALES, BEDDING, { ...SALES, code: '509-0000' }].map(at)).toEqual([{ sen: 7_500, how }, { sen: 2_500, how }, { sen: 0, how }]);
    expect([GOODS, SALARY].map(at)).toEqual([null, null]);
  });

  /* Owner 2026-12-28. */
  test('a supplier’s rebates: what each is given on this month, the line’s other bookings beside them; nothing bought, a tier not reached', () => {
    const SPONSOR: ForecastAccount = { code: '591-0000', name: 'SPONSORSHIP', section: 'OTHER INCOMES', type: 'INCOME' };
    const rebate: MonthRebate = {
      supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: [{ fromSen: 300_000, bp: 200 }], sponsorOnBp: 9000, salesOnBp: 8000, supplierId: 'sup-r', account: SPONSOR.code, goods: [GOODS.code],
      goodsSen: 500_000, sponsorBaseSen: 450_000, sponsorSen: 54_000, salesBaseSen: 400_000, salesBp: 200, salesSen: 8_000, on: GOODS.code, lineSen: 62_000,
    };
    const at = (over: Partial<MonthRebate>, averageSen = 0) =>
      workedOut(10_000, 10_000, { ...INPUTS.profile, averageSen: { [SPONSOR.code]: averageSen } }, [{ ...rebate, ...over }], WINDOW, ACCOUNTS)(SPONSOR);
    const goods = 'REBATE CO, on the 5,000.00 of goods bought from it this month, accessories apart: sponsor rebate 12% of 4,500.00, 540.00; ';
    const given = ' What each is given on is its share of those goods over Sep 2026 – Nov 2026.';
    expect(at({})).toEqual({ sen: 62_000, how: `${goods}sales rebate 2% of 4,000.00, 80.00.${given}` });
    expect(at({ lineSen: 72_000 }, 10_000).how).toBe(`${goods}sales rebate 2% of 4,000.00, 80.00.${given} The line's other bookings add 100.00, their monthly average over Sep 2026 – Nov 2026.`);
    expect(at({ salesBp: 0, salesSen: 0 }).how).toBe(`${goods}no sales rebate on 4,000.00.${given}`);
    expect(at({ goodsSen: 0, lineSen: 0 })).toEqual({ sen: 0, how: 'REBATE CO: nothing is bought from it this month, so no rebate.' });
  });

  const says = (over: Partial<Parameters<typeof lineTitle>[0]>) =>
    lineTitle({ line: line({}), account: SALARY, dept: 'all', cell: null, cells: {}, columns: SHARES.columns, companySen: 0, worked: null, bySales: false, shares: SHARES, canType: true, ...over });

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

  /* Owner 2026-12-29: 「Actual forecast 没有each showroom」. */
  test('for a place: its sales by its own orders, its goods by what it sells of them, any other line by what each place had of it, or whose the account is', () => {
    const at = (over: Partial<Parameters<typeof lineTitle>[0]>) => says({ dept: '11', shares: BY_PLACE, companySen: 533, ...over });
    const ORDERS = "Its part of the company's 5.33, by its own orders: the deposits of its new ones, as typed for it on Performance or at their 3-month average, and what its earlier ones still owe.";
    const OVER = 'over Sep 2026 – Nov 2026';
    expect(at({ account: SALES, bySales: true })).toBe(ORDERS);
    expect(at({ account: SALES })).toBe(`Its part of the company's 5.33, by what each place had of the line ${OVER}.`);
    expect(at({ account: { ...GOODS, basis: ['500-0003'] } })).toBe("Its part of the company's 5.33, by its own sales of the product.");
    expect([at({}), at({ dept: 'others' })]).toEqual(Array(2).fill(`Its part of the company's 5.33, by what each place had of the line ${OVER}.`));
    expect(at({ account: GOODS })).toBe(`Its part of the company's 5.33, as nothing was booked on it for any place ${OVER}: it goes to the showroom Finance keeps the account to, else to Others.`);
    expect(at({ dept: 'ga' })).toBe(`Its part of the company's 5.33, as the Department P&L's Actual split the line ${OVER}.`);
    expect(says({ worked: workedAt(SALARY), line: line({ typed: 'amount', systemSen: 500 }), cells: { 11: { amtSen: 1 } }, columns: [...BY_PLACE.places!.columns, ...SHARES.columns], shares: BY_PLACE })).toBe("Typed for North. The system's figure is 5.00. Empty the box to go back to it.");
  });
});

/* Owner 2026-12-21, asked whether the suppliers should fill in by the last 3 months' purchases: 「要，自动填」. */
describe('a supplier’s figure under a purchase line', () => {
  const figure = (over: Partial<SupplierFigure>): SupplierFigure => ({ supplierId: 'sup-a', amountSen: 300, bp: 30, keyed: 'share', shareSen: 300, ...over });
  const at = (over: Partial<SupplierFigure>, all = true, canType = true) => ({ figure: figure(over), code: '601-0003', purchases: PURCHASES, all, canType });
  const PART = 'Its part of the line: 75.0% of what was bought on it over Sep 2026 – Nov 2026 (3,000.00 of 4,000.00).';

  test('on hover: its part and what that is of; typed, what it goes back to, or that there is nothing to go back to', () => {
    expect(supplierTitle(at({}))).toBe(`${PART} Type RM or % to replace it.`);
    expect(supplierTitle(at({}, true, false))).toBe(PART);
    expect(supplierTitle(at({ keyed: 'amount', amountSen: 500 }))).toBe('Typed. Its part, by what was bought over Sep 2026 – Nov 2026, is 3.00. Empty the box to go back to it.');
    expect(supplierTitle(at({ keyed: 'amount', amountSen: 500 }, true, false))).toBe('Typed. Its part, by what was bought over Sep 2026 – Nov 2026, is 3.00.');
    expect(supplierTitle(at({ keyed: 'percent', shareSen: 0 }))).toBe('Typed. Empty the box to take it off.');
    expect(supplierTitle({ ...at({}), figure: undefined })).toBeNull();
  });

  test('on a department’s page, where no supplier is typed', () => {
    expect(supplierTitle(at({}, false, false))).toBe(PART);
    expect(supplierTitle(at({ keyed: 'amount' }, false, false))).toBe('Its part of what is typed for the supplier on All departments.');
  });

  test('in the panel it opens: what was bought from it month by month, or how it was typed', () => {
    const how = (over: Partial<SupplierFigure>, all = true) => supplierHow({ figure: figure(over), code: '601-0003', purchases: PURCHASES, all });
    expect(how({})).toBe(`${PART} Sep 2026 1,000.00, Oct 2026 0.00, Nov 2026 2,000.00.`);
    expect([how({ keyed: 'percent', bp: 1250 }), how({ keyed: 'amount' }), how({ keyed: 'amount' }, false)]).toEqual(['Typed as 12.5%.', 'Typed.', 'Typed on All departments.']);
  });
});

/* Owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」 to typing them. */
describe('a month gone by', () => {
  const kept = actualByDepartment(['2026-12'], base, { ...TYPED, sup: {} }, INPUTS, ACCOUNTS, PURCHASES, SHARES).months['2026-12']!;
  const at = { accounts: ACCOUNTS, follows: new Set(['601-0003']), shares: SHARES, purchases: PURCHASES };

  test('what a line goes back to: as kept, one that follows the sales at its share of the ones the month counts now', () => {
    const back = (salesSen: number) => ['500-0003', '601-0003', '900-S001', '900-X001'].map(keptAt(kept, salesSen, at));
    expect(back(10_000)).toEqual([10_000, 5_250, 400, 0]);
    expect(back(20_000)).toEqual([10_000, 10_500, 400, 0]);
  });

  const line = (over: Partial<ActualLine>): ActualLine => ({
    code: '900-S001', name: 'SALARY', section: 'EXPENSES', block: 'expenses', amountSen: 400, bp: 40, basisSen: 100_000, keyed: 'amount', bySupplier: [], typed: null, systemSen: 400, ...over,
  });
  const says = (over: Partial<Parameters<typeof pastTitle>[0]>) =>
    pastTitle({ line: line({}), dept: 'all', cell: null, cells: {}, columns: SHARES.columns, companySen: 533, shares: SHARES, keptSen: 400, backSen: 400, how: 'Kept that day.', apart: false, canType: true, ...over });

  test('a line says how it came to be, that it follows the sales typed, or that it is typed and what it goes back to', () => {
    const own = { typed: 'amount' as const, systemSen: 500 };
    expect(says({})).toBe('Kept that day.');
    expect(says({ line: line({ amountSen: 800 }) })).toBe('It follows the sales typed on this month, at the share of them it had. The forecast kept had 4.00.');
    expect([says({ cell: { amtSen: 400 } }), says({ cell: { amtSen: 400 }, canType: false })]).toEqual(['Typed. Empty the box to go back to 4.00.', 'Typed, over 4.00.']);
    expect([says({ cell: { bp: 1 }, backSen: 0 }), says({ cell: { bp: 1 }, backSen: 0, canType: false })]).toEqual(['Typed. Empty the box to take it off.', 'Typed.']);
    expect(says({ line: line(own), cells: { ga: { amtSen: 1 }, showroom: { bp: 2 } } })).toBe('Typed for Showroom, G&A. Empty the box to go back to 5.00.');
    expect(says({ line: line(own), cells: { ga: { amtSen: 1 } }, cell: { amtSen: 500 } })).toBe('Typed for G&A, over the 5.00 typed for the company. Empty the box to take both off.');
    expect(says({ dept: 'ga' })).toBe("Its part of the company's 5.33, split as in the forecast kept.");
    expect(says({ dept: 'ga', line: line(own) })).toBe('Typed. Empty the box to go back to 5.00.');
    expect(says({ line: undefined })).toBeNull();
    const APART = 'The forecast kept has the showrooms and Exhibition as one: each has its usual share of it here, as over Sep 2026 – Nov 2026.';
    expect([says({ dept: '11', shares: BY_PLACE, apart: true }), says({ dept: '11', shares: BY_PLACE }), says({ dept: 'ga', shares: BY_PLACE, apart: true })])
      .toEqual([`Its part of the company's 5.33. ${APART}`, ...Array(2).fill("Its part of the company's 5.33, split as in the forecast kept.")]);
  });

  test('a supplier’s figure under a purchase line', () => {
    const figure = (over: Partial<SupplierFigure>): SupplierFigure => ({ supplierId: 'sup-a', amountSen: 300, bp: 30, keyed: 'share', shareSen: 300, ...over });
    const supplier = (over: Partial<SupplierFigure>, all = true, canType = true) => pastSupplierTitle({ figure: figure(over), all, canType });
    expect([supplier({}), supplier({}, true, false)]).toEqual(['Its part of the line, shared out as in the forecast kept. Type RM or % to replace it.', 'Its part of the line, shared out as in the forecast kept.']);
    expect([supplier({ keyed: 'amount' }), supplier({ keyed: 'amount', shareSen: 0 })]).toEqual(['Typed. Empty the box to go back to 3.00.', 'Typed. Empty the box to take it off.']);
    expect(supplier({ keyed: 'amount' }, false, false)).toBe('Its part of what is typed for the supplier on All departments.');
    expect(pastSupplierTitle({ figure: undefined, all: true, canType: true })).toBeNull();
  });
});
