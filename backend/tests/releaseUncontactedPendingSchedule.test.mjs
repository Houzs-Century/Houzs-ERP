import { describe, expect, it } from 'vitest';
import { pickReleasable, lastManualMoves } from '../scripts/lib/release-uncontacted-pending-schedule.mjs';

const so = (doc_no, delivery_message_status, amended_delivery_date) => ({ doc_no, company_id: 1, status: 'IN_PRODUCTION', delivery_message_status, amended_delivery_date });
const docs = (rows) => rows.map((r) => r.doc_no);

describe('HC-0295 release of Pending Schedule stamps on SO nobody contacted', () => {
  it('releases a stamp whose customer was never contacted, and keeps a contacted or confirmed-date one', () => {
    const out = pickReleasable([
      so('BLANK', null, null),
      so('TO-SEND', 'To Send Delivery Date', null),
      so('INVALID', 'Invalid Data', null),
      so('DONE', 'Done Scheduling', null),
      so('DATE', null, '2027-01-16'),
      so('TO-SEND-DATE', 'To Send Delivery Date', '2026-12-23'),
    ], new Map(), false);
    expect(docs(out.release)).toEqual(['BLANK', 'TO-SEND', 'INVALID']);
    expect(docs(out.keepContacted)).toEqual(['DONE', 'DATE', 'TO-SEND-DATE']);
    expect(out.keepManual).toEqual([]);
  });

  it('releases "To Send Postage" only while postage by SPX is on: the system sets it then, before anything is sent', () => {
    const released = (postageOn) => docs(pickReleasable([so('MARKED', 'To Send Postage', null)], new Map(), postageOn).release);
    expect([true, false].map(released)).toEqual([['MARKED'], []]);
  });

  it('keeps an SO a person moved into Pending Schedule, unless the newest move took it back out', () => {
    const manual = lastManualMoves([
      { so_doc_no: 'MOVED', field_changes: [{ field: 'deliveryState', from: null, to: 'PENDING_SCHEDULE' }] },
      { so_doc_no: 'BACK', field_changes: [{ field: 'amendedDeliveryDate', from: null, to: '2027-01-01' }, { field: 'deliveryState', from: 'PENDING_SCHEDULE', to: null }] },
      { so_doc_no: 'BACK', field_changes: [{ field: 'deliveryState', from: null, to: 'PENDING_SCHEDULE' }] },
      { so_doc_no: 'DATE-ONLY', field_changes: [{ field: 'amendedDeliveryDate', from: null, to: '2027-01-01' }] },
    ]);
    expect(manual.get('MOVED')).toBe('PENDING_SCHEDULE');
    expect(manual.get('BACK')).toBeNull();
    expect(manual.has('DATE-ONLY')).toBe(false);
    const out = pickReleasable([so('MOVED', null, null), so('BACK', null, null), so('AUTO', null, null)], manual, false);
    expect(docs(out.keepManual)).toEqual(['MOVED']);
    expect(docs(out.release)).toEqual(['BACK', 'AUTO']);
  });
});
