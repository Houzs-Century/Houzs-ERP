import { describe, expect, it } from 'vitest';
import { planStopMove, planStopReorder, type StopUpdate } from './move-stop';

const byId = (u: StopUpdate[]) => Object.fromEntries(u.map((x) => [x.id, x]));

describe('planStopMove — within-trip reorder', () => {
  const src = [{ id: 'a', stop_no: 1 }, { id: 'b', stop_no: 2 }, { id: 'c', stop_no: 3 }];
  it('moves c to the front and renumbers 1..n (no trip_id on a same-trip move)', () => {
    const u = byId(planStopMove({ stopId: 'c', sourceTripId: 'T', targetTripId: 'T', position: 1, sourceStops: src, targetStops: [] }));
    expect(u['c']).toEqual({ id: 'c', stop_no: 1 });
    expect(u['a']).toEqual({ id: 'a', stop_no: 2 });
    expect(u['b']).toEqual({ id: 'b', stop_no: 3 });
    expect(Object.values(u).every((x) => x.trip_id === undefined)).toBe(true);
  });
  it('moving to its own position touches nothing', () => {
    expect(planStopMove({ stopId: 'a', sourceTripId: 'T', targetTripId: 'T', position: 1, sourceStops: src, targetStops: [] })).toEqual([]);
  });
  it('clamps an out-of-range position to the last slot', () => {
    const u = byId(planStopMove({ stopId: 'a', sourceTripId: 'T', targetTripId: 'T', position: 99, sourceStops: src, targetStops: [] }));
    expect(u['a']).toEqual({ id: 'a', stop_no: 3 });
  });
});

describe('planStopMove — cross-trip move', () => {
  const src = [{ id: 'a', stop_no: 1 }, { id: 'b', stop_no: 2 }, { id: 'c', stop_no: 3 }];
  const tgt = [{ id: 'x', stop_no: 1 }, { id: 'y', stop_no: 2 }];
  it('closes the source gap and inserts into the target at position, moved carries trip_id', () => {
    const u = byId(planStopMove({ stopId: 'b', sourceTripId: 'T1', targetTripId: 'T2', position: 2, sourceStops: src, targetStops: tgt }));
    expect(u['a']).toBeUndefined();
    expect(u['c']).toEqual({ id: 'c', stop_no: 2 });
    expect(u['x']).toBeUndefined();
    expect(u['b']).toEqual({ id: 'b', stop_no: 2, trip_id: 'T2' });
    expect(u['y']).toEqual({ id: 'y', stop_no: 3 });
  });
  it('moving to an empty target trip puts it at stop 1', () => {
    const u = byId(planStopMove({ stopId: 'b', sourceTripId: 'T1', targetTripId: 'T2', position: 1, sourceStops: src, targetStops: [] }));
    expect(u['b']).toEqual({ id: 'b', stop_no: 1, trip_id: 'T2' });
  });
});

describe('planStopMove — guards', () => {
  it('returns [] when the stop is not on its claimed source trip', () => {
    expect(planStopMove({ stopId: 'zzz', sourceTripId: 'T1', targetTripId: 'T2', position: 1, sourceStops: [{ id: 'a', stop_no: 1 }], targetStops: [] })).toEqual([]);
  });
});

describe('planStopReorder', () => {
  const stops = [
    { id: 's1', soDocNo: 'SO-1', stop_no: 1 },
    { id: 's2', soDocNo: 'SO-2', stop_no: 2 },
    { id: 's3', soDocNo: 'SO-3', stop_no: 3 },
  ];
  it('gives each named stop its new number when they only swap numbers among themselves', () => {
    expect(planStopReorder(stops, [{ soDocNo: 'SO-3', stopNo: 1 }, { soDocNo: 'SO-1', stopNo: 3 }]))
      .toEqual({ ok: true, updates: [{ id: 's3', stop_no: 1 }, { id: 's1', stop_no: 3 }] });
  });
  it('refuses a number the named stops do not hold, or an order no longer on the run', () => {
    expect(planStopReorder(stops, [{ soDocNo: 'SO-3', stopNo: 1 }, { soDocNo: 'SO-1', stopNo: 4 }]).ok).toBe(false);
    expect(planStopReorder(stops, [{ soDocNo: 'SO-9', stopNo: 1 }]).ok).toBe(false);
  });
});
