import { paginateAll, type PagedResult } from './paginate-all';

/** A PC Order line in the shape MRP reads a purchase order line in. */
export type PcoIncomingRow = {
  item_code: string;
  item_group: string | null;
  variants: Record<string, unknown> | null;
  qty: number;
  received_qty: number | null;
  delivery_date: string | null;
  supplier_delivery_date_2: string | null;
  supplier_delivery_date_3: string | null;
  supplier_delivery_date_4: string | null;
  warehouse_id: string | null;
  so_item_id: string | null;
  po: {
    po_number: string; status: string; expected_at: string | null;
    supplier_delivery_date_2: string | null;
    supplier_delivery_date_3: string | null;
    supplier_delivery_date_4: string | null;
    purchase_location_id: string | null; supplier_id: string | null;
  } | null;
};

/** PC Order statuses whose lines are still to arrive. A received or cancelled order brings nothing more. */
export const PCO_INCOMING_STATUSES = ['SUBMITTED', 'PARTIALLY_RECEIVED'] as const;

/**
 * PURE. Open PC Order lines as incoming supply, for the warehouse each will be
 * received into (the line's warehouse, else the order's purchase location; a
 * line with neither counts for no warehouse). PC Order lines carry no sales
 * order line, so they are pooled supply, never dedicated.
 */
export function pcoIncomingRows(rows: readonly PcoIncomingRow[]): PcoIncomingRow[] {
  return rows
    .filter((r) => !!r.po && (PCO_INCOMING_STATUSES as readonly string[]).includes(String(r.po.status).toUpperCase()))
    .filter((r) => Number(r.qty ?? 0) - Number(r.received_qty ?? 0) > 0)
    .map((r) => ({ ...r, so_item_id: null, warehouse_id: r.warehouse_id ?? r.po?.purchase_location_id ?? null }));
}

/** Read one company's open PC Order lines for MRP (`scoped` adds the company predicate). */
export function readPcoIncoming(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  sb: any,
  scoped: <Q>(q: Q) => Q,
): Promise<PagedResult<PcoIncomingRow>> {
  return paginateAll<PcoIncomingRow>((from, to) => scoped(sb
    .from('purchase_consignment_order_items')
    .select(`
      item_code, item_group, variants, qty, received_qty, delivery_date,
      supplier_delivery_date_2, supplier_delivery_date_3, supplier_delivery_date_4,
      warehouse_id,
      po:purchase_consignment_orders!inner ( po_number:pc_number, status, expected_at, supplier_delivery_date_2, supplier_delivery_date_3, supplier_delivery_date_4, purchase_location_id, supplier_id )
    `)
    .in('po.status', [...PCO_INCOMING_STATUSES]))
    .order('id')
    .range(from, to));
}
