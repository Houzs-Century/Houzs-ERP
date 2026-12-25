import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPlanBody, callGeoapifyPlan, parsePlan, planCredits, planWithQuota, uniqueLocations } from './geoapify-plan';

const warehouse = { lat: 3.1, lng: 101.6 };
const stops = (n: number) => Array.from({ length: n }, (_, i) => ({ ref: `S${i}`, lat: 3.2 + i / 100, lng: 101.7, serviceMinutes: 30 }));
const body = (n: number) => buildPlanBody({ warehouse, lorryIds: ['L1'], stops: stops(n) });
const sample = {
  type: 'FeatureCollection',
  features: [
    { properties: { agent_index: 1, actions: [{ type: 'start' }, { type: 'job', job_index: 0, job_id: 'S0' }, { type: 'end' }] } },
    { properties: { agent_index: 0, actions: [{ type: 'start' }, { type: 'job', job_index: 2, job_id: 'S2' }, { type: 'job', job_index: 1, job_id: 'S1' }, { type: 'end' }] } },
  ],
};

afterEach(() => vi.unstubAllGlobals());

describe('planCredits', () => {
  it.each([[10, 100], [17, 170], [5, 25]])('n=%i costs %i', (n, credits) => expect(planCredits(n)).toBe(credits));
});

describe('buildPlanBody', () => {
  it('1 lorry + 9 stops is 10 unique locations (start = end = warehouse counts once)', () => {
    expect(uniqueLocations(body(9))).toBe(10);
  });
  it('lorry becomes an agent from and to the warehouse, stop a job with service seconds', () => {
    const b = body(1);
    expect(b.agents).toEqual([{ id: 'L1', start_location: [101.6, 3.1], end_location: [101.6, 3.1] }]);
    expect(b.jobs).toEqual([{ id: 'S0', location: [101.7, 3.2], duration: 1800 }]);
  });
});

describe('parsePlan', () => {
  it('maps each agent to its ordered stop ids, skipping start/end', () => {
    expect(parsePlan(sample, 2)).toEqual([{ agentIndex: 0, stopIds: ['S2', 'S1'] }, { agentIndex: 1, stopIds: ['S0'] }]);
  });
  it('null for a reply without features', () => expect(parsePlan({ message: 'x' }, 1)).toBeNull());
  it('null when an agent_index is past the agents we sent', () => expect(parsePlan(sample, 1)).toBeNull());
});

describe('planWithQuota', () => {
  const quotaDb = (answer: boolean) => ({ rpc: vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: answer, error: null })) });
  const geoapifyReplies = (json: unknown) => {
    const f = vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify(json), { status: 200 }));
    vi.stubGlobal('fetch', f);
    return f;
  };
  it('returns jobs no route carries as unrouted', async () => {
    const two = buildPlanBody({ warehouse, lorryIds: ['L1'], stops: stops(2) });
    geoapifyReplies({ features: [{ properties: { agent_index: 0, actions: [{ type: 'start' }, { type: 'job', job_id: 'S0' }, { type: 'end' }] } }] });
    const r = await planWithQuota(quotaDb(true), 'K', two, new Date());
    expect(r).toEqual({ ok: true, routes: [{ agentIndex: 0, stopIds: ['S0'] }], unrouted: ['S1'] });
  });
  it('an out-of-range agent_index is a reply not understood', async () => {
    geoapifyReplies(sample);
    const r = await planWithQuota(quotaDb(true), 'K', body(3), new Date());
    expect(r).toEqual({ ok: false, reason: 'Geoapify reply not understood' });
  });
  it('reserves credits and one plan in one call, then calls once', async () => {
    const sb = quotaDb(true);
    const f = geoapifyReplies({ features: [sample.features[1]] });
    const r = await planWithQuota(sb, 'K', body(9), new Date('2026-12-14T23:59:00Z'));
    expect(sb.rpc.mock.calls.map(([, args]) => args)).toEqual([{
      p_counters: ['geoapify_credits:day:2026-12-14', 'geoapify_plans:day:2026-12-14'],
      p_units: [100, 1],
      p_caps: [2500, 5],
    }]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
  });
  it('a refused reserve makes no call', async () => {
    const f = geoapifyReplies(sample);
    const r = await planWithQuota(quotaDb(false), 'K', body(9), new Date());
    expect(f).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: false, reason: 'daily free plan limit reached, plan by hand' });
  });
});

describe('callGeoapifyPlan', () => {
  it('key goes in the query, and a failure reason never carries URL or key', async () => {
    const f = vi.fn(async (_u: string, _i: RequestInit) => { throw new Error('boom https://api.geoapify.com/v1/routeplanner?apiKey=SECRETKEY'); });
    vi.stubGlobal('fetch', f);
    const r = await callGeoapifyPlan('SECRETKEY', body(1));
    expect(f.mock.calls[0]![0]).toBe('https://api.geoapify.com/v1/routeplanner?apiKey=SECRETKEY');
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/SECRETKEY|geoapify\.com/);
  });
  it('non-200 is ok:false with the status only', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 429 })));
    expect(await callGeoapifyPlan('K', body(1))).toEqual({ ok: false, reason: 'Geoapify answered HTTP 429' });
  });
});
