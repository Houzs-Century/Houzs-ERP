/* A product's cost as a % of what it sells for (owner 2026-12-10), in basis points (5000 = 50%).
   The backend rules live in backend/src/scm/lib/so-line-cost-pct.ts: a product
   costs a fixed amount OR a %, never both, and never a sofa. One formatter and
   one parser for the products grid, its edit row and the mobile product card. */

export const COST_PCT_FULL_BP = 10000;

/** "50%", "12.5%", or a dash for none. */
export function fmtCostPct(bp: number | null | undefined): string {
  if (bp == null || !Number.isFinite(bp) || bp <= 0) return '—';
  return `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

/** The typed % in basis points: null for an empty box; undefined when it is not
 *  a number above 0 and at most 100, to at most two decimal places. */
export function parseCostPct(text: string): number | null | undefined {
  const t = text.trim().replace(/%$/, '').trim();
  if (t === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  const bp = Math.round(Number(t) * 100);
  return bp > 0 && bp <= COST_PCT_FULL_BP ? bp : undefined;
}
