// company-scope-file: the one read here is pinned to the caller's company (purchase_order_item_allocations, mfg_sales_order_items).
import { canonicalVariantKey, computeVariantKey, type VariantAttrs } from '../shared';
import { compareBindPriority, heldUnits, holdsSupply, incomingOwed, isDeadSoLine, loadSupplyHolders, ownPoVariantMismatch } from './hard-bound-batch-binding';
import { returnedBySoItemForMrp } from './mrp-returned';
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
  onHand: number;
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
    if (unit.some((l) => l.onHand > 0 || (l.need > 0 && !matchKey(l.warehouseId, l.itemCode, l.variantKey)))) continue;
    const open = unit.filter((l) => l.need > 0);
    if (open.length === 0) continue;
    const candidates = [...new Set(open.flatMap((l) => (byKey.get(matchKey(l.warehouseId, l.itemCode, l.variantKey)!) ?? [])
      .filter((s) => s.qtyLeft > 0).map((s) => s.poNumber)))];
    const fits = (po: string): boolean => {
      const want = new Map<string, number>();
      for (const l of open) {
        const k = matchKey(l.warehouseId, l.itemCode, l.variantKey)!;
        want.set(k, (want.get(k) ?? 0) + l.need);
      }
      return [...want].every(([k, n]) => (byKey.get(k) ?? []).filter((s) => s.poNumber === po).reduce((t, s) => t + s.qtyLeft, 0) >= n);
    };
    const pick = candidates
      .filter(fits)
      .map((po) => open.flatMap((l) => byKey.get(matchKey(l.warehouseId, l.itemCode, l.variantKey)!) ?? []).filter((s) => s.poNumber === po).sort(byEta).at(-1)!)
      .sort(byEta).at(0);
    if (!pick) continue;
    for (const l of open) {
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

/** PO line ids (keys of `poVariantById`, id -> the PO line's variant key) that
 *  an allocation slice holds for a live order (holdsSupply): such a line is
 *  not free supply. */
export async function loadSliceClaimedPoLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  poVariantById: ReadonlyMap<string, string>,
): Promise<Set<string>> {
  const claimed = new Set<string>();
  if (poVariantById.size === 0) return claimed;
  const { data: slices, error } = await chunkIn<{ purchase_order_item_id: string; so_item_id: string | null }>(
    [...poVariantById.keys()], (batch, from, to) => sb
      .from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id')
      .eq('company_id', companyId)
      .in('purchase_order_item_id', batch)
      .not('so_item_id', 'is', null)
      .order('id').range(from, to));
  if (error) throw new Error(`stock PO slice load failed: ${error.message}`);
  const named = slices.filter((s) => !!s.so_item_id);
  const soIds = [...new Set(named.map((s) => String(s.so_item_id)))];
  if (soIds.length === 0) return claimed;
  type SoLine = { id: string; cancelled: boolean | null; item_group: string | null; variants: unknown; so: { status: string | null } | Array<{ status: string | null }> | null };
  const { data: soRows, error: soErr } = await chunkIn<SoLine>(soIds, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id, cancelled, item_group, variants, so:mfg_sales_orders!inner(status)')
    .eq('company_id', companyId)
    .in('id', batch).order('id').range(from, to));
  if (soErr) throw new Error(`stock PO slice owner load failed: ${soErr.message}`);
  const holderOf = new Map(soRows.map((l) => {
    const so = Array.isArray(l.so) ? l.so[0] : l.so;
    return [String(l.id), { dead: isDeadSoLine(l.cancelled, so?.status ?? null), variantKey: computeVariantKey(l.item_group, (l.variants ?? null) as VariantAttrs | null) }];
  }));
  for (const s of named) {
    const poItemId = String(s.purchase_order_item_id);
    if (holdsSupply(holderOf.get(String(s.so_item_id)), poVariantById.get(poItemId) ?? null)) claimed.add(poItemId);
  }
  return claimed;
}

const LIVE_PO_DEAD: ReadonlySet<string> = new Set(['CANCELLED', 'DRAFT', 'RECEIVED']);

/** Live read for POST /from-sos (owner 2026-12-16): the open company-1 PO
 *  lines of `itemCodes` that are free supply by THE rule (holdsSupply /
 *  heldUnits, slices via loadSliceClaimedPoLines): unlinked, or linked to a
 *  line that holds less than the PO brings (dead, other variant, qty cut). */
