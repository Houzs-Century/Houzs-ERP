import type { PlanningOrder } from './delivery-planning-queries';

/** A DP order that delivers to a customer: the only DP job type a customer message fits. */
export const isDpDelivery = (o: PlanningOrder): boolean => o.row_type === 'dp' && o.dp_job_type === 'DELIVERY';

export const isDpRowKey = (docNo: string): boolean => docNo.startsWith('DP:');

/** The number staff and the customer read. A DP order has none until a lorry is assigned. */
export const messageDocLabel = (o: PlanningOrder): string =>
  o.row_type === 'dp' ? (o.dp_no ?? `DP order for ${o.debtor_name ?? 'unnamed customer'}`) : o.so_doc_no;
