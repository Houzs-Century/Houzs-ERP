import { describe, expect, it } from 'vitest';
import { fuelOf, planRun, suggestRun, type PlanStop } from './route-suggest';

const home = { lat: 3.0, lng: 101.5 };
const stop = (ref: string, lng: number, stopNo: number | null, over: Partial<PlanStop> = {}): PlanStop => ({
  ref, lat: 3.0, lng, timeRange: '9am-6pm', stopNo, movable: true, ...over,
});

describe('suggestRun', () => {
  it('reorders a zig-zag run inside one slot and gives each moved stop the number of its new place', () => {
    const run = [stop('FAR', 101.8, 1), stop('NEAR', 101.6, 2), stop('MID', 101.7, 3)];
    const s = suggestRun(home, run, 8 * 60);
    expect(s!.suggested.order[0]).toBe('NEAR');
    expect(s!.current.km - s!.suggested.km).toBeGreaterThan(1);
    for (const c of s!.changes) expect(s!.suggested.order[c.stopNo - 1]).toBe(c.ref);
  });

  it('never moves a stop across slots, nor a fixed (done / no stop number) stop', () => {
    const run = [
      stop('AM', 101.8, 1, { timeRange: '9am-11am' }),
      stop('PM', 101.6, 2, { timeRange: '2pm-4pm' }),
      stop('DONE', 101.9, 3, { timeRange: '2pm-4pm', movable: false }),
      stop('NONO', 101.65, null, { timeRange: '2pm-4pm' }),
    ];
    expect(suggestRun(home, run, 8 * 60)).toBeNull();
  });

  it('keeps a shorter order out when it makes a stop late', () => {
    const run = [stop('FAR', 101.8, 1, { timeRange: '9am-10am' }), stop('NEAR', 101.6, 2, { timeRange: '9am-5pm' })];
    expect(planRun(home, run, 8 * 60).late).toBe(0);
    expect(suggestRun(home, run, 8 * 60)).toBeNull();
  });

  it('shows nothing when the saving is under 1 km', () => {
    const run = [stop('B', 101.602, 1), stop('A', 101.6, 2)];
    expect(suggestRun(home, run, 8 * 60)).toBeNull();
  });
});

describe('fuelOf', () => {
  it('100 km is 15 L and RM 50.25 at the set rates', () => {
    const f = fuelOf(100);
    expect(f.litres).toBeCloseTo(15);
    expect(f.rm).toBeCloseTo(50.25);
  });
});
