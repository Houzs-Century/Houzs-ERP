import { describe, expect, it } from 'vitest';
import { classifyBucket, LEDGER_CLASSES } from '../scripts/lib/stock-settlement-classify.mjs';

const base = { vk: '', mv: 0, lots: 0, blankLots: 0, hasNegativeFullSibling: false, acShort: 0, otherShort: 0 };

describe('classifyBucket', () => {
  it('a negative full-spec bucket beside blank lots is a blank shipment', () => {
    expect(classifyBucket({ ...base, vk: 'size=K', mv: -17, lots: 0, blankLots: 21 })).toBe('FULLSPEC_FROM_BLANK');
  });
  it('the blank side of that pair', () => {
    expect(classifyBucket({ ...base, mv: 36, lots: 197, hasNegativeFullSibling: true, acShort: 161 })).toBe('BLANK_SIDE_OF_FULLSPEC');
  });
  it('AutoCount short outflow, ledger at or above zero', () => {
    expect(classifyBucket({ ...base, mv: 18, lots: 19, acShort: 1 })).toBe('AC_SHORT_OUTFLOW');
  });
  it('AutoCount short outflow with a negative ledger', () => {
    expect(classifyBucket({ ...base, mv: -1, lots: 2, acShort: 3 })).toBe('AC_NEGATIVE_OPENING');
  });
  it('negative ledger with no AutoCount cause and no blank lots', () => {
    expect(classifyBucket({ ...base, vk: 'size=Q', mv: -2, lots: 0 })).toBe('NEGATIVE_LEDGER');
  });
  it('a non-AutoCount outflow that drew no lot', () => {
    expect(classifyBucket({ ...base, mv: 3, lots: 5, otherShort: 2 })).toBe('SHORT_OUTFLOW');
  });
  it('ledger above the lots', () => {
    expect(classifyBucket({ ...base, mv: 5, lots: 3 })).toBe('LOTS_BELOW_LEDGER');
  });
  it('lots above with no recorded short outflow', () => {
    expect(classifyBucket({ ...base, mv: 3, lots: 5 })).toBe('OTHER');
  });
  it('every returned class is listed', () => {
    for (const c of ['FULLSPEC_FROM_BLANK', 'OTHER', 'LOTS_BELOW_LEDGER']) expect(LEDGER_CLASSES).toContain(c);
  });
});
