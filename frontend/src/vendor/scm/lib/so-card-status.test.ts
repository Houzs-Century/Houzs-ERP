import { describe, expect, test } from 'vitest';
import { soCardCustomerMessage, soCardDay, soCardHeadline, soCardPayment, soCardService, type SoCardFacts } from './so-card-status';

const facts = (over: Partial<SoCardFacts>): SoCardFacts => ({
  goods_total: 3, goods_ready: 0, last_do: null, last_do_cancelled: false, on_hold: false, hold_reason: null,
  message_status: null, cancel_requested: false, returned: false, service_only: false, service_lines: [], ...over,
});
const dord = (status: string, over: Partial<NonNullable<SoCardFacts['last_do']>> = {}) => ({ number: 'HC-DO-1', status, dispatched_at: null, delivered_at: null, ...over });
const head = (over: Partial<Parameters<typeof soCardHeadline>[0]>) => soCardHeadline({
  status: 'IN_PRODUCTION', facts: facts({}), deliveredQty: 0, deliveryDate: '2026-12-20', today: '2026-12-11', ...over,
});
const said = (over: Partial<Parameters<typeof soCardHeadline>[0]>) => { const h = head(over); return h ? [h.text, h.tone] : null; };

describe('soCardHeadline', () => {
  test('a cancelled order, or a row with no facts, shows no headline', () => {
    expect(head({ status: 'CANCELLED' })).toBeNull();
    expect(head({ facts: null })).toBeNull();
  });

  test('order-level states win over stock and delivery', () => {
    expect(said({ status: 'DRAFT' })).toEqual(['Draft, not submitted', 'grey']);
    expect(said({ status: 'CLOSED' })).toEqual(['Closed, no more delivery', 'grey']);
    expect(said({ facts: facts({ cancel_requested: true, on_hold: true }) })).toEqual(['Cancel requested, waiting approval', 'red']);
    expect(said({ facts: facts({ on_hold: true, hold_reason: 'Customer renovating' }) })).toEqual(['On hold: Customer renovating', 'red']);
    expect(said({ facts: facts({ on_hold: true, hold_reason: ' ' }) })).toEqual(['On hold: no reason given', 'red']);
    expect(said({ facts: facts({ returned: true, last_do: dord('DELIVERED') }) })).toEqual(['Returned after delivery', 'red']);
  });

  test('no delivery order: waiting, part in, all in', () => {
    expect(said({})).toEqual(['Waiting for goods', 'grey']);
    expect(said({ facts: facts({ goods_ready: 1 }) })).toEqual(['Pending stock in (1 of 3)', 'amber']);
    expect(said({ facts: facts({ goods_ready: 3 }), deliveryDate: '2026-12-05' })).toEqual(['Ready, pending schedule', 'amber']);
    expect(said({ facts: facts({ last_do_cancelled: true }) })).toEqual(['Waiting for goods (last DO cancelled)', 'grey']);
    expect(said({ status: 'CONFIRMED', deliveryDate: null })).toEqual(['Not ordered from supplier yet', 'grey']);
  });

  test('late is a delivery date already past with goods missing, and only before a delivery order is confirmed', () => {
    expect(said({ deliveryDate: '2026-12-05' })).toEqual(['Late, goods not in (0 of 3)', 'red']);
    expect(said({ facts: facts({ last_do: dord('DRAFT') }), deliveryDate: '2026-12-05' })).toEqual(['DO draft, late since 12/05', 'red']);
    expect(said({ deliveryDate: '2026-12-05', facts: facts({ last_do: dord('LOADED') }) })).toEqual(['DO confirmed, shipped', 'teal']);
    expect(said({ deliveryDate: '2026-12-11' })).toEqual(['Waiting for goods', 'grey']);
    expect(said({ deliveryDate: '2026-12-05', facts: facts({ goods_ready: 3, last_do: dord('DRAFT') }) })).toEqual(['DO draft, not loaded yet', 'teal']);
  });

  test('delivery order states use the words the ERP screens use', () => {
    expect(said({ facts: facts({ last_do: dord('DRAFT') }) })).toEqual(['DO draft, not loaded yet', 'teal']);
    expect(said({ facts: facts({ last_do: dord('LOADED') }) })).toEqual(['DO confirmed, shipped', 'teal']);
    expect(said({ facts: facts({ last_do: dord('DISPATCHED', { dispatched_at: '2026-11-18T02:00:00Z' }) }) })).toEqual(['Loaded 11/18, not delivered yet', 'teal']);
    expect(said({ facts: facts({ last_do: dord('DISPATCHED') }) })).toEqual(['Loaded, not delivered yet', 'teal']);
    expect(said({ facts: facts({ last_do: dord('IN_TRANSIT') }), deliveredQty: 2 })).toEqual(['On the way, 2 of 3 items', 'teal']);
  });

  test('delivered in full names the day; delivered in part counts what is left', () => {
    expect(said({ facts: facts({ last_do: dord('DELIVERED', { delivered_at: '2026-12-09T03:00:00Z' }) }), deliveredQty: 3 })).toEqual(['Delivered 12/09', 'green']);
    expect(said({ facts: facts({ last_do: dord('DELIVERED') }), deliveredQty: 2 })).toEqual(['Delivered 2 of 3 items, 1 to go', 'amber']);
    expect(said({ facts: facts({ last_do: dord('INVOICED', { delivered_at: '2026-12-09T03:00:00Z' }) }), deliveredQty: 9 })).toEqual(['Delivered 12/09', 'green']);
  });

  test('the headline carries the delivery order number when there is one', () => {
    expect(head({ facts: facts({ last_do: dord('LOADED') }) })?.doNumber).toBe('HC-DO-1');
    expect(head({})?.doNumber).toBeNull();
  });
});

