import { SO_NOT_AN_ORDER } from '../scm/shared/so-deliverable-states';
import { isServiceLine } from '../scm/shared/service-sku';
import { isCostPctBp, typedCostSenOf } from '../scm/lib/so-line-cost-pct';

/** A product that costs a % of its selling price today (so-line-cost-pct.ts). */
export type OrderCostProduct = { code: string; name: string; pctBp: number };

export type OcOrder = { doc_no: string; so_date: string; status: string };
export type OcLine = {
  id: string; doc_no: string; item_code: string | null; item_group: string | null; description: string | null; remark: string | null; qty: number | null;
  total_sen: number | null; line_cost_sen: number | null; cost_pct_bp: number | null; cost_typed_sen: number | null;
  no_cost_marked_at: string | null; no_cost_marked_by_name: string | null;
};
/** One live purchase-order line raised for an order line. */
export type OcPoLine = { soItemId: string; poNumber: string; poDate: string; currency: string; qty: number; lineTotalSen: number };

/** Where a line's cost comes from: typed by Finance, the % it was sold at, the
 *  fixed cost it took before its product had a %, or nothing at all. */
export type OrderCostSource = 'typed' | 'pct' | 'fixed' | 'none';
/** Which part of the page a line sits in (owner 2026-12-17, 「分开列出来」): a product on a cost %,
 *  sold with no cost, or given free with no cost. */
export type OrderCostPart = 'pct' | 'sold' | 'free';
export type OrderCostPo = { priceSen: number; currency: string; numbers: string[] };
/** Marked "No cost needed": when and by whom. */
export type OrderCostMark = { at: string; by: string | null };
export type OrderCostRow = {
  itemId: string; docNo: string; soDate: string; itemCode: string; name: string; remark: string | null; qty: number;
  sellingSen: number; costSen: number; pctBp: number | null; part: OrderCostPart; source: OrderCostSource;
  marked: OrderCostMark | null; po: OrderCostPo | null;
};
export type OrderCostsReport = { products: OrderCostProduct[]; rows: OrderCostRow[] };

const num = (v: unknown): number => Number(v) || 0;
const text = (v: string | null): string | null => (v ?? '').trim() || null;

/** The supplier's price for a line: the newest PO that carries one, by the piece, times the line's
 *  quantity. Every live PO is named, so a table ordered twice shows. 0 = ordered, no price yet. */
export function poPriceOf(pos: readonly OcPoLine[], qty: number): OrderCostPo | null {
  if (pos.length === 0) return null;
  const newest = [...pos].sort((a, b) => b.poDate.localeCompare(a.poDate) || b.poNumber.localeCompare(a.poNumber));
  const priced = newest.find((p) => p.qty > 0 && p.lineTotalSen > 0);
  return {
    priceSen: priced ? Math.round((priced.lineTotalSen / priced.qty) * qty) : 0,
    currency: (priced ?? newest[0]!).currency,
    numbers: [...new Set(newest.map((p) => p.poNumber))],
  };
}

/** Which part a live order line sits in, or null for none (owner 2026-12-17). A product on a % (the line's own, or
 *  its product's now) is the first part. Otherwise a line that is not a service and carries no cost, or carries one
 *  Finance typed, is sold or free by what the customer pays for it. Any other line costs what its product says. */
export function orderCostPartOf(l: OcLine, pctBp: number | null, category: string | null): OrderCostPart | null {
  if (pctBp != null) return 'pct';
  if (isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code, category })) return null;
  if (typedCostSenOf(l.cost_typed_sen) == null && num(l.line_cost_sen) !== 0) return null;
  return num(l.total_sen) > 0 ? 'sold' : 'free';
}

const sourceOf = (l: OcLine, part: OrderCostPart): OrderCostSource => {
  if (typedCostSenOf(l.cost_typed_sen) != null) return 'typed';
  if (part !== 'pct') return 'none';
  return isCostPctBp(l.cost_pct_bp) ? 'pct' : 'fixed';
};

/** The Order costs page (owner 2026-12-15, point 6: 「我也要可以by订单手动自己放cost，然后就会replace
 *  product maintainence 的percentage」, and 2026-12-17: the lines with no cost, sold and free apart): every live order
 *  line in one of the three parts, newest order first, with its cost, where that comes from, and the supplier's price
 *  beside it. `categories` is the product category by code, for the service products. */
export function buildOrderCosts(w: {
  products: readonly OrderCostProduct[]; orders: readonly OcOrder[]; lines: readonly OcLine[]; poLines: readonly OcPoLine[];
  categories: ReadonlyMap<string, string | null>;
}): OrderCostsReport {
  const orderOf = new Map(w.orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => [o.doc_no, o]));
  const pctOf = new Map(w.products.map((p) => [p.code, p.pctBp]));
  const posOf = new Map<string, OcPoLine[]>();
  for (const p of w.poLines) posOf.set(p.soItemId, [...(posOf.get(p.soItemId) ?? []), p]);
  const seen = new Set<string>();
  const rows = w.lines.flatMap((l): OrderCostRow[] => {
    const order = orderOf.get(l.doc_no);
    const code = String(l.item_code ?? '');
    const pctBp = isCostPctBp(l.cost_pct_bp) ? l.cost_pct_bp : pctOf.get(code) ?? null;
    const part = order && !seen.has(l.id) ? orderCostPartOf(l, pctBp, w.categories.get(code) ?? null) : null;
    if (!order || part === null) return [];
    seen.add(l.id);
    const qty = Math.max(1, num(l.qty));
    return [{
      itemId: l.id, docNo: l.doc_no, soDate: String(order.so_date).slice(0, 10), itemCode: code,
      name: text(l.description) ?? code, remark: text(l.remark), qty,
      sellingSen: num(l.total_sen), costSen: num(l.line_cost_sen), pctBp, part, source: sourceOf(l, part),
      marked: part !== 'pct' && l.no_cost_marked_at ? { at: l.no_cost_marked_at, by: text(l.no_cost_marked_by_name) } : null,
      po: poPriceOf(posOf.get(l.id) ?? [], qty),
    }];
  });
  rows.sort((a, b) => b.soDate.localeCompare(a.soDate) || b.docNo.localeCompare(a.docNo) || a.itemId.localeCompare(b.itemId));
  return { products: [...w.products].sort((a, b) => a.name.localeCompare(b.name)), rows };
}
