import { describe, expect, test } from 'vitest';
import { decisionText, orderText } from './RouteDecisions';

describe('decisionText', () => {
  test('a Re-plan move names the lorry it went to', () => {
    expect(decisionText({ decision: 'MOVED', to_plate: 'VQE 9058' })).toBe('Moved to VQE 9058');
    expect(decisionText({ decision: 'APPROVED', to_plate: null })).toBe('Approved');
  });
});

describe('orderText', () => {
  test('marks the stops whose place changed', () => {
    expect(orderText({ before_order: ['SO-1', 'SO-2', 'SO-3'], after_order: ['SO-2', 'SO-1', 'SO-3'] })).toBe('SO-2*, SO-1*, SO-3');
  });
});
