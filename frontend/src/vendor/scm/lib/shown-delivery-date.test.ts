import { describe, expect, test } from 'vitest';
import { shownDeliveryDate, splitDeliveryDates } from './shown-delivery-date';

describe('splitDeliveryDates', () => {
  test('a scheduled order keeps both dates apart (HC-SO-013478)', () => {
    expect(splitDeliveryDates({ customer_delivery_date: '2026-12-07', amended_delivery_date: '2026-10-24' })).toEqual({ customer: '2026-12-07', scheduled: '2026-10-24' });
  });
  test('not scheduled yet: scheduled is null, the customer date stays', () => {
    expect(splitDeliveryDates({ customer_delivery_date: '2026-12-07', amended_delivery_date: null })).toEqual({ customer: '2026-12-07', scheduled: null });
    expect(splitDeliveryDates({ customer_delivery_date: '2026-12-07', amended_delivery_date: ' ' })).toEqual({ customer: '2026-12-07', scheduled: null });
    expect(splitDeliveryDates({ customer_delivery_date: '2026-12-07' })).toEqual({ customer: '2026-12-07', scheduled: null });
  });
  test('the list column rule is unchanged: scheduled, else customer', () => {
    const row = { customer_delivery_date: '2026-12-07', amended_delivery_date: '2026-10-24' };
    expect(shownDeliveryDate(row)).toBe(splitDeliveryDates(row).scheduled);
  });
});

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
