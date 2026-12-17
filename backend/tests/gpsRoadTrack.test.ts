import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chunkKey, chunkPoints, decodePolyline, drivenPoints, MAX_CHUNKS, parseChunkRoad, roadCacheLog, roadTrack, type ChunkCache, type Point,
} from '../src/scm/lib/gps-road-track';

const fix = (lat: number, lng: number, min: number) => ({ lat, lng, recorded_at: new Date(Date.UTC(2026, 10, 9, 1, min)).toISOString() });
const ll = (p: Point) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });

function memCache(): ChunkCache & { store: Map<string, Point[] | null> } {
  const store = new Map<string, Point[] | null>();
  return { store, async get(k) { return store.has(k) ? store.get(k)! : undefined; }, async put(k, v) { store.set(k, v); } };
}

const okBody = (polyline: string, distanceM: number) => ({
  routes: [{ legs: [{ distanceMeters: distanceM, steps: [{ polyline: { encodedPolyline: polyline } }] }] }],
});
const reply = (status: number, body: unknown) => vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe('the driven path along the roads', () => {
  it('drops parked drift and GPS jumps, keeps the drive in time order', () => {
    const pts = drivenPoints([
      fix(3.1, 101.6, 10),
      fix(3.0, 101.5, 0),
      fix(3.0001, 101.5001, 5), // parked: a few metres
      fix(5.4, 100.3, 15), // Penang five minutes later: a jump
    ]);
    expect(pts).toEqual([{ lat: 3.0, lng: 101.5 }, { lat: 3.1, lng: 101.6 }]);
  });

  it('chunks share their joining point so the line has no gaps', () => {
    const pts = Array.from({ length: 12 }, (_, i) => ({ lat: i, lng: i }));
    const chunks = chunkPoints(pts, 5);
    expect(chunks.map((c) => c.length)).toEqual([5, 5, 4]);
    expect(chunks[0].at(-1)).toEqual(chunks[1][0]);
    expect(chunkPoints([{ lat: 1, lng: 1 }])).toEqual([]);
  });

  it('asks Google to pass through the middle fixes, not stop at them, on the no-traffic tier', async () => {
    const f = reply(200, {});
    vi.stubGlobal('fetch', f);
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, [fix(3, 101, 0), fix(3.01, 101.01, 5), fix(3.02, 101.02, 10)], memCache());
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://routes.googleapis.com/directions/v2:computeRoutes');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Goog-Api-Key']).toBe('K');
    expect(headers['X-Goog-FieldMask']).toBe('routes.legs.distanceMeters,routes.legs.steps.polyline.encodedPolyline,routes.polyline.encodedPolyline');
    expect(JSON.parse(String(init.body))).toEqual({
      origin: ll({ lat: 3, lng: 101 }), destination: ll({ lat: 3.02, lng: 101.02 }),
      intermediates: [{ ...ll({ lat: 3.01, lng: 101.01 }), via: true }],
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', regionCode: 'my',
    });
  });

  it('decodes Google polylines (the documented example)', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      { lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 },
    ]);
  });

  it('a road far longer than the drive is a detour Google invented, not the drive', () => {
    const chunk = [{ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }]; // ~1.1 km apart
    expect(parseChunkRoad(okBody('_p~iF~ps|U_ulLnnqC', 2000), chunk)).toHaveLength(2);
    expect(parseChunkRoad(okBody('_p~iF~ps|U_ulLnnqC', 9000), chunk)).toBeNull();
    expect(parseChunkRoad({}, chunk)).toBeNull();
  });

  it('no Google key: straight between fixes, no call', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const r = await roadTrack({}, [fix(3, 101, 0), fix(3.01, 101, 5)], memCache());
    expect(f).not.toHaveBeenCalled();
    expect(r).toEqual({ path: [{ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }], chunks: 1, roadChunks: 0 });
  });

  it('draws the road, and the next poll reads it back instead of asking Google again', async () => {
    const road = [{ lat: 3, lng: 101 }, { lat: 3.005, lng: 101.001 }, { lat: 3.01, lng: 101 }];
    const encoded = '_}hQ_qmgRg^gEg^fE'; // the three points above
    expect(decodePolyline(encoded)).toEqual(road);
    const f = reply(200, okBody(encoded, 1300));
    vi.stubGlobal('fetch', f);
    const cache = memCache();
    const fixes = [fix(3, 101, 0), fix(3.01, 101, 5)];
    expect(await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache)).toEqual({ path: road, chunks: 1, roadChunks: 1 });
    expect(await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache)).toEqual({ path: road, chunks: 1, roadChunks: 1 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('Google failing leaves that stretch straight, with no error, and is asked again later', async () => {
    const f = vi.fn(async () => { throw new Error('timeout'); });
    vi.stubGlobal('fetch', f);
    const cache = memCache();
    const fixes = [fix(3, 101, 0), fix(3.01, 101, 5)];
    const straight = { path: [{ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }], chunks: 1, roadChunks: 0 };
    expect(await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache)).toEqual(straight);
    expect(cache.store.size).toBe(0);

    vi.stubGlobal('fetch', reply(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }));
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache);
    expect(cache.store.size).toBe(0);

    vi.stubGlobal('fetch', reply(200, {}));
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache);
    expect(cache.store.get(chunkKey(drivenPoints(fixes)))).toBeNull();
  });

  it('a refused key (Routes API not enabled) leaves the line straight and is not cached', async () => {
    vi.stubGlobal('fetch', reply(403, { error: { code: 403, status: 'PERMISSION_DENIED' } }));
    const cache = memCache();
    const r = await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, [fix(3, 101, 0), fix(3.01, 101, 5)], cache);
    expect(r).toEqual({ path: [{ lat: 3, lng: 101 }, { lat: 3.01, lng: 101 }], chunks: 1, roadChunks: 0 });
    expect(cache.store.size).toBe(0);
  });
});

describe('the road cache log: how many stretches came from the cache and how many went to Google', () => {
  const road = '_}hQ_qmgRg^gEg^fE';
  const fixes = [fix(3, 101, 0), fix(3.01, 101, 5)];

  it('first view asks Google once, the next view reads the cache', async () => {
    vi.stubGlobal('fetch', reply(200, okBody(road, 1300)));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const cache = memCache();
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache);
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, cache);
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      { msg: 'gps-road-cache', chunks: 1, cacheHits: 0, googleCalls: 1, googleFailed: 0, skipped: 0 },
      { msg: 'gps-road-cache', chunks: 1, cacheHits: 1, googleCalls: 0, googleFailed: 0, skipped: 0 },
    ]);
    log.mockRestore();
  });

  it('a refused or failed Google call counts as a call and as failed', async () => {
    vi.stubGlobal('fetch', reply(429, { error: { code: 429 } }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, fixes, memCache());
    expect(log).toHaveBeenCalledWith({ msg: 'gps-road-cache', chunks: 1, cacheHits: 0, googleCalls: 1, googleFailed: 1, skipped: 0 });
    log.mockRestore();
  });

  it('no Google key or no drive: nothing is logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await roadTrack({}, fixes, memCache());
    await roadTrack({ GOOGLE_MAPS_API_KEY: 'K' }, [], memCache());
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('stretches past the per-call limit are counted as skipped', () => {
    const asked = Array.from({ length: MAX_CHUNKS }, () => ({ road: null, from: 'cache' as const }));
    expect(roadCacheLog(MAX_CHUNKS + 3, asked)).toEqual({ msg: 'gps-road-cache', chunks: MAX_CHUNKS + 3, cacheHits: MAX_CHUNKS, googleCalls: 0, googleFailed: 0, skipped: 3 });
  });
});
