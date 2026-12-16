import { describe, expect, it } from 'vitest';
import { variantComplete } from './VariantAxisFields';

describe('variantComplete (Fill variant: Save waits for every axis)', () => {
  it('a bedframe needs fabric, gap, divan and leg', () => {
    expect(variantComplete('bedframe', { fabricCode: 'PC151-01', gap: '10"', divanHeight: '8"' })).toBe(false);
    expect(variantComplete('bedframe', { fabricCode: 'PC151-01', gap: '10"', divanHeight: '8"', legHeight: '4"' })).toBe(true);
  });
  it('a sofa needs fabric, seat size and leg', () => {
    expect(variantComplete('sofa', { fabricCode: 'PC151-01', seatHeight: '30"' })).toBe(false);
    expect(variantComplete('sofa', { fabricCode: 'PC151-01', seatHeight: '30"', legHeight: '4"' })).toBe(true);
    expect(variantComplete('sofa', { fabricCode: ' ', seatHeight: '30"', legHeight: '4"' })).toBe(false);
  });
});
