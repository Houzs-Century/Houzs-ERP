import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPos2990KpiRulesCache, loadPos2990KpiRules, POS_2990_API } from './pos-2990-kpi-rules';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('loadPos2990KpiRules', () => {
  beforeEach(() => clearPos2990KpiRulesCache());

  it('reads the tile rules with the caller bearer and keeps them a minute', async () => {
    const f = vi.fn(async () => ok({ rules: [{ flagType: 'special', refs: ['Latex Seat'], countsAsRevenue: false, effectiveFrom: null }] }));
    const { rules, deliveryFees } = await loadPos2990KpiRules('Bearer t', f as typeof fetch, 1_000);
    expect(deliveryFees.size).toBe(0);
    expect(rules).toEqual([{ flagType: 'special', refs: ['Latex Seat'], countsAsRevenue: false, effectiveFrom: null }]);
    expect(f).toHaveBeenCalledWith(`${POS_2990_API}/commission/item-kpi/tile`, expect.objectContaining({ headers: { Authorization: 'Bearer t' } }));
    await loadPos2990KpiRules('Bearer t', f as typeof fetch, 50_000);
    expect(f).toHaveBeenCalledTimes(1);
    await loadPos2990KpiRules('Bearer t', f as typeof fetch, 62_000);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('throws (so the tile shows KPI unavailable) on a refusal, a bad body or no bearer', async () => {
    await expect(loadPos2990KpiRules('Bearer t', (async () => new Response('', { status: 401 })) as typeof fetch)).rejects.toThrow('2990_rules_http_401');
    await expect(loadPos2990KpiRules('Bearer t', (async () => ok({ nope: 1 })) as typeof fetch)).rejects.toThrow('2990_rules_bad_body');
    await expect(loadPos2990KpiRules(undefined, vi.fn() as typeof fetch)).rejects.toThrow('no_bearer');
  });

  it('reads the delivery fees not collected, and refuses a list it cannot read', async () => {
    const answer = (deliveryFeesNotCollected: unknown) => (async () => ok({ rules: [], deliveryFeesNotCollected })) as typeof fetch;
    await expect(loadPos2990KpiRules('Bearer t', answer([{ docNo: 'A' }]))).rejects.toThrow('2990_rules_bad_body');
    const { deliveryFees } = await loadPos2990KpiRules('Bearer t', answer([{ docNo: '2990-SO-2612-089', amountCenti: 25_000 }]));
    expect([...deliveryFees]).toEqual([['2990-SO-2612-089', 25_000]]);
  });

  it('drops a rule it cannot read', async () => {
    const { rules } = await loadPos2990KpiRules('Bearer t', (async () => ok({ rules: [{ flagType: 'bogus', refs: ['x'] }, { flagType: 'fabric', refs: [] }] })) as typeof fetch);
    expect(rules).toEqual([]);
  });
});
