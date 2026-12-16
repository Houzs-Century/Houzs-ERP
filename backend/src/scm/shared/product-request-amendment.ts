import type { ProductRequestStatus } from './product-request';

export const PDR_AMENDMENT_STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type PdrAmendmentStatus = (typeof PDR_AMENDMENT_STATUSES)[number];
export type PdrAmendmentAction = 'approve' | 'reject' | 'withdraw';

export type AmendLine = { id: string | null; line_no: number | null; item_code: string | null; qty: number; unit_price_sen: number | null; remarks: string | null };
export type OrderItem = { id: string; item_code: string | null; qty: number; unit_price_sen: number };
export type OrderOp =
  | { kind: 'update'; itemId: string; qty: number; unitPriceSen: number }
  | { kind: 'remove'; itemId: string }
  | { kind: 'add'; itemCode: string; qty: number; unitPriceSen: number; remarks: string | null };
export type OrderPlan = { ok: true; ops: OrderOp[] } | { ok: false; refusal: { error: 'order_line_unmatched' | 'order_line_unpriced'; message: string } };

/** A request may be amended once approved, with or without its order. */
export const canAmend = (s: ProductRequestStatus): boolean => s === 'APPROVED' || s === 'PCO_ISSUED' || s === 'PO_ISSUED';

const AMEND_TO: Record<PdrAmendmentAction, PdrAmendmentStatus> = { approve: 'APPROVED', reject: 'REJECTED', withdraw: 'WITHDRAWN' };
/** Every move starts from REQUESTED; the other three statuses are terminal. */
export const nextAmendmentStatus = (s: PdrAmendmentStatus, a: PdrAmendmentAction): PdrAmendmentStatus | null =>
  s === 'REQUESTED' ? AMEND_TO[a] : null;

/** Old request line id -> the order item it stands for: same code and same qty first; a lone unclaimed item of that code is the fallback. */
export function matchOrderItems(oldLines: readonly AmendLine[], orderItems: readonly OrderItem[]): Map<string, OrderItem> {
  const claimed = new Set<string>();
  const matched = new Map<string, OrderItem>();
  for (const l of oldLines) {
    const code = l.item_code ?? '';
    const free = orderItems.filter((it) => (it.item_code ?? '') === code && !claimed.has(it.id));
    const hit = free.find((it) => it.qty === l.qty) ?? (free.length === 1 ? free[0] : undefined);
    if (hit && l.id) { matched.set(l.id, hit); claimed.add(hit.id); }
  }
  return matched;
}

/** What the order must do so it follows the amended request lines, or why it cannot. */
export function planOrderChanges(a: { oldLines: readonly AmendLine[]; newLines: readonly AmendLine[]; orderItems: readonly OrderItem[]; orderNo: string }): OrderPlan {
  const matched = matchOrderItems(a.oldLines, a.orderItems);
  const newById = new Map(a.newLines.filter((l) => l.id).map((l) => [l.id, l]));
  const ops: OrderOp[] = [];
  for (const old of a.oldLines) {
    const now = old.id ? newById.get(old.id) : undefined;
    const changed = !now || now.qty !== old.qty || now.unit_price_sen !== old.unit_price_sen;
    if (!changed) continue;
    const item = old.id ? matched.get(old.id) : undefined;
    if (!item) {
      return { ok: false, refusal: { error: 'order_line_unmatched', message: `Line ${old.line_no} of the product request has no matching line on ${a.orderNo} — amend ${a.orderNo} directly.` } };
    }
    ops.push(now ? { kind: 'update', itemId: item.id, qty: now.qty, unitPriceSen: now.unit_price_sen ?? item.unit_price_sen } : { kind: 'remove', itemId: item.id });
  }
  for (const l of a.newLines) {
    if (l.id) continue;
    if (l.unit_price_sen == null) return { ok: false, refusal: { error: 'order_line_unpriced', message: `A new line for ${l.item_code ?? 'an item'} has no price, so ${a.orderNo} cannot be priced. Nothing was saved.` } };
    ops.push({ kind: 'add', itemCode: l.item_code ?? '', qty: l.qty, unitPriceSen: l.unit_price_sen, remarks: l.remarks });
  }
  return { ok: true, ops };
}
