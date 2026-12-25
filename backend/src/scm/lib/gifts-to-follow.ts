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

/** The issued invoice a gift is listed on, as a delivery of it shows it. */
export type FollowedOn = { invoiceNumber: string; invoiceDate: string | null; createdAt: string | null };

type IssuedLine = { soItemId: string; qty: number; invoice: FollowedOn };

async function issuedToFollowLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its callers
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
): Promise<{ ok: true; lines: IssuedLine[] } | { ok: false; reason: string }> {
  const lines = await chunkIn<{ so_item_id: string; sales_invoice_id: string; qty: number | null }>(soItemIds, (batch, from, to) => sb
    .from('sales_invoice_items').select('so_item_id, sales_invoice_id, qty')
    .eq('company_id', companyId).eq('to_follow', true).in('so_item_id', batch).order('id').range(from, to));
  if (lines.error) return { ok: false, reason: `sales_invoice_items: ${lines.error.message}` };
  const invoices = await chunkIn<{ id: string; status: string | null; invoice_number: string | null; invoice_date: string | null; created_at: string | null }>(
    [...new Set(lines.data.map((l) => l.sales_invoice_id))], (batch, from, to) => sb
      .from('sales_invoices').select('id, status, invoice_number, invoice_date, created_at').eq('company_id', companyId).in('id', batch).order('id').range(from, to));
  if (invoices.error) return { ok: false, reason: `sales_invoices: ${invoices.error.message}` };
  const issued = new Map(invoices.data.filter((s) => absorbsOrderDeposit(s.status)).map((s) => [s.id, s]));
  return {
    ok: true,
    lines: lines.data.flatMap((l) => {
      const s = issued.get(l.sales_invoice_id);
      return s ? [{ soItemId: l.so_item_id, qty: Number(l.qty ?? 0), invoice: { invoiceNumber: s.invoice_number ?? '', invoiceDate: s.invoice_date, createdAt: s.created_at } }] : [];
    }),
  };
}

/** Pieces of each of these order lines that an issued invoice lists as to follow. */
export async function toFollowOnInvoices(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its callers
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
): Promise<{ ok: true; qty: Map<string, number> } | { ok: false; reason: string }> {
  const read = await issuedToFollowLines(sb, companyId, soItemIds);
  if (!read.ok) return read;
  const qty = new Map<string, number>();
  for (const l of read.lines) qty.set(l.soItemId, (qty.get(l.soItemId) ?? 0) + l.qty);
  return { ok: true, qty };
}

/** The issued invoices that list the order line each of these delivery lines
 *  delivers as to follow: what the delivery of a gift shows as its invoice.
 *  Such an invoice does not lock the delivery: nothing on it is the delivery's. */
export async function toFollowInvoicesOf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose scm client, like its callers
  sb: any,
  companyId: number,
  doLines: ReadonlyArray<{ id: string; so_item_id: string | null }>,
): Promise<{ ok: true; byDoItem: Map<string, FollowedOn[]> } | { ok: false; reason: string }> {
  const soItemIds = [...new Set(doLines.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  if (soItemIds.length === 0) return { ok: true, byDoItem: new Map() };
  const read = await issuedToFollowLines(sb, companyId, soItemIds);
  if (!read.ok) return read;
  const bySoItem = new Map<string, FollowedOn[]>();
  for (const l of read.lines) bySoItem.set(l.soItemId, [...(bySoItem.get(l.soItemId) ?? []), l.invoice]);
  const byDoItem = new Map<string, FollowedOn[]>();
  for (const l of doLines) {
    const on = l.so_item_id ? bySoItem.get(l.so_item_id) : undefined;
    if (on) byDoItem.set(l.id, on);
  }
  return { ok: true, byDoItem };
}
