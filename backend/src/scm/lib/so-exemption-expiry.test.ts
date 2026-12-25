import { describe, expect, it } from 'vitest';

import { soExemptionExpiryOf } from './so-exemption-expiry';

describe('soExemptionExpiryOf — the Sales Exemption Expiry column follows the SO Delivery Date (owner 2026-12-15)', () => {
  it('HC-SO-012836: delivery date moved 2027-01-04 -> 2026-12-12, the column shows 2026-12-12', () => {
    expect(soExemptionExpiryOf({ sales_exemption_expiry: '2027-01-04', ac_sales_exemption_expiry: null, customer_delivery_date: '2026-12-12' })).toBe('2026-12-12');
  });

  it('falls back to the stored date, then the AutoCount book, when the order has no delivery date', () => {
    expect(soExemptionExpiryOf({ sales_exemption_expiry: '2026-10-26', ac_sales_exemption_expiry: '2026-12-31', customer_delivery_date: null })).toBe('2026-10-26');
    expect(soExemptionExpiryOf({ sales_exemption_expiry: '', ac_sales_exemption_expiry: '2026-12-31', customer_delivery_date: '' })).toBe('2026-12-31');
    expect(soExemptionExpiryOf({ sales_exemption_expiry: null, ac_sales_exemption_expiry: null, customer_delivery_date: null })).toBeNull();
  });
});
