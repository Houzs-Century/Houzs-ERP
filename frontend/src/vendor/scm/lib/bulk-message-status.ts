import type { AssrJobKind, PlanningOrder } from './delivery-planning-queries';
import { assrSeqOf } from './delivery-job';
import { isUndatedBalance } from '../../../../../shared/src/lib/fleet-day/row-target';

export const TO_SEND_DRIVER_INFO = 'To Send Driver Info';

export type MessageStatusTarget =
  | { type: 'so'; id: string }
  | { type: 'dp'; id: string }
  | { type: 'assr'; id: string; jobKind: AssrJobKind | undefined; assrSeq: number };

/** Where a row's Delivery Message Status is saved; null for a project row, which has none.
 *  A repeated trip (seq >= 2) carries its occurrence so the status lands on its own leg. */
export function messageStatusTargetOf(o: PlanningOrder): MessageStatusTarget | null {
  if (o.row_type === 'project') return null;
  if (o.row_type === 'dp') return { type: 'dp', id: o.so_doc_no.replace(/^DP:/, '') };
  if (o.row_type === 'assr') return { type: 'assr', id: String(o.assr_id ?? ''), jobKind: o.job_kind ?? undefined, assrSeq: assrSeqOf(o.so_doc_no) };
  return { type: 'so', id: o.so_doc_no };
}

export type BulkStatusPlan = {
  targets: Array<{ order: PlanningOrder; target: MessageStatusTarget }>;
  alreadySet: number;
  notApplicable: number;
  undatedBalance: number;
};

/** The ticked rows a bulk status change writes: rows already on the status and project rows are left alone. */
export function planBulkMessageStatus(ticked: PlanningOrder[], status: string): BulkStatusPlan {
  const plan: BulkStatusPlan = { targets: [], alreadySet: 0, notApplicable: 0, undatedBalance: 0 };
  for (const order of ticked) {
    const target = messageStatusTargetOf(order);
    if (!target) plan.notApplicable += 1;
    else if (isUndatedBalance(order)) plan.undatedBalance += 1;
    else if (order.delivery_message_status === status) plan.alreadySet += 1;
    else if (target.type === 'so' && plan.targets.some((t) => t.target.type === 'so' && t.target.id === target.id)) continue;
    else plan.targets.push({ order, target });
  }
  return plan;
}
