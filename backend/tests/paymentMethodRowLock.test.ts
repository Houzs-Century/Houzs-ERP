/* The payment-method rows on SO Maintenance (owner 2026-12-04: voucher 也是一个大类).
   Pinned: a method's Value is never changed, for a core row or the Voucher row
   alike (every app maps the method on it; the mobile form books an unknown one
   as cash); a core row is never turned off; the Voucher row may be turned off
   and on; renaming and reordering stay open; other categories are untouched. */

import { describe, expect, test } from 'vitest';
import { paymentMethodEditLocked } from '../src/scm/routes/so-dropdown-options';

const row = (value: string, category = 'payment_method') => ({ category, value });

describe('payment-method rows on SO Maintenance', () => {
  test('no Value changes, core or Voucher', () => {
    expect(paymentMethodEditLocked(row('Online'), { value: 'Transfer' })).toBe(true);
    expect(paymentMethodEditLocked(row('Voucher'), { value: 'Fair voucher' })).toBe(true);
    expect(paymentMethodEditLocked(row('Voucher'), { value: 'Voucher' })).toBe(false);
  });

  test('a core method is never turned off; Voucher may be, either way', () => {
    for (const core of ['Merchant', 'Online', 'Cash', 'Installment']) {
      expect(paymentMethodEditLocked(row(core), { active: false })).toBe(true);
      expect(paymentMethodEditLocked(row(core), { active: true })).toBe(false);
    }
    expect(paymentMethodEditLocked(row('Voucher'), { active: false })).toBe(false);
    expect(paymentMethodEditLocked(row('Voucher'), { active: true })).toBe(false);
  });

  test('a label or the order is always open, and other lists are not payment methods', () => {
    expect(paymentMethodEditLocked(row('Cash'), { active: undefined, value: undefined })).toBe(false);
    expect(paymentMethodEditLocked(row('Voucher', 'online_type'), { value: 'Fair voucher', active: false })).toBe(false);
  });
});
