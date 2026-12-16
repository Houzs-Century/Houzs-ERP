import { describe, expect, it } from 'vitest';
import { moveColumn, sanitizeOrder } from './useColumnOrder';

describe('column order', () => {
  it('moves a column to another slot, never across a pinned one', () => {
    expect(moveColumn([0, 1, 2, 3, 4], 3, 1, 1, 1)).toEqual([0, 3, 1, 2, 4]);
    expect(moveColumn([0, 1, 2, 3, 4], 1, 3, 1, 1)).toEqual([0, 2, 3, 1, 4]);
    expect(moveColumn([0, 1, 2, 3, 4], 2, 0, 1, 1)).toEqual([0, 1, 2, 3, 4]);
    expect(moveColumn([0, 1, 2, 3, 4], 4, 2, 1, 1)).toEqual([0, 1, 2, 3, 4]);
  });
  it('keeps a stored order only when it still fits the table', () => {
    expect(sanitizeOrder([0, 2, 1, 3], 4, 1, 1)).toEqual([0, 2, 1, 3]);
    expect(sanitizeOrder([0, 2, 1], 4, 1, 1)).toBeNull();
    expect(sanitizeOrder([1, 0, 2, 3], 4, 1, 1)).toBeNull();
    expect(sanitizeOrder([0, 1, 1, 3], 4, 1, 1)).toBeNull();
    expect(sanitizeOrder('x', 4, 1, 1)).toBeNull();
  });
});
