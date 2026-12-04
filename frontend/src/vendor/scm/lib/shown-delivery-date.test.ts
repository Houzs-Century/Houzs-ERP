import { describe, expect, test } from 'vitest';
import { shownDeliveryDate } from './shown-delivery-date';

describe('shownDeliveryDate', () => {
  test('a scheduled order shows the scheduled date, not the customer date (HC-SO-006437)', () => {
    expect(shownDeliveryDate({ customer_delivery_date: '2026-12-03', amended_delivery_date: '2026-12-10' })).toBe('2026-12-10');
  });
  test('an earlier scheduled date still wins', () => {
    expect(shownDeliveryDate({ customer_delivery_date: '2026-12-10', amended_delivery_date: '2026-12-05' })).toBe('2026-12-05');
  });
  test('not scheduled yet: the customer date', () => {
    expect(shownDeliveryDate({ customer_delivery_date: '2026-12-03', amended_delivery_date: null })).toBe('2026-12-03');
    expect(shownDeliveryDate({ customer_delivery_date: '2026-12-03', amended_delivery_date: ' ' })).toBe('2026-12-03');
    expect(shownDeliveryDate({ customer_delivery_date: '2026-12-03' })).toBe('2026-12-03');
  });
});
