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
export type OrderPlan = { ok: true; ops: OrderOp[] } | { ok: false; refusal: { error: 'order_line_unmatched'; message: string } };

/** A request may be amended once approved, with or without its order. */
export const canAmend = (s: ProductRequestStatus): boolean => s === 'APPROVED' || s === 'PCO_ISSUED' || s === 'PO_ISSUED';

const AMEND_TO: Record<PdrAmendmentAction, PdrAmendmentStatus> = { approve: 'APPROVED', reject: 'REJECTED', withdraw: 'WITHDRAWN' };
/** Every move starts from REQUESTED; the other three statuses are terminal. */
export const nextAmendmentStatus = (s: PdrAmendmentStatus, a: PdrAmendmentAction): PdrAmendmentStatus | null =>
  s === 'REQUESTED' ? AMEND_TO[a] : null;

/** `5576-L(RHF)` is a compartment line of `5576`: the request code, a dash, then the compartment. */
const isCompartmentOf = (itemCode: string, code: string): boolean => code !== "" && itemCode.startsWith(`${code}-`);

/** Old request line id -> the order items it stands for: same code and same qty first; a lone unclaimed item of that code next; then every unclaimed compartment line of that code. */
export function matchOrderItems(oldLines: readonly AmendLine[], orderItems: readonly OrderItem[]): Map<string, OrderItem[]> {
  const claimed = new Set<string>();
  const matched = new Map<string, OrderItem[]>();
  const take = (id: string, hits: OrderItem[]) => { matched.set(id, hits); for (const h of hits) claimed.add(h.id); };
  for (const exact of [true, false]) {
    for (const l of oldLines) {
      if (!l.id || matched.has(l.id)) continue;
      const free = orderItems.filter((it) => (it.item_code ?? "") === (l.item_code ?? "") && !claimed.has(it.id));
      const hit = exact ? free.find((it) => it.qty === l.qty) : free.length === 1 ? free[0] : undefined;
      if (hit) take(l.id, [hit]);
    }
  }
  for (const l of oldLines) {
    if (!l.id || matched.has(l.id)) continue;
    const parts = orderItems.filter((it) => !claimed.has(it.id) && isCompartmentOf(it.item_code ?? "", l.item_code ?? ""));
    if (parts.length) take(l.id, parts);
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
    const items = old.id ? (matched.get(old.id) ?? []) : [];
    if (items.length === 0) {
      return { ok: false, refusal: { error: 'order_line_unmatched', message: `Line ${old.line_no} of the product request has no matching line on ${a.orderNo} — amend ${a.orderNo} directly.` } };
    }
    if (now && items.length > 1) {
      return { ok: false, refusal: { error: 'order_line_unmatched', message: `Line ${old.line_no} of the product request spans ${items.length} compartment lines on ${a.orderNo}, and a change to it is not split across them — amend ${a.orderNo} directly.` } };
    }
    for (const item of items) {
      ops.push(now ? { kind: 'update', itemId: item.id, qty: now.qty, unitPriceSen: now.unit_price_sen ?? item.unit_price_sen } : { kind: 'remove', itemId: item.id });
    }
  }
  for (const l of a.newLines) {
    if (l.id) continue;
    ops.push({ kind: 'add', itemCode: l.item_code ?? '', qty: l.qty, unitPriceSen: l.unit_price_sen ?? 0, remarks: l.remarks });
  }
  return { ok: true, ops };
}
