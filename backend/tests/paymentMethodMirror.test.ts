/* The payment methods live in backend/src/scm/shared/payment-methods.ts and, for
   the frontend, in its shared/ copy. A method one side knows and the other does
   not is a payment one screen books and another refuses, or (the mobile form)
   books as cash. Pinned: both copies export the same lists and maps, Voucher
   included (owner 2026-12-04). */

import { describe, expect, test } from 'vitest';
import * as backend from '../src/scm/shared/payment-methods';
import * as shared from '../../shared/src/vendor/scm/lib/payment-methods';

describe('the two payment-method copies agree', () => {
  test.each([
    'PAYMENT_METHOD_CODES', 'PAYMENT_METHOD_VALUE_TO_CODE', 'PAYMENT_METHOD_CODE_TO_VALUE',
    'PAYMENT_METHOD_DEFAULT_LABELS', 'PAYMENT_METHOD_CORE_VALUES',
  ] as const)('%s', (name) => {
    expect(shared[name]).toEqual(backend[name]);
  });

  test('Voucher maps both ways and is not a locked row', () => {
    for (const m of [backend, shared]) {
      expect(m.paymentMethodCodeForValue('Voucher')).toBe('voucher');
      expect(m.PAYMENT_METHOD_CODE_TO_VALUE.voucher).toBe('Voucher');
      expect(m.isCorePaymentMethodRow('payment_method', 'Voucher')).toBe(false);
    }
  });
});
