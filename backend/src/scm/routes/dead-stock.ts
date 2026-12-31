// ----------------------------------------------------------------------------
// /dead-stock — DS numbers (owner 2026-12-15). A DS number is given by a stock
// transfer line or a stock adjustment line ticked "Give DS number" (those
// routes mint it and write scm.dead_stock_tags); this router reads the numbers
// and manages them:
//   GET  /pieces               dead pieces with no DS number yet (batch, rack)
//   GET  /tags                 every number with where the piece is now, its
//                              rack, value and status (FREE / MATCHED /
//                              SHIPPED / VOID), the order it is matched to and
//                              the DO that shipped it. ?doc=<transfer or
//                              adjustment id> lists one document's numbers.
//   GET  /tags/:dsNo           one number, with its full stock history
//   POST /tags/:dsNo/rack      move the piece to another rack (rack ledger)
//   POST /tags/:dsNo/value     edit the piece's value (lot unit cost), audited
//   GET  /last-cost            the item's last purchase cost (Add stock default)
//   POST /tags/printed         stamp the stickers just printed
//   GET  /tags/:dsNo/candidates order lines the piece can be allocated to
//   POST /tags/:dsNo/allocate  give the piece to one sales-order line by hand
//   POST /tags/:dsNo/release   undo that
//   POST /tags/:dsNo/condition GOOD / MINOR_DEFECT / DAMAGED, audited
//   POST /tags/:dsNo/return-to-supplier  take the DS number off (back to its
//                              PO batch) so the purchase return can draw it
// Status is worked out from the stock, never stored: on hand + an order line
// stands on it (allocated_batch_no) or holds it by hand = MATCHED; on hand
// otherwise = FREE; gone through a DO = SHIPPED; gone any other way (written
// off, counted short) or its transfer cancelled = VOID.
// ----------------------------------------------------------------------------
import { todayMyt } from '../lib/my-time';
import { Hono, type Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { scmAreaGuard } from '../middleware/area-guard';
import { createMiddleware } from 'hono/factory';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { scmDb, companyIdScope, type ScopedDb } from '../lib/scopedDb';
import { chunkIn, paginateAll } from '../lib/paginate-all';
import { eager } from '../lib/concurrency';
import { rackLabelsById, moveRackUnits } from '../lib/doc-rack-sync';
import { recordEntityAudit, compactChanges, fieldChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { dsBulkStatusOf, dsStatusOf, revaluationSen, type DsStatus } from '../lib/dead-stock-status';
import { SO_TERMINAL_STATES } from '../shared/so-terminal-states';
import { canonicalVariantKey, computeVariantKey } from '../shared';
import { fmtSen } from '../shared/format';
import { effectiveSoDelivery } from '../shared/effective-delivery';
import { isBulkDsCategory, isDsBatch, isDsCondition, matesLeftBehind, type DsCondition } from '../lib/dead-stock-tags';
import { createStockTransfer } from './stock-transfers';
import { recordSoAudit } from '../lib/so-audit';
import { isConsignmentLotSource } from '../lib/inventory-movements';
import { cachedDeadStockRows } from './procurement-overview';
import { loadDeadWhy, firstSeenDead, wantedLines, deadSeenKey, seenBaselineDay, newSinceDay, type PieceSource, type WantedLine } from '../lib/dead-stock-pieces';
import type { DeadWhy } from '../lib/dead-stock-why';
import { locationKindOf } from '../lib/procurement-period';
import { heldGoods, heldKey, type HeldGoods } from '../lib/ds-held-goods';
import { loadDsLinePieces, dsItemKey, type DsLinePieces } from '../lib/ds-line-pieces';
import { freeStockNeedsDs } from '../lib/so-stock-allocation';

const SO_DONE: ReadonlySet<string> = new Set(SO_TERMINAL_STATES);

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** Mounted before the area guard on POST /tags/:dsNo/allocate: records whether the caller may write stock transfers, which a bulk part or a set split makes. */
export const dsTransferProbe = createMiddleware<{ Bindings: Env; Variables: Variables }>(async (c, next) => {
  const seen = { admitted: false };
  await scmAreaGuard('scm.warehouse.transfers')(c, async () => { seen.admitted = true; });
  c.set('dsMayTransfer', seen.admitted);
  await next();
});

export const deadStock = new Hono<{ Bindings: Env; Variables: Variables }>();
deadStock.use('*', supabaseAuth);

const TAG_COLS = 'id, company_id, ds_no, item_code, variant_key, product_name, warehouse_id, rack_id, source_batch_no, set_key, '
  + 'source_doc_type, source_doc_id, source_doc_no, status, void_reason, voided_at, printed_at, print_count, so_item_id, allocated_at, created_at, condition, set_seq, set_size, qty';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSFER_REFUSAL = { error: 'forbidden', message: 'This needs a stock transfer, and you do not have edit access to Stock Transfers.' };
const AUDIT_CLIENT = 'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId';

type TagRow = {
  id: string; company_id: number; ds_no: string; item_code: string; variant_key: string; product_name: string | null;
  warehouse_id: string; rack_id: string | null; source_batch_no: string | null; set_key: string | null;
  source_doc_type: string; source_doc_id: string; source_doc_no: string; status: string; void_reason: string | null;
  voided_at: string | null; printed_at: string | null; print_count: number; so_item_id: string | null; allocated_at: string | null; created_at: string; condition: string;
  set_seq: number; set_size: number; qty: number;
};
type LotRow = { batch_no: string; item_code: string; warehouse_id: string; qty_remaining: number; unit_cost_sen: number | null };
type MoveRow = {
  batch_no: string; item_code: string; movement_type: string; warehouse_id: string; qty: number; unit_cost_sen: number | null; total_cost_sen: number | null;
  source_doc_type: string | null; source_doc_id: string | null; source_doc_no: string | null; created_at: string; movement_date: string | null;
};
type SoLineRow = { id: string; doc_no: string; item_code: string | null; stock_status: string | null; allocated_batch_no: string | null; cancelled: boolean | null; stock_qty_ready: number | null };

export type DsTagView = {
  id: string; dsNo: string; itemCode: string; variantKey: string; productName: string | null; category: string | null;
  status: DsStatus; statusNote: string | null;
  warehouseId: string | null; warehouseCode: string | null; warehouseName: string | null;
  rackId: string | null; rackLabel: string | null; onHand: number; unitCostSen: number | null;
  sourceBatchNo: string | null; sourceDocType: string; sourceDocId: string; sourceDocNo: string;
  soDocNo: string | null; soItemId: string | null; matchedBy: 'allocator' | 'hand' | null;
  doNo: string | null; doId: string | null; printedAt: string | null; printCount: number; createdAt: string; voidReason: string | null;
  setSeq: number; setSize: number; setCodes: string[];
  bulk: boolean; qty: number; matchedQty: number; freeQty: number;
  condition: DsCondition; returnPo: { id: string; poNo: string } | null; returnBlock: string | null;
  dsFirst: boolean;
};

function returnOf(t: TagRow, status: DsStatus, soDocNo: string | null, poByNo: ReadonlyMap<string, string>): { returnPo: { id: string; poNo: string } | null; returnBlock: string | null } {
  const poId = t.source_batch_no ? poByNo.get(t.source_batch_no) ?? null : null;
  const returnPo = poId && t.source_batch_no ? { id: poId, poNo: t.source_batch_no } : null;
  if (!returnPo) return { returnPo: null, returnBlock: t.source_doc_type === 'ADJUSTMENT' ? 'Added by a stock adjustment: no purchase order to return it against.' : 'No purchase order is traceable for this piece.' };
  if (status === 'MATCHED') return { returnPo, returnBlock: `Allocated to ${soDocNo ?? 'an order'}. Release it first.` };
  if (status !== 'FREE') return { returnPo, returnBlock: `It is ${status}, not in stock.` };
  return { returnPo, returnBlock: null };
}

async function loadViews(db: ScopedDb, companyId: number, tags: TagRow[], everyTag: boolean): Promise<{ views: DsTagView[]; moves: MoveRow[] } | Error> {
  const scope = companyIdScope(companyId);
  const dsNos = [...new Set(tags.map((t) => t.ds_no))];
  if (dsNos.length === 0) return { views: [], moves: [] };
  const lots = await chunkIn<LotRow>(dsNos, (b, f, t) => db.from('v_inventory_lots_open', scope)
    .select('batch_no, item_code, warehouse_id, qty_remaining, unit_cost_sen').in('batch_no', b).gt('qty_remaining', 0).order('batch_no').range(f, t));
  if (lots.error) return new Error(`stock of the DS numbers: ${lots.error.message}`);
  const moves = await chunkIn<MoveRow>(dsNos, (b, f, t) => db.from('inventory_movements', scope)
    .select('batch_no, item_code, movement_type, warehouse_id, qty, unit_cost_sen, total_cost_sen, source_doc_type, source_doc_id, source_doc_no, created_at, movement_date')
    .in('batch_no', b).order('created_at').range(f, t));
  if (moves.error) return new Error(`stock history of the DS numbers: ${moves.error.message}`);
  const bound = await chunkIn<SoLineRow>(dsNos, (b, f, t) => db.from('mfg_sales_order_items', scope)
    .select('id, doc_no, item_code, stock_status, allocated_batch_no, cancelled, stock_qty_ready').in('allocated_batch_no', b).order('id').range(f, t));
  if (bound.error) return new Error(`order lines on the DS numbers: ${bound.error.message}`);
  const boundIds = new Set(bound.data.map((l) => l.id));
  const handIds = [...new Set(tags.map((t) => t.so_item_id).filter((x): x is string => !!x && !boundIds.has(x)))];
  const hand = await chunkIn<SoLineRow>(handIds, (b, f, t) => db.from('mfg_sales_order_items', scope)
    .select('id, doc_no, item_code, stock_status, allocated_batch_no, cancelled, stock_qty_ready').in('id', b).order('id').range(f, t));
  if (hand.error) return new Error(`order lines holding the DS numbers: ${hand.error.message}`);
  const heldLines = [...bound.data, ...hand.data];
  const docs = [...new Set(heldLines.map((r) => r.doc_no))];
  const heads = await chunkIn<{ doc_no: string; status: string | null }>(docs, (b, f, t) => db.from('mfg_sales_orders', scope)
    .select('doc_no, status').in('doc_no', b).order('doc_no').range(f, t));
  if (heads.error) return new Error(`orders on the DS numbers: ${heads.error.message}`);
  const liveDoc = new Set(heads.data.filter((h) => !SO_DONE.has(String(h.status ?? '').toUpperCase())).map((h) => h.doc_no));
  const whIds = [...new Set([...tags.map((t) => t.warehouse_id), ...lots.data.map((l) => l.warehouse_id)])];
  const whs = await chunkIn<{ id: string; code: string | null; name: string | null }>(whIds, (b, f, t) => db.from('warehouses', scope)
    .select('id, code, name').in('id', b).order('id').range(f, t));
  if (whs.error) return new Error(`warehouses: ${whs.error.message}`);
  const whById = new Map(whs.data.map((w) => [w.id, w]));
  const codes = [...new Set(tags.map((t) => t.item_code))];
  const prods = await chunkIn<{ code: string; category: string | null }>(codes, (b, f, t) => db.from('mfg_products', scope)
    .select('code, category').in('code', b).order('code').range(f, t));
  const catOf = new Map((prods.error ? [] : prods.data).map((p) => [p.code, p.category]));
  const rackIds = [...new Set(tags.map((t) => t.rack_id).filter((x): x is string => !!x))];
  const rackRows = await chunkIn<{ id: string; rack: string | null; warehouse_id: string }>(rackIds, (b, f, t) => db.from('warehouse_racks', scope)
    .select('id, rack, warehouse_id').in('id', b).order('id').range(f, t));
  const rackById = new Map((rackRows.error ? [] : rackRows.data).map((r) => [r.id, r]));

  const srcBatches = [...new Set(tags.map((t) => t.source_batch_no).filter((b): b is string => !!b))];
  const pos = await chunkIn<{ id: string; po_number: string }>(srcBatches, (b, f, t) => db.from('purchase_orders', scope)
    .select('id, po_number').in('po_number', b).order('id').range(f, t));
  const poByNo = new Map((pos.error ? [] : pos.data).map((p) => [p.po_number, p.id]));

  let pieces: DsLinePieces;
  try { pieces = await loadDsLinePieces(db.unscoped('library hand-off: loadDsLinePieces filters every read by the companyId passed beside it'), companyId, codes); }
  catch (e) { return e instanceof Error ? e : new Error(String(e)); }

  const setNos = [...new Set(tags.filter((t) => Number(t.set_size) > 1).map((t) => t.ds_no))];
  const mates = everyTag ? { data: tags.filter((t) => t.status !== 'VOID'), error: null } : await chunkIn<{ ds_no: string; item_code: string; set_seq: number }>(setNos, (b, f, t) => db.from('dead_stock_tags', scope)
    .select('ds_no, item_code, set_seq').in('ds_no', b).neq('status', 'VOID').order('ds_no').range(f, t));
  if (mates.error) return new Error(`sofa sets of the DS numbers: ${mates.error.message}`);
  const setOf = (dsNo: string): string[] => mates.data.filter((m) => m.ds_no === dsNo).sort((a, b) => a.set_seq - b.set_seq).map((m) => m.item_code);

  const views = tags.map((t): DsTagView => {
    const mine = (x: { batch_no: string | null; item_code: string }) => x.batch_no === t.ds_no && x.item_code === t.item_code;
    const open = lots.data.filter(mine);
    const onHand = open.reduce((n, l) => n + Number(l.qty_remaining), 0);
    const whId = open[0]?.warehouse_id ?? null;
    const own = moves.data.filter(mine);
    const lastOut = [...own].reverse().find((m) => m.movement_type === 'OUT' || (m.movement_type === 'ADJUSTMENT' && Number(m.qty) < 0));
    const allocLine = bound.data.find((l) => l.allocated_batch_no === t.ds_no && l.item_code === t.item_code && !l.cancelled && liveDoc.has(l.doc_no) && ['READY', 'PARTIAL'].includes(String(l.stock_status ?? '')));
    const handLine = t.so_item_id ? heldLines.find((l) => l.id === t.so_item_id && !l.cancelled && liveDoc.has(l.doc_no)) ?? null : null;
    const shippedLine = bound.data.find((l) => l.allocated_batch_no === t.ds_no && l.item_code === t.item_code);
    const bulk = isBulkDsCategory(catOf.get(t.item_code)) || Number(t.qty) > 1;
    const standing = pieces.byDs.get(dsItemKey(t.ds_no, t.item_code)) ?? [];
    const heldLine = standing[0] ? { id: standing[0].soItemId, doc_no: standing[0].soDocNo } : null;
    const matchedQty = handLine ? onHand : standing.reduce((n, p) => n + p.qty, 0);
    const bs = dsBulkStatusOf({ voided: t.status === 'VOID', onHand, matchedQty, lastOutDocType: lastOut?.source_doc_type ?? null });
    const st = bulk ? { status: bs.status } : dsStatusOf({ voided: t.status === 'VOID', onHand, matched: !!(allocLine || handLine || heldLine), lastOutDocType: lastOut?.source_doc_type ?? null });
    const line = handLine ?? allocLine ?? heldLine ?? (st.status === 'SHIPPED' ? shippedLine ?? null : null);
    const wh = whId ? whById.get(whId) : null;
    const rackHere = t.rack_id && whId && rackById.get(t.rack_id)?.warehouse_id === whId ? t.rack_id : null;
    return {
      id: t.id, dsNo: t.ds_no, itemCode: t.item_code, variantKey: t.variant_key, productName: t.product_name, category: catOf.get(t.item_code) ?? null,
      status: st.status, statusNote: st.status === 'VOID' && t.status !== 'VOID' && lastOut ? `Taken out by ${lastOut.source_doc_no ?? lastOut.source_doc_type ?? 'a stock move'}` : null,
      warehouseId: whId, warehouseCode: wh?.code ?? null, warehouseName: wh?.name ?? null,
      rackId: rackHere, rackLabel: rackHere ? rackById.get(rackHere)?.rack || null : null,
      onHand, unitCostSen: open[0]?.unit_cost_sen ?? own.find((m) => m.movement_type === 'IN' || (m.movement_type === 'ADJUSTMENT' && Number(m.qty) > 0))?.unit_cost_sen ?? null,
      sourceBatchNo: t.source_batch_no, sourceDocType: t.source_doc_type, sourceDocId: t.source_doc_id, sourceDocNo: t.source_doc_no,
      soDocNo: line?.doc_no ?? null, soItemId: line?.id ?? null, matchedBy: handLine ? 'hand' : allocLine || heldLine ? 'allocator' : null,
      doNo: st.status === 'SHIPPED' ? lastOut?.source_doc_no ?? null : null, doId: st.status === 'SHIPPED' ? lastOut?.source_doc_id ?? null : null,
      printedAt: t.printed_at, printCount: Number(t.print_count), createdAt: t.created_at, voidReason: t.void_reason,
      condition: isDsCondition(t.condition) ? t.condition : 'GOOD',
      setSeq: Number(t.set_seq), setSize: Number(t.set_size), setCodes: Number(t.set_size) > 1 ? setOf(t.ds_no) : [t.item_code],
      bulk, qty: Number(t.qty), matchedQty: bulk ? Math.min(onHand, matchedQty) : st.status === 'MATCHED' ? onHand : 0,
      freeQty: bulk ? bs.freeQty : st.status === 'FREE' ? onHand : 0,
      ...returnOf(t, st.status, line?.doc_no ?? null, poByNo),
      dsFirst: freeStockNeedsDs(companyId),
    };
  });
  return { views, moves: moves.data };
}

deadStock.get('/tags', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = scmDb(c);
  const doc = c.req.query('doc');
  if (doc && !UUID_RE.test(doc)) return c.json({ error: 'bad_doc', message: 'doc must be the id of a stock transfer or stock adjustment.' }, 400);
  const res = await paginateAll<TagRow>((f, t) => {
    let q = db.from('dead_stock_tags', companyIdScope(co.companyId)).select(TAG_COLS);
    if (doc) q = q.eq('source_doc_id', doc);
    return q.order('created_at', { ascending: false }).order('ds_no', { ascending: false }).range(f, t) as unknown as PromiseLike<{ data: TagRow[] | null; error: { message: string } | null }>;
  });
  if (res.error) return c.json({ error: 'load_failed', reason: res.error.message }, 500);
  const out = await loadViews(db, co.companyId, (res.data ?? []) as TagRow[], !doc);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  return c.json({ tags: out.views });
});

/** A dead piece with no DS number yet: one open lot of a dead item / variant. */
export type DeadPieceView = {
  key: string; warehouseId: string; warehouseCode: string; itemCode: string; variantKey: string; productName: string | null; category: string | null;
  batchNo: string | null; qty: number; unitCostSen: number | null; receivedAt: string | null; idleDays: number | null;
  racks: string[]; consignment: boolean; acOpening: boolean; noVariant: boolean;
  dsFirst: boolean;
  why: DeadWhy[]; firstSeen: string | null; wanted: WantedLine[];
};

async function rackLabelsOf(db: ScopedDb, companyId: number, codes: string[]): Promise<(p: { warehouseId: string; itemCode: string; variantKey: string }) => string[]> {
  const scope = companyIdScope(companyId);
  const items = await chunkIn<{ rack_id: string; item_code: string; variant_key: string | null; qty: number }>(
    codes, (b, f, t) => db.from('warehouse_rack_items', scope).select('rack_id, item_code, variant_key, qty').in('item_code', b).gt('qty', 0).order('rack_id').range(f, t));
  const on = items.error ? [] : items.data;
  const rows = await chunkIn<{ id: string; rack: string | null; warehouse_id: string }>(
    [...new Set(on.map((r) => r.rack_id))], (b, f, t) => db.from('warehouse_racks', scope).select('id, rack, warehouse_id').in('id', b).order('id').range(f, t));
  const rackById = new Map((rows.error ? [] : rows.data).map((r) => [r.id, r]));
  const keyOf = (warehouseId: string, itemCode: string, variantKey: string): string => `${warehouseId}|${itemCode}|${canonicalVariantKey(variantKey)}`;
  const labels = new Map<string, Set<string>>();
  for (const r of on) {
    const rack = rackById.get(r.rack_id);
    if (!rack?.rack) continue;
    const k = keyOf(rack.warehouse_id, r.item_code, r.variant_key ?? '');
    (labels.get(k) ?? labels.set(k, new Set()).get(k)!).add(rack.rack);
  }
  return (p) => [...(labels.get(keyOf(p.warehouseId, p.itemCode, p.variantKey)) ?? [])].sort();
}

deadStock.get('/pieces', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = scmDb(c);
  const scope = companyIdScope(co.companyId);
  const dead = await cachedDeadStockRows(c);
  if (dead instanceof Error) return c.json({ error: 'load_failed', reason: dead.message }, 500);
  const codes = [...new Set(dead.map((d) => String(d.itemCode)))];
  if (!codes.length) return c.json({ pieces: [] });
  const whsRead = paginateAll<{ id: string; code: string | null; type: string | null }>((f, t) => db.from('warehouses', scope).select('id, code, type').order('id').range(f, t) as unknown as PromiseLike<{ data: Array<{ id: string; code: string | null; type: string | null }> | null; error: { message: string } | null }>);
  const tagsRead = paginateAll<TagRow>((f, t) => db.from('dead_stock_tags', scope).select(TAG_COLS).eq('status', 'ACTIVE').order('ds_no').range(f, t) as unknown as PromiseLike<{ data: TagRow[] | null; error: { message: string } | null }>);
  const lotsRead = chunkIn<{ warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string | null; qty_remaining: number; unit_cost_sen: number | null; received_at: string | null; source_doc_type: string | null; source_doc_no: string | null; source_doc_id: string | null }>(
    codes, (b, f, t) => db.from('inventory_lots', scope)
      .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining, unit_cost_sen, received_at, source_doc_type, source_doc_no, source_doc_id')
      .in('item_code', b).gt('qty_remaining', 0).order('item_code').order('received_at').range(f, t));
  const [whs, tagsRes, lots] = await Promise.all([whsRead, tagsRead, lotsRead]);
  if (whs.error) return c.json({ error: 'load_failed', reason: whs.error.message }, 500);
  const whByCode = new Map((whs.data ?? []).map((w) => [String(w.code ?? ''), w.id]));
  if (lots.error) return c.json({ error: 'load_failed', reason: lots.error.message }, 500);
  let held: HeldGoods;
  try {
    held = await heldGoods(db.unscoped('library hand-off: heldGoods filters every read by the companyId passed beside it'), c, co.companyId, lots.data.map((l) => l.batch_no));
  } catch (e) {
    return c.json({ error: 'load_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
  const heldLeft = new Map([...held].map(([k, v]) => [k, v.qty]));
  const today = Date.parse(`${todayMyt()}T00:00:00Z`);
  const pieces: DeadPieceView[] = [];
  const sources: PieceSource[] = [];
  for (const d of dead) {
    const whId = whByCode.get(String(d.warehouse));
    if (!whId) continue;
    const vk = canonicalVariantKey(String(d.variantKey ?? ''));
    const bucket = lots.data.filter((l) => l.warehouse_id === whId && l.item_code === d.itemCode && canonicalVariantKey(l.variant_key ?? '') === vk);
    const numbered = bucket.filter((l) => isDsBatch(l.batch_no)).reduce((n, l) => n + Number(l.qty_remaining), 0);
    let left = typeof d.plainDead === 'number' ? d.plainDead : Math.max(0, Number(d.qty ?? 0) - numbered);
    const mine = bucket.filter((l) => !isDsBatch(l.batch_no));
    for (const l of mine) {
      if (left <= 0) break;
      const hk = l.batch_no ? heldKey(l.batch_no, l.item_code) : null;
      const onOrder = hk ? Math.min(heldLeft.get(hk) ?? 0, Number(l.qty_remaining)) : 0;
      if (hk && onOrder > 0) heldLeft.set(hk, (heldLeft.get(hk) ?? 0) - onOrder);
      const free = Number(l.qty_remaining) - onOrder;
      if (free <= 0) continue;
      const qty = Math.min(left, free);
      left -= qty;
      const rec = l.received_at ? String(l.received_at).slice(0, 10) : null;
      const key = `${whId}|${l.item_code}|${canonicalVariantKey(l.variant_key ?? '')}|${l.batch_no ?? ''}|${pieces.length}`;
      sources.push({ key, warehouseId: whId, itemCode: l.item_code, variantKey: l.variant_key ?? '', batchNo: l.batch_no,
        sourceDocType: l.source_doc_type, sourceDocNo: l.source_doc_no, sourceDocId: l.source_doc_id, lacksVariant: d.noVariant === true });
      pieces.push({
        why: [], firstSeen: null, wanted: [],
        key,
        warehouseId: whId, warehouseCode: String(d.warehouse), itemCode: l.item_code, variantKey: l.variant_key ?? '',
        productName: (d.name as string | null) ?? null, category: (d.category as string | null) ?? null,
        batchNo: l.batch_no, qty, unitCostSen: l.unit_cost_sen, receivedAt: rec,
        idleDays: rec ? Math.round((today - Date.parse(`${rec}T00:00:00Z`)) / 86400000) : null,
        racks: [], consignment: isConsignmentLotSource(l.source_doc_type, l.source_doc_no, l.batch_no),
        acOpening: (l.source_doc_type ?? '').toUpperCase() === 'AC_CUTOVER', noVariant: d.noVariant === true,
        dsFirst: freeStockNeedsDs(co.companyId),
      });
    }
  }
  const raw = db.unscoped('library hand-off: the dead-stock helpers filter every read and write by the companyId passed beside them');
  const display = new Set((whs.data ?? []).filter((w) => locationKindOf(w.type) === 'display').map((w) => w.id));
  const tags = tagsRes.error ? [] : (tagsRes.data ?? []);
  const tagSources: PieceSource[] = tags.map((t) => ({
    key: `ds:${t.ds_no}`, warehouseId: t.warehouse_id, itemCode: t.item_code, variantKey: t.variant_key, batchNo: t.source_batch_no,
    sourceDocType: t.source_doc_type === 'ADJUSTMENT' ? 'ADJUSTMENT' : null, sourceDocNo: t.source_doc_type === 'ADJUSTMENT' ? t.source_doc_no : null,
    sourceDocId: t.source_doc_type === 'ADJUSTMENT' ? t.source_doc_id : null, lacksVariant: false,
  }));
  const seenRead = async () => ({
    seen: await firstSeenDead(raw, co.companyId, pieces.map((p) => deadSeenKey(p.warehouseCode, p.itemCode, p.variantKey))),
    baseline: await eager(seenBaselineDay(raw, co.companyId)),
  });
  const wantedThenRacks = async () => ({
    wanted: await wantedLines(raw, co.companyId, [...codes, ...tags.map((t) => t.item_code)]),
    racksOf: await rackLabelsOf(db, co.companyId, codes),
  });
  const [why, { seen, baseline: baselineRead }, { wanted, racksOf }] = await Promise.all([
    loadDeadWhy(raw, co.companyId, [...sources, ...tagSources], display), seenRead(), wantedThenRacks(),
  ]);
  let baseline: string | null = null;
  try { baseline = baselineRead(); } catch (e) { return c.json({ error: 'load_failed', reason: e instanceof Error ? e.message : String(e) }, 500); }
  pieces.forEach((p, i) => {
    const src = sources[i]!;
    p.why = why.get(src.key) ?? [];
    p.racks = racksOf(p);
    p.firstSeen = newSinceDay(seen.get(deadSeenKey(p.warehouseCode, p.itemCode, p.variantKey)) ?? null, baseline);
    p.wanted = wanted.get(`${p.itemCode}|${canonicalVariantKey(p.variantKey)}`) ?? [];
  });
  const ds: Record<string, { why: DeadWhy[]; wanted: WantedLine[] }> = {};
  for (const t of tags) ds[t.ds_no] = { why: why.get(`ds:${t.ds_no}`) ?? [], wanted: wanted.get(`${t.item_code}|${canonicalVariantKey(t.variant_key)}`) ?? [] };
  return c.json({ pieces, ds });
});

deadStock.get('/lookup', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = scmDb(c);
  const nos = (c.req.query('ds') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 500);
  if (!nos.length) return c.json({ tags: {} });
  const res = await chunkIn<TagRow>(nos, (b, f, t) => db.from('dead_stock_tags', companyIdScope(co.companyId)).select(TAG_COLS).in('ds_no', b).order('ds_no').range(f, t) as unknown as PromiseLike<{ data: TagRow[] | null; error: { message: string } | null }>);
  if (res.error) return c.json({ error: 'load_failed', reason: res.error.message }, 500);
  const out = await loadViews(db, co.companyId, res.data, false);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  return c.json({ tags: Object.fromEntries(out.views.map((v) => [v.dsNo, { rackLabel: v.rackLabel, warehouseCode: v.warehouseCode, status: v.status }])) });
});

/** One compartment of a DS number: `?seq=` picks it inside a sofa set (owner 2026-12-16), 1 for a single piece. */
async function oneTag(c: Ctx, companyId: number, dsNo: string): Promise<TagRow | null | Error> {
  const seqQ = c.req.query('seq');
  const { data, error } = await scmDb(c).from('dead_stock_tags', companyIdScope(companyId)).select(TAG_COLS).eq('ds_no', dsNo).order('set_seq');
  if (error) return new Error(error.message);
  const rows = data as unknown as TagRow[];
  if (seqQ) return rows.find((r) => Number(r.set_seq) === Number(seqQ)) ?? null;
  return rows.find((r) => r.status === 'ACTIVE') ?? rows.at(0) ?? null;
}

deadStock.get('/tags/:dsNo', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const all = Number(tag.set_size) > 1
    ? await db.from('dead_stock_tags', companyIdScope(co.companyId)).select(TAG_COLS).eq('ds_no', tag.ds_no).order('set_seq')
    : { data: [tag], error: null };
  if (all.error) return c.json({ error: 'load_failed', reason: all.error.message }, 500);
  const setTags = all.data as unknown as TagRow[];
  const out = await loadViews(db, co.companyId, setTags, false);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const whIds = [...new Set(out.moves.map((m) => m.warehouse_id))];
  const whs = await chunkIn<{ id: string; code: string | null }>(whIds, (b, f, t) => db.from('warehouses', companyIdScope(co.companyId)).select('id, code').in('id', b).order('id').range(f, t));
  const whCode = new Map((whs.error ? [] : whs.data).map((w) => [w.id, w.code]));
  const { data: variantRow, error: pmErr } = await db.from('mfg_products', companyIdScope(co.companyId)).select('name, category').eq('code', tag.item_code).maybeSingle();
  if (pmErr) return c.json({ error: 'load_failed', reason: pmErr.message }, 500);
  return c.json({
    tag: out.views.find((v) => v.setSeq === Number(tag.set_seq)) ?? out.views[0],
    set: out.views,
    productMasterName: (variantRow as { name?: string | null } | null)?.name ?? null,
    history: out.moves.filter((m) => m.item_code === tag.item_code).map((m) => ({
      at: m.movement_date ?? m.created_at, type: m.movement_type, qty: Number(m.qty), warehouseCode: whCode.get(m.warehouse_id) ?? null,
      docType: m.source_doc_type, docNo: m.source_doc_no, docId: m.source_doc_id, unitCostSen: m.unit_cost_sen,
    })),
  });
});

deadStock.post('/tags/:dsNo/rack', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { rackId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const rackId = typeof body.rackId === 'string' && body.rackId ? body.rackId : null;
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const out = await loadViews(db, co.companyId, [tag], false);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const view = out.views[0]!;
  if (view.onHand <= 0 || !view.warehouseId) return c.json({ error: 'not_in_stock', message: `${tag.ds_no} is not in stock (${view.status}), so it has no rack to change.` }, 409);
  if (rackId) {
    const { data: r, error } = await db.from('warehouse_racks', companyIdScope(co.companyId)).select('id').eq('id', rackId).eq('warehouse_id', view.warehouseId).maybeSingle();
    if (error) return c.json({ error: 'rack_check_failed', message: error.message }, 500);
    if (!r) return c.json({ error: 'rack_not_in_warehouse', message: `That rack is not in ${view.warehouseCode ?? 'the warehouse'} where ${tag.ds_no} is now.` }, 400);
  }
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const { error: upErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).update({ rack_id: rackId }).eq('id', tag.id);
  if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  const user = c.get('user') as { id: string };
  const rackError = await moveRackUnits(db.unscoped('library hand-off: the rack ledger filters every read and write by the companyId passed beside it'), {
    companyId: co.companyId, docNo: tag.ds_no, performedBy: user.id, fromRackId: view.rackId, toRackId: rackId,
    item_code: tag.item_code, variant_key: tag.variant_key, product_name: tag.product_name, qty: view.onHand,
  });
  const labels = await rackLabelsById(db.unscoped('library hand-off: the rack read filters by the companyId passed beside it'), co.companyId, [view.rackId, rackId]);
  const name = (id: string | null) => (id ? (labels instanceof Error ? id : labels.get(id) ?? id) : null);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: rackError ? `Rack ledger not updated: ${rackError}` : undefined,
    fieldChanges: compactChanges([fieldChange('rack', name(view.rackId), name(rackId))]),
  });
  return c.json({ ok: true, rackError: rackError ?? undefined });
});

