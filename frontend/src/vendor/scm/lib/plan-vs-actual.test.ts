import { describe, expect, it } from 'vitest';
import type { DayStop } from './lorry-routes-queries';
import { planVsActual } from './plan-vs-actual';

const stop = (ref: string, over: Partial<DayStop>): DayStop => ({
  ref, googleS: 0, timeRange: null, departedAt: null, arrivedAt: null, deliveredAt: null, ...over,
});

const day = [
  stop('SO-1', { googleS: 1800, timeRange: '9am-11am', departedAt: '2026-12-08T00:30:00Z', arrivedAt: '2026-12-08T01:10:00Z' }),
  stop('SO-2', { googleS: 1200, timeRange: '10am-12pm', arrivedAt: '2026-12-08T04:25:00Z' }),
  stop('SO-3', { googleS: 600, arrivedAt: '2026-12-08T03:00:00Z' }),
  stop('SO-4', { googleS: 600, timeRange: '2pm-5pm' }),
];

describe('planVsActual', () => {
  const rows = planVsActual('2026-12-08', day);

  it('ETA at departure: Google legs from the crew setting off, 30 min a stop, waiting for a window to open', () => {
    expect(rows.map((r) => r.etaAt)).toEqual([
      '2026-12-08T01:00:00.000Z',
      '2026-12-08T02:00:00.000Z',
      '2026-12-08T02:40:00.000Z',
      '2026-12-08T06:00:00.000Z',
    ]);
  });

  it('minutes late against the window end, else against the ETA; blank until the crew arrives', () => {
    expect(rows.map((r) => [r.ref, r.lateMin, r.lateVs])).toEqual([
      ['SO-1', -110, 'window'],
      ['SO-2', 25, 'window'],
      ['SO-3', 20, 'eta'],
      ['SO-4', null, null],
    ]);
  });

  it('no "on the way" tap on any stop: no ETA, and late is still read against the window', () => {
    const noTap = planVsActual('2026-12-08', day.map((s) => ({ ...s, departedAt: null })));
    expect(noTap.map((r) => r.etaAt)).toEqual([null, null, null, null]);
    expect(noTap.map((r) => r.lateMin)).toEqual([-110, 25, null, null]);
  });
});
