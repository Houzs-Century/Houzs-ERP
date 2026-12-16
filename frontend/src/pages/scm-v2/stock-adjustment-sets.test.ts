import { describe, expect, it } from 'vitest';
import { nextSetName, setChecks, type SetLine } from './stock-adjustment-sets';

const l = (o: Partial<SetLine>): SetLine => ({ _key: Math.random().toString(36), itemCode: '5119-1NA', itemGroup: 'sofa', qty: 1, giveDs: true, setGroup: 'Set A', variants: { fabricCode: 'CH141-01' }, ...o });

describe('Add stock sofa sets', () => {
  it('names the next free set', () => {
    expect(nextSetName([])).toBe('Set A');
    expect(nextSetName([{ setGroup: 'Set A' }, { setGroup: '' }])).toBe('Set B');
  });
  it('passes a clean set', () => {
    expect(setChecks([l({ itemCode: '5119-1A(LHF)' }), l({ itemCode: '5119-L(RHF)' })])).toEqual({ errors: [], warnings: [] });
  });
  it('refuses a one-line set, a non-sofa line, a missing DS tick and uneven quantities', () => {
    expect(setChecks([l({})]).errors[0]).toMatch(/only one line/);
    expect(setChecks([l({}), l({ itemGroup: 'bedframe' })]).errors.join()).toMatch(/only sofa/);
    expect(setChecks([l({}), l({ giveDs: false })]).errors.join()).toMatch(/DS number/);
    expect(setChecks([l({ qty: 2 }), l({ qty: 1 })]).errors.join()).toMatch(/same Qty/);
  });
  it('warns on mixed models and fabrics', () => {
    const w = setChecks([l({ itemCode: '5119-1NA' }), l({ itemCode: '8069-L', variants: { fabricCode: 'BO315-21' } })]).warnings.join();
    expect(w).toMatch(/mixes models/);
    expect(w).toMatch(/mixes fabrics/);
  });
});