/** Edit the value of one DS piece (owner 2026-12-15): its open lot's unit
 *  cost. Refused once it shipped (COGS taken) or left stock. Reason required,
 *  audited old -> new. Posts a qty-0 ADJUSTMENT movement carrying the signed
 *  value change, so the stock card shows it and the month-end closing stock
 *  (a replay of movements) moves with the lots. */
deadStock.post('/tags/:dsNo/value', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { unitCostSen?: unknown; reason?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sen = Number(body.unitCostSen);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!Number.isInteger(sen) || sen <= 0) return c.json({ error: 'bad_cost', message: 'Enter the new unit cost (RM, more than 0). A DS number never carries zero value.' }, 400);
  if (!reason) return c.json({ error: 'reason_required', message: 'Give a reason for changing the value.' }, 400);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const out = await loadViews(db, co.companyId, [tag], false);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const view = out.views[0]!;
  if (view.status === 'SHIPPED') return c.json({ error: 'shipped', message: `${tag.ds_no} has shipped, so its cost is already in COGS and cannot change.` }, 409);
  if (view.onHand <= 0) return c.json({ error: 'not_in_stock', message: `${tag.ds_no} is not in stock (${view.status}).` }, 409);
  const scope = companyIdScope(co.companyId);
  const { data: lots, error: lErr } = await db.from('inventory_lots', scope).select('id, unit_cost_sen, qty_remaining, variant_key')
    .eq('batch_no', tag.ds_no).eq('item_code', tag.item_code).gt('qty_remaining', 0);
  if (lErr) return c.json({ error: 'load_failed', reason: lErr.message }, 500);
  const wantVk = canonicalVariantKey(tag.variant_key);
  const rows = (lots as Array<{ id: string; unit_cost_sen: number | null; qty_remaining: number; variant_key: string | null }>)
    .filter((r) => canonicalVariantKey(r.variant_key ?? '') === wantVk);
  if (!rows.length) return c.json({ error: 'not_in_stock', message: `${tag.ds_no} is not in stock.` }, 409);
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const deltaSen = revaluationSen(rows, sen);
  const oldSen = rows[0]!.unit_cost_sen;
  const { error: upErr } = await db.from('inventory_lots', scope).update({ unit_cost_sen: sen }).eq('item_code', tag.item_code).in('id', rows.map((r) => r.id));
  if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  const rm = (x: number | null) => (x == null ? null : fmtSen(x));
  const userV = c.get('user') as { id: string };
  const { error: mvErr } = await db.from('inventory_movements', scope).insert({
    company_id: co.companyId, movement_type: 'ADJUSTMENT', warehouse_id: view.warehouseId, item_code: tag.item_code,
    variant_key: tag.variant_key, product_name: tag.product_name, qty: 0, unit_cost_sen: sen, total_cost_sen: deltaSen,
    source_doc_type: 'DS_VALUE', source_doc_id: tag.id, source_doc_no: tag.ds_no, batch_no: tag.ds_no,
    movement_date: todayMyt(), performed_by: userV.id,
    notes: `Value ${rm(oldSen)} -> ${rm(sen)} per pc: ${reason}`,
  });
  if (mvErr) return c.json({ error: 'movement_failed', reason: `Lot cost changed but the stock card entry was not written: ${mvErr.message}` }, 500);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: `Value changed: ${reason}`,
    fieldChanges: compactChanges([fieldChange('unit cost', rm(oldSen), rm(sen))]),
  });
  return c.json({ ok: true });
});

