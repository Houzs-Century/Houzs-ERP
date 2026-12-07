import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';

/** Where a Relationship Map node's date and quantity live: the header table and date column, and the line table, its header column and qty column. */
export type NodeFactSpec = {
  header: string;
  key: 'id' | 'doc_no';
  date: string;
  line: { table: string; fk: string; qty: string } | null;
};

export const NODE_FACTS: Readonly<Partial<Record<string, NodeFactSpec>>> = {
  so: { header: 'mfg_sales_orders', key: 'doc_no', date: 'so_date', line: { table: 'mfg_sales_order_items', fk: 'doc_no', qty: 'qty' } },
  do: { header: 'delivery_orders', key: 'id', date: 'do_date', line: { table: 'delivery_order_items', fk: 'delivery_order_id', qty: 'qty' } },
  si: { header: 'sales_invoices', key: 'id', date: 'invoice_date', line: { table: 'sales_invoice_items', fk: 'sales_invoice_id', qty: 'qty' } },
  payment: { header: 'sales_invoice_payments', key: 'id', date: 'paid_at', line: null },
  po: { header: 'purchase_orders', key: 'id', date: 'po_date', line: { table: 'purchase_order_items', fk: 'purchase_order_id', qty: 'qty' } },
  grn: { header: 'grns', key: 'id', date: 'received_at', line: { table: 'grn_items', fk: 'grn_id', qty: 'qty_accepted' } },
  pi: { header: 'purchase_invoices', key: 'id', date: 'invoice_date', line: { table: 'purchase_invoice_items', fk: 'purchase_invoice_id', qty: 'qty' } },
  dr: { header: 'delivery_returns', key: 'id', date: 'return_date', line: { table: 'delivery_return_items', fk: 'delivery_return_id', qty: 'qty_returned' } },
  pr: { header: 'purchase_returns', key: 'id', date: 'posted_at', line: { table: 'purchase_return_items', fk: 'purchase_return_id', qty: 'qty_returned' } },
  st: { header: 'stock_transfers', key: 'id', date: 'transfer_date', line: { table: 'stock_transfer_lines', fk: 'stock_transfer_id', qty: 'qty' } },
  sa: { header: 'stock_adjustments', key: 'id', date: 'created_at', line: { table: 'stock_adjustment_lines', fk: 'stock_adjustment_id', qty: 'qty' } },
  cso: { header: 'consignment_sales_orders', key: 'doc_no', date: 'so_date', line: { table: 'consignment_sales_order_items', fk: 'doc_no', qty: 'qty' } },
  cdo: { header: 'consignment_delivery_orders', key: 'id', date: 'do_date', line: { table: 'consignment_delivery_order_items', fk: 'consignment_delivery_order_id', qty: 'qty' } },
  cdr: { header: 'consignment_delivery_returns', key: 'id', date: 'return_date', line: { table: 'consignment_delivery_return_items', fk: 'consignment_delivery_return_id', qty: 'qty_returned' } },
  pco: { header: 'purchase_consignment_orders', key: 'id', date: 'po_date', line: { table: 'purchase_consignment_order_items', fk: 'purchase_consignment_order_id', qty: 'qty' } },
  pcr: { header: 'purchase_consignment_receives', key: 'id', date: 'received_at', line: { table: 'purchase_consignment_receive_items', fk: 'pc_receive_id', qty: 'qty_accepted' } },
  pcrn: { header: 'purchase_consignment_returns', key: 'id', date: 'return_date', line: { table: 'purchase_consignment_return_items', fk: 'purchase_consignment_return_id', qty: 'qty_returned' } },
};

export type NodeFacts = { date: string | null; qty: number | null };

type Sb = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  from: (table: string) => any;
};

/** PURE. A date column as YYYY-MM-DD (timestamps are cut to their day). */
export const dayOf = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  return v.trim().slice(0, 10);
};

/** PURE. Sum of absolute line quantities per header key; a header with no lines gets no entry. */
export function sumLineQty(rows: ReadonlyArray<Record<string, unknown>>, fk: string, qty: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const k = r[fk];
    if (typeof k !== 'string' || k === '') continue;
    const n = Math.abs(Number(r[qty] ?? 0));
    out.set(k, (out.get(k) ?? 0) + (Number.isFinite(n) ? n : 0));
  }
  return out;
}

/**
 * The date and total quantity of every node, one company, two bounded reads per
 * node type (header, lines). A type whose read fails is listed in `failed` and
 * its nodes keep no facts; nothing else is affected.
 */
export async function loadNodeFacts(
  sb: Sb,
  companyId: number,
  nodes: ReadonlyArray<{ key: string; type: string; id: string }>,
): Promise<{ facts: Map<string, NodeFacts>; failed: string[] }> {
  const facts = new Map<string, NodeFacts>();
  const failed: string[] = [];
  const byType = new Map<string, string[]>();
  for (const n of nodes) {
    if (!NODE_FACTS[n.type]) continue;
    const list = byType.get(n.type) ?? [];
    list.push(n.id);
    byType.set(n.type, list);
  }
  await Promise.all([...byType.entries()].map(async ([type, ids]) => {
    const spec = NODE_FACTS[type];
    if (!spec) return;
    const keyCol = spec.key;
    const hdr = await chunkIn<Record<string, unknown>>(ids, (b, from, to) =>
      scopeToCompanyId(sb.from(spec.header).select(`${keyCol}, ${spec.date}`), companyId).in(keyCol, b).order(keyCol).range(from, to));
    const line = spec.line;
    const lines = line
      ? await chunkIn<Record<string, unknown>>(ids, (b, from, to) =>
        scopeToCompanyId(sb.from(line.table).select(`id, ${line.fk}, ${line.qty}`), companyId).in(line.fk, b).order('id').range(from, to))
      : { data: [], error: null };
    if (hdr.error || lines.error) {
      failed.push(type);
      return;
    }
    const qty = line ? sumLineQty(lines.data, line.fk, line.qty) : new Map<string, number>();
    const dateOf = new Map<string, string | null>();
    for (const r of hdr.data) {
      const k = r[keyCol];
      if (typeof k === 'string') dateOf.set(k, dayOf(r[spec.date]));
    }
    for (const id of ids) {
      if (!dateOf.has(id) && !qty.has(id)) continue;
      facts.set(`${type}:${id}`, { date: dateOf.get(id) ?? null, qty: qty.get(id) ?? null });
    }
  }));
  return { facts, failed };
}
