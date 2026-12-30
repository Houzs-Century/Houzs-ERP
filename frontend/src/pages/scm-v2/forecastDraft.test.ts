/* What is typed on the Forecast P&L's Actual until Save (owner 2026-12-21, by department). Pinned: a figure typed on a
   department is that department's, on All departments the company's in place of theirs on that line that month; emptied,
   nothing is left behind; a month added carries every %, cleared it loses everything; Save sends every month with
   anything typed, a department's alone too; what is typed on a month gone by (owner 2026-12-23) is apart from what was
   typed while it ran, and only the months that changed are sent. The page is ForecastActualDepartments.test.tsx, the
   months gone by ForecastBeside.test.tsx. */
import { describe, expect, test } from 'vitest';
import {
  draftOf, draftToSave, figuresAt, hasFigures, onGrid, sameDraft, typedIn, withAuto, withCellUnder, withDriver, withLineTyped, withMonthAdded, withPast, withPlacesTyped, withoutMonth, withoutPast,
  type ForecastDraft, type TypedFigures,
} from './forecastDraft';

const NONE: TypedFigures = { grid: {}, sup: {}, departments: {} };
const EMPTY: ForecastDraft = { ...NONE, past: NONE, drivers: {}, autoFill: {} };
const FULL: ForecastDraft = {
  grid: { '2026-12': { '900-S001': { amtSen: 100 }, '900-A001': { bp: 50 } } },
  sup: { '2026-12': { '601-0003': { 'sup-a': { bp: 1000 }, other: { amtSen: 7 } } } },
  departments: { '2026-12': { '900-S001': { ga: { amtSen: 5 }, operation: { bp: 20 } }, '900-A001': { ga: { bp: 10 } } }, '2027-01': { '900-S001': { ga: { amtSen: 6 } } } },
  past: NONE,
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

  /* Owner 2026-12-29: the showrooms each have their own page, and what was typed for them and Exhibition as one is theirs. */
  test('for the places as the one department they were: each one’s own as it shows, one typed for itself its own; nothing to give out, the draft as it is', () => {
    const asOne: ForecastDraft = { ...EMPTY, departments: { '2026-12': { '900-S001': { showroom: { bp: 500 }, 12: { amtSen: 7 }, ga: { bp: 20 } }, '900-A001': { showroom: { amtSen: 9 } } } } };
    expect(withPlacesTyped(asOne, '2026-12', '900-S001', 'showroom', { exhibition: 40, 11: 0, 12: 7 }).departments).toEqual({
      '2026-12': { '900-S001': { 12: { amtSen: 7 }, ga: { bp: 20 }, exhibition: { amtSen: 40 }, 11: { amtSen: 0 } }, '900-A001': { showroom: { amtSen: 9 } } },
    });
    expect(withPlacesTyped(FULL, '2026-12', '900-S001', 'showroom', { exhibition: 40 })).toBe(FULL);
    expect(withPlacesTyped(EMPTY, '2026-12', '900-S001', 'showroom', {})).toBe(EMPTY);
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
    expect(got).toEqual({ ...EMPTY, departments: { '2027-01': FULL.departments['2027-01'] }, autoFill: { '2026-12': false } });
    expect(withoutMonth(FULL, '2026-12', false).autoFill).toEqual({});
    expect([typedIn(FULL, '2027-01'), typedIn(got, '2026-12'), hasFigures(got), hasFigures(EMPTY)]).toEqual([true, false, true, false]);
  });

  test('Save sends every month with anything typed or switched off, one with a department’s figure alone too', () => {
    expect(draftToSave(FULL, FULL, '2026-12')).toEqual({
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

describe('a month gone by', () => {
  const amount = (m: string, code: string, dept: string, amtSen: number | null) => (t: TypedFigures) => withLineTyped(t, m, code, dept, amtSen === null ? null : { amtSen });
  const ALPHA = (amtSen: number | null) => (t: TypedFigures) => ({ ...t, sup: withCellUnder(t.sup, '2026-11', '601-0003', 'sup-a', amtSen === null ? null : { amtSen }) });

  test('typed on, it is apart from what was typed while it ran; emptied, nothing is left', () => {
    const ran = { ...FULL, grid: { ...FULL.grid, '2026-11': { '900-S001': { amtSen: 1 } } } };
    const one = withPast(ran, '2026-11', true, amount('2026-11', '900-A001', 'all', 5));
    expect(one).toEqual({ ...ran, past: { ...NONE, grid: { '2026-11': { '900-A001': { amtSen: 5 } } } } });
    const all = withPast(withPast(one, '2026-11', true, amount('2026-11', '900-S001', 'ga', 6)), '2026-11', true, ALPHA(7));
    expect(figuresAt(all.past, '2026-11')).toEqual({ lines: { '900-A001': { amtSen: 5 } }, departments: { '900-S001': { ga: { amtSen: 6 } } }, suppliers: { '601-0003': { 'sup-a': { amtSen: 7 } } } });
    const emptied = [amount('2026-11', '900-A001', 'all', null), amount('2026-11', '900-S001', 'ga', null), ALPHA(null)].reduce((d, to) => withPast(d, '2026-11', true, to), all);
    expect([emptied, withoutPast(all, '2026-11')]).toEqual([ran, ran]);
    expect(sameDraft(ran, all)).toBe(false);
  });

  test('with no forecast kept for it, the first figure is typed over what was typed while it ran; all emptied, that stands again', () => {
    const ran: ForecastDraft = {
      ...EMPTY, grid: { '2026-11': { '500-0003': { amtSen: 900 }, '900-S001': { amtSen: 1 } } }, sup: { '2026-11': { '601-0003': { other: { bp: 5 } } } },
      departments: { '2026-11': { '900-A001': { ga: { amtSen: 2 } } } },
    };
    const typed = withPast(ran, '2026-11', false, amount('2026-11', '900-S001', 'all', 8));
    expect(typed.past).toEqual({ grid: { '2026-11': { '500-0003': { amtSen: 900 }, '900-S001': { amtSen: 8 } } }, sup: ran.sup, departments: ran.departments });
    expect([typed.grid, typed.sup]).toEqual([ran.grid, ran.sup]);
    expect(withPast(typed, '2026-11', false, amount('2026-11', '500-0003', 'all', null)).past.grid).toEqual({ '2026-11': { '900-S001': { amtSen: 8 } } });
    expect(withoutPast(typed, '2026-11')).toEqual(ran);
    expect(withPast(EMPTY, '2026-09', false, amount('2026-09', '900-S001', 'all', 3)).past).toEqual({ ...NONE, grid: { '2026-09': { '900-S001': { amtSen: 3 } } } });
  });

  test('Save sends the ones that changed, each whole, an emptied one with nothing; none changed, it says nothing of them', () => {
    const saved: ForecastDraft = {
      ...FULL,
      past: {
        grid: { '2026-09': { '900-S001': { amtSen: 1 } }, '2026-10': { '900-S001': { amtSen: 2 }, '900-A001': { bp: 5 } } },
        sup: { '2026-09': { '601-0003': { other: { amtSen: 3 } } }, '2026-10': { '601-0003': { other: { amtSen: 4 } } } }, departments: {},
      },
    };
    expect('past' in draftToSave(saved, saved, '2026-12')).toBe(false);
    const changed = withPast(withoutPast(saved, '2026-09'), '2026-10', true, amount('2026-10', '900-S001', 'ga', 6));
    expect(draftToSave(changed, saved, '2026-12')).toEqual({
      ...draftToSave(saved, saved, '2026-12'),
      past: { months: { '2026-09': {}, '2026-10': saved.past.grid['2026-10'] }, suppliers: { '2026-10': saved.past.sup['2026-10'] }, departments: { '2026-10': { '900-S001': { ga: { amtSen: 6 } } } } },
    });
  });

  test('what was typed on it while it ran is not sent again, unless that is what changed or the month running is not known', () => {
    const ran: ForecastDraft = {
      ...FULL, grid: { ...FULL.grid, '2026-10': { '900-S001': { amtSen: 1 } } }, sup: { ...FULL.sup, '2026-10': { '601-0003': { other: { amtSen: 2 } } } },
      drivers: { ...FULL.drivers, '2026-11': { newOrdersSen: 3, depositBp: null, undatedBp: null } }, autoFill: { ...FULL.autoFill, '2026-11': false },
    };
    expect(draftToSave(ran, ran, '2026-12')).toEqual(draftToSave(FULL, FULL, '2026-12'));
    expect(Object.keys(draftToSave(ran, ran, '').months)).toEqual(['2026-10', '2026-11', '2026-12', '2027-01']);
    const changed = withLineTyped(ran, '2026-10', '900-S001', 'all', { amtSen: 9 });
    const body = draftToSave(changed, ran, '2026-12');
    expect(body.months).toEqual({ '2026-10': { '900-S001': { amtSen: 9 } }, '2026-12': FULL.grid['2026-12'], '2027-01': {} });
    expect([body.suppliers['2026-10'], body.autoFill['2026-10'], '2026-11' in body.autoFill, body.past]).toEqual([ran.sup['2026-10'], true, false, undefined]);
  });

  test('read back from the server, or from one older than them', () => {
    const past = { months: { '2026-10': { '900-S001': { amtSen: 2 } } }, suppliers: {}, departments: { '2026-09': { '900-S001': { ga: { amtSen: 6 } } } } };
    expect(draftOf({ months: {}, accounts: [], layout: { stored: false, blocks: {} }, past }).past).toEqual({ grid: past.months, sup: {}, departments: past.departments });
    expect(draftOf({ months: {}, accounts: [], layout: { stored: false, blocks: {} } }).past).toEqual(NONE);
  });
});
