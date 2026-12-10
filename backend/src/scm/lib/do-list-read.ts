
import { DO_STATUS_BUCKETS } from './do-status-buckets';
import { escapeForOr, phoneSearchOrParts } from './postgrest-search';
import { normalizePhone } from '../shared/phone';
import { scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { applyListConditions, readListConditions, type ConditionTarget, type ListConditions } from './list-column-conditions';
import { inArm } from './so-ref-search';

const BUCKETS: Readonly<Record<string, string[] | undefined>> = DO_STATUS_BUCKETS;

/** The list's filter contract, as the query string carries it. */
export type DoListParams = {
  status: string | null;
  q: string | null;
  sort: string | null;
  from: string | null;
  to: string | null;
  /** Which date `from`/`to` window: the DO date (default) or the customer's
     delivery date (HC-0151 — Finance closes a month by delivery date). */
  dateBy: 'do_date' | 'customer_delivery_date';
  /** Server-filterable column funnels (owner 2026-09-16): Customer (debtor) Name
     and Currency (base columns on delivery_orders). Debtor CODE and line-level /
     MRP funnels stay client-side on the loaded page. */
  debtorNames: string[] | null;
  currencies: string[] | null;
  /** Column conditions the grid sends in `cols` (list-column-conditions.ts). */
  conditions: ListConditions;
  soRefDocNos: string[];
};

/** Grid column key -> where its conditions run on the server; any other column's condition stays page-local. */
export const DO_CONDITION_TARGETS: Readonly<Record<string, ConditionTarget>> = {
  do_number: { kind: 'doc', cols: ['do_number'] },
  erp_doc_no: { kind: 'doc', cols: ['do_number'] },
  so_doc_no: { kind: 'doc', cols: ['so_doc_no'] },
  do_date: { kind: 'date', col: 'do_date' },
  delivery_date: { kind: 'date', col: 'customer_delivery_date' },
  driver: { kind: 'text', col: 'driver_name' },
  debtor_name: { kind: 'text', col: 'debtor_name' },
  sales_location: { kind: 'text', col: 'sales_location' },
  phone: { kind: 'text', col: 'phone' },
  email: { kind: 'text', col: 'email' },
  address1: { kind: 'text', col: 'address1' },
  address2: { kind: 'text', col: 'address2' },
  city: { kind: 'text', col: 'city' },
  postcode: { kind: 'text', col: 'postcode' },
  venue: { kind: 'text', col: 'venue' },
  note: { kind: 'text', col: 'note' },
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

export function readDoListParams(query: (key: string) => string | undefined): DoListParams {
  return {
    status: param(query('status')),
    q: param(query('q')),
    sort: param(query('sort')),
    from: param(query('from')),
    to: param(query('to')),
    dateBy: query('dateBy') === 'delivery' ? 'customer_delivery_date' : 'do_date',
    debtorNames: jsonArrayParam(query('debtorNames')),
    currencies: jsonArrayParam(query('currencies')),
    conditions: readListConditions(query('cols'), DO_CONDITION_TARGETS),
    soRefDocNos: [],
  };
}

const SORT_COLS = new Set(['do_date', 'do_number', 'debtor_name', 'status', 'customer_delivery_date']);

export function doListSort(sort: string | null): { col: string; asc: boolean } {
  const [rawCol, rawDir] = (sort ?? 'do_date:desc').split(':');
  return { col: SORT_COLS.has(rawCol) ? rawCol : 'do_date', asc: rawDir === 'asc' };
}

type Filterable = {
  order(col: string, opts: { ascending: boolean }): Filterable;
  in(col: string, vals: string[]): Filterable;
  eq(col: string, val: unknown): Filterable;
  or(filters: string): Filterable;
  gte(col: string, val: unknown): Filterable;
  lte(col: string, val: unknown): Filterable;
};

/** ORDER BY the list's sort, with do_number as the unique tiebreaker so range
 *  paging can neither skip nor repeat rows sharing the sort key. */
export function orderDoList<Q>(q: Q, sort: string | null): Q {
  const { col, asc } = doListSort(sort);
  let out = (q as unknown as Filterable).order(col, { ascending: asc });
  if (col !== 'do_number') out = out.order('do_number', { ascending: asc });
  return out as unknown as Q;
}

/** The list's own relation, selected — the list and the line export start their
 *  read here and narrow it with filterDoList, whose search terms run against it
 *  (the trigram audit reads them off this call). */
export function fromDoList(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM PostgREST client is untyped throughout (see salesScope.ts)
  sb: any,
  cols: string,
  opts?: { count: 'exact' },
) {
  return sb.from('delivery_orders').select(cols, opts);
}

/** The list's date window alone — the status-tab counts take it too, so a
 *  month's tabs count that month (HC-0151). */
export function windowDoList<Q>(q: Q, p: Pick<DoListParams, 'from' | 'to' | 'dateBy'>): Q {
  let out = q as unknown as Filterable;
  if (p.from) out = out.gte(p.dateBy, p.from);
  if (p.to) out = out.lte(p.dateBy, p.to);
  return out as unknown as Q;
}

/** COMPANY + sales scope + tab + search + date window. `scopeIds` is the
 *  caller's row-level sales scope (resolveSalesScopeIds; null = view-all). */
export function filterDoList<Q>(q: Q, p: DoListParams, c: CompanyScopeCtx, scopeIds: string[] | null): Q {
  let out = scopeToCompany(q, c) as unknown as Filterable;
  if (scopeIds) out = out.in('salesperson_id', scopeIds);
  const status = p.status;
  if (status && status !== 'all') {
    if (status === 'on_hold') out = out.eq('on_hold', true);
    else if (BUCKETS[status]) out = out.in('status', BUCKETS[status]);
    else out = out.eq('status', status);
  }
  if (p.q) {
    const s = escapeForOr(p.q);
    if (s) out = out.or([
      `do_number.ilike.%${s}%`, `so_doc_no.ilike.%${s}%`, `debtor_name.ilike.%${s}%`,
      `debtor_code.ilike.%${s}%`, `ref.ilike.%${s}%`, `branding.ilike.%${s}%`,
      `sales_location.ilike.%${s}%`, `driver_name.ilike.%${s}%`,
      ...phoneSearchOrParts(s, p.q, normalizePhone),
      ...inArm('so_doc_no', p.soRefDocNos),
    ].join(','));
  }
  out = windowDoList(out, p);
  /* Server-filterable column funnels (owner 2026-09-16) — Customer Name /
     Currency pushed down so the pager runs over the filtered set. */
  if (p.debtorNames && p.debtorNames.length > 0) out = out.in('debtor_name', p.debtorNames);
  if (p.currencies && p.currencies.length > 0) out = out.in('currency', p.currencies);
  out = applyListConditions(out, p.conditions);
  return out as unknown as Q;
}
