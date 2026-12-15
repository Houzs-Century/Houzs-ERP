import { describe, expect, test } from 'vitest';

import { mergeColumnOrder } from './mergeColumnOrder';

describe('mergeColumnOrder — a column added after a view was saved lands beside its neighbour', () => {
  const board = ['so', 'delivery_date', 'amended', 'deliver_before', 'address', 'delivered'];

  test('Deliver Before joins a saved view right after the delivery dates, not after Delivered', () => {
    expect(mergeColumnOrder(['so', 'delivery_date', 'amended', 'address', 'delivered'], board))
      .toEqual(['so', 'delivery_date', 'amended', 'deliver_before', 'address', 'delivered']);
  });

  test('the saved order is kept even when it differs from the board order', () => {
    expect(mergeColumnOrder(['delivered', 'amended', 'so', 'delivery_date', 'address'], board))
      .toEqual(['delivered', 'amended', 'deliver_before', 'so', 'delivery_date', 'address']);
  });

  test('a new first column goes first; unknown saved keys and repeats drop out', () => {
    expect(mergeColumnOrder(['delivery_date', 'gone', 'delivery_date'], ['so', 'delivery_date']))
      .toEqual(['so', 'delivery_date']);
  });

  test('an empty saved order is the board order', () => {
    expect(mergeColumnOrder([], board)).toEqual(board);
  });
});
