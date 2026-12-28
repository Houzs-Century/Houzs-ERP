import type { PlanningOrder, SendMessageKind } from './delivery-planning-queries';

const DP_SEND_KINDS: ReadonlySet<SendMessageKind> = new Set<SendMessageKind>([
  'delivery', 'amend', 'driver_info', 'reminder_1', 'reminder_2', 'reminder_3', 'delivery_completed',
]);

/** A kind a DP delivery with no Sales Order can send; the backend's DP_SEND_KINDS refuses the others. */
export const dpCapableKind = (k: SendMessageKind): boolean => DP_SEND_KINDS.has(k);

/** A DP order that delivers to a customer: the only DP job type a customer message fits. */
export const isDpDelivery = (o: PlanningOrder): boolean => o.row_type === 'dp' && o.dp_job_type === 'DELIVERY';

export const isDpRowKey = (docNo: string): boolean => docNo.startsWith('DP:');

/** The number staff and the customer read. A DP order has none until a lorry is assigned. */
export const messageDocLabel = (o: PlanningOrder): string =>
  o.row_type === 'dp' ? (o.dp_no ?? `DP order for ${o.debtor_name ?? 'unnamed customer'}`) : o.so_doc_no;
