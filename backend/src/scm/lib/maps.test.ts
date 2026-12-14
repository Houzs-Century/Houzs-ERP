import { afterEach, describe, it, expect, vi } from 'vitest';
import { parseDistanceMatrix, travelTimeMatrix } from './maps';

const env = { GOOGLE_MAPS_API_KEY: 'KEY123' };
const quotaDb = (answer: boolean) => ({ rpc: vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: answer, error: null })) });
const allow = quotaDb(true);
const ll = (lat: number, lng: number) => ({ waypoint: { location: { latLng: { latitude: lat, longitude: lng } } } });
function stubFetch(status: number, body: unknown) {
  const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', f);
  return f;
}

afterEach(() => vi.unstubAllGlobals());

describe('travelTimeMatrix request (Routes API computeRouteMatrix)', () => {
  it('lists every point as both origin and destination, key in the header, no traffic', async () => {
    const f = stubFetch(200, []);
    await travelTimeMatrix(env, [{ lat: 3.1, lng: 101.7 }, { lat: 3.2, lng: 101.6 }], allow);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Goog-Api-Key']).toBe('KEY123');
    expect(headers['X-Goog-FieldMask']).toBe('originIndex,destinationIndex,status,condition,distanceMeters,duration');
    expect(JSON.parse(String(init.body))).toEqual({
      origins: [ll(3.1, 101.7), ll(3.2, 101.6)], destinations: [ll(3.1, 101.7), ll(3.2, 101.6)],
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', regionCode: 'my',
    });
  });

  it('more than 10 points (100 elements, the legacy limit) is refused before any call', async () => {
    const f = stubFetch(200, []);
    const r = await travelTimeMatrix(env, Array.from({ length: 11 }, (_, i) => ({ lat: 3 + i / 100, lng: 101 })), allow);
    expect(r).toMatchObject({ configured: true, ok: false });
    expect(f).not.toHaveBeenCalled();
  });

  it('a refused key (Routes API not enabled) is ok:false with the HTTP status and Google\'s message', async () => {
    stubFetch(403, { error: { code: 403, message: 'Routes API has not been used in project', status: 'PERMISSION_DENIED' } });
    expect(await travelTimeMatrix(env, [{ lat: 3.1, lng: 101.7 }, { lat: 3.2, lng: 101.6 }], allow)).toEqual({
      configured: true, ok: false, reason: 'Routes API HTTP 403: Routes API has not been used in project', durationSeconds: [], distanceMetres: [],
    });
  });

  it('an empty reply is ok:false, never a matrix where every drive takes 0 minutes', async () => {
    stubFetch(200, []);
    expect(await travelTimeMatrix(env, [{ lat: 3.1, lng: 101.7 }, { lat: 3.2, lng: 101.6 }], allow)).toMatchObject({ configured: true, ok: false });
  });
});

describe('travelTimeMatrix quota', () => {
  const three = [{ lat: 3.1, lng: 101.7 }, { lat: 3.2, lng: 101.6 }, { lat: 3.3, lng: 101.5 }];
  it('a refused reserve makes no fetch and returns ok:false', async () => {
    const f = stubFetch(200, []);
    const r = await travelTimeMatrix(env, three, quotaDb(false));
    expect(r).toMatchObject({ configured: true, ok: false, reason: 'road data paused: free Google limit reached' });
    expect(f).not.toHaveBeenCalled();
  });
  it('an allowed reserve is asked once with points squared, then fetches once', async () => {
    const f = stubFetch(200, []);
    const sb = quotaDb(true);
    await travelTimeMatrix(env, three, sb);
    expect(sb.rpc.mock.calls.map(([, args]) => args.p_units)).toEqual([[9, 9]]);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('parseDistanceMatrix', () => {
  it('builds NxN duration/distance matrices with a zero diagonal, whatever order the elements come in', () => {
    const body = [
      { originIndex: 1, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '660s', distanceMeters: 5200 },
      { originIndex: 0, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '0s' },
      { originIndex: 0, destinationIndex: 1, status: {}, condition: 'ROUTE_EXISTS', duration: '600s', distanceMeters: 5000 },
      { originIndex: 1, destinationIndex: 1, condition: 'ROUTE_EXISTS', duration: '0s' },
    ];
    const r = parseDistanceMatrix(body, 2);
    expect(r.ok).toBe(true);
    expect(r.durationSeconds).toEqual([[0, 600], [660, 0]]);
    expect(r.distanceMetres).toEqual([[0, 5000], [5200, 0]]);
  });

  it('treats a per-element miss or error as 0 rather than throwing', () => {
    const body = [
      { originIndex: 0, destinationIndex: 1, condition: 'ROUTE_NOT_FOUND' },
      { originIndex: 1, destinationIndex: 0, status: { code: 5, message: 'not found' }, condition: 'ROUTE_EXISTS', duration: '99s', distanceMeters: 9 },
      { originIndex: 1, destinationIndex: 2, condition: 'ROUTE_EXISTS', duration: '300s', distanceMeters: 2500 },
    ];
    const r = parseDistanceMatrix(body, 3);
    expect(r.ok).toBe(true);
    expect(r.durationSeconds).toEqual([[0, 0, 0], [0, 0, 300], [0, 0, 0]]);
    expect(r.distanceMetres).toEqual([[0, 0, 0], [0, 0, 2500], [0, 0, 0]]);
  });

  it('returns ok:false when no element has a route (empty list, or every element missed)', () => {
    expect(parseDistanceMatrix([], 3).ok).toBe(false);
    expect(parseDistanceMatrix([{ originIndex: 0, destinationIndex: 1, condition: 'ROUTE_NOT_FOUND' }], 2).ok).toBe(false);
  });

  it('returns ok:false when the reply is not a list of elements', () => {
    expect(parseDistanceMatrix({ error: { status: 'PERMISSION_DENIED' } }, 2).ok).toBe(false);
  });
});
