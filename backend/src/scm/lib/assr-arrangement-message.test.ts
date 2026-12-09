import { describe, expect, it } from 'vitest';
import {
  assrChatStateFromLog, assrLegCustomerLabel, assrLegDate, assrLegStaffLabel,
  assrSendSentence, isAssrLeg, parseAssrRowKey,
} from './assr-arrangement-message';
import { KIND_AUTOMATION, OPENER_KINDS, kindAttributes } from './delivery-message-kinds';

describe('parseAssrRowKey', () => {
  it('splits a board row key into case number, leg, and round 1 for trip 1', () => {
    expect(parseAssrRowKey('ASSR/2610-038#inspection')).toEqual({ assrNo: 'ASSR/2610-038', leg: 'inspection', seq: 1 });
    expect(parseAssrRowKey('ASSR/2608-042#customer_pickup')).toEqual({ assrNo: 'ASSR/2608-042', leg: 'customer_pickup', seq: 1 });
  });
  it('carries the round for an occurrence #2+ leg', () => {
    expect(parseAssrRowKey('ASSR/2610-038#inspection#2')).toEqual({ assrNo: 'ASSR/2610-038', leg: 'inspection', seq: 2 });
    expect(parseAssrRowKey('ASSR/2608-042#delivery#3')).toEqual({ assrNo: 'ASSR/2608-042', leg: 'delivery', seq: 3 });
  });
  it('is null for an SO doc, an unknown leg, or a non-numeric round', () => {
    expect(parseAssrRowKey('HC-SO-2610-045')).toBeNull();
    expect(parseAssrRowKey('ASSR/2610-038#repair')).toBeNull();
    expect(parseAssrRowKey('ASSR/2610-038#inspection#x')).toBeNull();
  });
  it('isAssrLeg accepts only the three board legs', () => {
    expect(isAssrLeg('delivery')).toBe(true);
    expect(isAssrLeg('{assr_leg}')).toBe(false);
    expect(isAssrLeg(undefined)).toBe(false);
  });
});

describe('round-aware leg labels and sentences', () => {
  it('trip 1 reads the bare label; an occurrence #2+ leg names its round', () => {
    expect(assrLegCustomerLabel('inspection', 1)).toBe('inspection visit');
    expect(assrLegCustomerLabel('inspection', 2)).toBe('inspection visit (round 2)');
    expect(assrLegCustomerLabel('customer_pickup', 3)).toBe('service item pickup (round 3)');
    expect(assrLegStaffLabel('inspection', 1)).toBe('Inspection');
    expect(assrLegStaffLabel('inspection', 2)).toBe('Inspection #2');
    expect(assrLegStaffLabel('delivery', 3)).toBe('Service #3');
  });
  it('the staff postpone / reminder sentence carries the round for a repeat trip, unchanged for trip 1', () => {
    expect(assrSendSentence('postpone', '0111', 'inspection', '2026-11-03', { reason: 'Date Unavailable', seq: 1 }))
      .toBe('WhatsApp sent to 0111: Inspection postpone notice — new date 2026/11/03 (Date Unavailable), customer asked to Confirm or Amend.');
    expect(assrSendSentence('postpone', '0111', 'inspection', '2026-11-03', { reason: 'Date Unavailable', seq: 2 }))
      .toBe('WhatsApp sent to 0111: Inspection #2 postpone notice — new date 2026/11/03 (Date Unavailable), customer asked to Confirm or Amend.');
    expect(assrSendSentence('reminder_2', '0111', 'delivery', '2026-11-03', { seq: 2 }))
      .toBe('WhatsApp sent to 0111: Service #2 reminder 2 for 2026/11/03.');
    expect(assrSendSentence('reminder_2', '0111', 'delivery', '2026-11-03', { seq: 1 }))
      .toBe('WhatsApp sent to 0111: Service reminder 2 for 2026/11/03.');
  });
});

describe('assrLegDate', () => {
  it("prefers the date Logistics confirmed over Service's request", () => {
    const row = { inspection_visit_at: '2026-11-01', sched_inspection_date: '2026-11-03T00:00:00Z' };
    expect(assrLegDate(row, 'inspection')).toBe('2026-11-03');
  });
  it('falls back to the requested date, then null', () => {
    expect(assrLegDate({ do_date: '2026-11-05' }, 'delivery')).toBe('2026-11-05');
    expect(assrLegDate({}, 'customer_pickup')).toBeNull();
  });
});

