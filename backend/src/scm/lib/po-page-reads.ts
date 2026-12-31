import type { Context } from 'hono';
import { scopeToCompany } from './companyScope';
import { chunkIn } from './paginate-all';
import { tracePoDeliveredLedger, type PoDeliveredLedger } from './source-po-trace';

type Read<T> = Promise<{ data: T[]; error: { message: string } | null }>;
export type PoHead = { id: string; po_number: string | null; notes: string | null; status: string | null };
export type PoLineLink = { id: string; purchase_order_id: string; item_code: string | null; so_item_id: string | null; qty: number | null; received_qty: number | null };
export type DoHead = { id: string; do_number: string | null; so_doc_no: string | null; status: string | null; do_date: string | null; created_at: string | null };

/** What a page of purchase orders needs: the Assigned SO and the Delivered column both read from these, each asked for once. */
export type PoPageReads = {
  heads: Read<PoHead>;
  lines: Read<PoLineLink>;
  ledger: Promise<PoDeliveredLedger>;
  doHeads: Read<DoHead>;
};

export function readDoHeads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  doIds: string[],
): Read<DoHead> {
  return chunkIn<DoHead>(doIds, (batch, from, to) => scopeToCompany(
    sb.from('delivery_orders').select('id, do_number, so_doc_no, status, do_date, created_at'), c,
  ).in('id', batch).order('id').range(from, to));
}

/** Starts the reads. Each promise may be awaited by several callers, or by none. */
export function startPoPageReads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  poIds: Array<string | null | undefined>,
): PoPageReads {
  const ids = [...new Set(poIds.filter((x): x is string => !!x))];
  const heads = chunkIn<PoHead>(ids, (batch, from, to) => scopeToCompany(
    sb.from('purchase_orders').select('id, po_number, notes, status'), c,
  ).in('id', batch).order('id').range(from, to));
  const lines = heads.then((h) => chunkIn<PoLineLink>(h.data.map((p) => p.id), (batch, from, to) => scopeToCompany(
    sb.from('purchase_order_items').select('id, purchase_order_id, item_code, so_item_id, qty, received_qty'), c,
  ).in('purchase_order_id', batch).order('id').range(from, to)));
  const ledger = heads.then((h) => tracePoDeliveredLedger(sb, [...new Set(h.data.map((p) => p.po_number ?? '').filter(Boolean))]));
  const doHeads = ledger.then((l) => readDoHeads(sb, c, [...l.doIds]));
  const nobodyWaiting = () => undefined;
  for (const p of [heads, lines, ledger, doHeads]) void p.catch(nobodyWaiting);
  return { heads, lines, ledger, doHeads };
}
