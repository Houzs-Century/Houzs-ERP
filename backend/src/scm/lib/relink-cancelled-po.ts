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

const poOpen = (status: string | null | undefined): boolean => linkedPoUnits(status ?? null, 1, 0) > 0;

/** A PO line (direct link) or allocation slice pointing at a cancelled sales line. */
export type RelinkPoRow = Omit<RelinkSource, 'key' | 'sofa'> & {
  poStatus: string | null; purchaseLocationId: string | null; receivedQty: number;
  itemCode: string; itemGroup: string | null; variants: unknown; warehouseId: string | null;
};
export type RelinkSkipReason = 'partly-received' | 'po-not-open' | 'blank-variant' | 'sofa-set-incomplete';
export type RelinkSkip = { row: RelinkPoRow; reason: RelinkSkipReason };

/** Which PO rows may move, and why each other one may not. Only a row nothing has
 *  been received against on an open PO moves; a sofa only when no part of its
 *  cancelled set is held back. */
export function relinkSourcesOf(
  rows: readonly RelinkPoRow[],
  isSofa: (itemCode: string | null, itemGroup: string | null) => boolean,
): { sources: RelinkSource[]; skipped: RelinkSkip[] } {
  const blockedSets = new Set<string>();
  const skipped: RelinkSkip[] = [];
  const keyed: Array<{ row: RelinkPoRow; source: RelinkSource }> = [];
  for (const r of rows) {
    if (!(r.receivedQty <= 0 && poOpen(r.poStatus))) {
      blockedSets.add(sofaSetKey(r.fromDocNo, r.itemCode));
      skipped.push({ row: r, reason: r.receivedQty > 0 ? 'partly-received' : 'po-not-open' });
      continue;
    }
    const key = relinkKey(r.itemCode, r.itemGroup, r.variants, r.warehouseId ?? r.purchaseLocationId);
    const sofa = isSofa(r.itemCode, r.itemGroup);
    if (!key || r.qty <= 0) {
      if (sofa) blockedSets.add(sofaSetKey(r.fromDocNo, r.itemCode));
      skipped.push({ row: r, reason: 'blank-variant' });
      continue;
    }
    const { ref, kind, poItemId, poId, poNumber, qty, fromSoItemId, fromDocNo } = r;
    keyed.push({ row: r, source: { ref, kind, poItemId, poId, poNumber, qty, fromSoItemId, fromDocNo, key, sofa } });
  }
  const sources: RelinkSource[] = [];
  for (const { row, source } of keyed) {
    if (source.sofa && blockedSets.has(sofaSetKey(source.fromDocNo, source.key.split('|')[0] ?? ''))) skipped.push({ row, reason: 'sofa-set-incomplete' });
    else sources.push(source);
  }
  return { sources, skipped };
}

/** Sofa when the product master says SOFA or the line's group names it. */
export function relinkIsSofa(category: string | null | undefined, itemGroup: string | null): boolean {
  return String(category ?? '').toUpperCase() === 'SOFA' || String(itemGroup ?? '').toUpperCase().includes('SOFA');
}

/** A live sales line as a relink candidate needs it. */
export type RelinkSoLine = {
  id: string; doc_no: string; item_code: string | null; item_group: string | null; variants: unknown;
  qty: number | null; warehouse_id: string | null;
  so: { customer_delivery_date: string | null; amended_delivery_date: string | null; customer_state: string | null; sales_location: string | null } | null;
  dos?: Array<{ qty: number | null; do: { status: string | null } | Array<{ status: string | null }> | null }> | null;
};

/** A live line as a candidate: its warehouse (its own, else its order's), what it
 *  still needs after delivered DOs, its delivery date and sofa set. */
export function relinkCandidateOf(l: RelinkSoLine, masters: SoWarehouseMasters, sofa: boolean, hasPo: boolean): RelinkCandidate {
  const so = l.so;
  const wh = resolveLineWarehouseId(l.warehouse_id, so, masters);
  const owed = stillOwedOf(l);
  return {
    id: String(l.id), docNo: String(l.doc_no),
    key: relinkKey(l.item_code, l.item_group, l.variants, wh) ?? `__nomatch__|${l.id}`,
    need: Math.max(0, Number.isFinite(owed) ? owed : 0),
    deliveryDate: so ? effectiveSoDelivery({ customer_delivery_date: so.customer_delivery_date, amended_delivery_date: so.amended_delivery_date }) : null,
    hasPo,
    sofa,
    setKey: sofa ? sofaSetKey(String(l.doc_no), String(l.item_code ?? '')) : '',
  };
}

/** Splits written moves into those that stay and those to put back: a target line
 *  now holding more PO units than the move's own goes back (a sofa set as a whole). */
