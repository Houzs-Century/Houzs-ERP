import { describe, expect, it } from 'vitest';
import { narrowedBy } from './narrowedBy';

describe('narrowedBy', () => {
  const all = ['SOFA', 'MATTRESS'];
  const byPick = { KL: ['SOFA', 'MATTRESS'], PG: ['SOFA'] };

  it('no pick: the whole table', () => {
    expect(narrowedBy(all, byPick, null)).toBe(all);
  });
  it('a pick: the rows of that pick', () => {
    expect(narrowedBy(all, byPick, 'PG')).toEqual(['SOFA']);
  });
  it('a pick with no rows: an empty table, not the whole one', () => {
    expect(narrowedBy(all, byPick, 'SBH')).toEqual([]);
  });
  it('a report cached before it carried the per-pick rows: the whole table', () => {
    expect(narrowedBy(all, undefined, 'KL')).toBe(all);
  });
});
