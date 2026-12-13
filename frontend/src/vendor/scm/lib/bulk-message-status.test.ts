import { describe, expect, it } from 'vitest';
import type { PlanningOrder } from './delivery-planning-queries';
import { messageStatusTargetOf, planBulkMessageStatus, TO_SEND_DRIVER_INFO } from './bulk-message-status';

const row = (over: Partial<PlanningOrder>): PlanningOrder =>
  ({ row_type: 'so', so_doc_no: 'SO-1', assr_id: null, job_kind: null, delivery_message_status: null, ...over }) as PlanningOrder;

describe('messageStatusTargetOf', () => {
  it('maps each row type to where its status is saved', () => {
    expect(messageStatusTargetOf(row({ so_doc_no: 'SO-9' }))).toEqual({ type: 'so', id: 'SO-9' });
    expect(messageStatusTargetOf(row({ row_type: 'dp', so_doc_no: 'DP:abc' }))).toEqual({ type: 'dp', id: 'abc' });
    expect(messageStatusTargetOf(row({ row_type: 'assr', assr_id: 42, job_kind: 'delivery', so_doc_no: 'ASSR/1#delivery' }))).toEqual({ type: 'assr', id: '42', jobKind: 'delivery', assrSeq: 1 });
    expect(messageStatusTargetOf(row({ row_type: 'assr', assr_id: 42, job_kind: 'inspection', so_doc_no: 'ASSR/1#inspection#2' }))).toEqual({ type: 'assr', id: '42', jobKind: 'inspection', assrSeq: 2 });
    expect(messageStatusTargetOf(row({ row_type: 'project', so_doc_no: 'PRJ:1' }))).toBeNull();
  });
});

describe('planBulkMessageStatus', () => {
  it('writes every ticked row except project rows and rows already on the status', () => {
    const plan = planBulkMessageStatus([
      row({ so_doc_no: 'SO-1', delivery_message_status: 'Done Send' }),
      row({ so_doc_no: 'SO-2', delivery_message_status: TO_SEND_DRIVER_INFO }),
      row({ row_type: 'assr', so_doc_no: 'ASSR-1', assr_id: 7, job_kind: 'delivery' }),
      row({ row_type: 'project', so_doc_no: 'PRJ:3' }),
    ], TO_SEND_DRIVER_INFO);
    expect(plan.targets.map((t) => t.target)).toEqual([
      { type: 'so', id: 'SO-1' },
      { type: 'assr', id: '7', jobKind: 'delivery', assrSeq: 1 },
    ]);
    expect(plan.alreadySet).toBe(1);
    expect(plan.notApplicable).toBe(1);
  });
});
