/**
 * The Sales Order list's column CONDITIONS run on the server (owner 2026-12-10,
 * column filter redesign): a document number found from part of it or taken
 * from a range, a date range, and "contains" on a text column. They ride the
 * same `cols` param as the ticked values, as the grid's condition tokens
 * (frontend components/dataTableConditionFilters.ts). A condition this file does
 * not take is dropped here and stays page-local in the grid, which says so.
 */

import { quote } from './so-list-branding-funnel';

const MARK = '\u0001';

export type SoCondition =
  | { kind: 'docFind'; q: string }
  | { kind: 'docRange'; from: string; to: string }
  | { kind: 'dateRange'; from: string | null; to: string | null }
  | { kind: 'textContains'; q: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DOC_RE = /^[A-Z0-9-]+$/;

export const isConditionToken = (v: string): boolean => v.startsWith(MARK);

/** A grid condition token, or null for a kind the server does not take or a malformed one. */
export function parseSoCondition(token: string): SoCondition | null {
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
