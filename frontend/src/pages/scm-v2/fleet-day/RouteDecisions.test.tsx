import { describe, expect, test } from 'vitest';
import { orderText } from './RouteDecisions';

describe('orderText', () => {
  test('marks the stops whose place changed', () => {
    expect(orderText({ before_order: ['SO-1', 'SO-2', 'SO-3'], after_order: ['SO-2', 'SO-1', 'SO-3'] })).toBe('SO-2*, SO-1*, SO-3');
  });
});