/** The default unit cost for found stock (owner 2026-12-15): the item's last
 *  purchase cost, same variant when one exists, else the item. */
deadStock.get('/last-cost', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const item = (c.req.query('item') ?? '').trim();
  const variant = canonicalVariantKey(c.req.query('variant') ?? '');
  if (!item) return c.json({ unitCostSen: null, basis: null });
  const db = scmDb(c);
  const { data, error } = await db.from('inventory_lots', companyIdScope(co.companyId))
    .select('variant_key, unit_cost_sen, received_at').eq('item_code', item).in('source_doc_type', ['GRN', 'PC_RECEIVE'])
    .gt('unit_cost_sen', 0).order('received_at', { ascending: false }).limit(200);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const rows = data as Array<{ variant_key: string | null; unit_cost_sen: number; received_at: string | null }>;
  const same = rows.find((r) => variant && canonicalVariantKey(r.variant_key ?? '') === variant);
  const any = rows.at(0);
  const hit = same ?? any;
  return c.json({ unitCostSen: hit ? Number(hit.unit_cost_sen) : null, basis: same ? 'variant' : any ? 'item' : null, at: hit?.received_at ?? null });
});

deadStock.post('/tags/printed', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { dsNos?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const nos = Array.isArray(body.dsNos) ? body.dsNos.filter((x): x is string => typeof x === 'string').slice(0, 500) : [];
  if (!nos.length) return c.json({ error: 'nothing_to_print' }, 400);
  const db = scmDb(c);
  const { data, error } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).select('id, print_count').in('ds_no', nos);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const at = new Date().toISOString();
  for (const r of data as Array<{ id: string; print_count: number | null }>) {
    // eslint-disable-next-line no-await-in-loop -- one small update per printed sticker
    const { error: upErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).update({ printed_at: at, print_count: Number(r.print_count ?? 0) + 1 }).eq('id', r.id);
    if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  }
  return c.json({ ok: true, printed: data.length });
});

