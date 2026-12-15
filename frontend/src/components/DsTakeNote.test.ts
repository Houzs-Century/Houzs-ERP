import { describe, expect, it } from 'vitest';
import { dsTakeBatches } from './DsTakeNote';

describe('DS take note', () => {
  it('names every DS lot a two-piece line sits on, not its single bound batch', () => {
    expect(dsTakeBatches('HC-DS405', [{ po: 'HC-DS403' }, { po: 'HC-DS406' }, { po: 'HC-PO-2611-325' }])).toEqual(['HC-DS403', 'HC-DS406']);
  });
  it('falls back to the bound batch, and says nothing for a PO batch', () => {
    expect(dsTakeBatches('2990-DS014', [])).toEqual(['2990-DS014']);
    expect(dsTakeBatches('HC-PO-1', [{ po: 'HC-PO-1' }])).toEqual([]);
  });
});