describe('soCardDay', () => {
  test('a timestamp late in the UTC day is the next day in Malaysia', () => {
    expect(soCardDay('2026-12-08T17:30:00Z')).toBe('12/09');
    expect(soCardDay('2026-12-05')).toBe('12/05');
    expect(soCardDay(null)).toBe('');
    expect(soCardDay('not a date')).toBe('');
  });
});

describe('soCardCustomerMessage', () => {
  test.each([
    ['Not Sent (D)', "Can't reach", 'red'],
    ['Invalid Data', "Can't reach", 'red'],
    ['CTM MIA', "Can't reach", 'red'],
    ['Pending Reschedule (D)', 'Reschedule pending', 'amber'],
    ['Done Postpone Reason', 'Reschedule pending', 'amber'],
    ['Pending Customer Reply', 'Waiting for reply', 'amber'],
    ['To Remind Customer Reply (2)', 'No reply yet, reminder 2 due', 'amber'],
    ['Done Remind (3)', 'No reply yet, reminded 3x', 'amber'],
    ['To Send Delivery Date', 'Delivery date not sent yet', 'amber'],
    ['Done Send', 'Delivery date sent', 'grey'],
    ['Done Scheduling', 'Delivery date confirmed', 'green'],
    ['Customer Confirm Shipment', 'Shipment confirmed', 'green'],
    ['Done Driver Information', 'Driver info sent', 'green'],
  ])('%s', (status, text, tone) => {
    expect(soCardCustomerMessage(status)).toEqual({ text, tone });
  });

  test.each(['To Send Driver Info', 'Done Balance Collection', 'Done Postage', 'Done Amend', 'Done Delivered', '', null])('hidden: %s', (status) => {
    expect(soCardCustomerMessage(status)).toBeNull();
  });
});

describe('soCardService', () => {
  test('only a service-only order has service labels', () => {
    expect(soCardService(facts({ service_lines: [{ item_code: 'RC-TRP', done: true }] }))).toBeNull();
    expect(soCardService(null)).toBeNull();
  });

  test('kinds come from the item code, once each; done only when every line is done', () => {
    const f = facts({ service_only: true, service_lines: [{ item_code: 'RC-TRP-01', done: true }, { item_code: 'DISPOSE-OLD', done: false }, { item_code: 'DELIVERY-FEE', done: true }, { item_code: 'RC-FIX', done: true }, { item_code: null, done: true }] });
    expect(soCardService(f)).toEqual({ kinds: ['Transport', 'Disposal', 'Repair', 'Other'], allDone: false });
    expect(soCardService(facts({ service_only: true, service_lines: [{ item_code: 'STORAGE-1', done: true }, { item_code: 'LIFT-UP', done: true }] }))).toEqual({ kinds: ['Storage', 'Lift / carry'], allDone: true });
  });
});

describe('soCardPayment', () => {
  test('nothing for a draft, a cancelled order or a zero total', () => {
    expect(soCardPayment('DRAFT', 1000, 0)).toBeNull();
    expect(soCardPayment('CANCELLED', 1000, 0)).toBeNull();
    expect(soCardPayment('CONFIRMED', 0, 0)).toBeNull();
  });

  test('unpaid, paid, and a bar only when partly paid', () => {
    expect(soCardPayment('CONFIRMED', 580000, 0)).toEqual({ kind: 'unpaid' });
    expect(soCardPayment('DELIVERED', 580000, 580000)).toEqual({ kind: 'paid' });
    expect(soCardPayment('DELIVERED', 580000, 174000)).toEqual({ kind: 'partial', ratio: 0.3, paidSen: 174000, totalSen: 580000 });
  });
});