/** The order lines a FREE DS piece can be allocated to (owner 2026-12-15, plan
 *  A): same item and exact variant, live, Processing Date set, not on hold or
 *  cancelled, not yet covered by stock; earliest effective delivery first. */
deadStock.get('/tags/:dsNo/candidates', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const scope = companyIdScope(co.companyId);
  const lines = await paginateAll<{ id: string; doc_no: string; item_group: string | null; variants: Record<string, unknown> | null; qty: number | null; stock_status: string | null; stock_qty_ready: number | null; line_delivery_date: string | null; line_delivery_date_overridden: boolean | null; description: string | null }>(
    (f, t) => db.from('mfg_sales_order_items', scope)
      .select('id, doc_no, item_group, variants, qty, stock_status, stock_qty_ready, line_delivery_date, line_delivery_date_overridden, description')
      .eq('item_code', tag.item_code).eq('cancelled', false).order('id').range(f, t) as unknown as PromiseLike<{ data: never[] | null; error: { message: string } | null }>);
  if (lines.error) return c.json({ error: 'load_failed', reason: lines.error.message }, 500);
  const want = canonicalVariantKey(tag.variant_key);
  const same = (lines.data ?? []).filter((l) => canonicalVariantKey(computeVariantKey(l.item_group ?? null, (l.variants ?? null) as Parameters<typeof computeVariantKey>[1])) === want)
    .filter((l) => String(l.stock_status ?? '') !== 'READY' && String(l.stock_status ?? '') !== 'DELIVERED');
  const docs = [...new Set(same.map((l) => l.doc_no))];
  const heads = await chunkIn<{ doc_no: string; status: string | null; on_hold: boolean | null; processing_date: string | null; debtor_name: string | null; customer_delivery_date: string | null; amended_delivery_date: string | null }>(
    docs, (b, f, t) => db.from('mfg_sales_orders', scope)
      .select('doc_no, status, on_hold, processing_date, debtor_name, customer_delivery_date, amended_delivery_date').in('doc_no', b).order('doc_no').range(f, t));
  if (heads.error) return c.json({ error: 'load_failed', reason: heads.error.message }, 500);
  const headBy = new Map(heads.data.map((h) => [h.doc_no, h]));
  const out = same.flatMap((l) => {
    const h = headBy.get(l.doc_no);
    if (!h || h.on_hold || !h.processing_date || SO_DONE.has(String(h.status ?? '').toUpperCase())) return [];
    const delivery = effectiveSoDelivery({ ...l, customer_delivery_date: h.customer_delivery_date, amended_delivery_date: h.amended_delivery_date });
    return [{ soItemId: l.id, soDocNo: l.doc_no, debtorName: h.debtor_name, description: l.description, qty: Number(l.qty ?? 0),
      stockStatus: l.stock_status, readyQty: Number(l.stock_qty_ready ?? 0), deliveryDate: delivery, processingDate: h.processing_date }];
  }).sort((a, b) => String(a.deliveryDate ?? '9999').localeCompare(String(b.deliveryDate ?? '9999')) || a.soDocNo.localeCompare(b.soDocNo));
  return c.json({ candidates: out });
});

