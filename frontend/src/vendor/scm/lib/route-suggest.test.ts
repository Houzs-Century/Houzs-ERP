import { describe, expect, it } from 'vitest';
import { canReorder, drivenRun, fuelOf, planRun, straightLineKm, suggestRun, type PlanStop } from './route-suggest';

const home = { lat: 3.0, lng: 101.5 };
const stop = (ref: string, lng: number, stopNo: number | null, over: Partial<PlanStop> = {}): PlanStop => ({
  ref, lat: 3.0, lng, timeRange: '9am-6pm', stopNo, movable: true, ...over,
});

describe('suggestRun', () => {
  it('reorders a zig-zag run inside one slot and gives each moved stop the number of its new place', () => {
    const run = [stop('FAR', 101.8, 1), stop('NEAR', 101.6, 2), stop('MID', 101.7, 3)];
    const s = suggestRun(home, run, 8 * 60, straightLineKm);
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
    expect(suggestRun(home, run, 8 * 60, straightLineKm)).toBeNull();
  });

  it('keeps a shorter order out when it makes a stop late', () => {
    const run = [stop('FAR', 101.8, 1, { timeRange: '9am-10am' }), stop('NEAR', 101.6, 2, { timeRange: '9am-5pm' })];
    expect(planRun(home, run, 8 * 60, straightLineKm).late).toBe(0);
    expect(suggestRun(home, run, 8 * 60, straightLineKm)).toBeNull();
  });

  it('never makes an on-time stop late, even when the late count stays the same', () => {
    const at = (ref: string, lat: number, stopNo: number): PlanStop => ({ ref, lat, lng: 101.55, timeRange: '9am-10am', stopNo, movable: true });
    const run = [at('X', 2.95, 1), at('Z', 3.0, 2), at('Y', 2.95, 3)];
    const now = planRun(home, run, 8 * 60, straightLineKm);
    expect([...now.lateRefs]).toEqual(['Y']);
    expect([...planRun(home, [run[0]!, run[2]!, run[1]!], 8 * 60, straightLineKm).lateRefs]).toEqual(['Z']);
    const s = suggestRun(home, run, 8 * 60, straightLineKm);
    if (s) expect([...s.suggested.lateRefs].every((r) => now.lateRefs.has(r))).toBe(true);
  });

  it('two windows that only share a start time are different slots', () => {
    const run = [stop('FAR', 101.8, 1, { timeRange: '9am-11am' }), stop('NEAR', 101.6, 2, { timeRange: '9am-6pm' }), stop('MID', 101.7, 3, { timeRange: '9am-11am' })];
    const s = suggestRun(home, run, 8 * 60, straightLineKm);
    expect(s?.changes.some((c) => c.ref === 'NEAR') ?? false).toBe(false);
  });

  it('shows nothing when the saving is under 1 km', () => {
    const run = [stop('B', 101.602, 1), stop('A', 101.6, 2)];
    expect(suggestRun(home, run, 8 * 60, straightLineKm)).toBeNull();
  });
});

describe('fuelOf', () => {
  it('100 km is 15 L and RM 50.25 at the set rates', () => {
    const f = fuelOf(100);
    expect(f.litres).toBeCloseTo(15);
    expect(f.rm).toBeCloseTo(50.25);
  });
});

describe('drivenRun', () => {
  it('orders reached stops by when the lorry got there, flags one reached after its slot, skips the rest', () => {
    const run = [
      { ...stop('A', 101.8, 1), at: '2026-12-09T03:30:00Z' },
      { ...stop('B', 101.6, 2, { timeRange: '9am-10am' }), at: '2026-12-09T02:15:00Z' },
      { ...stop('C', 101.7, 3), at: null },
    ];
    const d = drivenRun(home, run, straightLineKm)!;
    expect(d.order).toEqual(['B', 'A']);
    expect(d.atMin.get('B')).toBe(10 * 60 + 15);
    expect([...d.lateRefs]).toEqual(['B']);
    expect(d.km).toBeCloseTo(planRun(home, [run[1]!, run[0]!], 0, straightLineKm).km - (101.8 - 101.5) * 111.2 * 1.3, 0);
    expect(drivenRun(home, [{ ...run[2]! }], straightLineKm)).toBeNull();
  });
});

describe('leg distances', () => {
  const at = (p: { lng: number }) => p.lng.toFixed(1);
  it('a road that is long one way changes the order the straight line would keep', () => {
    const run = [stop('NEAR', 101.6, 1), stop('FAR', 101.8, 2)];
    expect(suggestRun(home, run, 8 * 60, straightLineKm)).toBeNull();
    const road: Record<string, number> = { '101.5>101.6': 60, '101.6>101.8': 30, '101.8>101.5': 40, '101.5>101.8': 40, '101.8>101.6': 30, '101.6>101.5': 15 };
    const s = suggestRun(home, run, 8 * 60, (a, b) => road[`${at(a)}>${at(b)}`]!)!;
    expect([s.current.km, s.suggested.km, s.suggested.order]).toEqual([130, 85, ['FAR', 'NEAR']]);
  });

  it('canReorder: two movable stops of one slot; not two slots, a fixed stop or a shared stop number', () => {
    expect(canReorder([stop('A', 101.6, 1), stop('B', 101.7, 2)])).toBe(true);
    expect(canReorder([stop('A', 101.6, 1), stop('B', 101.7, 2, { timeRange: '1pm-3pm' })])).toBe(false);
    expect(canReorder([stop('A', 101.6, 1), stop('B', 101.7, 2, { movable: false })])).toBe(false);
    expect(canReorder([stop('A', 101.6, 1), stop('B', 101.7, 1)])).toBe(false);
  });
});
