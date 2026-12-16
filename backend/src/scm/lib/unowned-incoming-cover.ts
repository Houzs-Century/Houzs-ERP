// company-scope-file: the one read here is pinned to the caller's company (purchase_order_item_allocations, mfg_sales_order_items).
import { canonicalVariantKey } from '../shared';
import { compareBindPriority } from './hard-bound-batch-binding';
import { SO_LINK_DEAD_STATUSES } from './release-so-po-allocations';
import { chunkIn } from './paginate-all';

/** A Houzs bound line with no live PO of its own, and what it still needs
 *  after its on-hand binding. `setKey` groups a sofa set (null otherwise). */
export type UnownedLine = {
  id: string;
  docNo: string;
  deliveryDate: string | null;
  itemCode: string;
  variantKey: string;
  warehouseId: string | null;
  need: number;
  setKey: string | null;
};

/** One open, unclaimed stock-PO line. `qtyLeft` is spent in place. */
export type StockPoSupply = {
  poNumber: string;
  eta: string | null;
  qtyLeft: number;
  supplierId: string | null;
  warehouseId: string | null;
  itemCode: string;
  variantKey: string;
};

export type IncomingCover = { qty: number; poNumber: string; eta: string | null; supplierId: string | null };

const matchKey = (wh: string | null, code: string, vk: string): string | null => {
  const c = canonicalVariantKey(vk);
  return wh && c ? `${wh}|${code}|${c}` : null;
};

const byEta = (a: StockPoSupply, b: StockPoSupply): number => {
  if (a.eta !== b.eta) {
    if (a.eta == null) return 1;
    if (b.eta == null) return -1;
    return a.eta.localeCompare(b.eta);
  }
  return a.poNumber.localeCompare(b.poNumber, undefined, { numeric: true });
};

/** PURE. Owner ruling 2026-12-16: an UNOWNED Houzs bound line may be covered
 *  by an open stock-PO line (no sales line, no live allocation slice) of the
 *  same item, a NON-BLANK canonically equal variant and the same warehouse,
 *  oldest delivery date first, earliest PO first. A soft claim only: nothing
 *  is bound. A sofa set takes one PO for every module or nothing, and only
 *  when no module stands on stock (1 PO = 1 batch). Spends
 *  `supply[].qtyLeft` so the units are not counted twice. */
export function coverUnownedFromStockPos(lines: readonly UnownedLine[], supply: StockPoSupply[]): Map<string, IncomingCover> {
  const byKey = new Map<string, StockPoSupply[]>();
  for (const s of supply) {
    const k = matchKey(s.warehouseId, s.itemCode, s.variantKey);
    if (!k || !(s.qtyLeft > 0)) continue;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(s);
  }
  for (const arr of byKey.values()) arr.sort(byEta);

  const units: UnownedLine[][] = [];
  const sets = new Map<string, UnownedLine[]>();
  for (const l of [...lines].sort(compareBindPriority)) {
    if (!l.setKey) { units.push([l]); continue; }
    const g = sets.get(l.setKey);
    if (g) { g.push(l); continue; }
    const fresh = [l];
    sets.set(l.setKey, fresh);
    units.push(fresh);
  }

  const out = new Map<string, IncomingCover>();
  for (const unit of units) {
    if (!unit[0]!.setKey) {
      const l = unit[0]!;
      if (!(l.need > 0) || !matchKey(l.warehouseId, l.itemCode, l.variantKey)) continue;
      let need = l.need;
      let first: StockPoSupply | null = null;
      for (const s of byKey.get(matchKey(l.warehouseId, l.itemCode, l.variantKey)!) ?? []) {
        if (need <= 0) break;
        const take = Math.min(s.qtyLeft, need);
        if (take <= 0) continue;
        s.qtyLeft -= take;
        need -= take;
        first ??= s;
      }
      if (first) out.set(l.id, { qty: l.need - need, poNumber: first.poNumber, eta: first.eta, supplierId: first.supplierId });
      continue;
    }
    if (unit.some((l) => !(l.need > 0) || !matchKey(l.warehouseId, l.itemCode, l.variantKey))) continue;
    const candidates = [...new Set(unit.flatMap((l) => (byKey.get(matchKey(l.warehouseId, l.itemCode, l.variantKey)!) ?? [])
      .filter((s) => s.qtyLeft > 0).map((s) => s.poNumber)))];
    const fits = (po: string): boolean => {
      const want = new Map<string, number>();
      for (const l of unit) {
        const k = matchKey(l.warehouseId, l.itemCode, l.variantKey)!;
        want.set(k, (want.get(k) ?? 0) + l.need);
      }
      return [...want].every(([k, n]) => (byKey.get(k) ?? []).filter((s) => s.poNumber === po).reduce((t, s) => t + s.qtyLeft, 0) >= n);
    };
    const pick = candidates
      .filter(fits)
      .map((po) => unit.flatMap((l) => byKey.get(matchKey(l.warehouseId, l.itemCode, l.variantKey)!) ?? []).filter((s) => s.poNumber === po).sort(byEta).at(-1)!)
      .sort(byEta).at(0);
    if (!pick) continue;
    for (const l of unit) {
      let need = l.need;
      let first: StockPoSupply | null = null;
      for (const s of byKey.get(matchKey(l.warehouseId, l.itemCode, l.variantKey)!) ?? []) {
        if (need <= 0) break;
        if (s.poNumber !== pick.poNumber) continue;
        const take = Math.min(s.qtyLeft, need);
        if (take <= 0) continue;
        s.qtyLeft -= take;
        need -= take;
        first ??= s;
      }
      if (first) out.set(l.id, { qty: l.need - need, poNumber: first.poNumber, eta: pick.eta, supplierId: first.supplierId });
    }
  }
  return out;
}

/** PO line ids (of `poItemIds`) that carry an allocation slice naming a LIVE
 *  sales line: such a PO line is claimed, not a stock PO. */
export async function loadSliceClaimedPoLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  poItemIds: readonly string[],
): Promise<Set<string>> {
  const claimed = new Set<string>();
  if (poItemIds.length === 0) return claimed;
  const { data: slices, error } = await chunkIn<{ purchase_order_item_id: string; so_item_id: string | null }>(
    [...new Set(poItemIds)], (batch, from, to) => sb
      .from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id')
      .eq('company_id', companyId)
      .in('purchase_order_item_id', batch)
      .not('so_item_id', 'is', null)
      .order('id').range(from, to));
  if (error) throw new Error(`stock PO slice load failed: ${error.message}`);
  const named = slices.filter((s) => !!s.so_item_id);
  const soIds = [...new Set(named.map((s) => String(s.so_item_id)))];
  if (soIds.length === 0) return claimed;
  type SoLine = { id: string; cancelled: boolean | null; so: { status: string | null } | Array<{ status: string | null }> | null };
  const { data: soRows, error: soErr } = await chunkIn<SoLine>(soIds, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id, cancelled, so:mfg_sales_orders!inner(status)')
    .eq('company_id', companyId)
    .in('id', batch).order('id').range(from, to));
  if (soErr) throw new Error(`stock PO slice owner load failed: ${soErr.message}`);
  const live = new Set(soRows.filter((l) => {
    const so = Array.isArray(l.so) ? l.so[0] : l.so;
    return l.cancelled !== true && !SO_LINK_DEAD_STATUSES.has(String(so?.status ?? '').toUpperCase());
  }).map((l) => String(l.id)));
  for (const s of named) if (live.has(String(s.so_item_id))) claimed.add(String(s.purchase_order_item_id));
  return claimed;
}
