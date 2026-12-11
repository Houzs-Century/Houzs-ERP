import { describe, expect, it } from 'vitest';
import { noLorryPinSvg, pathKey, routeSegments, runSequence, type SegmentStop } from './route-segments';

const home = { lat: 3, lng: 101 };
const stop = (order: number, done: boolean, doneAt: string | null = null): SegmentStop => ({ lat: 5 + order / 100, lng: 100 + order / 100, order, done, doneAt });

describe('routeSegments', () => {
  it('a skipped stop stays on the to-go line (W1591T 2026-12-11: 1 skipped, 2 and 3 done)', () => {
    const s = [stop(1, false), stop(2, true, '2026-12-11T04:37:00Z'), stop(3, true, '2026-12-11T05:21:00Z'), stop(4, false), stop(5, false)];
    const seg = routeSegments(home, s, false);
    expect(seg.driven![0]).toBe(home);
    expect(seg.driven!.slice(1).map((p) => (p as SegmentStop).order)).toEqual([2, 3]);
    expect(seg.toGo!.map((p) => (p as SegmentStop).order)).toEqual([3, 1, 4, 5]);
    expect(seg.back).toEqual([s[4], home]);
  });
  it('done stops join in the order they were done, not the run order', () => {
    const s = [stop(1, true, '2026-12-11T06:00:00Z'), stop(2, true, '2026-12-11T03:00:00Z')];
    expect(routeSegments(home, s, false).driven!.slice(1).map((p) => (p as SegmentStop).order)).toEqual([2, 1]);
  });
  it('with a GPS trail the driven line is the trail, so none is asked for', () => {
    expect(routeSegments(home, [stop(1, true, 'x'), stop(2, false)], true).driven).toBeNull();
  });
  it('a finished day has no to-go line and goes home from the last stop done', () => {
    const s = [stop(1, true, '2026-12-11T03:00:00Z'), stop(2, true, '2026-12-11T04:00:00Z')];
    const seg = routeSegments(home, s, false);
    expect(seg.toGo).toBeNull();
    expect(seg.back).toEqual([s[1], home]);
  });
  it('nothing done yet: to go starts at the warehouse; no warehouse, no back line', () => {
    const s = [stop(1, false), stop(2, false)];
    expect(routeSegments(home, s, false).toGo).toEqual([home, ...s]);
    expect(routeSegments(home, s, false).driven).toBeNull();
    expect(routeSegments(null, s, false).back).toBeNull();
    expect(routeSegments(null, s, false).toGo).toEqual(s);
  });
  it('path keys match the server rounding', () => {
    expect(pathKey([{ lat: 3.1234567, lng: 101.7654321 }, home])).toBe('3.12346,101.76543|3.00000,101.00000');
  });
});

describe('runSequence', () => {
  it('numbers the stops as they were really run (W1591T: 2,3,5,4 done, then 1 and 6)', () => {
    const t = (h: number) => `2026-12-11T0${h}:00:00Z`;
    const seq = runSequence([
      { order: 1, done: false, doneAt: null }, { order: 2, done: true, doneAt: t(4) }, { order: 3, done: true, doneAt: t(5) },
      { order: 4, done: true, doneAt: t(7) }, { order: 5, done: true, doneAt: t(6) }, { order: 6, done: false, doneAt: null },
    ]);
    expect([1, 2, 3, 4, 5, 6].map((o) => seq.get(o))).toEqual([5, 1, 2, 4, 3, 6]);
  });
  it('nothing done keeps the run order', () => {
    const seq = runSequence([{ order: 2, done: false, doneAt: null }, { order: 1, done: false, doneAt: null }]);
    expect([seq.get(1), seq.get(2)]).toEqual([1, 2]);
  });
});

describe('noLorryPinSvg', () => {
  it('a dashed grey ring with the status dot', () => {
    expect(noLorryPinSvg('#dc2626', false)).toContain('stroke-dasharray="4 3"');
    expect(noLorryPinSvg('#dc2626', false)).toContain('fill="#dc2626"');
  });
});
