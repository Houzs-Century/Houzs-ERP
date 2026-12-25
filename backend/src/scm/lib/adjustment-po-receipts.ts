// company-scope-file: the receipt reads are pinned to the caller's bound company (owner decision 2026-12-08: 2990 dining binds too); loadPoLinesByNumber takes the caller's company (stock_adjustment_lines, purchase_orders, purchase_order_items).
// Owner decision 2026-12-08 (option A): an adjustment whose batch is a real company-1 PO number is received against that PO, like a GRN.

import { canonicalVariantKey, computeVariantKey, type VariantAttrs } from '../shared';
import { chunkIn, paginateAll } from './paginate-all';
import { scopeToCompanyId } from './companyScope';

export type AdjustmentPoLine = { poNumber: string; itemCode: string; variantKey: string; qty: number };
export type CreditPoLine = {
  poItemId: string; poNumber: string; poStatus: string | null; itemCode: string; variantKey: string; qty: number; receivedQty: number;
};
export type AdjustmentPoExcess = { poNumber: string; itemCode: string; variantKey: string; qty: number };
export type AdjustmentPoCredits = { byPoItem: Map<string, number>; excess: AdjustmentPoExcess[] };

const PO_DEAD = new Set(['CANCELLED', 'DRAFT']);

/** PURE. Whether a PO line can receive stock of `variantKey`: a PO line with no variant takes any. */
export function poLineTakesVariant(poVariantKey: string, variantKey: string): boolean {
  const po = canonicalVariantKey(poVariantKey);
  return po === '' || po === canonicalVariantKey(variantKey);
}

/**
 * PURE. Spread each adjustment line over its PO's live lines for the same item
 * and variant, oldest line first, each up to what it still has outstanding
 * (ordered less received less what earlier adjustment units already took). What
 * no line can take, and every unit on a cancelled or draft PO, is excess.
 */
export function creditAdjustmentReceipts(sa: readonly AdjustmentPoLine[], poLines: readonly CreditPoLine[]): AdjustmentPoCredits {
  const byPoItem = new Map<string, number>();
  const excess: AdjustmentPoExcess[] = [];
  const ordered = [...poLines].sort((a, b) => a.poItemId.localeCompare(b.poItemId));
  for (const s of sa) {
    let left = Math.max(0, Math.floor(Number(s.qty) || 0));
    for (const l of ordered) {
      if (left <= 0) break;
      if (l.poNumber !== s.poNumber || l.itemCode !== s.itemCode || PO_DEAD.has(String(l.poStatus ?? '').toUpperCase())) continue;
      if (!poLineTakesVariant(l.variantKey, s.variantKey)) continue;
      const room = Math.max(0, Number(l.qty) - Math.max(0, Number(l.receivedQty)) - (byPoItem.get(l.poItemId) ?? 0));
      const take = Math.min(room, left);
      if (take <= 0) continue;
      byPoItem.set(l.poItemId, (byPoItem.get(l.poItemId) ?? 0) + take);
      left -= take;
    }
    if (left > 0) excess.push({ poNumber: s.poNumber, itemCode: s.itemCode, variantKey: s.variantKey, qty: left });
  }
  return { byPoItem, excess };
}

/** A bound company's adjustment receipts against its POs. Throws on a failed read, like every hard-binding input. */
/** PURE. A cancelled adjustment received nothing (HC-0294), so its lines credit no PO line. */
export function liveAdjustmentLines<T extends { stock_adjustment_id: string }>(lines: readonly T[], cancelledIds: readonly string[]): T[] {
  const gone = new Set(cancelledIds.map(String));
  return lines.filter((l) => !gone.has(String(l.stock_adjustment_id)));
}

