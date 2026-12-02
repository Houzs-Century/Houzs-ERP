import { describe, expect, test } from 'vitest';
import { shiftYmd, deriveProjectFleetDates } from './project-fleet-dates';

describe('shiftYmd', () => {
  test('shifts by whole days, date-only output', () => {
    expect(shiftYmd('2026-11-10', -1)).toBe('2026-11-09');
    expect(shiftYmd('2026-11-10', 1)).toBe('2026-11-11');
  });
  test('crosses month and year boundaries', () => {
    expect(shiftYmd('2026-11-01', -1)).toBe('2026-10-31');
    expect(shiftYmd('2026-12-31', 1)).toBe('2027-01-01');
  });
  test('ignores a trailing time component', () => {
    expect(shiftYmd('2026-07-02T12:00', -1)).toBe('2026-07-01');
  });
  test('null / empty / unparseable → null', () => {
    expect(shiftYmd(null, -1)).toBeNull();
    expect(shiftYmd('', 1)).toBeNull();
    expect(shiftYmd('not-a-date', 1)).toBeNull();
  });
});

const base = {
  status: 'confirmed',
  archived_at: null,
  start_date: '2026-11-10',
  end_date: '2026-11-12',
  setup_start_at: null,
  dismantle_start_at: null,
};

describe('deriveProjectFleetDates', () => {
  test('confirmed with event window and no fleet dates → setup=start-1, dismantle=end+1', () => {
    expect(deriveProjectFleetDates(base)).toEqual({
      setup_start_at: '2026-11-09',
      dismantle_start_at: '2026-11-13',
    });
  });

  test('pending → nothing (not on the board yet)', () => {
    expect(deriveProjectFleetDates({ ...base, status: 'pending' })).toEqual({});
  });

  test('cancelled → nothing', () => {
    expect(deriveProjectFleetDates({ ...base, status: 'cancelled' })).toEqual({});
  });

  test('archived → nothing', () => {
    expect(deriveProjectFleetDates({ ...base, archived_at: '2026-10-01' })).toEqual({});
  });

  test('fill-only: a hand-set setup is kept, only dismantle is filled', () => {
    expect(deriveProjectFleetDates({ ...base, setup_start_at: '2026-11-08T09:00' })).toEqual({
      dismantle_start_at: '2026-11-13',
    });
  });

  test('no end_date → setup only', () => {
    expect(deriveProjectFleetDates({ ...base, end_date: null })).toEqual({
      setup_start_at: '2026-11-09',
    });
  });

  test('no event dates at all → nothing', () => {
    expect(deriveProjectFleetDates({ ...base, start_date: null, end_date: null })).toEqual({});
  });
});

// Owner 2026-12-02: a reschedule must MOVE a still auto-derived setup / dismantle
// date so the board follows the new window, while leaving a hand-set date alone.
// prev_start_date / prev_end_date carry the pre-patch window; the stored value is
// treated as auto-derived only when it equals what we derived from that old window.
describe('deriveProjectFleetDates — reschedule (prev window supplied)', () => {
  // The event moved from 2026-12-04→04 to 2026-12-11→13 (the prod 202/203/204 case).
  const moved = {
    status: 'confirmed',
    archived_at: null,
    start_date: '2026-12-11',
    end_date: '2026-12-13',
    setup_start_at: '2026-12-03',       // = old start (2026-12-04) - 1 → auto-derived
    dismantle_start_at: '2026-12-05',   // = old end   (2026-12-04) + 1 → auto-derived
    prev_start_date: '2026-12-04',
    prev_end_date: '2026-12-04',
  };

  test('both dates still auto-derived → both move to the new window', () => {
    expect(deriveProjectFleetDates(moved)).toEqual({
      setup_start_at: '2026-12-10',
      dismantle_start_at: '2026-12-14',
    });
  });

  test('only start_date changed → only setup moves, dismantle stays', () => {
    expect(
      deriveProjectFleetDates({
        ...moved,
        end_date: '2026-12-04',          // unchanged
        prev_end_date: '2026-12-04',
      }),
    ).toEqual({ setup_start_at: '2026-12-10' });
  });

  test('a hand-set setup (off-convention) is NOT moved; dismantle still is', () => {
    expect(
      deriveProjectFleetDates({
        ...moved,
        setup_start_at: '2026-12-01',    // operator keyed, != old start - 1
      }),
    ).toEqual({ dismantle_start_at: '2026-12-14' });
  });

  test('a stored value carrying a time still counts as auto-derived (date-only compare)', () => {
    expect(
      deriveProjectFleetDates({
        ...moved,
        setup_start_at: '2026-12-03T09:00',
        dismantle_start_at: '2026-12-05T18:30',
      }),
    ).toEqual({
      setup_start_at: '2026-12-10',
      dismantle_start_at: '2026-12-14',
    });
  });

  test('no prev window (confirm, not a reschedule) → a set date is never moved', () => {
    expect(
      deriveProjectFleetDates({
        status: 'confirmed',
        archived_at: null,
        start_date: '2026-12-11',
        end_date: '2026-12-13',
        setup_start_at: '2026-12-03',
        dismantle_start_at: '2026-12-05',
      }),
    ).toEqual({});
  });

  test('date unchanged (prev === next) → no move even if auto-derived', () => {
    expect(
      deriveProjectFleetDates({
        ...moved,
        start_date: '2026-12-04',        // same as prev_start_date
        end_date: '2026-12-04',          // same as prev_end_date
      }),
    ).toEqual({});
  });

  test('cancelled on reschedule → nothing (off the board regardless)', () => {
    expect(deriveProjectFleetDates({ ...moved, status: 'cancelled' })).toEqual({});
  });

  test('an empty date is still filled even when a prev window is supplied', () => {
    expect(
      deriveProjectFleetDates({
        ...moved,
        setup_start_at: null,            // never set → fill from new start
      }),
    ).toEqual({
      setup_start_at: '2026-12-10',
      dismantle_start_at: '2026-12-14',
    });
  });
});
