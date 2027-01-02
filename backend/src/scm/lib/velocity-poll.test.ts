import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { parseDevices, pollVelocity, tokenKeepSeconds } from './velocity-poll';

const dev = {
  id: 1160441, vehicle_registration: 'VRH 9058', lat: 2.703637, lon: 101.886634,
  speed: 0, speed_measure_text: 'KM/H', direction: 317.0, ignition: 'Y',
  street: 'Jalan Saujana Indah 2', town: 'Seremban', timestamp: '1791968775',
};

describe('parseDevices', () => {
  it('maps a Velocity device to a fix with a normalized plate and ISO time', () => {
    expect(parseDevices({ devices: [dev] })).toEqual([{
      deviceId: '1160441', plate: 'VRH9058', lat: 2.703637, lng: 101.886634,
      speedKmh: 0, heading: 317, ignition: true,
      street: 'Jalan Saujana Indah 2, Seremban',
      recordedAt: new Date(1791968775 * 1000).toISOString(),
      odometerM: null,
    }]);
  });

  it('converts MPH to km/h', () => {
    expect(parseDevices({ devices: [{ ...dev, speed: 10, speed_measure_text: 'MPH' }] })[0].speedKmh).toBeCloseTo(16.09, 2);
  });

  it('drops devices with no plate, no position, a bad position or no time', () => {
    const bad = [
      { ...dev, vehicle_registration: '' },
      { ...dev, lat: null },
      { ...dev, lat: 99.9999999 },
      { ...dev, timestamp: undefined },
    ];
    expect(parseDevices({ devices: bad })).toEqual([]);
    expect(parseDevices(null)).toEqual([]);
  });
});

describe('pollVelocity when the provider fails for a moment', () => {
  const env = { VELOCITY_REFRESH_TOKEN: 'zztest', VELOCITY_CUSTOMER_ID: '1' } as unknown as Env;
  const good = [Response.json({ token: 'zztest' }), Response.json({ devices: [] })];
  const run = async (...answers: Array<Response | Error>) => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => {
      const next = answers.shift();
      if (!next || next instanceof Error) throw next ?? new Error('asked too often');
      return next.clone();
    });
    vi.stubGlobal('fetch', fetcher);
    const settled = pollVelocity(env).then((value) => ({ value }), (error: Error) => ({ error: error.message }));
    await vi.runAllTimersAsync();
    return { ...(await settled), fetcher };
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('asks again after a 520 or no answer, with the same sign-in key', async () => {
    for (const first of [new Response('', { status: 520 }), new Error('timed out')]) {
      const r = await run(first, ...good);
      expect(r).toMatchObject({ value: { devices: 0, stored: 0 } });
      expect(r.fetcher).toHaveBeenCalledTimes(3);
      expect((r.fetcher.mock.calls[1]![1].body as FormData).get('token')).toBe('zztest');
    }
  });

  it('still fails when the second try fails too', async () => {
    const down = () => new Response('', { status: 520 });
    const r = await run(down(), down(), ...good);
    expect(r).toMatchObject({ error: 'velocity POST /vapi/v1/accounts/users/oauth2/refresh/ -> 520' });
    expect(r.fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not ask again after a refusal', async () => {
    const r = await run(new Response('', { status: 401 }), ...good);
    expect(r).toMatchObject({ error: expect.stringContaining('-> 401') });
    expect(r.fetcher).toHaveBeenCalledTimes(1);
  });
});

const jwt = (expSeconds: number | null) => `h.${btoa(JSON.stringify(expSeconds == null ? {} : { exp: expSeconds })).replace(/=+$/, '')}.s`;

describe('tokenKeepSeconds', () => {
  const now = 1_800_000_000_000;
  it('keeps a sign-in until 2 minutes before its own expiry', () => {
    expect(tokenKeepSeconds(jwt(now / 1000 + 3600), now)).toBe(3480);
  });
  it('keeps nothing when the expiry is near, past or cannot be read', () => {
    for (const token of [jwt(now / 1000 + 170), jwt(now / 1000 - 10), jwt(null), 'opaque']) expect(tokenKeepSeconds(token, now)).toBe(0);
  });
});

describe('pollVelocity keeps the sign-in between runs', () => {
  const SIGN_IN = '/vapi/v1/accounts/users/oauth2/refresh/';
  const KEY = 'velocity:access_token';
  const store = new Map<string, string>();
  const put = vi.fn(async (k: string, v: string, _o: { expirationTtl: number }) => { store.set(k, v); });
  const cache = { get: async (k: string) => store.get(k) ?? null, put, delete: async (k: string) => { store.delete(k); } };
  const envWith = (SESSION_CACHE: unknown) => ({ VELOCITY_REFRESH_TOKEN: 'zztest', VELOCITY_CUSTOMER_ID: '1', SESSION_CACHE }) as unknown as Env;
  const env = envWith(cache);
  const fresh = () => jwt(Math.floor(Date.now() / 1000) + 3600);
  const provider = (token: string, positions: (auth: string) => Response = () => Response.json({ devices: [] })) => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      asked.push(path);
      return path === SIGN_IN ? Response.json({ token }) : positions((init.headers as Record<string, string>).Authorization);
    });
    return { signIns: () => asked.filter((p) => p === SIGN_IN).length };
  };
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); store.clear(); put.mockClear(); });

  it('signs in once for several runs, and the kept sign-in runs out before its own expiry', async () => {
    const p = provider(fresh());
    for (let i = 0; i < 3; i++) await pollVelocity(env);
    expect(p.signIns()).toBe(1);
    expect(put.mock.calls[0]![2].expirationTtl).toBeLessThanOrEqual(3480);
  });

  it('signs in every run when the expiry cannot be read', async () => {
    const p = provider('opaque');
    await pollVelocity(env);
    await pollVelocity(env);
    expect(p.signIns()).toBe(2);
    expect(store.size).toBe(0);
  });

  it('a kept sign-in that is refused, or brings no list, leads to a fresh one in the same run', async () => {
    for (const stale of [() => new Response('', { status: 401 }), () => new Response('', { status: 403 }), () => Response.json({ detail: 'expired' })]) {
      store.set(KEY, 'stale');
      const token = fresh();
      const p = provider(token, (auth) => (auth === 'Bearer stale' ? stale() : Response.json({ devices: [] })));
      expect(await pollVelocity(env)).toMatchObject({ devices: 0 });
      expect(p.signIns()).toBe(1);
      expect(store.get(KEY)).toBe(token);
    }
  });

  it('a fresh sign-in that is refused fails the run and is not kept', async () => {
    const p = provider(fresh(), () => new Response('', { status: 401 }));
    await expect(pollVelocity(env)).rejects.toThrow('-> 401');
    expect(p.signIns()).toBe(1);
    expect(store.size).toBe(0);
  });

  it('still works when the cache does not answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const down = async () => { throw new Error('cache down'); };
    provider(fresh());
    expect(await pollVelocity(envWith({ get: down, put: down, delete: down }))).toMatchObject({ devices: 0 });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('never writes the sign-in to the log or the error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    store.set(KEY, 'zzsecret');
    provider('zzsecret', () => new Response('', { status: 400 }));
    const error = await pollVelocity(env).catch((e: Error) => e.message);
    expect(error).toContain('-> 400');
    expect(`${error}${JSON.stringify(warn.mock.calls)}`).not.toContain('zzsecret');
  });
});
