import { describe, expect, it } from 'vitest';
import { transferDeliveryState } from './stock-queries';

describe('transferDeliveryState', () => {
  it('is waiting only while posted, marked as needing a lorry, and without a live job', () => {
    expect(transferDeliveryState({ status: 'POSTED', needs_delivery: true }, false)).toBe('waiting');
    expect(transferDeliveryState({ status: 'POSTED', needs_delivery: true }, true)).toBe('arranged');
    expect(transferDeliveryState({ status: 'POSTED', needs_delivery: false }, false)).toBe('not_needed');
    expect(transferDeliveryState({ status: 'CANCELLED', needs_delivery: true }, false)).toBe('not_needed');
  });

  it('says nothing for a transfer that was never asked', () => {
    expect(transferDeliveryState({ status: 'POSTED', needs_delivery: null }, false)).toBe('not_asked');
    expect(transferDeliveryState({ status: 'POSTED' }, false)).toBe('not_asked');
  });
});