describe('assrChatStateFromLog', () => {
  const send = { doc_no: 'A#inspection', source: 'delivery-planning', success: true, payload: '{}', created_at: '2026-10-28T08:00:00Z' };
  const amend = {
    doc_no: 'A#inspection', source: 'chat-callback', success: true, created_at: '2026-10-28T09:00:00Z',
    payload: JSON.stringify({ event: 'amend', requested_delivery_date: '05/11/2026', reason: 'Date Unavailable' }),
  };
  it('a Driver Info send reads Done Driver Information, newest wins', () => {
    const driver = { ...send, payload: JSON.stringify({ automation: 'Driver Info' }), created_at: '2026-10-28T10:00:00Z' };
    expect(assrChatStateFromLog([send, amend, driver]).get('A#inspection')?.delivery_message_status).toBe('Done Driver Information');
    expect(assrChatStateFromLog([driver, { ...send, created_at: '2026-10-28T11:00:00Z' }]).get('A#inspection')?.delivery_message_status).toBe('Done Send');
  });
  it('a Postpone send reads Done Postpone Reason; a Reminder reads its Done Remind (N)', () => {
    const postpone = { ...send, payload: JSON.stringify({ automation: 'Postpone' }), created_at: '2026-10-28T10:00:00Z' };
    expect(assrChatStateFromLog([send, postpone]).get('A#inspection')?.delivery_message_status).toBe('Done Postpone Reason');
    const r2 = { ...send, payload: JSON.stringify({ automation: 'Reminder 2' }), created_at: '2026-10-28T10:30:00Z' };
    expect(assrChatStateFromLog([send, r2]).get('A#inspection')?.delivery_message_status).toBe('Done Remind (2)');
  });
  it('a send alone reads Done Send', () => {
    expect(assrChatStateFromLog([send]).get('A#inspection')).toEqual({
      delivery_message_status: 'Done Send', amend_date_from_customer: null, amend_reason_from_customer: null,
    });
  });
  it("an amend carries the customer's date and reason", () => {
    expect(assrChatStateFromLog([amend, send]).get('A#inspection')).toEqual({
      delivery_message_status: 'Pending Reschedule (D)', amend_date_from_customer: '2026-11-05', amend_reason_from_customer: 'Date Unavailable',
    });
  });
  it('a newer send clears the old request; a failed send changes nothing', () => {
    const resend = { ...send, created_at: '2026-10-29T08:00:00Z' };
    expect(assrChatStateFromLog([amend, send, resend]).get('A#inspection')?.amend_date_from_customer).toBeNull();
    const failed = { ...resend, success: false };
    expect(assrChatStateFromLog([amend, send, failed]).get('A#inspection')?.delivery_message_status).toBe('Pending Reschedule (D)');
  });
  const pick = (status: string | null, created_at: string) => ({
    doc_no: 'A#inspection', source: 'board-status-pick', success: true, created_at, payload: JSON.stringify({ status }),
  });
  it('a staff pick after a send or tap is what the row reads', () => {
    expect(assrChatStateFromLog([send, pick('To Send Delivery Date', '2026-10-28T09:30:00Z')]).get('A#inspection')?.delivery_message_status).toBe('To Send Delivery Date');
    expect(assrChatStateFromLog([send, amend, pick(null, '2026-10-28T09:30:00Z')]).get('A#inspection')?.delivery_message_status).toBeNull();
  });
  it('a staff pick keeps the customer request on the row', () => {
    expect(assrChatStateFromLog([amend, pick('Done Scheduling', '2026-10-28T09:30:00Z')]).get('A#inspection')).toEqual({
      delivery_message_status: 'Done Scheduling', amend_date_from_customer: '2026-11-05', amend_reason_from_customer: 'Date Unavailable',
    });
  });
  it('a send or tap after a staff pick takes over again', () => {
    const early = pick('To Send Delivery Date', '2026-10-28T07:00:00Z');
    expect(assrChatStateFromLog([early, send]).get('A#inspection')?.delivery_message_status).toBe('Done Send');
    expect(assrChatStateFromLog([early, amend]).get('A#inspection')?.delivery_message_status).toBe('Pending Reschedule (D)');
  });
  it('a confirm reads Done Scheduling', () => {
    const confirm = { ...amend, created_at: '2026-10-28T10:00:00Z', payload: JSON.stringify({ event: 'confirm' }) };
    expect(assrChatStateFromLog([send, amend, confirm]).get('A#inspection')?.delivery_message_status).toBe('Done Scheduling');
  });
});

describe('assr_arrangement kind', () => {
  it('fires the Service Arrangement automation and opens a Confirm / Amend conversation', () => {
    expect(KIND_AUTOMATION.assr_arrangement).toBe('Service Arrangement');
    expect(OPENER_KINDS.has('assr_arrangement')).toBe(true);
  });
  it('skips a Sales Order sent with it', () => {
    expect(kindAttributes('assr_arrangement', {}, '2026-11-03', 0, undefined).skip).toBe('assr_only');
  });
});