deadStock.post('/tags/:dsNo/allocate', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { soItemId?: unknown; split?: unknown; qty?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const soItemId = typeof body.soItemId === 'string' ? body.soItemId : '';
  if (!soItemId) return c.json({ error: 'so_item_required' }, 400);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const { data: lineRow, error: lErr } = await db.from('mfg_sales_order_items', companyIdScope(co.companyId))
    .select('id, doc_no, item_code, item_group, variants, cancelled, warehouse_id').eq('id', soItemId).maybeSingle();
  if (lErr) return c.json({ error: 'load_failed', reason: lErr.message }, 500);
  if (!lineRow) return c.json(NOT_THIS_COMPANY, 404);
  const line = lineRow as unknown as { id: string; doc_no: string; item_code: string; item_group: string | null; variants: Record<string, unknown> | null; cancelled: boolean | null };
  const { data: so, error: soErr } = await db.from('mfg_sales_orders', companyIdScope(co.companyId)).select('status, on_hold, processing_date').eq('doc_no', line.doc_no).maybeSingle();
  if (soErr) return c.json({ error: 'load_failed', reason: soErr.message }, 500);
  if (line.cancelled || !so || SO_DONE.has(String((so as { status?: string }).status ?? '').toUpperCase())) {
    return c.json({ error: 'line_not_live', message: `${line.doc_no}: this line is cancelled or the order is closed.` }, 409);
  }
  const head = so as { on_hold?: boolean | null; processing_date?: string | null };
  if (head.on_hold) return c.json({ error: 'on_hold', message: `${line.doc_no} is on hold.` }, 409);
  if (!head.processing_date) return c.json({ error: 'no_processing_date', message: `${line.doc_no} has no Processing Date yet.` }, 409);
  const { computeVariantKey, canonicalVariantKey } = await import('../shared');
  const lineVk = computeVariantKey(line.item_group ?? null, (line.variants ?? null) as Parameters<typeof computeVariantKey>[1]);
  if (line.item_code !== tag.item_code || canonicalVariantKey(lineVk) !== canonicalVariantKey(tag.variant_key)) {
    return c.json({ error: 'not_same_goods', message: `${tag.ds_no} is ${tag.item_code}${tag.variant_key ? ` (${tag.variant_key})` : ''}; the order line wants ${line.item_code}${lineVk ? ` (${lineVk})` : ''}.` }, 409);
  }
  const out = await loadViews(db, co.companyId, [tag], false);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const view = out.views[0]!;
  if (view.condition === 'DAMAGED') return c.json({ error: 'damaged', message: `${tag.ds_no} is marked DAMAGED. Change its condition first if it can still be sold.` }, 409);
  if (view.bulk) {
    const want = Number(body.qty);
    if (!Number.isInteger(want) || want < 1 || want > view.freeQty) {
      return c.json({ error: 'invalid_qty', message: `${tag.ds_no}: give how many pieces, 1 to ${view.freeQty} (the free part).` }, 400);
    }
    let target = tag;
    if (want < view.onHand) {
      if (c.get('dsMayTransfer') !== true) return c.json(TRANSFER_REFUSAL, 403);
      const res = await createStockTransfer(c, {
        fromWarehouseId: view.warehouseId, toWarehouseId: view.warehouseId, needsDelivery: false,
        notes: `${want} of ${tag.ds_no} for ${line.doc_no}`,
        items: [{ itemCode: tag.item_code, productName: tag.product_name, variantKey: tag.variant_key, qty: want, batchNo: tag.ds_no, splitFrom: tag.ds_no, giveDs: true, rackId: tag.rack_id }],
      });
      if (res.status !== 201) return c.json(res.body, res.status);
      const childNo = String(((res.body as { dsNumbers?: string[] }).dsNumbers ?? [])[0] ?? '');
      const { data: child, error: chErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).select(TAG_COLS).eq('ds_no', childNo).maybeSingle();
      if (chErr || !child) return c.json({ error: 'load_failed', reason: chErr?.message ?? `${childNo} not found` }, 500);
      target = child as unknown as TagRow;
    }
    const pfb = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: target.id, action: 'UPDATE', companyId: co.companyId });
    if (!pfb.ok) return c.json(auditUnavailableBody(), 409);
    const userB = c.get('user') as { id: string };
    const { data: wonB, error: bErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
      .update({ so_item_id: soItemId, allocated_at: new Date().toISOString(), allocated_by: userB.id })
      .eq('id', target.id).eq('status', 'ACTIVE').is('so_item_id', null).select('id').maybeSingle();
    if (bErr) return c.json({ error: 'update_failed', reason: bErr.message }, 500);
    if (!wonB) return c.json({ error: 'changed_meanwhile', message: `${target.ds_no} was allocated or voided a moment ago. Open it again.` }, 409);
    await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
      entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
      note: `${want} of ${view.onHand} pcs allocated by hand to ${line.doc_no}${target.ds_no !== tag.ds_no ? ` as ${target.ds_no}` : ''}`,
      fieldChanges: compactChanges([fieldChange('allocatedTo', null, `${line.doc_no} x ${want}`)]),
    });
    await soHistory(c, line.doc_no, `${want} pcs of DS ${target.ds_no} allocated by hand`, 'dsAllocated', null, `${target.ds_no} x ${want}`);
    await recomputeAfter(c, 'ds-allocate');
    return c.json({ ok: true, dsNo: target.ds_no, qty: want });
  }
  if (view.status !== 'FREE' && !(view.status === 'MATCHED' && view.soItemId === soItemId)) {
    return c.json({ error: 'not_free', message: `${tag.ds_no} is ${view.status}${view.soDocNo ? ` (${view.soDocNo})` : ''}. Only a FREE piece can be allocated.` }, 409);
  }
  const wantsSplit = Number(tag.set_size) > 1 && body.split === true;
  if (wantsSplit && c.get('dsMayTransfer') !== true) return c.json(TRANSFER_REFUSAL, 403);
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const user = c.get('user') as { id: string };
  const { data: won, error: upErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
    .update({ so_item_id: soItemId, allocated_at: new Date().toISOString(), allocated_by: user.id })
    .eq('id', tag.id).eq('status', 'ACTIVE').is('so_item_id', null).select('id').maybeSingle();
  if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  if (!won) return c.json({ error: 'changed_meanwhile', message: `${tag.ds_no} was allocated or voided a moment ago. Open it again.` }, 409);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: `Allocated by hand to ${line.doc_no}`, fieldChanges: compactChanges([fieldChange('allocatedTo', null, line.doc_no)]),
  });
  await soHistory(c, line.doc_no, `DS ${tag.ds_no} allocated by hand`, 'dsAllocated', null, tag.ds_no);
  const split = wantsSplit ? await splitSet(c, co.companyId, tag, line.doc_no, view.warehouseId) : null;
  await recomputeAfter(c, 'ds-allocate');
  if (split instanceof Error) return c.json({ ok: true, splitError: split.message });
  return c.json({ ok: true, split });
});

