import { canonicalVariantKey } from '../shared';
import type { BatchLot } from './hard-bound-batch-binding';
import type { SofaBatchStock } from './sofa-set-coverage';
import { C2_ORDER_BOUND_GROUPS, DINING_BOUND_COMPANY_ID } from './binding-mode';
import { chunkIn } from './paginate-all';

/** Goods a POOLED 2990 line already stands on (its READY / PARTIAL qty), with
 *  the batch when it holds one (a sofa set's covering batch). */
export type PooledHold = { warehouseId: string | null; itemCode: string; variantKey: string; batchNo: string | null; qty: number };

/** Owner 2026-12-17 「可是stocks ready那些还是能匹配 ... 那个空挡freestocks就可以塞进去了」:
 *  a bound line on a new 2990 order (c2_order_bound) may take free stock, but
 *  only stock no older pooled 2990 order already stands on. PURE: returns the
 *  lots less every pooled hold, a held batch from that batch, otherwise from
 *  the bucket's lots (same warehouse, item, canonical variant), oldest first.
 *  A batch in `keepBatches` (a bound line's own PO batch) is never reduced:
 *  hard binding stays the top rule. */
export function withholdPooledHolds(lots: readonly BatchLot[], holds: readonly PooledHold[], keepBatches: ReadonlySet<string>): BatchLot[] {
  const out = lots.map((l) => ({ ...l }));
  const order = [...out].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || String(a.batchNo ?? '').localeCompare(String(b.batchNo ?? '')));
  for (const h of holds) {
    let left = h.qty;
    if (!(left > 0) || !h.warehouseId) continue;
    const vk = canonicalVariantKey(h.variantKey);
    for (const l of order) {
      if (left <= 0) break;
      if (l.warehouseId !== h.warehouseId || l.itemCode !== h.itemCode || !(l.qty > 0)) continue;
      if (l.batchNo && keepBatches.has(l.batchNo)) continue;
      if (h.batchNo ? l.batchNo !== h.batchNo : canonicalVariantKey(l.variantKey) !== vk) continue;
      const take = Math.min(l.qty, left);
      l.qty -= take;
      left -= take;
    }
  }
  return out.filter((l) => l.qty > 0);
}

/** Takes what a bound 2990 sofa line stands on out of the pooled sofa batch
 *  stock, so an older pooled set cannot be covered by the same units. PURE
 *  apart from `stock`, which it decrements (canonical variant match). */
export function takeBoundFromSofaStock(stock: SofaBatchStock, warehouseId: string | null, batchNo: string | null, itemCode: string, variantKey: string, qty: number): void {
  if (!warehouseId || !batchNo || !(qty > 0)) return;
  const vk = canonicalVariantKey(variantKey);
  let left = qty;
  for (const [k, have] of stock.remaining) {
    if (left <= 0) break;
    const [wh, batch, code, ...rest] = k.split('|') as [string, string, string, ...string[]];
    const kvk = rest.join('|');
    if (wh !== warehouseId || batch !== batchNo || code !== itemCode || canonicalVariantKey(kvk) !== vk || !(have > 0)) continue;
    const take = Math.min(have, left);
    stock.remaining.set(k, have - take);
    left -= take;
  }
}

/** The sales lines (by id) whose c2_order_bound is true, for a caller that
 *  holds DO or PO lines and not the sales line itself. Company 1 and an empty
 *  list read nothing. A failed read throws: binding a line by a guess is
 *  worse than stopping. */
/** True for a group whose 2990 binding depends on c2_order_bound, so a
 *  caller reads the flag only for those lines. */
export const c2OrderBoundCandidate = (itemGroup: string | null | undefined): boolean =>
  C2_ORDER_BOUND_GROUPS.has((itemGroup ?? '').toLowerCase());

export async function loadC2OrderBoundIds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number | null | undefined,
  soItemIds: readonly (string | null | undefined)[],
): Promise<Set<string>> {
  const ids = [...new Set(soItemIds.filter((x): x is string => !!x))];
  if (companyId !== DINING_BOUND_COMPANY_ID || ids.length === 0) return new Set();
  const { data, error } = await chunkIn<{ id: string }>(ids, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id')
    .eq('company_id', companyId).eq('c2_order_bound', true)
    .in('id', batch).order('id').range(from, to));
  if (error) throw new Error(`c2_order_bound read failed: ${error.message}`);
  return new Set(data.map((r) => String(r.id)));
}
