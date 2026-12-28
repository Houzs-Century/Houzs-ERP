import type { getSupabaseService } from '../../db/supabase';
import { canonicaliseSoHeaderChanges } from '../shared/so-processing-date';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { soPoLinks } from './so-converted-po';

type Sb = ReturnType<typeof getSupabaseService>;

const AMENDMENT_KEYS_ON_THE_PARCEL = ['debtorName', 'phone', 'address1', 'address2', 'address3', 'address4', 'city', 'postcode', 'customerState'];

/**
 * What stops an address change on these SOs, in one read per table: `delivered` have a DO or an invoice (the rule of
 * `soHasDownstream`), `ordered` have a PO (the rule of `soPoLocked`). Null when a table cannot be read.
 */
export async function addressLocks(sb: Sb, companyId: number, docNos: string[]): Promise<{ delivered: Set<string>; ordered: Set<string> } | null> {
  if (docNos.length === 0) return { delivered: new Set(), ordered: new Set() };
  const live = (table: 'delivery_orders' | 'sales_invoices') => chunkIn<{ so_doc_no: string }>(docNos, (batch, from, to) =>
    scopeToCompanyId(sb.from(table).select('id, so_doc_no'), companyId).in('so_doc_no', batch).neq('status', 'CANCELLED').order('id').range(from, to));
  const [dos, invoices, pos] = await Promise.all([live('delivery_orders'), live('sales_invoices'), soPoLinks(sb, docNos, null, 'drop')]);
  if (dos.error || dos.truncated || invoices.error || invoices.truncated || pos === null) return null;
  return { delivered: new Set([...dos.data, ...invoices.data].map((d) => d.so_doc_no)), ordered: new Set(pos.map((l) => l.so.doc_no)) };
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
