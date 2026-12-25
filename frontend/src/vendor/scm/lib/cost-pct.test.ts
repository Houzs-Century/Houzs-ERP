// The cost % a product carries (owner 2026-12-10), shown and typed the same on desktop and phone.
import { describe, expect, it } from 'vitest';
import { fmtCostPct, parseCostPct } from './cost-pct';

describe('cost %', () => {
  it('shows basis points as a short %', () => {
    expect([5000, 1250, 10000, 5, 3333].map(fmtCostPct)).toEqual(['50%', '12.5%', '100%', '0.05%', '33.33%']);
    expect([null, undefined, 0].map(fmtCostPct)).toEqual(['—', '—', '—']);
  });

  it('reads a typed % as basis points', () => {
    expect(['50', '12.5', '12.5%', ' 100 ', '0.01'].map(parseCostPct)).toEqual([5000, 1250, 1250, 10000, 1]);
    expect(parseCostPct('')).toBeNull();
    expect(['0', '100.01', '-5', 'abc', '12.345', '1e2'].map(parseCostPct)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});
