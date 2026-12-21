// ----------------------------------------------------------------------------
// gifts-to-follow — the free gifts an order's invoice lists before they are
// delivered (owner 2026-12-21). The invoice is raised the day the goods it
// charges for arrive; a small gift still owed is on it at RM 0 as a line of
// sales_invoice_items with `to_follow` set and the ORDER line it stands for in
// so_item_id (no delivery line exists yet, so do_item_id is empty), at the cost
// of that order line. The gift's own delivery then needs no invoice, and the
// issued invoice is never changed.
//
// Which goods may follow is delivery-invoice-flow.ts (giftsToFollow).
// ----------------------------------------------------------------------------

import { absorbsOrderDeposit } from './si-order-deposit';
import { chunkIn } from './paginate-all';

/** Is this invoice line a gift to follow? Nothing has been delivered for it, so it
 *  freezes no order line, and AutoCount has no delivery line to transfer it from. */
export const isToFollow = (line: { to_follow?: unknown }): boolean => line.to_follow === true;

/** Pieces of each of these order lines that an issued invoice lists as to follow. */
export async function toFollowOnInvoices(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its callers
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
): Promise<{ ok: true; qty: Map<string, number> } | { ok: false; reason: string }> {
  const lines = await chunkIn<{ so_item_id: string; sales_invoice_id: string; qty: number | null }>(soItemIds, (batch, from, to) => sb
    .from('sales_invoice_items').select('so_item_id, sales_invoice_id, qty')
    .eq('company_id', companyId).eq('to_follow', true).in('so_item_id', batch).order('id').range(from, to));
  if (lines.error) return { ok: false, reason: `sales_invoice_items: ${lines.error.message}` };
  const invoices = await chunkIn<{ id: string; status: string | null }>([...new Set(lines.data.map((l) => l.sales_invoice_id))], (batch, from, to) => sb
    .from('sales_invoices').select('id, status').eq('company_id', companyId).in('id', batch).order('id').range(from, to));
  if (invoices.error) return { ok: false, reason: `sales_invoices: ${invoices.error.message}` };
  const issued = new Set(invoices.data.filter((s) => absorbsOrderDeposit(s.status)).map((s) => s.id));
  const qty = new Map<string, number>();
  for (const l of lines.data) {
    if (issued.has(l.sales_invoice_id)) qty.set(l.so_item_id, (qty.get(l.so_item_id) ?? 0) + Number(l.qty ?? 0));
  }
  return { ok: true, qty };
}
