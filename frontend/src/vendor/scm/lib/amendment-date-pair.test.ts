import { describe, expect, it } from 'vitest';
import { approveResultNotice, datePairPanelText, isPairHeld, pairWaitingText } from './amendment-date-pair';
import { amendmentQueueRowOf } from './amendment-queue-rows';
import type { AmendmentRow } from './so-amendment-queries';

describe('both-dates pair wording (owner 2026-12-04, HC-SO-012127)', () => {
  it('names the desk and date still to come', () => {
    expect(pairWaitingText('LINES')).toBe('Approved - waiting for Logistic to approve the Delivery Date');
    expect(pairWaitingText('DELIVERY')).toBe('Approved - waiting for Purchaser to approve the Processing Date');
  });

  it('a recorded half reads as approved and waiting in the queue', () => {
    const a = {
      id: 'A10', so_doc_no: 'HC-SO-012127', amendment_no: 'HC-SO-012127/A10', status: 'REQUESTED', lane: 'LINES',
      reason: 'x', requested_by: null, created_at: null, updated_at: null, pair_approved_at: '2026-12-04T03:00:00Z',
    } as AmendmentRow;
    expect(isPairHeld(a)).toBe(true);
    expect(amendmentQueueRowOf(a, '').statusLabel).toBe('Approved - waiting for Logistic to approve the Delivery Date');
    expect(isPairHeld({ ...a, pair_approved_at: null })).toBe(false);
  });

  it('the job card explains each side of the pair', () => {
    const pair = { siblingId: 'A11', siblingAmendmentNo: 'A11', siblingLane: 'DELIVERY', siblingApprovedAt: null, waitingText: null };
    expect(datePairPanelText({ status: 'REQUESTED', lane: 'LINES' }, pair)).toMatch(/must be approved too - in any order/);
    expect(datePairPanelText({ status: 'REQUESTED', lane: 'LINES', pair_approved_at: 'x' }, pair))
      .toMatch(/^Approved - waiting for Logistic to approve the Delivery Date\. Nothing changes/);
    expect(datePairPanelText({ status: 'REQUESTED', lane: 'LINES' }, { ...pair, siblingApprovedAt: 'x' }))
      .toBe('Logistic has approved A11 (Delivery Date, Logistic). Approving this applies both dates to the order together.');
    expect(datePairPanelText({ status: 'SO_APPROVED', lane: 'LINES' }, pair)).toBeNull();
    expect(datePairPanelText({ status: 'REQUESTED', lane: 'LINES' }, null)).toBeNull();
  });

  it('the approve notice says recorded, applied together, or applied', () => {
    expect(approveResultNotice({ waitingFor: { message: 'Approved - waiting for Logistic to approve the Delivery Date', amendmentNo: 'A11' } }, true))
      .toEqual({ title: 'Approved - waiting for Logistic to approve the Delivery Date', body: 'Nothing has changed on the Sales Order yet. Both dates apply together when A11 is approved.' });
    expect(approveResultNotice({ appliedWith: { amendmentNo: 'A10' } }, true))
      .toEqual({ title: 'Amendment applied', body: 'Both dates applied together with A10.' });
    expect(approveResultNotice({}, true)).toEqual({ title: 'Amendment applied' });
  });
});