/** The SO's own history line for a DS hand allocation or release (owner 2026-12-16, records D4). */
async function soHistory(c: Context<{ Bindings: Env; Variables: Variables }>, docNo: string, note: string, field: string, from: string | null, to: string | null): Promise<void> {
  const user = c.get('user') as { id?: string } | undefined;
  await recordSoAudit(c.get('supabase'), {
    docNo, action: 'UPDATE_LINE', actorId: user?.id ?? null, actorName: c.get('houzsUser')?.name ?? null,
    fieldChanges: [{ field, from, to }], source: 'dead-stock', note,
  });
}

deadStock.post('/tags/:dsNo/release', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  if (!tag.so_item_id) return c.json({ ok: true, alreadyReleased: true });
  const db = scmDb(c);
  const { data: lineRow, error: lnErr } = await db.from('mfg_sales_order_items', companyIdScope(co.companyId)).select('doc_no').eq('id', tag.so_item_id).maybeSingle();
  if (lnErr) return c.json({ error: 'load_failed', reason: lnErr.message }, 500);
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const { error } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
    .update({ so_item_id: null, allocated_at: null, allocated_by: null }).eq('id', tag.id);
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  const docNo = (lineRow as { doc_no?: string } | null)?.doc_no ?? tag.so_item_id;
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: `Released from ${docNo}`, fieldChanges: compactChanges([fieldChange('allocatedTo', docNo, null)]),
  });
  if (lineRow) await soHistory(c, docNo, `DS ${tag.ds_no} released back to dead stock`, 'dsAllocated', tag.ds_no, null);
  await recomputeAfter(c, 'ds-release');
  return c.json({ ok: true });
});

