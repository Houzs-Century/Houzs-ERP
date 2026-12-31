// ----------------------------------------------------------------------------
// old-orders — which sales orders the Performance P&L counts for a company whose
// books start on a day (scm.acc_company_settings.books_start_date): the ones sold
// from that day on (owner 2026-12-30: 「要，开始做」, for Houzs from 1 September
// 2026). None dated before it counts, nor one Finance marked as old
// (scm.acc_old_orders): sold before it and keyed in again after, so its SO date is
// not the day it was sold. A company whose books have no start day counts every
// order. Every other report keeps them all.
// ----------------------------------------------------------------------------

import { paginateAll } from './paginate-all';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the scm lib layer */
type Db = any;

/** The first day of a window that Performance counts: none before the company's books start. */
export const countedFrom = (from: string, booksStart: string | null): string => (booksStart !== null && booksStart > from ? booksStart : from);

/** The numbers of the company's orders marked as old. */
export async function loadOldOrders(sb: Db, companyId: number): Promise<{ ok: true; docs: ReadonlySet<string> } | { ok: false; reason: string }> {
  const { data, error } = await paginateAll<{ so_doc_no: string }>((f, t) => sb.from('acc_old_orders')
    .select('so_doc_no').eq('company_id', companyId).order('so_doc_no').range(f, t));
  if (error) return { ok: false, reason: `old orders: ${error.message}` };
  return { ok: true, docs: new Set((data ?? []).map((r) => r.so_doc_no)) };
}