export async function loadLiveStockPoSupply(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  itemCodes: readonly string[],
): Promise<StockPoSupply[]> {
  const codes = [...new Set(itemCodes.filter(Boolean))];
  if (codes.length === 0) return [];
  type Row = {
    id: string; item_code: string; item_group: string | null; variants: unknown; qty: number; received_qty: number | null; so_item_id: string | null;
    warehouse_id: string | null; delivery_date: string | null;
    po: { po_number: string; status: string; expected_at: string | null; purchase_location_id: string | null; supplier_id: string | null } | null;
  };
  const { data, error } = await chunkIn<Row>(codes, (batch, from, to) => sb
    .from('purchase_order_items')
    .select('id, item_code, item_group, variants, qty, received_qty, so_item_id, warehouse_id, delivery_date, po:purchase_orders!inner(po_number, status, expected_at, purchase_location_id, supplier_id)')
    .eq('company_id', companyId)
    .in('item_code', batch).order('id').range(from, to));
  if (error) throw new Error(`stock PO read failed: ${error.message}`);
  const open = data.filter((r) => r.po && !LIVE_PO_DEAD.has(r.po.status) && r.qty - (r.received_qty ?? 0) > 0);
  const vkOf = (r: Row): string => computeVariantKey(r.item_group, (r.variants ?? null) as VariantAttrs | null);
  const linkedIds = open.map((r) => r.so_item_id).filter((x): x is string => !!x);
  const holders = await loadSupplyHolders(sb, companyId, linkedIds);
  const returned = await returnedBySoItemForMrp(sb, <Q>(q: Q): Q => (q as unknown as { eq: (c: string, v: number) => Q }).eq('company_id', companyId), new Set(linkedIds));
  const sliced = await loadSliceClaimedPoLines(sb, companyId, new Map(open.map((r): [string, string] => [String(r.id), vkOf(r)])));
  const receivedBy = new Map<string, number>();
  for (const r of data) {
    if (!r.so_item_id || r.po?.status === 'CANCELLED') continue;
    const h = holders.get(r.so_item_id);
    if (h && ownPoVariantMismatch(vkOf(r), h.variantKey)) continue;
    receivedBy.set(r.so_item_id, (receivedBy.get(r.so_item_id) ?? 0) + Number(r.received_qty ?? 0));
  }
  const owedLeft = new Map<string, number>();
  const out: StockPoSupply[] = [];
  for (const r of open.sort((a, b) => String(a.delivery_date ?? a.po!.expected_at ?? '9999').localeCompare(String(b.delivery_date ?? b.po!.expected_at ?? '9999')))) {
    if (sliced.has(String(r.id))) continue;
    let left = r.qty - (r.received_qty ?? 0);
    if (r.so_item_id) {
      const h = holders.get(r.so_item_id);
      const owed = owedLeft.get(r.so_item_id) ?? (h ? incomingOwed(h, receivedBy.get(r.so_item_id) ?? 0, returned.get(r.so_item_id) ?? 0) : Infinity);
      const held = heldUnits(holdsSupply(h, vkOf(r)), left, owed);
      owedLeft.set(r.so_item_id, owed - held);
      left -= held;
    }
    if (left <= 0) continue;
    out.push({
      poNumber: r.po!.po_number, eta: r.delivery_date ?? r.po!.expected_at ?? null, qtyLeft: left, supplierId: r.po!.supplier_id,
      warehouseId: r.warehouse_id ?? r.po!.purchase_location_id ?? null, itemCode: r.item_code, variantKey: vkOf(r),
    });
  }
  return out;
}

export type CoverPick = { soItemId: string; docNo: string; itemCode: string; qty: number; remaining: number };

/** PURE. POST /from-sos agrees with MRP (owner 2026-12-16): a line with no PO
 *  of its own that a free stock PO covers (coverUnownedFromStockPos over
 *  loadLiveStockPoSupply, every pick at once) may be ordered only for what that
 *  cover leaves. */
export function stockPoCoverRefusal(picks: readonly CoverPick[], cover: ReadonlyMap<string, { qty: number; poNumber: string }>): Record<string, unknown> | null {
  for (const p of picks) {
    const c = cover.get(p.soItemId);
    if (!c) continue;
    const left = Math.max(0, p.remaining - c.qty);
    if (p.qty <= left) continue;
    return {
      error: 'covered_by_stock_po',
      message: `${p.docNo} ${p.itemCode}: ${c.qty} already covered by stock PO ${c.poNumber}. Link that PO line to this order instead of raising a new PO${left > 0 ? ` (at most ${left} more)` : ''}.`,
      soItemId: p.soItemId, poNumber: c.poNumber, coveredQty: c.qty, remaining: left,
    };
  }
  return null;
}
