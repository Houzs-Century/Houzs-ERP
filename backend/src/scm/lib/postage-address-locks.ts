import type { getSupabaseService } from '../../db/supabase';
import { canonicaliseSoHeaderChanges } from '../shared/so-processing-date';
import { scopeToCompanyId } from './companyScope';
import { isToFollow } from './gifts-to-follow';
import { chunkIn } from './paginate-all';
import { soPoLinks } from './so-converted-po';

type Sb = ReturnType<typeof getSupabaseService>;

const AMENDMENT_KEYS_ON_THE_PARCEL = ['debtorName', 'phone', 'address1', 'address2', 'address3', 'address4', 'city', 'postcode', 'customerState'];

/** The SOs whose goods are on a live DO or invoice of another SO's number. Null when a table cannot be read. */
async function sosOnLiveLines(sb: Sb, companyId: number, docNos: string[]): Promise<string[] | null> {
  const items = await chunkIn<{ id: string; doc_no: string }>(docNos, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), companyId).in('doc_no', batch).order('id').range(from, to));
  if (items.error || items.truncated) return null;
  const docOf = new Map(items.data.map((i) => [i.id, i.doc_no]));
  const [doLines, siLines] = await Promise.all([
    chunkIn<{ so_item_id: string; delivery_order_id: string }>([...docOf.keys()], (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_order_items').select('id, so_item_id, delivery_order_id'), companyId).in('so_item_id', batch).order('id').range(from, to)),
    chunkIn<{ so_item_id: string; sales_invoice_id: string; to_follow: boolean | null }>([...docOf.keys()], (batch, from, to) =>
      scopeToCompanyId(sb.from('sales_invoice_items').select('id, so_item_id, sales_invoice_id, to_follow'), companyId).in('so_item_id', batch).order('id').range(from, to)),
  ]);
  if (doLines.error || doLines.truncated || siLines.error || siLines.truncated) return null;
  const links = [
    ...doLines.data.map((l) => ({ item: l.so_item_id, parent: l.delivery_order_id })),
    ...siLines.data.filter((l) => !isToFollow(l)).map((l) => ({ item: l.so_item_id, parent: l.sales_invoice_id })),
  ];
  const live = (table: 'delivery_orders' | 'sales_invoices', ids: string[]) => chunkIn<{ id: string }>([...new Set(ids)], (batch, from, to) =>
    scopeToCompanyId(sb.from(table).select('id'), companyId).in('id', batch).neq('status', 'CANCELLED').order('id').range(from, to));
  const [dos, invoices] = await Promise.all([live('delivery_orders', doLines.data.map((l) => l.delivery_order_id)), live('sales_invoices', siLines.data.map((l) => l.sales_invoice_id))]);
  if (dos.error || dos.truncated || invoices.error || invoices.truncated) return null;
  const alive = new Set([...dos.data, ...invoices.data].map((d) => d.id));
  return links.filter((l) => alive.has(l.parent)).map((l) => docOf.get(l.item)!);
}

/**
 * What stops an address change on these SOs, in one read per table: `delivered` have a DO or an invoice (the rule of
 * `soHasDownstream`), `ordered` have a PO (the rule of `soPoLocked`). Null when a table cannot be read.
 */
export async function addressLocks(sb: Sb, companyId: number, docNos: string[]): Promise<{ delivered: Set<string>; ordered: Set<string> } | null> {
  if (docNos.length === 0) return { delivered: new Set(), ordered: new Set() };
  const live = (table: 'delivery_orders' | 'sales_invoices') => chunkIn<{ so_doc_no: string }>(docNos, (batch, from, to) =>
    scopeToCompanyId(sb.from(table).select('id, so_doc_no'), companyId).in('so_doc_no', batch).neq('status', 'CANCELLED').order('id').range(from, to));
  const [dos, invoices, byLine, pos] = await Promise.all([live('delivery_orders'), live('sales_invoices'), sosOnLiveLines(sb, companyId, docNos), soPoLinks(sb, docNos, null, 'drop')]);
  if (dos.error || dos.truncated || invoices.error || invoices.truncated || byLine === null || pos === null) return null;
  return { delivered: new Set([...[...dos.data, ...invoices.data].map((d) => d.so_doc_no), ...byLine]), ordered: new Set(pos.map((l) => l.so.doc_no)) };
}

/** Why an SO in `sosWithAddressChangeWaiting` cannot go by post yet. */
export const addressChangeWaits = (soNumber: string): string => `A new name, phone or address of ${soNumber} waits for approval in SO Amendments.`;

/** The SOs with an amendment not applied yet that changes the name, phone or address a parcel would use. Null when they cannot be read. */
export async function sosWithAddressChangeWaiting(sb: Sb, companyId: number, docNos: string[]): Promise<Set<string> | null> {
  const open = await chunkIn<{ so_doc_no: string; header_changes: Record<string, unknown> | null }>(docNos, (batch, from, to) =>
    scopeToCompanyId(sb.from('so_amendments').select('id, so_doc_no, header_changes'), companyId).in('so_doc_no', batch).in('status', ['REQUESTED', 'SUPPLIER_PENDING']).order('id').range(from, to));
  if (open.error || open.truncated) return null;
  return new Set(open.data.filter((a) => AMENDMENT_KEYS_ON_THE_PARCEL.some((key) => key in (canonicaliseSoHeaderChanges(a.header_changes) ?? {}))).map((a) => a.so_doc_no));
}