export async function loadAdjustmentPoCredits(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
): Promise<AdjustmentPoCredits> {
  const none: AdjustmentPoCredits = { byPoItem: new Map(), excess: [] };
  const { data: allSaRows, error: saErr } = await paginateAll<{ stock_adjustment_id: string; item_code: string; variant_key: string | null; batch_no: string | null; qty: number }>((from, to) => sb
    .from('stock_adjustment_lines').select('stock_adjustment_id, item_code, variant_key, batch_no, qty')
    .eq('company_id', companyId)
    .gt('qty', 0)
    .not('batch_no', 'is', null)
    .order('id').range(from, to));
  if (saErr) throw new Error(`adjustment PO receipt load failed: ${saErr.message}`);
  const poBatched = (allSaRows ?? []).filter((r) => /PO-/i.test((r.batch_no ?? '').trim()));
  if (poBatched.length === 0) return none;
  const { data: cancelled, error: cancelErr } = await paginateAll<{ id: string }>((from, to) => sb
    .from('stock_adjustments').select('id')
    .eq('company_id', companyId)
    .eq('status', 'CANCELLED')
    .order('id').range(from, to));
  if (cancelErr) throw new Error(`adjustment status load failed: ${cancelErr.message}`);
  const saRows = liveAdjustmentLines(poBatched, (cancelled ?? []).map((r) => r.id));
  const batches = [...new Set(saRows.map((r) => (r.batch_no ?? '').trim()))];
  if (batches.length === 0) return none;
  const { data: pos, error: poErr } = await chunkIn<{ id: string; po_number: string; status: string | null }>(batches, (batch, from, to) => sb
    .from('purchase_orders').select('id, po_number, status')
    .eq('company_id', companyId)
    .in('po_number', batch).order('id').range(from, to));
  if (poErr) throw new Error(`adjustment PO load failed: ${poErr.message}`);
  if (pos.length === 0) return none;
  const poById = new Map(pos.map((p) => [String(p.id), p]));
  const { data: lines, error: lineErr } = await chunkIn<{
    id: string; purchase_order_id: string; item_code: string; item_group: string | null; variants: unknown; qty: number | null; received_qty: number | null;
  }>([...poById.keys()], (batch, from, to) => sb
    .from('purchase_order_items').select('id, purchase_order_id, item_code, item_group, variants, qty, received_qty')
    .eq('company_id', companyId)
    .in('purchase_order_id', batch).order('id').range(from, to));
  if (lineErr) throw new Error(`adjustment PO line load failed: ${lineErr.message}`);
  const known = new Set(pos.map((p) => String(p.po_number)));
  return creditAdjustmentReceipts(
    saRows.filter((r) => known.has((r.batch_no ?? '').trim())).map((r) => ({
      poNumber: (r.batch_no ?? '').trim(), itemCode: r.item_code, variantKey: r.variant_key ?? '', qty: Number(r.qty),
    })),
    lines.map((l) => {
      const po = poById.get(String(l.purchase_order_id));
      return {
        poItemId: String(l.id), poNumber: String(po?.po_number ?? ''), poStatus: po?.status ?? null, itemCode: l.item_code,
        variantKey: computeVariantKey(l.item_group ?? null, (l.variants ?? null) as VariantAttrs | null),
        qty: Number(l.qty ?? 0), receivedQty: Number(l.received_qty ?? 0),
      };
    }),
  );
}

/**
 * PURE. Refuse an increase line whose batch is this company's PO number when the PO
 * does not hold that item (or that variant, when its line has one), or whose batch
 * reads as this company's PO number (`<prefix>PO-`) but no such PO exists.
 * `pos` maps PO number -> its lines.
 */
export function adjustmentPoBatchError(
  lines: ReadonlyArray<{ item_code: string; variant_key: string | null; batch_no: string | null; qty: number }>,
  ownPrefix: string,
  pos: ReadonlyMap<string, ReadonlyArray<{ itemCode: string; variantKey: string }>>,
): string | null {
  const ownPo = new RegExp(`^${ownPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}PO-`, 'i');
  for (const l of lines) {
    const b = (l.batch_no ?? '').trim();
    if (l.qty <= 0 || !b) continue;
    const poLines = pos.get(b);
    if (!poLines) {
      if (ownPo.test(b)) return `${l.item_code}: there is no purchase order ${b}. Type an existing PO number, or a label that is not a PO number.`;
      continue;
    }
    const sameItem = poLines.filter((p) => p.itemCode === l.item_code);
    if (sameItem.length === 0) return `${l.item_code}: purchase order ${b} has no line for this item.`;
    if (!sameItem.some((p) => poLineTakesVariant(p.variantKey, l.variant_key ?? ''))) {
      return `${l.item_code}: purchase order ${b} was raised for another variant of this item.`;
    }
  }
  return null;
}

/** The lines of the given PO numbers of one company, by PO number (for adjustmentPoBatchError). */
export async function loadPoLinesByNumber(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  poNumbers: readonly string[],
): Promise<Map<string, Array<{ itemCode: string; variantKey: string }>> | Error> {
  const out = new Map<string, Array<{ itemCode: string; variantKey: string }>>();
  const want = [...new Set(poNumbers.map((n) => n.trim()).filter(Boolean))];
  if (want.length === 0) return out;
  const pos = await chunkIn<{ id: string; po_number: string }>(want, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_orders').select('id, po_number'), companyId).in('po_number', batch).order('id').range(from, to));
  if (pos.error) return new Error(pos.error.message);
  const noById = new Map(pos.data.map((p) => [String(p.id), String(p.po_number)]));
  for (const no of noById.values()) out.set(no, []);
  if (noById.size === 0) return out;
  const lines = await chunkIn<{ purchase_order_id: string; item_code: string; item_group: string | null; variants: unknown }>([...noById.keys()], (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_order_items').select('purchase_order_id, item_code, item_group, variants'), companyId)
      .in('purchase_order_id', batch).order('id').range(from, to));
  if (lines.error) return new Error(lines.error.message);
  for (const l of lines.data) {
    const no = noById.get(String(l.purchase_order_id));
    if (no) out.get(no)!.push({ itemCode: l.item_code, variantKey: computeVariantKey(l.item_group ?? null, (l.variants ?? null) as VariantAttrs | null) });
  }
  return out;
}
