import type { PlanningOrder } from './types';

type RowPart = Pick<PlanningOrder, 'so_doc_no' | 'split_part' | 'row_key' | 'row_do_id'>;

/** A board row's own key: the order number, or on an order split into several rows the row's own key. */
export const rowRefOf = (o: { so_doc_no: string; row_key?: string | null }): string => o.row_key ?? o.so_doc_no;

/** The orders' total amount, an order on several rows counted once. */
export const sumPerOrder = (rows: readonly Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'local_total_sen'>[]): number =>
  [...new Map(rows.map((o) => [`${o.row_type}:${o.so_doc_no}`, o.local_total_sen])).values()].reduce((n, sen) => n + sen, 0);

export type SoRowTarget = { type: 'so' | 'do'; id: string; balanceOnly?: true };

/** What a sales-order row's date, crew and delivery fields are saved on (owner 2026-12-22, one row per delivery
 *  order): its own delivery order, the order's Balance, or on an unsplit row the order. */
export function soRowTarget(o: RowPart): SoRowTarget {
  if (o.split_part === 'do' && o.row_do_id) return { type: 'do', id: o.row_do_id };
  if (o.split_part === 'balance') return { type: 'so', id: o.so_doc_no, balanceOnly: true };
  return { type: 'so', id: o.so_doc_no };
}

/** Goods on no delivery order and with no delivery date yet: nothing to tell the customer until a date is set. */
export const isUndatedBalance = (o: Pick<PlanningOrder, 'split_part' | 'effective_delivery_date' | 'amended_delivery_date'>): boolean =>
  o.split_part === 'balance' && !o.effective_delivery_date && !o.amended_delivery_date;

/** Which goods a split row carries: its delivery order's id, 'BALANCE', or null for the whole order. */
export const rowPartOf = (o: RowPart): string | null => (o.split_part === 'balance' ? 'BALANCE' : o.split_part === 'do' ? o.row_do_id ?? null : null);

/** Is this the row a write to `t` changes? A write to the order itself changes every row of it. */
export function isTargetRow(o: RowPart & Pick<PlanningOrder, 'row_type'>, t: SoRowTarget): boolean {
  if (o.row_type !== 'so') return false;
  if (t.type === 'do') return o.row_do_id === t.id;
  return o.so_doc_no === t.id && (!t.balanceOnly || o.split_part === 'balance');
}

/** The latest live (non-draft/cancelled) DO id for an order — the POD/crew target. */
export function latestLiveDoId(o: Pick<PlanningOrder, 'delivery_orders'>): string | null {
  const live = o.delivery_orders.filter((d) => {
    const s = d.status.toUpperCase();
    return s !== 'DRAFT' && s !== 'CANCELLED';
  });
  return live.length > 0 ? live[live.length - 1]!.id : null;
}