deadStock.post('/tags/:dsNo/condition', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { condition?: unknown; note?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!isDsCondition(body.condition)) return c.json({ error: 'bad_condition', message: 'Pick GOOD, MINOR_DEFECT or DAMAGED.' }, 400);
  const next = body.condition;
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  if (tag.condition === next) return c.json({ ok: true, unchanged: true });
  const db = scmDb(c);
  if (next === 'DAMAGED') {
    const out = await loadViews(db, co.companyId, [tag], false);
    if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
    if (out.views[0]!.matchedBy === 'hand') return c.json({ error: 'allocated', message: `${tag.ds_no} is allocated to ${out.views[0]!.soDocNo ?? 'an order'} by hand. Release it first.` }, 409);
  }
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const { error } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).update({ condition: next }).eq('id', tag.id);
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: note ? `Condition: ${note}` : undefined, fieldChanges: compactChanges([fieldChange('condition', tag.condition, next)]),
  });
  await recomputeAfter(c, 'ds-condition');
  return c.json({ ok: true });
});

deadStock.post('/tags/:dsNo/return-to-supplier', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const out = await loadViews(db, co.companyId, [tag], false);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const view = out.views[0]!;
  if (view.returnBlock || !view.returnPo || !view.warehouseId) return c.json({ error: 'cannot_return', message: `${tag.ds_no}: ${view.returnBlock ?? 'not in stock.'}` }, 409);
  if (view.onHand > 1) {
    return c.json({ error: 'bulk_return_unsupported', message: `${tag.ds_no} holds ${view.onHand} pcs. Return to supplier takes the number off one piece only, which would leave the other ${view.onHand - 1} on a voided number, so it is refused for a DS number holding more than one piece.` }, 409);
  }
  const res = await createStockTransfer(c, {
    fromWarehouseId: view.warehouseId, toWarehouseId: view.warehouseId,
    notes: `${tag.ds_no} back to ${view.returnPo.poNo} for a purchase return`,
    items: [{ unDs: true, itemCode: tag.item_code, productName: tag.product_name, variantKey: tag.variant_key, qty: 1, batchNo: tag.ds_no, relabelTo: view.returnPo.poNo, rackId: view.rackId }],
  });
  if (res.status !== 201) return c.json(res.body, res.status);
  const { error } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
    .update({ status: 'VOID', void_reason: `Back to ${view.returnPo.poNo} for a purchase return`, voided_at: new Date().toISOString() }).eq('id', tag.id);
  if (error) return c.json({ error: 'void_failed', reason: error.message }, 500);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: `Returned to supplier: DS number taken off, piece back on ${view.returnPo.poNo}`, fieldChanges: compactChanges([fieldChange('status', 'ACTIVE', 'VOID')]),
  });
  return c.json({ ok: true, poId: view.returnPo.id, poNo: view.returnPo.poNo, transfer: res.body });
});

