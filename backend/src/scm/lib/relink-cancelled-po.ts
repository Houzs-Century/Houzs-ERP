// relink-cancelled-po — when a Houzs sales line is cancelled, a purchase-order
// line bought for it that has not arrived yet moves to the next order that can
// use it (owner 2026-12-02, question 3, option A):
//   "如果可以匹配给别人就匹配 不行的话就收货了变成自由库存"
//
// The new owner is the live company-1 line with the earliest delivery date that
// orders the same item, the same non-blank spec, from the same warehouse, and has
// no live purchase order of its own. A sofa moves only as a whole set: every PO
// line of the cancelled set must land on a distinct line of one other set, and
// every line of that set must be covered. With no match nothing changes; the
// goods become free stock on receipt.
//
// Only lines nothing has been received against move (received units are
// already free stock under hard binding). A direct link moves by rewriting the
// PO line's so_item_id (the owner accepted that the PO then names the new
// order); a consolidated PO line's allocation slice moves by its so_item_id.
// Each move is written to the PO's history.

import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';
import { specSignature } from './po-allocations';
import { linkedPoUnits, loadLinkedPoQty, stillOwedOf } from './hard-bound-batch-binding';
import { resolveLineWarehouseId, type SoWarehouseMasters } from './so-warehouse';
import { canonicalVariantKey, computeVariantKey } from '../shared/variant-key';
import { effectiveSoDelivery } from '../shared/effective-delivery';
import { sofaSetKey } from '../shared/sofa-set-identity';
import { SO_UNORDERABLE_STATUSES } from './source-document-gates';
import { fieldChange, recordEntityAudit, type AuditActor } from './entity-audit';

export const RELINK_COMPANY_ID = 1;

/** `ref` is the purchase_order_items id for a direct link, the allocation slice id for a slice. */
export type RelinkSource = {
  ref: string;
  kind: 'line' | 'slice';
  poItemId: string;
  poId: string;
  poNumber: string;
  qty: number;
  fromSoItemId: string;
  fromDocNo: string;
  key: string;
  sofa: boolean;
};

export type RelinkCandidate = {
  id: string;
  docNo: string;
  key: string;
  need: number;
  deliveryDate: string | null;
  hasPo: boolean;
  sofa: boolean;
  setKey: string;
};

export type RelinkMove = { source: RelinkSource; toSoItemId: string; toDocNo: string };

