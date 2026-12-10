/**
 * Column CONDITIONS run on the server for every server-paged list (owner
 * 2026-12-10, column filter redesign): a document number found from part of it
 * or taken from a range, a date range, and "contains" on a text column. They
 * ride the `cols` param as the grid's condition tokens (frontend
 * components/dataTableConditionFilters.ts). A condition a list does not take is
 * dropped here and stays page-local in the grid. Each condition is ANDed onto a
 * query the caller has already scoped to its company.
 */

import { quote } from './so-list-branding-funnel';

const MARK = '\u0001';

export type ListCondition =
  | { kind: 'docFind'; q: string }
  | { kind: 'docRange'; from: string; to: string }
  | { kind: 'dateRange'; from: string | null; to: string | null }
  | { kind: 'textContains'; q: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DOC_RE = /^[A-Z0-9-]+$/;

export const isConditionToken = (v: string): boolean => v.startsWith(MARK);

/** A grid condition token, or null for a kind the server does not take or a malformed one. */
export function parseListCondition(token: string): ListCondition | null {
  if (!isConditionToken(token)) return null;
  const body = token.slice(1);
  const at = body.indexOf(':');
  if (at < 0) return null;
  const kind = body.slice(0, at);
  const arg = body.slice(at + 1);
  if (kind === 'docFind' || kind === 'textContains') {
    const q = arg.trim().slice(0, 80);
    return q ? { kind, q } : null;
  }
  const [a = '', b = ''] = arg.split('..');
  if (kind === 'docRange') {
    const from = a.trim().toUpperCase();
    const to = b.trim().toUpperCase();
    if ((!from && !to) || (from && !DOC_RE.test(from)) || (to && !DOC_RE.test(to))) return null;
    return { kind, from, to };
  }
  if (kind === 'dateRange') {
    const from = DATE_RE.test(a) ? a : null;
    const to = DATE_RE.test(b) ? b : null;
    return from || to ? { kind, from, to } : null;
  }
  return null;
}

/** Letters and digits of a Find entry, any run of other characters allowed between them. */
export function docFindRegex(q: string): string | null {
  const chars = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return chars ? chars.split('').join('[^a-zA-Z0-9]*') : null;
}

const docShape = (doc: string): { pre: string; monthly: boolean } => {
  const m = /^(.*?)(\d{4})-(\d{3,})$/.exec(doc);
  if (m) return { pre: m[1]!, monthly: true };
  const o = /^(.*?)(\d{5,})$/.exec(doc);
  return o ? { pre: o[1]!, monthly: false } : { pre: doc, monthly: false };
};

/** A document range as [operator, value] pairs, ANDed: same kind and shape, between the ends. */
export function docRangeTerms(from: string, to: string): Array<[string, string]> {
  const shape = docShape(from || to);
  const re = `^${shape.pre}${shape.monthly ? '[0-9]{4}-[0-9]{3,}' : '[0-9]{5,}'}$`;
  return [['imatch', re], ...(from ? [['gte', from] as [string, string]] : []), ...(to ? [['lte', to] as [string, string]] : [])];
}

/** One `or=` expression for a date range on `col`. */
export function dateRangeOr(col: string, from: string | null, to: string | null): string {
  const terms = [...(from ? [`${col}.gte.${from}`] : []), ...(to ? [`${col}.lte.${to}`] : [])];
  return terms.length === 1 ? terms[0]! : `and(${terms.join(',')})`;
}

/** One `or=` expression for "contains" on a text column, case ignored. */
export function textContainsOr(col: string, q: string): string {
  const safe = q.replace(/[*%,()"\\]/g, '_');
  return `${col}.ilike.${quote(`*${safe}*`)}`;
}

/** The `[operator, value]` filters a document condition puts on one column, null when it asks nothing. */
export function docFilters(cond: Extract<ListCondition, { kind: 'docFind' | 'docRange' }>): Array<[string, string]> | null {
  if (cond.kind === 'docFind') {
    const re = docFindRegex(cond.q);
    return re ? [['imatch', re]] : null;
  }
  return docRangeTerms(cond.from, cond.to);
}

/** Where a list column's conditions run: document number columns (any of them may match), a date column, a text column. */
export type ConditionTarget =
  | { kind: 'doc'; cols: readonly string[] }
  | { kind: 'date'; col: string }
  | { kind: 'text'; col: string };

export type ListConditions = ReadonlyArray<{ target: ConditionTarget; cond: ListCondition }>;

const TAKES: Record<ConditionTarget['kind'], ReadonlyArray<ListCondition['kind']>> = {
  doc: ['docFind', 'docRange', 'textContains'],
  date: ['dateRange'],
  text: ['textContains'],
};

/** The conditions in a `cols` param that a list's columns take; anything else is dropped. */
export function readListConditions(raw: string | undefined, targets: Readonly<Record<string, ConditionTarget>>): ListConditions {
  if (raw === undefined || raw === '') return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const out: Array<{ target: ConditionTarget; cond: ListCondition }> = [];
  for (const [key, vals] of Object.entries(parsed as Record<string, unknown>)) {
    const target = Object.prototype.hasOwnProperty.call(targets, key) ? targets[key] : undefined;
    if (!target || !Array.isArray(vals)) continue;
    for (const v of vals) {
      const cond = typeof v === 'string' ? parseListCondition(v) : null;
      if (cond && TAKES[target.kind].includes(cond.kind)) out.push({ target, cond });
    }
  }
  return out;
}

/** One `or=` expression for a condition on its target, null when it asks nothing. */
export function listConditionOr(target: ConditionTarget, cond: ListCondition): string | null {
  if (target.kind === 'date') return cond.kind === 'dateRange' ? dateRangeOr(target.col, cond.from, cond.to) : null;
  if (target.kind === 'text') return cond.kind === 'textContains' ? textContainsOr(target.col, cond.q) : null;
  if (cond.kind === 'textContains') return target.cols.map((col) => textContainsOr(col, cond.q)).join(',');
  if (cond.kind !== 'docFind' && cond.kind !== 'docRange') return null;
  const f = docFilters(cond);
  if (!f) return null;
  return target.cols
    .map((col) => (f.length === 1 ? `${col}.${f[0]![0]}.${quote(f[0]![1])}` : `and(${f.map(([op, v]) => `${col}.${op}.${quote(v)}`).join(',')})`))
    .join(',');
}

/** AND each condition onto a query already scoped to the caller's company. */
export function applyListConditions<Q>(q: Q, conditions: ListConditions): Q {
  let out = q as unknown as { or(filters: string): unknown };
  for (const { target, cond } of conditions) {
    const expr = listConditionOr(target, cond);
    if (expr) out = out.or(expr) as typeof out;
  }
  return out as unknown as Q;
}
