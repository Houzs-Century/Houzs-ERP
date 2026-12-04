import { describe, expect, it } from 'vitest';
import {
  complementaryDateKey, datePairNeedsBothDesks, pickDatePairSibling, sameSubmission, type DatePairCandidate,
} from './amendment-date-pair';

const half = (id: string, lane: string, header: Record<string, unknown>, extra: Partial<DatePairCandidate> = {}): DatePairCandidate => ({
  id, so_doc_no: 'HC-SO-012127', lane, status: 'REQUESTED', requested_by: 'staff-sales', reason: 'set dates',
  created_at: '2026-12-03T03:00:00.000Z', header_changes: header, ...extra,
});
const NO_DATES = { processingDate: null, deliveryDate: null };

describe('date pair (owner 2026-12-04, HC-SO-012127)', () => {
  it('names the other desk a half needs', () => {
    expect(complementaryDateKey('LINES', { processingDate: '2026-12-10' })).toEqual({ siblingLane: 'DELIVERY', siblingKey: 'customerDeliveryDate' });
    expect(complementaryDateKey('DELIVERY', { customerDeliveryDate: '2026-12-20' })).toEqual({ siblingLane: 'LINES', siblingKey: 'processingDate' });
    // A removal keeps both dates on LINES: one document, never a pair.
    expect(complementaryDateKey('LINES', { processingDate: null, customerDeliveryDate: null })).toBeNull();
    expect(complementaryDateKey('PRICE', { processingDate: '2026-12-10' })).toBeNull();
  });

  it('an order with no dates: both dates need both desks', () => {
    expect(datePairNeedsBothDesks({ processingDate: '2026-12-10' }, { customerDeliveryDate: '2026-12-20' }, NO_DATES)).toBe(true);
  });

  it('a move where one half alone puts Processing after Delivery needs both desks', () => {
    expect(datePairNeedsBothDesks({ processingDate: '2026-12-25' }, { customerDeliveryDate: '2026-12-30' },
      { processingDate: '2026-12-10', deliveryDate: '2026-12-15' })).toBe(true);
  });

  it('halves that each stand alone stay independent', () => {
    expect(datePairNeedsBothDesks({ processingDate: '2026-12-11' }, { customerDeliveryDate: '2026-12-16' },
      { processingDate: '2026-12-10', deliveryDate: '2026-12-15' })).toBe(false);
  });

  it('pairs only halves of one submission', () => {
    const a = half('A10', 'LINES', { processingDate: '2026-12-10' });
    expect(sameSubmission(a, half('A11', 'DELIVERY', {}, { created_at: '2026-12-03T03:00:01.000Z' }))).toBe(true);
    expect(sameSubmission(a, half('A11', 'DELIVERY', {}, { created_at: '2026-12-03T03:00:09.000Z' }))).toBe(false);
    expect(sameSubmission(a, half('A11', 'DELIVERY', {}, { reason: 'other' }))).toBe(false);
    expect(sameSubmission(a, half('A11', 'DELIVERY', {}, { requested_by: 'staff-other' }))).toBe(false);
    expect(sameSubmission({ ...a, requested_by: null }, half('A11', 'DELIVERY', {}, { requested_by: null }))).toBe(false);
  });

  it('picks the open sibling carrying the other date', () => {
    const a10 = half('A10', 'LINES', { processingDate: '2026-12-10' });
    const a11 = half('A11', 'DELIVERY', { customerDeliveryDate: '2026-12-20' });
    expect(pickDatePairSibling(a10, [a11], NO_DATES)?.id).toBe('A11');
    expect(pickDatePairSibling(a11, [a10], NO_DATES)?.id).toBe('A10');
    expect(pickDatePairSibling(a10, [{ ...a11, status: 'REJECTED' }], NO_DATES)).toBeNull();
    expect(pickDatePairSibling(a10, [{ ...a11, header_changes: { address1: 'x' } }], NO_DATES)).toBeNull();
  });

  it('an independent split has no sibling to wait for', () => {
    const a1 = half('A1', 'LINES', { processingDate: '2026-12-11' });
    const a2 = half('A2', 'DELIVERY', { customerDeliveryDate: '2026-12-16' });
    expect(pickDatePairSibling(a1, [a2], { processingDate: '2026-12-10', deliveryDate: '2026-12-15' })).toBeNull();
  });

  it('a sibling already recorded as waiting is always finished together', () => {
    const a1 = half('A1', 'LINES', { processingDate: '2026-12-11' });
    const a2 = half('A2', 'DELIVERY', { customerDeliveryDate: '2026-12-16' }, { pair_approved_at: '2026-12-03T04:00:00Z' });
    expect(pickDatePairSibling(a1, [a2], { processingDate: '2026-12-10', deliveryDate: '2026-12-15' })?.id).toBe('A2');
  });
});
