// ----------------------------------------------------------------------------
// pi-list-read — what the Purchase Invoices LIST matches, in one place.
//
// The list (GET /purchase-invoices?page=) and its export
// (GET /purchase-invoices/export/rows) must match the SAME
// invoices for the same tab, search and sort. Every reader builds its query
// through these functions, so a filter added here reaches both. Same shape
// as lib/po-list-read.ts (docs/bugs/0916 has the defect this replaces).
//
// Lives here, not in routes/purchase-invoices.ts, because that router is kept
// under its file-size ceiling.
// ----------------------------------------------------------------------------

import { PI_STATUS_BUCKETS } from './pi-status-buckets';
import { HELD_OR_TERM, HOLD_COLUMNS } from './document-hold';
import { escapeForOr } from './postgrest-search';
import { scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { applyListConditions, readListConditions, type ConditionTarget, type ListConditions } from './list-column-conditions';

export const PI_HEADER_COLS =
  'id, invoice_number, supplier_invoice_ref, supplier_id, purchase_order_id, grn_id, invoice_date, due_date, currency, exchange_rate, subtotal_sen, tax_sen, total_sen, paid_sen, status, notes, posted_at, created_at, created_by, updated_at, ' + HOLD_COLUMNS;

/* Supplier CONTACT fields ride the list embed — the quick-view drawer's
   SUPPLIER panel renders off the list row (owner 2026-07-24: all "—"). */
export const PI_LIST_SELECT =
  `${PI_HEADER_COLS}, supplier:suppliers(id, code, name, contact_person, phone, email, email2, email3, address), purchase_order:purchase_orders(id, po_number), grn:grns(id, grn_number, delivery_note_ref), linked_ac_docno`;

/** The list's filter contract, as the query string carries it. */
export type PiListFilters = {
  status: string | null;
  q: string | null;
  from: string | null;
  to: string | null;
  sort: string | null;
  /** Server-filterable column funnels (owner 2026-09-16): Creditor Name / Code
     via the supplier embed, Currency on the base column. Line-level / MRP funnels
     stay client-side on the loaded page. */
  creditorNames: string[] | null;
  creditorCodes: string[] | null;
  currencies: string[] | null;
  /** Column conditions the grid sends in `cols` (list-column-conditions.ts). */
  conditions: ListConditions;
};

/** Grid column key -> where its conditions run on the server; any other column's condition stays page-local. */
export const PI_CONDITION_TARGETS: Readonly<Record<string, ConditionTarget>> = {
  invoice_number: { kind: 'doc', cols: ['invoice_number', 'linked_ac_docno'] },
  erp_doc_no: { kind: 'doc', cols: ['invoice_number'] },
  supplier_invoice_ref: { kind: 'text', col: 'supplier_invoice_ref' },
  due_date: { kind: 'date', col: 'due_date' },
};

const param = (v: string | undefined): string | null => (v === undefined || v === '' ? null : v);

function jsonArrayParam(v: string | undefined): string[] | null {
  if (v === undefined || v === '') return null;
  try {
    const parsed = JSON.parse(v) as unknown;
    if (!Array.isArray(parsed)) return null;
    const out = parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

export function readPiListFilters(query: (key: string) => string | undefined): PiListFilters {
  return {
    status: param(query('status')),
    q: param(query('q')),
    from: param(query('from')),
    to: param(query('to')),
    sort: param(query('sort')),
    creditorNames: jsonArrayParam(query('creditorNames')),
    creditorCodes: jsonArrayParam(query('creditorCodes')),
    currencies: jsonArrayParam(query('currencies')),
    conditions: readListConditions(query('cols'), PI_CONDITION_TARGETS),
  };
}

/** The SELECT for the PI list read; the supplier embed becomes `!inner` when a
 *  creditor funnel is active so a `supplier.name`/`supplier.code` filter removes
 *  the parent invoice. Shared by the list and the export. */
export function piListSelect(f: PiListFilters): string {
  const creditorFilter =
    (f.creditorNames !== null && f.creditorNames.length > 0) ||
    (f.creditorCodes !== null && f.creditorCodes.length > 0);
  const supplierEmbed = creditorFilter
    ? 'supplier:suppliers!inner(id, code, name, contact_person, phone, email, email2, email3, address)'
    : 'supplier:suppliers(id, code, name, contact_person, phone, email, email2, email3, address)';
  return `${PI_HEADER_COLS}, ${supplierEmbed}, purchase_order:purchase_orders(id, po_number), grn:grns(id, grn_number, delivery_note_ref), linked_ac_docno`;
}

const BUCKETS: Readonly<Record<string, string[] | undefined>> = PI_STATUS_BUCKETS;

const SORT_COLS = new Set(['invoice_date', 'invoice_number', 'status', 'total_sen']);

export function piListSort(sort: string | null): { col: string; asc: boolean } {
  const [rawCol, rawDir] = (sort ?? 'invoice_date:desc').split(':');
  return { col: SORT_COLS.has(rawCol) ? rawCol : 'invoice_date', asc: rawDir === 'asc' };
}

type Filterable = {
  order(col: string, opts: { ascending: boolean }): Filterable;
  in(col: string, vals: string[]): Filterable;
  eq(col: string, val: unknown): Filterable;
  or(filters: string): Filterable;
  gte(col: string, val: unknown): Filterable;
  lte(col: string, val: unknown): Filterable;
};

/** ORDER BY the list's sort, invoice_number as the unique tiebreaker so range
 *  paging can neither skip nor repeat rows sharing the sort key. */
export function orderPiList<Q>(q: Q, sort: string | null): Q {
  const { col, asc } = piListSort(sort);
  let out = (q as unknown as Filterable).order(col, { ascending: asc });
  if (col !== 'invoice_number') out = out.order('invoice_number', { ascending: asc });
  return out as unknown as Q;
}

/** Tab + COMPANY + search + date range. */
export function filterPiList<Q>(q: Q, f: PiListFilters, c: CompanyScopeCtx): Q {
  let out = q as unknown as Filterable;
  if (f.status && f.status !== 'all') {
    if (f.status === 'on_hold') out = out.or(HELD_OR_TERM);
    else if (BUCKETS[f.status]) out = out.in('status', BUCKETS[f.status]!);
    else out = out.eq('status', f.status);
  }
  out = scopeToCompany(out, c);
  if (f.q) {
    const s = escapeForOr(f.q);
    if (s) out = out.or(`invoice_number.ilike.%${s}%,supplier_invoice_ref.ilike.%${s}%,notes.ilike.%${s}%`);
  }
  if (f.from) out = out.gte('invoice_date', f.from);
  if (f.to) out = out.lte('invoice_date', f.to);
  /* Server-filterable column funnels (owner 2026-09-16) — Creditor Name / Code
     (piListSelect makes the supplier embed `!inner`) and Currency. */
  if (f.creditorNames && f.creditorNames.length > 0) out = out.in('supplier.name', f.creditorNames);
  if (f.creditorCodes && f.creditorCodes.length > 0) out = out.in('supplier.code', f.creditorCodes);
  if (f.currencies && f.currencies.length > 0) out = out.in('currency', f.currencies);
  out = applyListConditions(out, f.conditions);
  return out as unknown as Q;
}
