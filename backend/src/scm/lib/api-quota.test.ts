import { describe, it, expect } from 'vitest';
import { pacificPeriods, reserveQuota, googleMatrixReserve } from './api-quota';
import { fakeSb } from './fake-postgrest';

describe('pacificPeriods', () => {
  it('07:59Z on 1 Dec is still 30 Nov in Pacific', () => {
    expect(pacificPeriods(new Date('2026-12-01T07:59:00Z'))).toEqual({ day: '2026-11-30', month: '2026-11' });
  });
  it('08:00Z on 1 Dec is 1 Dec in Pacific', () => {
    expect(pacificPeriods(new Date('2026-12-01T08:00:00Z'))).toEqual({ day: '2026-12-01', month: '2026-12' });
  });
});

describe('reserveQuota', () => {
  const items = [{ counter: 'a', units: 4, cap: 10 }, { counter: 'b', units: 1, cap: 2 }];
  const run = (handler?: (args: Record<string, unknown>) => unknown) => {
    const sb = fakeSb({});
    if (handler) sb.rpcHandlers['reserve_api_quota'] = handler;
    return { sb, result: reserveQuota(sb, items) };
  };

  it('passes the arrays in order and returns true on data true', async () => {
    const { sb, result } = run(() => true);
    expect(await result).toBe(true);
    expect(sb.rpcCalls).toEqual([{ fn: 'reserve_api_quota', args: { p_counters: ['a', 'b'], p_units: [4, 1], p_caps: [10, 2] } }]);
  });
  it('returns false on data false', async () => {
    expect(await run(() => false).result).toBe(false);
  });
  it('fails closed on an rpc error', async () => {
    expect(await run(() => { throw new Error('boom'); }).result).toBe(false);
    expect(await run().result).toBe(false);
  });
  it('treats anything but exactly true as refusal', async () => {
    expect(await run(() => 'true').result).toBe(false);
  });
});

describe('googleMatrixReserve', () => {
  it('reserves the month and day counters with caps 9000 / 320', async () => {
    const sb = fakeSb({});
    sb.rpcHandlers['reserve_api_quota'] = () => true;
    await googleMatrixReserve(sb, 9, new Date('2026-12-14T20:00:00Z'));
    expect(sb.rpcCalls[0]!.args).toEqual({
      p_counters: ['google_matrix:month:2026-12', 'google_matrix:day:2026-12-14'],
      p_units: [9, 9],
      p_caps: [9000, 320],
    });
  });
});
