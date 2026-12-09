import { describe, expect, it } from 'vitest';
import { soldToWithAssigned } from './consignment-sold-queries';

describe('soldToWithAssigned (every PC screen Sold To cell)', () => {
  it('shipped SOs first, then assigned ones not yet shipped, marked', () => {
    expect(soldToWithAssigned(['2990-SO-2612-005'], [{ soDocNo: '2990-SO-2612-009' }, { soDocNo: '2990-SO-2612-005' }]))
      .toEqual(['2990-SO-2612-005', '2990-SO-2612-009 (assigned)']);
    expect(soldToWithAssigned([], [])).toEqual([]);
  });
});
