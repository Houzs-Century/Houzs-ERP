import { describe, expect, it } from 'vitest';
import { deliveryIssueDraftError, deliveryIssuesHeading, deliveryIssueSummary, issueAwaitsOperation, issueChipText, issueDecisionText, issuesForRow, runKeysOf, serviceCaseHref, type DeliveryIssue } from './delivery-issue-queries';
import { DEFAULT_PROBLEM_REASONS } from './delivery-problem-queries';

const issue = (p: Partial<DeliveryIssue>): DeliveryIssue => ({
  id: 'i', delivery_order_id: null, do_number: null, so_doc_no: null, source_type: null, source_id: null, leg: null,
  kinds: ['damaged'], note: null, photo_keys: [], assr_case_id: null, assr_no: null, reported_by: null, reported_at: '2026-11-09T02:00:00Z', ...p,
});

describe('delivery issue logic', () => {
  it('a draft needs a problem, and Other needs a note', () => {
    expect(deliveryIssueDraftError({ kinds: [], note: '', photos: [], reattemptDate: '' }, null)).toBe('Tick at least one problem.');
    expect(deliveryIssueDraftError({ kinds: ['other'], note: ' ', photos: [], reattemptDate: '' }, null)).toMatch(/Other/);
    expect(deliveryIssueDraftError({ kinds: ['damaged'], note: '', photos: [], reattemptDate: '' }, null)).toBeNull();
  });
  it('a ticked reason from the company list that needs a note needs one', () => {
    const reasons = [...DEFAULT_PROBLEM_REASONS, { code: 'lorry_broke', label: 'Lorry broke down', needsNote: true, active: true, sortOrder: 70 }];
    expect(deliveryIssueDraftError({ kinds: ['not_delivered'], note: '', photos: [], reattemptDate: '' }, reasons)).toBeNull();
    expect(deliveryIssueDraftError({ kinds: ['lorry_broke'], note: ' ', photos: [], reattemptDate: '' }, reasons)).toBe('Describe the problem when you tick "Lorry broke down".');
    expect(deliveryIssueDraftError({ kinds: ['lorry_broke'], note: 'Jalan Ipoh', photos: [], reattemptDate: '' }, reasons)).toBeNull();
  });
  it('waits for Operation only while a pressed Problem is undecided', () => {
    expect(issueAwaitsOperation({ holds_invoice: true, resolution: null })).toBe(true);
    expect(issueAwaitsOperation({ holds_invoice: true, resolution: 'counted' })).toBe(false);
    expect(issueAwaitsOperation({ holds_invoice: false, resolution: null })).toBe(false);
    expect(issueAwaitsOperation({})).toBe(false);
  });
  it('a pressed Problem is headed as a Problem and says where it stands', () => {
    expect(deliveryIssuesHeading([{ holds_invoice: false }, { holds_invoice: true }])).toBe('Problem reported');
    expect(deliveryIssuesHeading([{ holds_invoice: false }, {}])).toBe('Delivered with issue');
    expect(issueDecisionText({ holds_invoice: true, resolution: null })).toBe('Not delivered yet: waiting for Operation to decide');
    expect(issueDecisionText({ holds_invoice: true, resolution: 'counted' })).toBe('Operation counted it as delivered');
    expect(issueDecisionText({ holds_invoice: true, resolution: 'case_closed' })).toBe('Service case completed: counted as delivered');
    expect(issueDecisionText({ holds_invoice: true, resolution: 'rescheduled' })).toBe('Operation rescheduled it: the delivery order was cancelled');
    expect(issueDecisionText({ holds_invoice: false, resolution: 'counted' })).toBeNull();
  });

  it('names a failed stop with the flow off as not delivered, with its re-attempt date (TMS feature 5)', () => {
    expect(deliveryIssuesHeading([{ not_delivered: true }])).toBe('Not delivered');
    expect(issueChipText([{ not_delivered: false }, { not_delivered: true }])).toBe('Not delivered');
    expect(issueChipText([{ not_delivered: false }])).toBe('With issue');
    expect(issueChipText([])).toBeNull();
    expect(issueDecisionText({ not_delivered: true, reattempt_date: '2026-12-12', resolution: null })).toBe('Not delivered · re-attempt on 2026/12/12');
    expect(issueDecisionText({ not_delivered: true, reattempt_date: null, resolution: null })).toBe('Not delivered · no re-attempt date yet');
  });
  it('names the problems in words and links the case', () => {
    expect(deliveryIssueSummary({ kinds: ['damaged', 'lorry_broke'], labels: ['Damaged', 'Lorry broke down'] })).toBe('Damaged, Lorry broke down');
    expect(deliveryIssueSummary({ kinds: ['damaged', 'customer_refused'] })).toBe('Damaged, Customer refused part');
    expect(serviceCaseHref({ assr_case_id: 77 })).toBe('/assr/77');
    expect(serviceCaseHref({ assr_case_id: null })).toBeNull();
  });
  it('a Last Mile SO row shows only its own DO\'s issues; a job row its job\'s', () => {
    const all = [
      issue({ id: 'a', delivery_order_id: 'd1', do_number: 'DO-1', so_doc_no: 'SO-1' }),
      issue({ id: 'b', delivery_order_id: 'd2', do_number: 'DO-2', so_doc_no: 'SO-1' }),
      issue({ id: 'c', source_type: 'assr', source_id: '12', leg: 'delivery', so_doc_no: 'SO-1' }),
    ];
    expect(issuesForRow(all, { rowType: 'so', soDocNo: 'SO-1', doNumber: 'DO-2', jobKey: null }).map((i) => i.id)).toEqual(['b']);
    expect(issuesForRow(all, { rowType: 'so', soDocNo: 'SO-1', doNumber: null, jobKey: null }).map((i) => i.id)).toEqual(['a', 'b']);
    expect(issuesForRow(all, { rowType: 'assr', soDocNo: 'ASSR:12', doNumber: null, jobKey: 'assr:12:delivery' }).map((i) => i.id)).toEqual(['c']);
    expect(runKeysOf([
      { rowType: 'so', soDocNo: 'SO-1', doNumber: 'DO-2', jobKey: null },
      { rowType: 'assr', soDocNo: 'ASSR:12', doNumber: null, jobKey: 'assr:12:delivery' },
    ])).toEqual({ so: ['SO-1'], jobs: ['assr:12:delivery'] });
  });
});
