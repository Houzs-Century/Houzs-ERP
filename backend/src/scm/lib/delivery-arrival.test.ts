import { describe, expect, it } from 'vitest';
import { isLocalDeliveryGeography, isShippedOrderDeliveredNow, plannedDayOf } from './delivery-arrival';

/* The daily local "actually delivered" sweep (owner 2026-10-27). The async sweep
   is thin Supabase glue; its decisions are pure and pinned here:
     · isLocalDeliveryGeography — East Malaysia + Singapore are NEVER swept by
       date (their delivered signal is the HC Delivery sheet).
     · plannedDayOf — the day a delivery is planned for, not the day its
       delivery order was opened.
     · isShippedOrderDeliveredNow — a SHIPPED order is delivered only once that
       day has PASSED and a driver is on it (到日子 + 有司机). */

describe('isLocalDeliveryGeography — who the date+driver sweep may deliver', () => {
  it('peninsular Malaysia is local', () => {
    expect(isLocalDeliveryGeography('Selangor', 'Malaysia')).toBe(true);
    expect(isLocalDeliveryGeography('Kuala Lumpur', null)).toBe(true);
    expect(isLocalDeliveryGeography('Pulau Pinang', 'Malaysia')).toBe(true);
  });

  it('East Malaysia is NOT local (its dates are ship-out dates)', () => {
    expect(isLocalDeliveryGeography('Sabah', 'Malaysia')).toBe(false);
    expect(isLocalDeliveryGeography('Sarawak', null)).toBe(false);
    expect(isLocalDeliveryGeography('labuan', 'Malaysia')).toBe(false);
  });

  it('Singapore is NOT local — caught by country, even on a Malaysian-looking state', () => {
    expect(isLocalDeliveryGeography('Central', 'Singapore')).toBe(false);
    expect(isLocalDeliveryGeography(null, ' SINGAPORE ')).toBe(false);
  });

  it('missing geography defaults to local (swept on the strict date+driver rule)', () => {
    expect(isLocalDeliveryGeography(null, null)).toBe(true);
  });
});

describe('isShippedOrderDeliveredNow — 到日子 + 有司机', () => {
  const today = '2026-10-27';

  it('delivers when the planned day has passed AND a driver is on it', () => {
    expect(isShippedOrderDeliveredNow({ plannedDay: '2026-10-26', today, hasDriver: true })).toBe(true);
    expect(isShippedOrderDeliveredNow({ plannedDay: '2026-10-01', today, hasDriver: true })).toBe(true);
  });

  it('does NOT deliver on the delivery day itself — only once it has passed', () => {
    expect(isShippedOrderDeliveredNow({ plannedDay: '2026-10-27', today, hasDriver: true })).toBe(false);
  });

  it('does NOT deliver a future-dated order', () => {
    expect(isShippedOrderDeliveredNow({ plannedDay: '2026-10-28', today, hasDriver: true })).toBe(false);
  });

  it('does NOT deliver without a driver, however long ago it was planned', () => {
    expect(isShippedOrderDeliveredNow({ plannedDay: '2026-09-01', today, hasDriver: false })).toBe(false);
  });

  it('does NOT deliver when it was planned for no day', () => {
    expect(isShippedOrderDeliveredNow({ plannedDay: null, today, hasDriver: true })).toBe(false);
    expect(isShippedOrderDeliveredNow({ plannedDay: '', today, hasDriver: true })).toBe(false);
  });
});

describe('plannedDayOf — the day the lorry goes, not the day the delivery order was opened', () => {
  const planned = (do_date: string | null, customer_delivery_date: string | null) => plannedDayOf({ do_date, customer_delivery_date });

  it('takes the later of the two dates, or the one there is', () => {
    expect(planned('2026-12-21', '2026-12-22')).toBe('2026-12-22');
    expect(planned('2026-12-21', '2026-12-08')).toBe('2026-12-21');
    expect(planned('2026-12-21', null)).toBe('2026-12-21');
    expect(planned(null, '2026-12-22')).toBe('2026-12-22');
  });

  it('reads the day of a timestamp, and no date as no day', () => {
    expect(planned('2026-12-21T00:00:00Z', '2026-12-20')).toBe('2026-12-21');
    expect(planned(null, '')).toBeNull();
  });
});
