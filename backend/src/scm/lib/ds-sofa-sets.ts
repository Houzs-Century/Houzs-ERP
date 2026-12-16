// ----------------------------------------------------------------------------
// Sofa sets and DS numbers (owner 2026-12-15). Every piece gets its own DS
// number, but MRP matches a sofa SET from one batch (one dye lot). The pieces
// renumbered from one batch share a set key (their old batch), so for set
// matching they are one virtual batch `DS-SET:<key>`; once a set is matched,
// each line is given a concrete DS number of that group.
// ----------------------------------------------------------------------------
import { isDsBatch } from './dead-stock-tags';

export const DS_SET_PREFIX = 'DS-SET:';
export const isDsSetBatch = (b: string | null | undefined): boolean => (b ?? '').startsWith(DS_SET_PREFIX);

export type DsMember = { dsNo: string; warehouseId: string; itemCode: string; variantKey: string; qty: number };

/** PURE. The virtual batch a DS number stands in for set matching. */
export function dsSetBatchOf(dsNo: string, setKeyByDs: ReadonlyMap<string, string | null>): string {
  return `${DS_SET_PREFIX}${setKeyByDs.get(dsNo) || dsNo}`;
}

/** PURE. Lots with their DS batches replaced by their virtual set batch, and
 *  the members of each virtual batch. `skip`: DS numbers that keep their own
 *  batch (pieces allocated to an order by hand). */
export function virtualizeDsLots<L extends { batchNo: string | null; warehouseId: string; itemCode: string; variantKey: string; qty: number }>(
  lots: readonly L[], setKeyByDs: ReadonlyMap<string, string | null>, skip: ReadonlySet<string>,
): { lots: L[]; members: Map<string, DsMember[]> } {
  const members = new Map<string, DsMember[]>();
  const out = lots.map((l) => {
    if (!l.batchNo || !isDsBatch(l.batchNo) || skip.has(l.batchNo)) return l;
    const v = dsSetBatchOf(l.batchNo, setKeyByDs);
    (members.get(v) ?? members.set(v, []).get(v)!).push({ dsNo: l.batchNo, warehouseId: l.warehouseId, itemCode: l.itemCode, variantKey: l.variantKey, qty: l.qty });
    return { ...l, batchNo: v };
  });
  return { lots: out, members };
}

/** PURE. Hands out concrete DS numbers of a matched virtual batch, one call per
 *  line, never the same unit twice (`used` carries across calls). `same` decides
 *  whether a member's variant is the line's. */
export function concreteDsFor(
  virtual: string, warehouseId: string | null, itemCode: string, need: number,
  members: ReadonlyMap<string, readonly DsMember[]>, used: Map<string, number>,
  same: (memberVariant: string) => boolean,
): string | null {
  let first: string | null = null;
  let left = need;
  for (const m of members.get(virtual) ?? []) {
    if (left <= 0) break;
    if (m.itemCode !== itemCode || (warehouseId && m.warehouseId !== warehouseId) || !same(m.variantKey)) continue;
    const free = m.qty - (used.get(m.dsNo) ?? 0);
    if (free <= 0) continue;
    const take = Math.min(free, left);
    used.set(m.dsNo, (used.get(m.dsNo) ?? 0) + take);
    left -= take;
    first ??= m.dsNo;
  }
  return first;
}

type SofaStockLike = { remaining: Map<string, number>; receivedAt: Map<string, string>; batches: Set<string> };

/** PURE. The same as virtualizeDsLots, over the 2990 sofa-set stock map
 *  (key `wh|batch|code|variant`). A virtual batch sorts first (received ''),
 *  so a set is matched from DS pieces before other stock. `held`: DS numbers
 *  allocated to an order by hand, left out (no other set may take them). */
export function virtualizeSofaStock(stock: SofaStockLike, setKeyByDs: ReadonlyMap<string, string | null>, held: ReadonlySet<string>): { stock: SofaStockLike; members: Map<string, DsMember[]> } {
  const remaining = new Map<string, number>();
  const receivedAt = new Map(stock.receivedAt);
  const batches = new Set<string>();
  const members = new Map<string, DsMember[]>();
  for (const [k, qty] of stock.remaining) {
    const [wh, batch, code, vk] = k.split('|') as [string, string, string, string];
    if (held.has(batch)) continue;
    if (!isDsBatch(batch)) {
      remaining.set(k, (remaining.get(k) ?? 0) + qty);
      batches.add(batch);
      continue;
    }
    const v = dsSetBatchOf(batch, setKeyByDs);
    const vk2 = `${wh}|${v}|${code}|${vk}`;
    remaining.set(vk2, (remaining.get(vk2) ?? 0) + qty);
    batches.add(v);
    receivedAt.set(v, '');
    (members.get(v) ?? members.set(v, []).get(v)!).push({ dsNo: batch, warehouseId: wh, itemCode: code, variantKey: vk, qty });
  }
  for (const b of stock.batches) if (!isDsBatch(b)) batches.add(b);
  return { stock: { remaining, receivedAt, batches }, members };
}
