import { describe, expect, it } from 'vitest';
import { drivenPath, roadTrackOnceQuery } from './lorry-road-track';
import { lorryTrackOnceQuery } from './lorries-queries';
import { todayMY } from '../../../../../shared/src/vendor/shared/format';

const fixes = [{ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }];

describe('drivenPath', () => {
  it('draws the road the server sent', () => {
    const path = [{ lat: 3, lng: 101 }, { lat: 3.005, lng: 101.001 }, { lat: 3.01, lng: 101 }];
    expect(drivenPath({ date: '2026-11-09', path, chunks: 1, roadChunks: 1 }, fixes)).toEqual({ path, byRoad: true });
  });
  it('says so when no stretch could be put on a road', () => {
    expect(drivenPath({ date: '2026-11-09', path: fixes, chunks: 1, roadChunks: 0 }, fixes)).toEqual({ path: fixes, byRoad: false });
  });
  it('falls back to the fixes joined straight while the road is loading or failed', () => {
    expect(drivenPath(undefined, fixes)).toEqual({ path: fixes, byRoad: false });
    expect(drivenPath({ date: '2026-11-09', path: [], chunks: 0, roadChunks: 0 }, fixes)).toEqual({ path: fixes, byRoad: false });
  });
});

describe('Last Mile loads a selected lorry track once (HC-0050 option 1)', () => {
  const today = todayMY();
  it.each([
    ['road track', roadTrackOnceQuery],
    ['day fixes', lorryTrackOnceQuery],
  ])('%s: no polling today, never stale, no refetch on focus', (_name, build) => {
    const q = build('L1', today);
    expect(q.refetchInterval).toBe(false);
    expect(q.staleTime).toBe(Infinity);
    expect(q.refetchOnWindowFocus).toBe(false);
    expect(q.enabled).toBe(true);
  });
  it.each([
    ['road track', roadTrackOnceQuery],
    ['day fixes', lorryTrackOnceQuery],
  ])('%s: nothing is fetched until a run is selected', (_name, build) => {
    expect(build('', today).enabled).toBe(false);
  });
  it('shares the Fleet Health cache key, so a track already loaded there is reused', () => {
    expect(roadTrackOnceQuery('L1', today).queryKey).toEqual(['lorries', 'track-road', 'L1', today]);
    expect(lorryTrackOnceQuery('L1', today).queryKey).toEqual(['lorries', 'track', 'L1', today]);
  });
});
