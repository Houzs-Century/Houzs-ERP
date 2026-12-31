import { describe, expect, test } from 'vitest';
import { DELIVERY_DATE_JUMP_DAYS as tsJump, stockClaimKey as tsStock } from '../src/scm/shared/effective-delivery';
import { contactedClaimKey as tsContacted, contactedHoldsStock as tsHolds, contactStatusOf as tsStatus, queueDateOf as tsQueue } from '../src/scm/lib/contacted-orders';
// @ts-expect-error - plain .mjs mirror for audit scripts
import * as js from '../scripts/lib/mrp-claim-key.mjs';

/* The .mjs mirror exists because audit-mrp-pairing.mjs and check-mrp-so-line.mjs
   rank demand the way computeMrp does and cannot import TypeScript. Before
   2026-12-18 both still ranked by line date else customer date, missing every
   queue rule since 2026-12-04. This test is the pin. */

const JUMP = '2026-12-23';
const orders = [
  {},
  { amended_delivery_date: '2026-12-20' },
  { amended_delivery_date: '2026-12-30', processing_date: '2026-12-01' },
  { sales_exemption_expiry: '2027-01-10' },
  { customer_delivery_date: '2026-12-19' },
  { amended_delivery_date: '2027-01-15', delivery_message_status: 'Sent' },
  { amended_delivery_date: '2026-12-26', delivery_message_status: 'Confirmed' },
  { amended_delivery_date: '2026-12-21', delivery_message_status: 'Sent' },
  { amended_delivery_date: '2027-01-15', delivery_message_status: 'To Send Delivery Date' },
  { sales_exemption_expiry: '2027-02-01', delivery_message_status: 'Sent' },
  { amended_delivery_date: '2026-12-21', delivery_message_status: 'To Send Postage' },
  { amended_delivery_date: '2026-12-21', delivery_message_status: 'Done Postage' },
  { amended_delivery_date: '2027-01-15', postage_converted_at: '2026-12-18T02:00:00Z' },
  { amended_delivery_date: '2026-12-21', delivery_message_status: 'To Send Delivery Date', postage_converted_at: '2026-12-18T02:00:00Z' },
];

describe('mrp-claim-key.mjs mirrors the engine queue key', () => {
  test('the window is the same', () => { expect(js.DELIVERY_DATE_JUMP_DAYS).toBe(tsJump); });

  test.each(orders.flatMap((o) => [1, 2, null].flatMap((co) => [true, false].flatMap((draft) => [true, false].map((postageOn) => [o, co, draft, postageOn] as const)))))(
    'order %j, company %s, on draft DO %s, postage by SPX on %s',
    (o, co, draft, postageOn) => {
      expect(js.stockClaimKey(o, JUMP, draft)).toBe(tsStock(o, JUMP, draft));
      expect(js.contactedClaimKey(co, o, JUMP, draft, postageOn)).toBe(tsContacted(co, o, JUMP, draft, postageOn));
      expect(js.queueDateOf(o)).toBe(tsQueue(o));
      expect(js.contactedHoldsStock(co, js.contactStatusOf(o), js.queueDateOf(o), JUMP, postageOn))
        .toBe(tsHolds(co, tsStatus(o), tsQueue(o), JUMP, postageOn));
    },
  );
});