/**
 * Owner 2026-12-16: an order that takes only some compartments of a DS sofa set splits it. The
 * taken compartment keeps the number; the compartments the order does not want get a new DS
 * number (one number between them) through a relabel stock transfer, and their old tags are voided.
 */
async function splitSet(c: Ctx, companyId: number, tag: TagRow, docNo: string, warehouseId: string | null): Promise<{ newDsNo: string; transferNo: string } | null | Error> {
  const db = scmDb(c);
  const { data: mateRows, error } = await db.from('dead_stock_tags', companyIdScope(companyId)).select(TAG_COLS)
    .eq('ds_no', tag.ds_no).eq('status', 'ACTIVE').neq('id', tag.id);
  if (error) return new Error(error.message);
  const mates = mateRows as unknown as TagRow[];
  const { data: orderLines, error: olErr } = await db.from('mfg_sales_order_items', companyIdScope(companyId)).select('item_code, cancelled').eq('doc_no', docNo);
  if (olErr) return new Error(olErr.message);
  const wanted = new Set((orderLines as Array<{ item_code: string | null; cancelled: boolean | null }>).filter((l) => !l.cancelled && l.item_code).map((l) => l.item_code as string));
  const leave = new Set(matesLeftBehind(mates, wanted).map((m) => m.item_code));
  const left = mates.filter((m) => leave.has(m.item_code));
  if (!left.length || !warehouseId) return null;
  const res = await createStockTransfer(c, {
    fromWarehouseId: warehouseId, toWarehouseId: warehouseId, needsDelivery: false,
    notes: `Split ${tag.ds_no}: ${tag.item_code} went to ${docNo}`,
    items: left.map((m) => ({ itemCode: m.item_code, productName: m.product_name, variantKey: m.variant_key, qty: 1, batchNo: tag.ds_no, splitFrom: tag.ds_no, giveDs: true, rackId: m.rack_id, ...(left.length > 1 ? { setGroup: 'split' } : {}) })),
  });
  if (res.status !== 201) return new Error(String((res.body as { message?: string; error?: string }).message ?? (res.body as { error?: string }).error ?? 'split transfer failed'));
  const newDsNo = String(((res.body as { dsNumbers?: string[] }).dsNumbers ?? [])[0] ?? '');
  const now = new Date().toISOString();
  const { error: vErr } = await db.from('dead_stock_tags', companyIdScope(companyId))
    .update({ status: 'VOID', void_reason: `Split from ${tag.ds_no}: renumbered ${newDsNo}`, voided_at: now }).in('id', left.map((m) => m.id));
  if (vErr) return new Error(vErr.message);
  const stays = mates.length - left.length + 1;
  const { error: kErr } = await db.from('dead_stock_tags', companyIdScope(companyId)).update({ set_size: stays }).eq('ds_no', tag.ds_no).eq('status', 'ACTIVE');
  if (kErr) return new Error(kErr.message);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId,
    note: `Set split for ${docNo}: ${left.map((m) => m.item_code).join(' + ')} renumbered ${newDsNo} (${String((res.body as { transferNo?: string }).transferNo ?? '')})`,
    fieldChanges: compactChanges([fieldChange('setSize', String(tag.set_size), String(stays))]),
  });
  return { newDsNo, transferNo: String((res.body as { transferNo?: string }).transferNo ?? '') };
}

async function recomputeAfter(c: Ctx, reason: string): Promise<void> {
  try {
    const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
    await recomputeAllocationAfterSave(scmDb(c).unscoped('library hand-off: the B2C allocation walker is a system-wide recompute across both companies by design'), reason);
  } catch (e) {
    // eslint-disable-next-line no-console -- a failed recompute must not fail the write; the log is the trace
    console.error(`[so-allocation] ${reason} failed:`, e);
  }
}
