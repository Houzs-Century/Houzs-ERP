import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { parseDevices, pollVelocity } from './velocity-poll';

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
