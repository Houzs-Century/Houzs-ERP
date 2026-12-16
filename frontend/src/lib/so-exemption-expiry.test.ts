import { describe, expect, test } from 'vitest';

import { soExemptionExpiryOf } from './so-exemption-expiry';

describe('soExemptionExpiryOf — the Sales Exemption Expiry Date cell follows the SO Delivery Date (owner 2026-12-15)', () => {
  test('HC-SO-012836: delivery date moved 2027-01-04 -> 2026-12-12, the cell shows 2026-12-12 like the SO', () => {
    expect(soExemptionExpiryOf({ sales_exemption_expiry: '2027-01-04', ac_sales_exemption_expiry: '2027-01-04', customer_delivery_date: '2026-12-12' })).toBe('2026-12-12');
  });

  test('no delivery date: the stored date, then the AutoCount book value', () => {
    expect(soExemptionExpiryOf({ sales_exemption_expiry: '2026-08-20', ac_sales_exemption_expiry: '2026-09-01', customer_delivery_date: null })).toBe('2026-08-20');
    expect(soExemptionExpiryOf({ sales_exemption_expiry: null, ac_sales_exemption_expiry: '2026-09-01', customer_delivery_date: '' })).toBe('2026-09-01');
  });

  test('null when nothing is recorded', () => {
    expect(soExemptionExpiryOf({})).toBeNull();
    expect(soExemptionExpiryOf(null)).toBeNull();
  });
});
