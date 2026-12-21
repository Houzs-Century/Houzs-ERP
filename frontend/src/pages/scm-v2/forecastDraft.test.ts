/* What is typed on the Forecast P&L's Actual until Save (owner 2026-12-21, by department). Pinned: a figure typed on a
   department is that department's, on All departments the company's in place of theirs on that line that month; emptied,
   nothing is left behind; a month added carries every %, cleared it loses everything; Save sends every month with
   anything typed, a department's alone too. The page is ForecastActualDepartments.test.tsx. */
import { describe, expect, test } from 'vitest';
import { draftOf, draftToSave, hasFigures, onGrid, sameDraft, typedIn, withAuto, withCellUnder, withDriver, withLineTyped, withMonthAdded, withoutMonth, type ForecastDraft } from './forecastDraft';

const EMPTY: ForecastDraft = { grid: {}, sup: {}, departments: {}, drivers: {}, autoFill: {} };
const FULL: ForecastDraft = {
  grid: { '2026-12': { '900-S001': { amtSen: 100 }, '900-A001': { bp: 50 } } },
  sup: { '2026-12': { '601-0003': { 'sup-a': { bp: 1000 }, other: { amtSen: 7 } } } },
  departments: { '2026-12': { '900-S001': { ga: { amtSen: 5 }, operation: { bp: 20 } }, '900-A001': { ga: { bp: 10 } } }, '2027-01': { '900-S001': { ga: { amtSen: 6 } } } },
  drivers: { '2026-12': { newOrdersSen: 9, depositBp: null, undatedBp: null } },
  autoFill: { '2026-12': false },
};

describe('a line typed over', () => {
  test('on a department: that department alone; emptied, the line and the month go with it', () => {
    const one = withLineTyped(EMPTY, '2026-12', '900-S001', 'ga', { amtSen: 5 });
    expect(one).toEqual({ ...EMPTY, departments: { '2026-12': { '900-S001': { ga: { amtSen: 5 } } } } });
    const two = withLineTyped(one, '2026-12', '900-S001', 'operation', { bp: 20 });
    expect(two.departments).toEqual({ '2026-12': { '900-S001': { ga: { amtSen: 5 }, operation: { bp: 20 } } } });
    expect(withLineTyped(two, '2026-12', '900-S001', 'ga', null).departments).toEqual({ '2026-12': { '900-S001': { operation: { bp: 20 } } } });
    expect(withLineTyped(one, '2026-12', '900-S001', 'ga', null)).toEqual(EMPTY);
    expect(EMPTY.departments).toEqual({});
  });

  test('on All departments: the company’s, in place of the departments’ on that line that month alone; emptied, both go', () => {
    const typed = withLineTyped(FULL, '2026-12', '900-S001', 'all', { bp: 300 });
    expect(typed.grid['2026-12']).toEqual({ '900-S001': { bp: 300 }, '900-A001': { bp: 50 } });
    expect(typed.departments).toEqual({ '2026-12': { '900-A001': { ga: { bp: 10 } } }, '2027-01': { '900-S001': { ga: { amtSen: 6 } } } });
    const emptied = withLineTyped(FULL, '2026-12', '900-S001', 'all', null);
    expect(emptied.grid['2026-12']).toEqual({ '900-A001': { bp: 50 } });
    expect(emptied.departments['2026-12']).toEqual({ '900-A001': { ga: { bp: 10 } } });
  });

  test('emptied on All departments in a month the grid does not have: no empty month is left', () => {
    const got = withLineTyped(FULL, '2027-01', '900-S001', 'all', null);
    expect(got.grid).toEqual(FULL.grid);
    expect(onGrid(got, '2027-01')).toBe(false);
  });
});

describe('the rest of the draft', () => {
  test('a supplier’s figure and a driver set and cleared; Auto off is kept, on again is no mark where none was saved', () => {
    expect(withCellUnder(FULL.sup, '2026-12', '601-0003', 'other', null)).toEqual({ '2026-12': { '601-0003': { 'sup-a': { bp: 1000 } } } });
    expect(withDriver({}, '2026-12', 'depositBp', 6000)).toEqual({ '2026-12': { newOrdersSen: null, depositBp: 6000, undatedBp: null } });
    expect(withDriver(FULL.drivers, '2026-12', 'newOrdersSen', null)).toEqual({});
    expect(withAuto(EMPTY, '2026-12', false, false).autoFill).toEqual({ '2026-12': false });
    expect(withAuto(FULL, '2026-12', true, false).autoFill).toEqual({});
    expect(withAuto(FULL, '2026-12', true, true).autoFill).toEqual({ '2026-12': true });
  });

  test('a month added carries every % of the one before, a supplier’s and a department’s too, and no amount', () => {
    const got = withMonthAdded(FULL, '2027-02', '2026-12');
    expect(got.grid['2027-02']).toEqual({ '900-A001': { bp: 50 } });
    expect(got.sup['2027-02']).toEqual({ '601-0003': { 'sup-a': { bp: 1000 } } });
    expect(got.departments['2027-02']).toEqual({ '900-S001': { operation: { bp: 20 } }, '900-A001': { ga: { bp: 10 } } });
    expect(withMonthAdded(EMPTY, '2027-02', undefined)).toEqual({ ...EMPTY, grid: { '2027-02': {} } });
  });

  test('a month cleared loses all that is typed in it; a worked-out one keeps its Auto', () => {
    const got = withoutMonth(FULL, '2026-12', true);
    expect(got).toEqual({ grid: {}, sup: {}, departments: { '2027-01': FULL.departments['2027-01'] }, drivers: {}, autoFill: { '2026-12': false } });
    expect(withoutMonth(FULL, '2026-12', false).autoFill).toEqual({});
    expect([typedIn(FULL, '2027-01'), typedIn(got, '2026-12'), hasFigures(got), hasFigures(EMPTY)]).toEqual([true, false, true, false]);
  });

  test('Save sends every month with anything typed or switched off, one with a department’s figure alone too', () => {
    expect(draftToSave(FULL)).toEqual({
      months: { '2026-12': FULL.grid['2026-12'], '2027-01': {} }, suppliers: FULL.sup, departments: FULL.departments, drivers: FULL.drivers,
      autoFill: { '2026-12': false, '2027-01': true },
    });
  });

  test('read from a server older than the departments it has none; the same draft in another order is the same', () => {
    const old = draftOf({ months: FULL.grid, accounts: [], layout: { stored: false, blocks: {} } });
    expect(old).toEqual({ ...EMPTY, grid: FULL.grid });
    const [first, second] = Object.entries(FULL.grid['2026-12']!);
    expect(sameDraft(old, { ...old, grid: { '2026-12': Object.fromEntries([second!, first!]) } })).toBe(true);
    expect(sameDraft(old, FULL)).toBe(false);
  });
});
