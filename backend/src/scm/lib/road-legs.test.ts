import { afterEach, describe, expect, it, vi } from 'vitest';
import { keptLegs, roadLegs, type LegStore } from './road-legs';

const env = { GOOGLE_MAPS_API_KEY: 'KEY123' };
const quotaDb = (answer: boolean) => ({ rpc: vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: answer, error: null })) });
const memory = (): LegStore & { kept: Map<string, number | null> } => {
  const kept = new Map<string, number | null>();
  return { kept, get: async (k) => kept.get(k), put: async (k, m) => { kept.set(k, m); } };
};
type Body = { origins: Array<{ waypoint: { location: { latLng: { latitude: number } } } }>; destinations: Array<{ waypoint: { location: { latLng: { latitude: number } } } }> };
const lat = (w: Body['origins'][number]) => w.waypoint.location.latLng.latitude;

const google = (skip: (from: number, to: number) => string | null = () => null) => {
  const f = vi.fn(async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)) as Body;
    return new Response(JSON.stringify(b.origins.flatMap((o, originIndex) => b.destinations.flatMap((d, destinationIndex): object[] => {
      const how = skip(lat(o), lat(d));
      if (how === 'missing') return [];
      const gap = lat(d) - lat(o);
      if (how === 'failed' && gap !== 0) return [{ originIndex, destinationIndex, status: { code: 13 }, condition: 'ROUTE_EXISTS' }];
      if (how === 'no-distance' && gap !== 0) return [{ originIndex, destinationIndex, condition: 'ROUTE_EXISTS' }];
      return [{ originIndex, destinationIndex, condition: how ?? 'ROUTE_EXISTS', ...(gap === 0 ? {} : { distanceMeters: Math.round(Math.abs(gap) * 100_000) + (gap < 0 ? 1 : 0) }) }];
    }))));
  });
  vi.stubGlobal('fetch', f);
  return f;
};
const A = { lat: 3.1, lng: 101.5 }, B = { lat: 3.2, lng: 101.5 }, C = { lat: 3.4, lng: 101.5 };
const units = (sb: ReturnType<typeof quotaDb>) => sb.rpc.mock.calls.map(([, a]) => (a.p_units as number[])[0]);

afterEach(() => vi.unstubAllGlobals());

describe('roadLegs', () => {
  it('counts against the shared matrix allowance and its own smaller daily share', async () => {
    google();
    const sb = quotaDb(true);
    await roadLegs(env, [A, B], sb, memory());
    const args = sb.rpc.mock.calls[0]![1] as { p_counters: string[]; p_units: number[]; p_caps: number[] };
    expect(args.p_counters.map((c) => c.replace(/:[\d-]+$/, ''))).toEqual(['google_matrix:month', 'google_matrix:day', 'route_legs:day']);
    expect([args.p_units, args.p_caps]).toEqual([[4, 4, 4], [9000, 320, 200]]);
  });

  it.each(['failed', 'no-distance'])('never keeps a %s pair as 0 km', async (how) => {
    google((from, to) => (from !== to ? how : null));
    const store = memory();
    expect(await roadLegs(env, [A, B], quotaDb(true), store)).toMatchObject({ ok: false });
    expect([...store.kept.values()]).toEqual([0, 0]);
  });

  it('gives metres from each point to each point, one way at a time', async () => {
    google();
    expect(await roadLegs(env, [A, B, C], quotaDb(true), memory())).toEqual({
      ok: true, metres: [[0, 10_000, 30_000], [10_001, 0, 20_000], [30_001, 20_001, 0]],
    });
  });

  it('asks Google once for a set of points; the same points in another order cost nothing', async () => {
    const f = google();
    const sb = quotaDb(true);
    const store = memory();
    await roadLegs(env, [A, B, C], sb, store);
    const again = await roadLegs(env, [C, A, B], sb, store);
    expect(again).toMatchObject({ ok: true, metres: [[0, 30_001, 20_001], [30_000, 0, 10_000], [20_000, 10_001, 0]] });
    expect(f).toHaveBeenCalledTimes(1);
    expect(units(sb)).toEqual([9]);
  });

  it('one added stop asks only its own legs', async () => {
    google();
    const sb = quotaDb(true);
    const store = memory();
    await roadLegs(env, [A, B], sb, store);
    expect(await roadLegs(env, [A, B, C], sb, store)).toMatchObject({ ok: true });
    expect(units(sb)).toEqual([4, 5]);
  });

  it('two stops at one address are one point to Google', async () => {
    google();
    const sb = quotaDb(true);
    expect(await roadLegs(env, [A, B, { ...B }], sb, memory())).toEqual({ ok: true, metres: [[0, 10_000, 10_000], [10_001, 0, 0], [10_001, 0, 0]] });
    expect(units(sb)).toEqual([4]);
  });

  it('a cap that is reached makes no call and keeps nothing', async () => {
    const f = google();
    const store = memory();
    expect(await roadLegs(env, [A, B], quotaDb(false), store)).toEqual({ ok: false, reason: 'road data paused: free Google limit reached' });
    expect(f).not.toHaveBeenCalled();
    expect(store.kept.size).toBe(0);
  });

  it('legs already kept are served even when the cap is reached', async () => {
    google();
    const store = memory();
    await roadLegs(env, [A, B], quotaDb(true), store);
    expect(await roadLegs(env, [A, B], quotaDb(false), store)).toMatchObject({ ok: true });
  });

  it('a pair with no road is kept, so it is not paid for again, and fails the set', async () => {
    const f = google((from, to) => (from === B.lat && to === A.lat ? 'ROUTE_NOT_FOUND' : null));
    const store = memory();
    expect(await roadLegs(env, [A, B], quotaDb(true), store)).toEqual({ ok: false, reason: 'no road between two of the stops' });
    expect(await roadLegs(env, [A, B], quotaDb(true), store)).toMatchObject({ ok: false });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a pair missing from the reply is an error, never 0 km, and is asked again next time', async () => {
    const f = google((from, to) => (from === B.lat && to === A.lat ? 'missing' : null));
    const store = memory();
    expect(await roadLegs(env, [A, B], quotaDb(true), store)).toMatchObject({ ok: false });
    await roadLegs(env, [A, B], quotaDb(true), store);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a Google error or no key gives the reason', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    expect(await roadLegs(env, [A, B], quotaDb(true), memory())).toEqual({ ok: false, reason: 'Google Maps did not answer' });
    const sb = quotaDb(true);
    expect(await roadLegs({}, [A, B], sb, memory())).toMatchObject({ ok: false });
    expect(sb.rpc).not.toHaveBeenCalled();
  });
});

describe('keptLegs', () => {
  it('keeps every pair for the Google window of 29 days, a pair with no road too', async () => {
    const put = vi.fn(async (_key: string, _value: string, _opts?: { expirationTtl?: number }) => {});
    const store = keptLegs({ get: async () => null, put } as unknown as KVNamespace);
    await store.put('a|b', 1200);
    await store.put('a|c', null);
    expect(put.mock.calls.map(([key, value, opts]) => [key, value, opts?.expirationTtl])).toEqual([
      ['road-leg:v1:a|b', '{"metres":1200}', 29 * 86_400],
      ['road-leg:v1:a|c', '{"metres":null}', 29 * 86_400],
    ]);
  });
});
