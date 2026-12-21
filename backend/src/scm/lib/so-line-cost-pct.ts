/* A product costed at a percentage of what it sells for (owner 2026-12-10:
   「它其实有很多种产品，所以这一个它只能设百分比」). One generic SKU can stand for
   many products at many prices, so no fixed cost fits it.

   The rules he agreed:
   - a product carries a fixed cost OR a cost %, never both; a fixed cost
     replaces the % from the day it is saved (productCostPctBp);
   - never a sofa: a sofa costs by its seat-height price grid;
   - a line costs its selling amount after discount x the %, and keeps the % it
     was sold at (mfg_sales_order_items.cost_pct_bp): a later price, discount or
     quantity edit re-costs at that % (recomputeTotals), a later change of the
     product's % moves no order already costed;
   - a line moved to another product takes that product's rule on the change day;
   - Finance can type one line's cost (owner 2026-12-16, the Order costs page:
     「打了就用你的数，不再跟 55%；清空就回到 55%」): mfg_sales_order_items.cost_typed_sen,
     the LINE cost, stands in for the % while the line stays the same product;
   - a line with no cost at all takes a typed cost too (owner 2026-12-17, the
     page's Sold, no cost and Free, no cost parts): the typed amount is its
     cost while it stays the same product, as on a % line.

   Percentages are basis points: 5000 = 50%. */

import { scopeToCompanyIdOrOpen } from './companyScope';
import { sidelessCode } from './so-line-cost-edit';

export const COST_PCT_FULL_BP = 10000;

export const isCostPctBp = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= COST_PCT_FULL_BP;

export type CostPctProduct = {
  category: string | null;
  cost_pct_bp?: number | null;
  base_price_sen: number | null;
  price1_sen: number | null;
  cost_price_sen: number | null;
};

/** Price, Price 2 or the old cost field above 0: the product costs a fixed amount. */
export const hasFixedCost = (p: Pick<CostPctProduct, 'base_price_sen' | 'price1_sen' | 'cost_price_sen'>): boolean =>
  [p.base_price_sen, p.price1_sen, p.cost_price_sen].some((v) => (Number(v) || 0) > 0);

/** The % a product costs at, or null: none set; a sofa; or a product that
 *  carries a fixed cost, which replaces the %, whoever wrote it (the products
 *  page clears the % itself; the supplier-price sync and the import do too). */
export function productCostPctBp(p: CostPctProduct | null): number | null {
  if (!p || String(p.category ?? '').trim().toUpperCase() === 'SOFA') return null;
  if (hasFixedCost(p)) return null;
  return isCostPctBp(p.cost_pct_bp) ? p.cost_pct_bp : null;
}

/** A line's cost at `pctBp` of its selling amount after discount. */
export function lineCostAtPctSen(lineTotalSen: number, pctBp: number): number {
  const selling = Math.max(0, Math.round(Number(lineTotalSen) || 0));
  return Math.round((selling * pctBp) / COST_PCT_FULL_BP);
}

/** The cost typed on a line (cost_typed_sen), or null when none is. */
export const typedCostSenOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;

/** What a line on a % costs: the cost Finance typed for it, else its % of the selling amount. */
export const pctLineCostSen = (typedSen: number | null, lineTotalSen: number, pctBp: number): number =>
  typedSen ?? lineCostAtPctSen(lineTotalSen, pctBp);

/** The cost a line holds by Finance's hand, or null when it follows its product: a line on a % costs its typed cost or
 *  its %; a line with no % costs what was typed on it (owner 2026-12-17). recomputeTotals keeps every line at this. */
export function heldLineCostSen(line: { cost_pct_bp?: number | null; cost_typed_sen?: number | null; total_sen?: number | null }): number | null {
  const typed = typedCostSenOf(line.cost_typed_sen);
  return isCostPctBp(line.cost_pct_bp) ? pctLineCostSen(typed, Number(line.total_sen) || 0, line.cost_pct_bp) : typed;
}

/** The typed cost after an edit (owner 2026-12-16: 「以后改单也不会盖掉你打的，换成别的
 *  产品才重新算」): the same product keeps it, by the piece when the quantity moves;
 *  another product clears it. `write` names the column only when the edit moves it,
 *  so a cost typed while the order is open in someone's editor is not put back. */
export function typedCostAfterLineEdit(a: {
  typedSen: number | null;
  codeBefore: string;
  codeAfter: string;
  qtyBefore: number;
  qtyAfter: number;
}): { sen: number | null; write: { cost_typed_sen?: number | null } } {
  if (sidelessCode(a.codeBefore) !== sidelessCode(a.codeAfter)) return { sen: null, write: { cost_typed_sen: null } };
  if (a.typedSen == null) return { sen: null, write: {} };
  const before = Math.max(1, Math.round(Number(a.qtyBefore) || 1));
  const after = Math.max(1, Math.round(Number(a.qtyAfter) || 1));
  const sen = Math.round((a.typedSen * after) / before);
  return { sen, write: sen === a.typedSen ? {} : { cost_typed_sen: sen } };
}

/** The unit cost written beside it; the line cost is the figure the reports add up. */
export function unitCostAtPctSen(lineTotalSen: number, qty: number, pctBp: number): number {
  return Math.round(lineCostAtPctSen(lineTotalSen, pctBp) / Math.max(1, Math.round(Number(qty) || 0)));
}

/** The % a line costs at after an edit, or null for the fixed-cost rules: its
 *  own % while it stays the same product; the product's % for a line moved to
 *  another product, or for one that carries no cost yet. */
export function pctAfterLineEdit(a: {
  linePctBp: number | null;
  codeBefore: string;
  codeAfter: string;
  lineHasCost: boolean;
  productPctBp: number | null;
}): number | null {
  const productChanged = sidelessCode(a.codeBefore) !== sidelessCode(a.codeAfter);
  if (!productChanged && isCostPctBp(a.linePctBp)) return a.linePctBp;
  if (productChanged || !a.lineHasCost) return isCostPctBp(a.productPctBp) ? a.productPctBp : null;
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM PostgREST client is untyped at every call site in this tree.
type Sb = any;

/** A product's % (productCostPctBp) in one company. A failed read throws: a
 *  line must not quietly fall back to a fixed cost the product does not have. */
export async function loadProductCostPctBp(sb: Sb, code: string, companyId: number | null): Promise<number | null> {
  const trimmed = code.trim();
  if (!trimmed) return null;
  const { data, error } = await scopeToCompanyIdOrOpen(
    sb.from('mfg_products').select('category, cost_pct_bp, base_price_sen, price1_sen, cost_price_sen').eq('code', trimmed),
    companyId,
  ).maybeSingle();
  if (error) throw new Error(`product cost % read failed for ${trimmed}: ${error.message}`);
  return productCostPctBp((data as CostPctProduct | null) ?? null);
}
