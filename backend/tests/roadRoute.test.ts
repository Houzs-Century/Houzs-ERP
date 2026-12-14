import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRoadRoute, pathKey, roadPath, roadRoute, stopKey } from '../src/scm/lib/road-route';

const home = { lat: 3.0263633, lng: 101.7339527 };
const a = { lat: 3.07, lng: 101.6 };
const b = { lat: 3.1, lng: 101.55 };
const env = { GOOGLE_MAPS_API_KEY: 'K' };
const ll = (p: { lat: number; lng: number }) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });

function stubFetch(status: number, body: unknown) {
  const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', f);
  return f;
}
const sent = (f: ReturnType<typeof stubFetch>, call = 0) => {
  const [url, init] = f.mock.calls[call]!;
  return { url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
};

afterEach(() => vi.unstubAllGlobals());

describe('a lorry day by road', () => {
  it('starts and ends at home, keeps the stops in their order, and stays on the no-traffic tier', async () => {
    const f = stubFetch(200, { routes: [{ legs: [] }] });
    await roadRoute(env, home, [a, b]);
    const { url, headers, body } = sent(f);
    expect(url).toBe('https://routes.googleapis.com/directions/v2:computeRoutes');
    expect(headers['X-Goog-Api-Key']).toBe('K');
    expect(headers['X-Goog-FieldMask']).toBe('routes.legs.distanceMeters,routes.legs.duration,routes.polyline.encodedPolyline');
    expect(body).toEqual({
      origin: ll(home), destination: ll(home), intermediates: [ll(a), ll(b)],
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', regionCode: 'my',
    });
  });
  it('adds every leg, the drive home included', () => {
    const r = parseRoadRoute({ routes: [{ legs: [
      { distanceMeters: 12000, duration: '1200s' },
      { distanceMeters: 8000, duration: '900s' },
      { distanceMeters: 15000, duration: '1500s' },
    ], polyline: { encodedPolyline: 'abc' } }] });
    expect(r).toEqual({ ok: true, distanceM: 35000, durationS: 3600, polyline: 'abc', legs: [
      { distanceM: 12000, durationS: 1200 }, { distanceM: 8000, durationS: 900 }, { distanceM: 15000, durationS: 1500 },
    ] });
  });
  it('no route found is not a zero-km route', () => {
    expect(parseRoadRoute({})).toEqual({ ok: false, reason: 'Routes API: no route found' });
  });
  it('a refused key (Routes API not enabled) is ok:false with the HTTP status, not a crash', async () => {
    stubFetch(403, { error: { code: 403, message: 'Routes API has not been used in project', status: 'PERMISSION_DENIED' } });
    const reason = 'Routes API HTTP 403: Routes API has not been used in project';
    expect(await roadRoute(env, home, [a])).toEqual({ ok: false, reason });
    expect(await roadPath(env, [a, b])).toEqual({ ok: false, reason });
  });
  it('a path asks Google only for the road line it draws', async () => {
    const f = stubFetch(200, { routes: [{ polyline: { encodedPolyline: 'abc' } }] });
    await roadPath(env, [a, b]);
    expect(sent(f).headers['X-Goog-FieldMask']).toBe('routes.polyline.encodedPolyline');
  });
  it('no key: no call', async () => {
    const f = stubFetch(200, {});
    expect(await roadRoute({}, home, [a])).toEqual({ ok: false, reason: 'Google Maps is not set up' });
    expect(f).not.toHaveBeenCalled();
  });
  it('the same run gives the same key; a changed stop order gives another', () => {
    expect(stopKey(home, [a, b])).toBe(stopKey(home, [a, b]));
    expect(stopKey(home, [a, b])).not.toBe(stopKey(home, [b, a]));
  });
  it('a path runs from its first point to its last, through the rest in order', async () => {
    const f = stubFetch(200, { routes: [{ legs: [{ distanceMeters: 5, duration: '7s' }], polyline: { encodedPolyline: 'p' } }] });
    expect(await roadPath(env, [a, home, b])).toEqual({ ok: true, distanceM: 5, durationS: 7, polyline: 'p', legs: [{ distanceM: 5, durationS: 7 }] });
    expect(sent(f).body).toMatchObject({ origin: ll(a), destination: ll(b), intermediates: [ll(home)] });
    await roadPath(env, [a, b]);
    expect(sent(f, 1).body).not.toHaveProperty('intermediates');
  });
  it('a path key ignores sub-metre noise but not the order', () => {
    expect(pathKey([a, b])).toBe(pathKey([{ lat: 3.070001, lng: 101.6 }, b]));
    expect(pathKey([a, b])).not.toBe(pathKey([b, a]));
  });
});