export function relinkGiveBack(landed: readonly RelinkMove[], heldAfter: ReadonlyMap<string, number>): { kept: RelinkMove[]; back: RelinkMove[] } {
  const groupOf = (s: RelinkSource): string => (s.sofa ? sofaSetKey(s.fromDocNo, s.key.split('|')[0] ?? '') : s.ref);
  const over = new Set(landed.filter((m) => (heldAfter.get(m.toSoItemId) ?? 0) > m.source.qty).map((m) => groupOf(m.source)));
  return { kept: landed.filter((m) => !over.has(groupOf(m.source))), back: landed.filter((m) => over.has(groupOf(m.source))) };
}

/** The PO history note for one move. */
export function relinkAuditNote(fromDocNo: string, qty: number, toDocNo: string): string {
  return `Sales Order ${fromDocNo} was cancelled; ${qty} unit(s) of this PO not yet received now serve Sales Order ${toDocNo}.`;
}

type One<T> = T | T[] | null | undefined;
const one = <T>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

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

  const asRow = (r: PoLineRow, ref: string, kind: 'line' | 'slice', qty: number, soItemId: string): RelinkPoRow => {
    const po = one(r.po)!;
    return {
      ref, kind, poItemId: String(r.id), poId: String(po.id), poNumber: String(po.po_number), qty: Math.max(0, qty),
      fromSoItemId: soItemId, fromDocNo: docOf.get(soItemId) ?? '',
      poStatus: po.status, purchaseLocationId: po.purchase_location_id, receivedQty: Number(r.received_qty ?? 0),
      itemCode: String(r.item_code), itemGroup: r.item_group, variants: r.variants, warehouseId: r.warehouse_id,
    };
  };
  const poRows: RelinkPoRow[] = [];
  for (const r of directRows) {
    if (slicedLineIds.has(String(r.id))) continue;
    poRows.push(asRow(r, String(r.id), 'line', Number(r.qty ?? 0), String(r.so_item_id)));
  }
  for (const s of sliceRows) {
    const r = poLineById.get(String(s.purchase_order_item_id));
    if (!r || !s.so_item_id) continue;
    poRows.push(asRow(r, String(s.id), 'slice', Number(s.qty), String(s.so_item_id)));
  }
  const pending = poRows.filter((r) => r.receivedQty <= 0 && poOpen(r.poStatus));
  if (pending.length === 0) return [];

  const codes = [...new Set(pending.map((p) => p.itemCode))];
  const [{ data: whRows, error: whErr }, { data: stateRows, error: stErr }, { data: prodRows, error: prErr }] = await Promise.all([
    co(sb.from('warehouses').select('id, code, name')),
    co(sb.from('state_warehouse_mappings').select('state, warehouse_id')),
    co(sb.from('mfg_products').select('code, category')).in('code', codes),
  ]);
  if (whErr || stErr || prErr) throw new Error(`relink master read failed: ${(whErr ?? stErr ?? prErr).message}`);
  const masters: SoWarehouseMasters = { warehouses: whRows ?? [], stateMappings: stateRows ?? [] };
  const catOf = new Map(((prodRows ?? []) as Array<{ code: string; category: string | null }>).map((p) => [p.code, p.category]));
  const isSofa = (code: string | null, group: string | null): boolean => relinkIsSofa(catOf.get(String(code ?? '')), group);

  const movable = relinkSourcesOf(poRows, isSofa).sources;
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
  const candidates = candRows.map((l) =>
    relinkCandidateOf({ ...l, so: one(l.so) }, masters, isSofa(l.item_code, l.item_group), (poQty.get(String(l.id)) ?? 0) > 0));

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
  const { kept, back } = relinkGiveBack(landed, after);
  for (const { source: s, toSoItemId } of back) {
    const { error } = await co(sb.from(tableOf(s)).update({ so_item_id: s.fromSoItemId })).eq('id', s.ref).eq('so_item_id', toSoItemId);
    if (error) throw new Error(`relink give-back failed (${s.poNumber}): ${error.message}`);
  }
  for (const m of kept) {
    const s = m.source;
    await recordEntityAudit(sb, {
      entityType: 'PURCHASE_ORDER', entityId: s.poId, entityDocNo: s.poNumber, action: 'UPDATE', actor,
      companyId: RELINK_COMPANY_ID, source: 'system',
      note: relinkAuditNote(s.fromDocNo, s.qty, m.toDocNo),
      fieldChanges: [fieldChange(s.kind === 'line' ? 'soItemId' : 'allocation.soItemId', s.fromSoItemId, m.toSoItemId)!],
    });
  }
  return kept;
}
