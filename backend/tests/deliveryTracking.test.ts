import { describe, expect, it } from 'vitest';
import {
  TRACK_FIX_FRESH_MS,
  TRACK_MAX_MAP_OPENS,
  mapAllowed,
  pickTrackFix,
  trackEtaMinutes,
  trackPhase,
} from '../src/scm/lib/delivery-tracking';

const TODAY = '2026-12-11';
const at = (hhmm: string) => `${TODAY}T${hhmm}:00+08:00`;

describe('trackPhase: when the customer sees the lorry', () => {
  it('hides draft and cancelled orders', () => {
    expect(trackPhase({ status: 'DRAFT', departureAt: null, arrivalAt: null }, TODAY)).toBeNull();
    expect(trackPhase({ status: 'CANCELLED', departureAt: at('09:00'), arrivalAt: null }, TODAY)).toBeNull();
  });

  it('is delivered once signed, delivered or invoiced', () => {
    for (const status of ['SIGNED', 'DELIVERED', 'INVOICED']) {
      expect(trackPhase({ status, departureAt: at('09:00'), arrivalAt: at('10:00') }, TODAY)).toBe('delivered');
    }
  });

  it('is on the way only for an order the driver started today', () => {
    expect(trackPhase({ status: 'IN_TRANSIT', departureAt: at('09:00'), arrivalAt: null }, TODAY)).toBe('on_the_way');
  });

  it('keeps the map shut while the lorry is only loaded or dispatched', () => {
    expect(trackPhase({ status: 'LOADED', departureAt: null, arrivalAt: null }, TODAY)).toBe('scheduled');
    expect(trackPhase({ status: 'DISPATCHED', departureAt: null, arrivalAt: null }, TODAY)).toBe('scheduled');
  });

  it('does not show a map for an order left in transit from an earlier day', () => {
    expect(trackPhase({ status: 'IN_TRANSIT', departureAt: '2026-12-09T09:00:00+08:00', arrivalAt: null }, TODAY)).toBe('scheduled');
  });

  it('uses the Malaysia day: 07:30 MYT is today even though it is yesterday in UTC', () => {
    expect(trackPhase({ status: 'IN_TRANSIT', departureAt: '2026-12-10T23:30:00Z', arrivalAt: null }, TODAY)).toBe('on_the_way');
  });

  it('is arrived after the driver taps Arrived, not for an arrival left over from before departure', () => {
    expect(trackPhase({ status: 'IN_TRANSIT', departureAt: at('09:00'), arrivalAt: at('09:40') }, TODAY)).toBe('arrived');
    expect(trackPhase({ status: 'IN_TRANSIT', departureAt: at('09:00'), arrivalAt: at('08:00') }, TODAY)).toBe('on_the_way');
  });
});

describe('pickTrackFix: never a stale position', () => {
  const now = Date.parse(at('10:00'));
  const fix = (minAgo: number, lat: number) => ({ lat, lng: 101.6, recordedAt: new Date(now - minAgo * 60_000).toISOString(), heading: null });

  it('prefers a fresh tracker fix over the phone', () => {
    expect(pickTrackFix(fix(3, 1), fix(1, 2), now)?.lat).toBe(1);
  });

  it('falls back to a fresh phone fix when the tracker is stale or missing', () => {
    expect(pickTrackFix(fix(40, 1), fix(1, 2), now)?.lat).toBe(2);
    expect(pickTrackFix(null, fix(1, 2), now)?.lat).toBe(2);
  });

  it('shows nothing when every fix is older than the fresh window', () => {
    const old = TRACK_FIX_FRESH_MS / 60_000 + 1;
    expect(pickTrackFix(fix(old, 1), fix(old, 2), now)).toBeNull();
  });
});

describe('mapAllowed: the open cap that bounds Google map loads', () => {
  it('allows up to the cap and refuses past it', () => {
    expect(mapAllowed(1)).toBe(true);
    expect(mapAllowed(TRACK_MAX_MAP_OPENS)).toBe(true);
    expect(mapAllowed(TRACK_MAX_MAP_OPENS + 1)).toBe(false);
  });
});

describe('trackEtaMinutes', () => {
  it('rounds up to 5 minutes and never says less than 5', () => {
    const door = { lat: 3.1, lng: 101.6 };
    expect(trackEtaMinutes(door, door)).toBe(5);
    const tenKmNorth = { lat: 3.1 + 10 / 111.2, lng: 101.6 };
    expect(trackEtaMinutes(tenKmNorth, door)).toBe(25);
  });
});
