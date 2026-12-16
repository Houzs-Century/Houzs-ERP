import { describe, expect, test } from 'vitest';
import {
  DELIVER_BEFORE_LABEL,
  isAfterDeliverBefore,
  poHeaderDeliverBeforeLate,
  poLineDeliverBeforeLate,
  poLinePlannedDelivery,
} from './deliver-before';

describe('Deliver Before late rule (display only)', () => {
  test('the label is Deliver Before', () => {
    expect(DELIVER_BEFORE_LABEL).toBe('Deliver Before');
  });

  test('a planned date after Deliver Before is late', () => {
    expect(isAfterDeliverBefore('2026-12-21', '2026-12-20')).toBe(true);
  });

  test('the same day is not late', () => {
    expect(isAfterDeliverBefore('2026-12-20', '2026-12-20')).toBe(false);
  });

  test('an earlier planned date is not late', () => {
    expect(isAfterDeliverBefore('2026-12-19', '2026-12-20')).toBe(false);
  });

  test('a missing date on either side is never late', () => {
    expect(isAfterDeliverBefore(null, '2026-12-20')).toBe(false);
    expect(isAfterDeliverBefore('2026-12-21', null)).toBe(false);
    expect(isAfterDeliverBefore(undefined, undefined)).toBe(false);
  });

  test('a timestamp is compared by its Malaysian day', () => {
    expect(isAfterDeliverBefore('2026-12-20T17:00:00Z', '2026-12-20')).toBe(true);
    expect(isAfterDeliverBefore('2026-12-20T15:00:00Z', '2026-12-20')).toBe(false);
  });
});

describe('PO line Deliver Before', () => {
  const header = { expected_at: '2026-12-15', supplier_delivery_date_2: null, customer_deliver_by_date: '2026-12-18' };

  test('a line with its own delivery date is judged by that date', () => {
    expect(poLinePlannedDelivery({ delivery_date: '2026-12-25' }, header)).toBe('2026-12-25');
    expect(poLineDeliverBeforeLate({ delivery_date: '2026-12-25', so_deliver_by_date: '2026-12-20' }, header)).toBe(true);
    expect(poLineDeliverBeforeLate({ delivery_date: '2026-12-20', so_deliver_by_date: '2026-12-20' }, header)).toBe(false);
  });

  test('a line without its own date falls back to the header date', () => {
    expect(poLinePlannedDelivery({ delivery_date: null }, header)).toBe('2026-12-15');
    expect(poLineDeliverBeforeLate({ delivery_date: null, so_deliver_by_date: '2026-12-14' }, header)).toBe(true);
    expect(poLineDeliverBeforeLate({ delivery_date: null, so_deliver_by_date: '2026-12-15' }, header)).toBe(false);
  });

  test('a later supplier date counts as the planned date', () => {
    expect(poLineDeliverBeforeLate({ delivery_date: '2026-12-10', supplier_delivery_date_2: '2026-12-22', so_deliver_by_date: '2026-12-20' }, header)).toBe(true);
  });

  test('a line with no SO link or no Deliver Before is never red', () => {
    expect(poLineDeliverBeforeLate({ delivery_date: '2027-01-30', so_deliver_by_date: null }, header)).toBe(false);
    expect(poLineDeliverBeforeLate({ delivery_date: '2027-01-30' }, header)).toBe(false);
  });
});

describe('PO header Deliver Before', () => {
  test('red when any line is red, even if the header date is fine', () => {
    const header = { expected_at: '2026-12-10', customer_deliver_by_date: '2026-12-18' };
    expect(poHeaderDeliverBeforeLate(header, [
      { delivery_date: '2026-12-12', so_deliver_by_date: '2026-12-20' },
      { delivery_date: '2026-12-19', so_deliver_by_date: '2026-12-18' },
    ])).toBe(true);
  });

  test('red when the header date is after the earliest Deliver Before', () => {
    expect(poHeaderDeliverBeforeLate({ expected_at: '2026-12-19', customer_deliver_by_date: '2026-12-18' }, [])).toBe(true);
  });

  test('not red when every line and the header are on time', () => {
    const header = { expected_at: '2026-12-18', customer_deliver_by_date: '2026-12-18' };
    expect(poHeaderDeliverBeforeLate(header, [{ delivery_date: null, so_deliver_by_date: '2026-12-18' }])).toBe(false);
  });
});
