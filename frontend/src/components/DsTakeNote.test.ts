import { describe, expect, it } from 'vitest';
import { dsTakeBatches } from './DsTakeNote';

describe('DS take note', () => {
  it('names every DS number a two-piece line stands on, not its single bound batch', () => {
    expect(dsTakeBatches('HC-DS403', [{ dsNo: 'HC-DS403' }, { dsNo: 'HC-DS404' }])).toEqual(['HC-DS403', 'HC-DS404']);
  });
  it('falls back to the bound batch, and says nothing for a PO batch', () => {
    expect(dsTakeBatches('2990-DS014', [])).toEqual(['2990-DS014']);
    expect(dsTakeBatches('HC-PO-1', undefined)).toEqual([]);
  });
});
