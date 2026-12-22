import { describe, expect, test } from 'vitest';
import { pendingItemsNote } from './do-pending-note';

const line = (soItemId: string, docNo: string, itemCode: string, remaining: number, lineSeq: number) =>
  ({ soItemId, docNo, itemCode, remaining, lineSeq });

describe('DO note names what its Sales Orders still owe', () => {
  test('a line left off the DO, and a line sent short, are both pending', () => {
    const note = pendingItemsNote(
      [line('a1', 'HC-SO-2611-108', 'AK- ESSENTIAL BED', 1, 0), line('a2', 'HC-SO-2611-108', 'AK- ESSENTIAL BOLSTER', 2, 1), line('a3', 'HC-SO-2611-108', 'PILLOW', 4, 2)],
      new Map([['a1', 1], ['a3', 1]]),
    );
    expect(note).toBe('Pending items, not on this DO - HC-SO-2611-108: AK- ESSENTIAL BOLSTER x2, PILLOW x3');
  });

  test('a merged DO groups the pending lines per Sales Order, in order', () => {
    const note = pendingItemsNote(
      [line('b2', 'SO-B', 'SOFA', 1, 1), line('a1', 'SO-A', 'BED', 1, 0), line('b1', 'SO-B', 'TABLE', 1, 0)],
      new Map([['a1', 1]]),
    );
    expect(note).toBe('Pending items, not on this DO - SO-B: TABLE x1, SOFA x1');
  });

  test('a DO that finishes its orders has no note', () => {
    expect(pendingItemsNote([line('a1', 'SO-A', 'BED', 2, 0), line('a2', 'SO-A', 'DONE', 0, 1)], new Map([['a1', 2]]))).toBeNull();
  });
});
