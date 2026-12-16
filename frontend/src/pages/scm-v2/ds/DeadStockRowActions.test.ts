import { describe, expect, it } from 'vitest';
import { showsInlineAllocate } from './DeadStockRowActions';

describe('inline Allocate on a DS row (owner 2026-12-16)', () => {
  it('2990 keeps it; a Houzs DS piece binds by queue, so it has none', () => {
    expect(showsInlineAllocate('allocate', true, { dsFirst: false })).toBe(true);
    expect(showsInlineAllocate('allocate', true, { dsFirst: true })).toBe(false);
    expect(showsInlineAllocate('allocate', false, { dsFirst: false })).toBe(false);
    expect(showsInlineAllocate('release', true, { dsFirst: false })).toBe(false);
    expect(showsInlineAllocate(null, true, { dsFirst: false })).toBe(false);
  });
});
