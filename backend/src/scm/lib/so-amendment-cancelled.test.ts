import { describe, expect, test } from 'vitest';
import soAmendmentsSrc from '../routes/so-amendments.ts?raw';
import { soAmendmentRefusedForCancelledSo } from './so-amendment-cancelled';

describe('an amendment on a cancelled SO cannot be approved', () => {
  test('the rule', () => {
    expect(soAmendmentRefusedForCancelledSo('CANCELLED')).toBe(true);
    expect(soAmendmentRefusedForCancelledSo(' cancelled ')).toBe(true);
    expect(soAmendmentRefusedForCancelledSo('CONFIRMED')).toBe(false);
    expect(soAmendmentRefusedForCancelledSo(null)).toBe(false);
  });

  /* The approve path reads the SO fresh right before it applies; the refusal
     must sit on that read, before applySoAmendment runs. */
  test('the approve path checks it before applying', () => {
    const src = soAmendmentsSrc;
    const check = src.indexOf('soAmendmentRefusedForCancelledSo(');
    const apply = src.indexOf('applied = await applySoAmendment(');
    expect(check).toBeGreaterThan(0);
    expect(apply).toBeGreaterThan(check);
    const po = src.indexOf('export async function approvePoCommandHandler(');
    const poCheck = src.indexOf('soAmendmentRefusedForCancelledSo(', po);
    const revise = src.indexOf('revised = await reviseBoundPo(', po);
    expect(poCheck).toBeGreaterThan(po);
    expect(revise).toBeGreaterThan(poCheck);
  });
});