const byDelivery = (a: { deliveryDate: string | null; docNo: string; id: string }, b: { deliveryDate: string | null; docNo: string; id: string }): number => {
  if (a.deliveryDate !== b.deliveryDate) {
    if (a.deliveryDate == null) return 1;
    if (b.deliveryDate == null) return -1;
    return a.deliveryDate < b.deliveryDate ? -1 : 1;
  }
  if (a.docNo !== b.docNo) return a.docNo < b.docNo ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/** Match key: item code, spec and warehouse. Null when the line cannot match
 *  anything (blank variant, or no warehouse). */
export function relinkKey(itemCode: string | null, itemGroup: string | null, variants: unknown, warehouseId: string | null): string | null {
  const code = String(itemCode ?? '').trim().toUpperCase();
  if (!code || !warehouseId) return null;
  const vk = canonicalVariantKey(computeVariantKey(itemGroup, (variants ?? null) as Record<string, unknown> | null));
  if (!vk) return null;
  return `${code}|${specSignature(itemGroup, (variants ?? null) as Record<string, unknown> | null)}|${warehouseId}`;
}

/** PURE. Which cancelled-order PO units move to which live line. A candidate
 *  serves at most one source; a line that already has a PO is never picked. */
export function planPoRelinks(sources: readonly RelinkSource[], candidates: readonly RelinkCandidate[]): RelinkMove[] {
  const moves: RelinkMove[] = [];
  const used = new Set<string>();
  const free = candidates.filter((c) => !c.hasPo && c.need > 0);

  const plain = [...sources].filter((s) => !s.sofa).sort((a, b) => (a.poNumber < b.poNumber ? -1 : a.poNumber > b.poNumber ? 1 : a.ref < b.ref ? -1 : 1));
  for (const s of plain) {
    const pool = free.filter((c) => !c.sofa && c.key === s.key && !used.has(c.id)).sort(byDelivery);
    const pick = pool.find((c) => c.need >= s.qty) ?? pool.at(0);
    if (!pick) continue;
    used.add(pick.id);
    moves.push({ source: s, toSoItemId: pick.id, toDocNo: pick.docNo });
  }

  const deadSets = new Map<string, RelinkSource[]>();
  for (const s of sources) {
    if (!s.sofa) continue;
    const k = sofaSetKey(s.fromDocNo, s.key.split('|')[0] ?? '');
    deadSets.set(k, [...(deadSets.get(k) ?? []), s]);
  }
  const candSets = new Map<string, RelinkCandidate[]>();
  for (const c of candidates) {
    if (!c.sofa) continue;
    candSets.set(c.setKey, [...(candSets.get(c.setKey) ?? []), c]);
  }
  const usedSets = new Set<string>();
  for (const [, group] of [...deadSets.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const options = [...candSets.entries()]
      .filter(([k, lines]) => !usedSets.has(k) && lines.length === group.length && lines.every((l) => !l.hasPo && l.need > 0 && !used.has(l.id)))
      .map(([k, lines]) => ({ k, lines, first: [...lines].sort(byDelivery)[0]! }))
      .sort((a, b) => byDelivery(a.first, b.first));
    for (const opt of options) {
      const left = [...opt.lines];
      const pairs: RelinkMove[] = [];
      for (const s of group) {
        const i = left.findIndex((l) => l.key === s.key);
        if (i < 0) break;
        pairs.push({ source: s, toSoItemId: left[i]!.id, toDocNo: left[i]!.docNo });
        left.splice(i, 1);
      }
      if (pairs.length !== group.length || left.length > 0) continue;
      usedSets.add(opt.k);
      for (const p of pairs) used.add(p.toSoItemId);
      moves.push(...pairs);
      break;
    }
  }
  return moves;
}

type One<T> = T | T[] | null | undefined;
const one = <T>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
const poOpen = (status: string | null | undefined): boolean => linkedPoUnits(status ?? null, 1, 0) > 0;

type PoHead = { id: string; po_number: string; status: string | null; purchase_location_id: string | null };
type PoLineRow = {
  id: string; so_item_id: string | null; item_code: string; item_group: string | null; variants: unknown;
  qty: number | null; received_qty: number | null; warehouse_id: string | null; po: One<PoHead>;
};
type SoLineRow = {
  id: string; doc_no: string; item_code: string | null; item_group: string | null; variants: unknown;
  qty: number | null; warehouse_id: string | null; cancelled: boolean | null;
  so: One<{ status: string | null; customer_delivery_date: string | null; amended_delivery_date: string | null; customer_state: string | null; sales_location: string | null }>;
  dos?: Array<{ qty: number | null; do: { status: string | null } | Array<{ status: string | null }> | null }> | null;
};

const SO_LINE_COLS = 'id, doc_no, item_code, item_group, variants, qty, warehouse_id, cancelled, '
  + 'so:mfg_sales_orders!inner(status, customer_delivery_date, amended_delivery_date, customer_state, sales_location), '
  + 'dos:delivery_order_items(qty, do:delivery_orders(status))';

/**
 * Moves the not-yet-received PO units of these cancelled company-1 sales lines
 * to the next order that can use them. Call it BEFORE the cancel releases the
 * lines' allocation slices to stock. Company 2 is never touched. Returns the
 * moves made. Throws on a failed read or write; the caller decides whether a
 * failure may fail its request.
 *
 * Two cancels running at once can both pick the same free line. So the PO
 * links are read again after writing, and a move whose line now holds more than
 * its own units goes back to the cancelled line (a sofa set as a whole). If
 * both see the other, both go back: no line ever keeps two POs, and the goods
 * become free stock on receipt, as with no match.
 */
export async function relinkOpenPoOfCancelledLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number | null,
  cancelledSoItemIds: readonly string[],
  actor: AuditActor | null,
): Promise<RelinkMove[]> {
  const dead = [...new Set(cancelledSoItemIds.filter(Boolean).map(String))];
  if (companyId !== RELINK_COMPANY_ID || dead.length === 0) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js query builder this tree passes around
  const co = (q: any): any => scopeToCompanyId(q, RELINK_COMPANY_ID);
  const PO_LINE_COLS = 'id, so_item_id, item_code, item_group, variants, qty, received_qty, warehouse_id, po:purchase_orders!inner(id, po_number, status, purchase_location_id)';

  const { data: directRows, error: dErr } = await chunkIn<PoLineRow>(dead, (batch, from, to) =>
    co(sb.from('purchase_order_items').select(PO_LINE_COLS)).in('so_item_id', batch).order('id').range(from, to));
  if (dErr) throw new Error(`relink PO line read failed: ${dErr.message}`);
  const { data: sliceRows, error: sErr } = await chunkIn<{ id: string; qty: number; so_item_id: string | null; purchase_order_item_id: string }>(dead, (batch, from, to) =>
    co(sb.from('purchase_order_item_allocations').select('id, qty, so_item_id, purchase_order_item_id')).in('so_item_id', batch).order('id').range(from, to));
  if (sErr) throw new Error(`relink PO slice read failed: ${sErr.message}`);

  const directIds = directRows.map((r) => String(r.id));
  const slicedLineIds = new Set<string>();
  if (directIds.length > 0) {
    const { data: anySlice, error } = await chunkIn<{ purchase_order_item_id: string }>(directIds, (batch, from, to) =>
      co(sb.from('purchase_order_item_allocations').select('purchase_order_item_id')).in('purchase_order_item_id', batch).order('id').range(from, to));
    if (error) throw new Error(`relink PO slice check failed: ${error.message}`);
    for (const r of anySlice) slicedLineIds.add(String(r.purchase_order_item_id));
  }
  const sliceLineIds = [...new Set(sliceRows.map((r) => String(r.purchase_order_item_id)))];
  const { data: sliceLines, error: slErr } = sliceLineIds.length === 0 ? { data: [] as PoLineRow[], error: null } : await chunkIn<PoLineRow>(sliceLineIds, (batch, from, to) =>
    co(sb.from('purchase_order_items').select(PO_LINE_COLS)).in('id', batch).order('id').range(from, to));
  if (slErr) throw new Error(`relink sliced PO line read failed: ${slErr.message}`);
  const poLineById = new Map(sliceLines.map((r) => [String(r.id), r]));

  const { data: deadLines, error: dlErr } = await chunkIn<{ id: string; doc_no: string }>(dead, (batch, from, to) =>
    co(sb.from('mfg_sales_order_items').select('id, doc_no')).in('id', batch).order('id').range(from, to));
  if (dlErr) throw new Error(`relink cancelled line read failed: ${dlErr.message}`);
  const docOf = new Map(deadLines.map((l) => [String(l.id), String(l.doc_no)]));

  const notArrived = (r: PoLineRow): boolean => Number(r.received_qty ?? 0) <= 0 && poOpen(one(r.po)?.status);
  const blockedSets = new Set<string>();
  const blockIfNot = (r: PoLineRow, soItemId: string | null): boolean => {
    if (notArrived(r)) return false;
    if (soItemId) blockedSets.add(sofaSetKey(docOf.get(soItemId) ?? '', String(r.item_code)));
    return true;
  };
  type Pending = Omit<RelinkSource, 'key' | 'sofa'> & { row: PoLineRow };
  const pending: Pending[] = [];
  for (const r of directRows) {
    if (slicedLineIds.has(String(r.id)) || blockIfNot(r, r.so_item_id)) continue;
    const po = one(r.po)!;
    pending.push({ ref: String(r.id), kind: 'line', poItemId: String(r.id), poId: String(po.id), poNumber: String(po.po_number), qty: Math.max(0, Number(r.qty ?? 0)), fromSoItemId: String(r.so_item_id), fromDocNo: docOf.get(String(r.so_item_id)) ?? '', row: r });
  }
  for (const s of sliceRows) {
    const r = poLineById.get(String(s.purchase_order_item_id));
    if (!r || !s.so_item_id || blockIfNot(r, s.so_item_id)) continue;
    const po = one(r.po)!;
    pending.push({ ref: String(s.id), kind: 'slice', poItemId: String(r.id), poId: String(po.id), poNumber: String(po.po_number), qty: Math.max(0, Number(s.qty)), fromSoItemId: String(s.so_item_id), fromDocNo: docOf.get(String(s.so_item_id)) ?? '', row: r });
  }
  if (pending.length === 0) return [];

  const codes = [...new Set(pending.map((p) => String(p.row.item_code)))];
  const [{ data: whRows, error: whErr }, { data: stateRows, error: stErr }, { data: prodRows, error: prErr }] = await Promise.all([
    co(sb.from('warehouses').select('id, code, name')),
    co(sb.from('state_warehouse_mappings').select('state, warehouse_id')),
    co(sb.from('mfg_products').select('code, category')).in('code', codes),
  ]);
  if (whErr || stErr || prErr) throw new Error(`relink master read failed: ${(whErr ?? stErr ?? prErr).message}`);
  const masters: SoWarehouseMasters = { warehouses: whRows ?? [], stateMappings: stateRows ?? [] };
  const catOf = new Map(((prodRows ?? []) as Array<{ code: string; category: string | null }>).map((p) => [p.code, String(p.category ?? '').toUpperCase()]));
  const isSofa = (code: string | null, group: string | null): boolean =>
    catOf.get(String(code ?? '')) === 'SOFA' || String(group ?? '').toUpperCase().includes('SOFA');

  const sources: RelinkSource[] = [];
  for (const p of pending) {
    const wh = p.row.warehouse_id ?? one(p.row.po)?.purchase_location_id ?? null;
    const key = relinkKey(p.row.item_code, p.row.item_group, p.row.variants, wh);
    const sofa = isSofa(p.row.item_code, p.row.item_group);
    if (!key || p.qty <= 0) {
      if (sofa) blockedSets.add(sofaSetKey(p.fromDocNo, String(p.row.item_code)));
      continue;
    }
    const { row: _row, ...rest } = p;
    sources.push({ ...rest, key, sofa });
  }
  const movable = sources.filter((s) => !s.sofa || !blockedSets.has(sofaSetKey(s.fromDocNo, s.key.split('|')[0] ?? '')));
  if (movable.length === 0) return [];

  const { data: candByCode, error: cErr } = await chunkIn<SoLineRow>(codes, (batch, from, to) =>
    co(sb.from('mfg_sales_order_items').select(SO_LINE_COLS)).in('item_code', batch).eq('cancelled', false).order('id').range(from, to));
  if (cErr) throw new Error(`relink candidate read failed: ${cErr.message}`);
  const liveOf = (rows: SoLineRow[]) => rows.filter((l) => !l.cancelled && !SO_UNORDERABLE_STATUSES.has(String(one(l.so)?.status ?? '').toUpperCase()) && !dead.includes(String(l.id)));
  let candRows = liveOf(candByCode);
  const sofaDocs = [...new Set(candRows.filter((l) => isSofa(l.item_code, l.item_group)).map((l) => l.doc_no))];
  if (sofaDocs.length > 0) {
    const { data: setRows, error } = await paginateAll<SoLineRow>((from, to) =>
      co(sb.from('mfg_sales_order_items').select(SO_LINE_COLS)).in('doc_no', sofaDocs).eq('cancelled', false).order('id').range(from, to));
    if (error) throw new Error(`relink sofa set read failed: ${error.message}`);
    const seen = new Set(candRows.map((l) => String(l.id)));
    candRows = [...candRows, ...liveOf(setRows ?? []).filter((l) => !seen.has(String(l.id)))];
  }
  const poQty = await loadLinkedPoQty(sb, RELINK_COMPANY_ID, candRows.map((l) => String(l.id)));
  const candidates: RelinkCandidate[] = candRows.map((l) => {
    const so = one(l.so);
    const wh = resolveLineWarehouseId(l.warehouse_id, so, masters);
    const sofa = isSofa(l.item_code, l.item_group);
    return {
      id: String(l.id), docNo: String(l.doc_no),
      key: relinkKey(l.item_code, l.item_group, l.variants, wh) ?? `__nomatch__|${l.id}`,
      need: Math.max(0, Number.isFinite(stillOwedOf(l)) ? stillOwedOf(l) : 0),
      deliveryDate: so ? effectiveSoDelivery({ customer_delivery_date: so.customer_delivery_date, amended_delivery_date: so.amended_delivery_date }) : null,
      hasPo: (poQty.get(String(l.id)) ?? 0) > 0,
      sofa,
      setKey: sofa ? sofaSetKey(String(l.doc_no), String(l.item_code ?? '')) : '',
    };
  });

  const tableOf = (s: RelinkSource) => (s.kind === 'line' ? 'purchase_order_items' : 'purchase_order_item_allocations');
  const landed: RelinkMove[] = [];
  for (const m of planPoRelinks(movable, candidates)) {
    const s = m.source;
    const { data: wrote, error } = await co(sb.from(tableOf(s)).update({ so_item_id: m.toSoItemId }))
      .eq('id', s.ref).eq('so_item_id', s.fromSoItemId).select('id');
    if (error) throw new Error(`relink write failed (${s.poNumber}): ${error.message}`);
    if (wrote?.length) landed.push(m);
  }
  const after = await loadLinkedPoQty(sb, RELINK_COMPANY_ID, landed.map((m) => m.toSoItemId));
  const groupOf = (s: RelinkSource): string => (s.sofa ? sofaSetKey(s.fromDocNo, s.key.split('|')[0] ?? '') : s.ref);
  const giveBack = new Set(landed.filter((m) => (after.get(m.toSoItemId) ?? 0) > m.source.qty).map((m) => groupOf(m.source)));
  const made: RelinkMove[] = [];
  for (const m of landed) {
    const s = m.source;
    if (giveBack.has(groupOf(s))) {
      const { error } = await co(sb.from(tableOf(s)).update({ so_item_id: s.fromSoItemId })).eq('id', s.ref).eq('so_item_id', m.toSoItemId);
      if (error) throw new Error(`relink give-back failed (${s.poNumber}): ${error.message}`);
      continue;
    }
    made.push(m);
    await recordEntityAudit(sb, {
      entityType: 'PURCHASE_ORDER', entityId: s.poId, entityDocNo: s.poNumber, action: 'UPDATE', actor,
      companyId: RELINK_COMPANY_ID, source: 'system',
      note: `Sales Order ${s.fromDocNo} was cancelled; ${s.qty} unit(s) of this PO not yet received now serve Sales Order ${m.toDocNo}.`,
      fieldChanges: [fieldChange(s.kind === 'line' ? 'soItemId' : 'allocation.soItemId', s.fromSoItemId, m.toSoItemId)!],
    });
  }
  return made;
}
