import { describe, expect, it } from 'vitest';
import { avgSiteMin, LIVE_ETA, liveCounts, liveEtaByRef } from './live-eta';
import type { MapRoute } from './delivery-map-model';
import type { StopStatus } from './delivery-stop-status';
import type { VehiclePosition } from './vehicle-positions';

const now = new Date('2026-12-08T02:00:00Z');
const lorry = (over: Partial<VehiclePosition> = {}): VehiclePosition => ({
  key: 'l1', lorryId: 'l1', tripId: 't1', label: 'VQE 9058', lat: 3.0, lng: 101.6,
  recordedAt: '2026-12-08T01:59:00Z', source: 'gps', speedKmh: 40, heading: null, ignition: null, ...over,
});
const route: MapRoute = {
  id: 'VQE9058', color: '#000', title: 'VQE 9058', crewLabel: null, depot: null, allRefs: ['A', 'B', 'C'],
  stops: [
    { ref: 'A', lat: 2.9, lng: 101.6, order: 1, label: 'A', windowLabel: null },
    { ref: 'C', lat: 3.2, lng: 101.6, order: 3, label: 'C', windowLabel: null },
    { ref: 'B', lat: 3.1, lng: 101.6, order: 2, label: 'B', windowLabel: null },
  ],
};
const status = new Map<string, StopStatus>([['A', 'done'], ['B', 'active'], ['C', 'scheduled']]);
const windows = new Map([['A', '9-12'], ['B', '9-12'], ['C', '10-11']]);
const legs = new Map([['C', 1800]]);

describe('liveEtaByRef', () => {
  const etas = liveEtaByRef([route], [lorry()], status, windows, legs, LIVE_ETA.siteMin, now);

  it('skips a delivered stop and chains the rest from the lorry in run order', () => {
    expect(etas.has('A')).toBe(false);
    expect(etas.get('B')!.at.toISOString()).toBe('2026-12-08T02:24:46.835Z');
    expect(etas.get('B')!.lateMin).toBe(-95);
  });

  it('adds the stay at the stop before it, then the Google leg, and flags past the window end', () => {
    expect(etas.get('C')!.at.toISOString()).toBe('2026-12-08T03:24:46.835Z');
    expect(etas.get('C')!.lateMin).toBe(25);
  });

  it('waits the given on-site minutes at each stop, not a fixed 30', () => {
    const slow = liveEtaByRef([route], [lorry()], status, windows, legs, 45, now);
    expect(slow.get('B')!.at.toISOString()).toBe('2026-12-08T02:24:46.835Z');
    expect(slow.get('C')!.at.toISOString()).toBe('2026-12-08T03:39:46.835Z');
    expect(slow.get('C')!.lateMin).toBe(40);
  });

  it('gives no ETA off a stale fix', () => {
    expect(liveEtaByRef([route], [lorry({ recordedAt: '2026-12-08T01:00:00Z' })], status, windows, legs, LIVE_ETA.siteMin, now).size).toBe(0);
  });
});

describe('liveCounts', () => {
  it('counts fresh moving lorries and open stops whose ETA is inside the window, leaving late, Late and at-risk stops out', () => {
    const etas = liveEtaByRef([route], [lorry()], status, windows, legs, LIVE_ETA.siteMin, now);
    expect(liveCounts([lorry(), lorry({ key: 'l2', speedKmh: 0 })], etas, status, new Map(), now)).toEqual({ moving: 1, onTime: 1 });
    expect(liveCounts([], etas, new Map([...status, ['B', 'overdue']]), new Map(), now)).toEqual({ moving: 0, onTime: 0 });
    expect(liveCounts([], etas, status, new Map([['B', 'next-slot']]), now)).toEqual({ moving: 0, onTime: 0 });
  });
});

describe('avgSiteMin', () => {
  it("averages today's finished stays once there are enough of them", () => {
    expect(avgSiteMin([40, 50, 60])).toBe(50);
    expect(avgSiteMin([40, 50, 61])).toBe(50);
  });

  it('falls back to the flat stay with fewer than 3 usable stops', () => {
    expect(avgSiteMin([])).toBe(LIVE_ETA.siteMin);
    expect(avgSiteMin([90, 90])).toBe(LIVE_ETA.siteMin);
  });

  it('leaves out stops with a missing tap, both taps at once, or a forgotten Completed tap', () => {
    expect(avgSiteMin([null, 0, 300, 20, 40, 60])).toBe(40);
    expect(avgSiteMin([null, 0, 300, 20, 40])).toBe(LIVE_ETA.siteMin);
  });
});
