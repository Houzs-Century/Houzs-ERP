// The PostgREST `or=` terms for a filter on a state column. Rows keep the
// spelling they were saved with ("Penang", "PENANG", "P.Pinang", "Pulau
// Pinang"), so an equality on the picked word dropped every other spelling of
// the same state (owner 2026-12-04). Each spelling is a case-insensitive ilike.
import { myStateSpellings } from './canonical-state';

const toIlikeLiteral = (v: string): string => v.replace(/[,(){}"\\]/g, '_');

/** `contains` also keeps the substring match on what was typed. */
export function stateOrTerms(col: string, value: string, op: 'is' | 'contains'): string[] {
  const v = value.trim();
  const terms = myStateSpellings(v).map((s) => `${col}.ilike.${toIlikeLiteral(s)}`);
  if (op === 'contains' && v !== '') terms.push(`${col}.ilike.%${toIlikeLiteral(v)}%`);
  return [...new Set(terms)];
}
