// ----------------------------------------------------------------------------
// /inventory/adjustments — the manual stock ADJUSTMENT document, split OFF the
// Inventory page's permission.
//
// WHY its own router: a stock adjustment changes inventory VALUATION, so the
// owner wants adjusting gated on a separate, more-sensitive permission than
// merely VIEWING the stock listing (owner 2026-07-18: viewing inventory and
// adjusting stock must be TWO separable permissions). Viewing the Inventory page
// (stock card / listing / warehouses / racks) stays on `scm.warehouse.inventory`;
// everything here is gated on `scm.warehouse.adjustments`.
//
// WHY a dedicated sub-mount rather than a second guard on /inventory/*: Hono
// runs ALL middleware whose pattern matches, so layering a second guard on top
// of the broad `/inventory/*` one would require inventory AND adjustments.
// Mounted at `/inventory/adjustments/*` BEFORE the broad guard (scm/index.ts),
// this router answers first and the broad guard is never reached. The reads the
// adjustment FORM needs (warehouses, buckets, breakdown) stay on /inventory.
//
// THE DOCUMENT (BUG-66, 2026-10-07). An adjustment used to be nothing but its
// movement rows — no number, no page, no edit. It is now a numbered header
// (`<prefix>SA-YYMM-NNN`, scm.stock_adjustments) holding its CURRENT lines
// (scm.stock_adjustment_lines), and every movement it writes carries
// source_doc_type 'ADJUSTMENT' + source_doc_id = header id. The lines are what
// the document says now; the movements are the ledger and keep every step.
//
//   GET    /       documents, newest first, with their lines
//   GET    /:id    one document
//   POST   /       create + post (one warehouse, 1..N lines)
//   PATCH  /:id    notes and/or a full replace of the lines
//   GET    /:id/cancel-preview, POST /:id/cancel, POST /:id/reopen  (stock-adjustment-cancel.ts)
//
// EDIT writes one signed ADJUSTMENT per (item, variant, batch) bucket whose net
// changed (new net - what the document already moved), naming the movements
// it undoes (owner decision 2026-12-02, 4A), not a reverse-all +
// re-post: the trigger never sees an intermediate state, and a bucket the edit
// did not touch gets no movement. A bucket that would take out more than it
// holds is refused before anything is written.
// ----------------------------------------------------------------------------

import { stampDocBatch, stampsDocBatch } from '../lib/stock-source-doc';
import { asPoolBuckets, poolOpenQty, splitPoolDraw, type PoolLot } from '../lib/stock-adjustment-pool';
import { Hono, type Context } from 'hono';
import { resolveForcedUnitCostSen, type LotCostRow } from '../shared';
import { supabaseAuth } from '../middleware/auth';
import { recomputeAllocationAfterSave } from '../lib/stock-allocation-job';
import { reconcileUncostedAfterIn } from '../lib/oversell-retrocost';
import { activeCompanyId, requireActiveCompanyId, companyDocPrefix, docPrefixForCode, BASE_COMPANY_CODE, MIRRORED_COMPANY_CODE, NOT_THIS_COMPANY } from '../lib/companyScope';
import { resolveIncreaseKeys } from '../lib/stock-bucket-key';
import { adjustmentPoBatchError, loadPoLinesByNumber } from '../lib/adjustment-po-receipts';
import { assertWarehouseInCompany } from '../lib/ref-in-company';
import { recordEntityAudit, compactChanges, fieldChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { resolveCallerStaffId } from '../lib/salesScope';
import { scmDb, companyScope, CENTRALISED, type ScopedDb } from '../lib/scopedDb';
import { mintMonthlyDocNo, insertWithDocNoRetry, docMonthTag } from '../lib/doc-no';
import { paginateAll, chunkIn } from '../lib/paginate-all';
import { mytDayWindow } from '../lib/my-time';
import { linesUnreadableBody } from '../lib/failed-read-refusal';
import { noWriteUntilMarked, writesFromHere } from '../lib/no-write-refusal';
import { validateItemCodes } from '../lib/validate-item-codes';
import {
  linesFromBody,
  parseAdjustmentLines,
  foreignBatchError,
  bucketDeltas,
  bucketKeyOf,
  bucketLabel,
  writtenOffUnitCostSen,
  type AdjustmentLine,
  type Bucket,
  type BucketDelta,
} from '../lib/stock-adjustment-doc';
import { adjustmentDeltaRows, ownLotsLeft, ownLotShortMessage } from '../lib/adjustment-reversal';
import type { DocMove } from '../lib/reversal-pairing';
import { syncDocRacks, syncDocRackTakeOff, racksNotInWarehouse, RACK_REASONS } from '../lib/doc-rack-sync';
import { heldGoods, heldOrderOf, type HeldGoods } from '../lib/ds-held-goods';
import { isDsBatch, mintDsNumbers, insertDsTags, voidDsTagsOf, syncDsTagQty, dsHeldRefusal, planDsSlots, isBulkDsCategory, loadDsCategories } from '../lib/dead-stock-tags';
import { cancelPreviewHandler, cancelAdjustmentHandler, reopenAdjustmentHandler } from './stock-adjustment-cancel';
import type { Env, Variables } from '../env';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export const inventoryAdjustments = new Hono<{ Bindings: Env; Variables: Variables }>();
inventoryAdjustments.use('*', supabaseAuth);

const HEADER = 'id, adjustment_no, warehouse_id, notes, created_by, created_at, updated_at, source_stock_take_id, status, cancelled_at, cancelled_by, cancel_reason';
const LINE =
  'id, stock_adjustment_id, line_no, item_code, product_name, item_group, variants, description2, ' +
  'variant_key, batch_no, qty, reason_code, notes, rack_id';

const AUDIT_CLIENT = 'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId';

const nextAdjustmentNo = (db: ScopedDb, c: Ctx): Promise<string> =>
  mintMonthlyDocNo(db.unscoped(
    'library hand-off: mintMonthlyDocNo partitions by the per-company DOC-NUMBER PREFIX, not by a predicate — its .like() for HC-SA-2610-% never matches another company\'s numbers',
  ), 'stock_adjustments', 'adjustment_no', `${companyDocPrefix(c)}SA-${docMonthTag(null)}`);

type PoolingOwnDocNoOrExactBuckets = string | null | false;
export type Pooling = PoolingOwnDocNoOrExactBuckets;

async function poolLots(db: ScopedDb, c: Ctx, warehouseId: string, b: Bucket): Promise<PoolLot[]> {
  const { data, error } = await db.from('v_inventory_lots_open', companyScope(c))
    .select('id, batch_no, qty_remaining, received_at')
    .eq('warehouse_id', warehouseId)
    .eq('item_code', b.item_code)
    .eq('variant_key', b.variant_key);
  if (error) throw new Error(error.message);
  return data as PoolLot[];
}

async function openQty(db: ScopedDb, c: Ctx, warehouseId: string, b: Bucket, pooling: Pooling): Promise<number> {
  if (b.batch_no == null && pooling !== false) return poolOpenQty(await poolLots(db, c, warehouseId, b), pooling);
  let q = db.from('v_inventory_lots_open', companyScope(c))
    .select('qty_remaining')
    .eq('warehouse_id', warehouseId)
    .eq('item_code', b.item_code)
    .eq('variant_key', b.variant_key);
  q = b.batch_no == null ? q.is('batch_no', null) : q.eq('batch_no', b.batch_no);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data as Array<{ qty_remaining: number | null }>).reduce((s, l) => s + Number(l.qty_remaining ?? 0), 0);
}

export async function shortages(db: ScopedDb, c: Ctx, warehouseId: string, deltas: readonly BucketDelta[], pooling: Pooling): Promise<string[]> {
  const out: string[] = [];
  for (const d of deltas) {
    if (d.delta >= 0) continue;
    // eslint-disable-next-line no-await-in-loop -- a handful of buckets per document; sequential keeps the subrequest count flat
    const open = await openQty(db, c, warehouseId, d.bucket, pooling);
    if (-d.delta > open) out.push(`${bucketLabel(d.bucket)}: only ${open} on hand, this takes out ${-d.delta}`);
  }
  return out;
}

export async function splitPooled(db: ScopedDb, c: Ctx, warehouseId: string, rows: MovementRow[], pooling: Pooling): Promise<MovementRow[]> {
  if (pooling === false) return rows;
  const out: MovementRow[] = [];
  for (const r of rows) {
    if (r.qty >= 0 || r.batch_no != null || r.reverses_movement_id) { out.push(r); continue; }
    // eslint-disable-next-line no-await-in-loop -- one read per no-batch write-off line
    const lots = await poolLots(db, c, warehouseId, { item_code: r.item_code, variant_key: r.variant_key, batch_no: null });
    for (const d of splitPoolDraw(lots, -r.qty, pooling)) out.push({ ...r, batch_no: d.batch_no, qty: -d.qty });
  }
  return out;
}

/** The cost found stock enters at. Never 0 (audit R3): the operator's figure,
    else what this document wrote the same bucket off at, else the bucket's
    known lot cost. null = nothing to go on, so the caller refuses. */
export async function increaseCostSen(
  db: ScopedDb, c: Ctx, warehouseId: string, b: Bucket, preferredSen: number,
): Promise<number | null | Error> {
  const { data: lots, error } = await db.from('inventory_lots', companyScope(c))
    .select('unit_cost_sen, qty_remaining, source_doc_type, received_at')
    .eq('warehouse_id', warehouseId)
    .eq('item_code', b.item_code)
    .eq('variant_key', b.variant_key);
  if (error) return new Error(error.message);
  const forced = resolveForcedUnitCostSen({ operatorCostSen: preferredSen, lots: (lots ?? []) as LotCostRow[] });
  return forced.ok ? forced.unitCostSen : null;
}

const costRequired = (b: Bucket) => ({
  error: 'cost_required',
  message: `${bucketLabel(b)} has no known cost yet. Enter the unit cost for the found stock so it is not added at RM0.`,
});

export async function performerStaffId(c: Ctx & { get(k: 'houzsUser'): unknown; get(k: 'supabase'): unknown; get(k: 'user'): unknown }): Promise<string> {
  let staffId: string | null = null;
  try {
    staffId = await resolveCallerStaffId(c.get('supabase'), (c.get('houzsUser') as { id?: number } | null)?.id ?? null);
  } catch { }
  return staffId ?? (c.get('user') as { id: string }).id;
}

export type MovementRow = Record<string, unknown> & {
  movement_type: 'ADJUSTMENT'; warehouse_id: string; item_code: string; variant_key: string; qty: number;
  batch_no: string | null; reverses_movement_id?: string | null;
};

async function lineRefusal(c: Ctx, companyId: number, warehouseId: string, lines: readonly AdjustmentLine[]): Promise<{ error: string; message: string } | null> {
  const foreign = foreignBatchError(lines, companyDocPrefix(c), [BASE_COMPANY_CODE, MIRRORED_COMPANY_CODE].map(docPrefixForCode));
  if (foreign) return { error: 'batch_other_company', message: foreign };
  const increaseBatches = lines.filter((l) => l.qty > 0 && l.batch_no).map((l) => l.batch_no as string);
  const poLines = await loadPoLinesByNumber(c.get('supabase'), companyId, increaseBatches);
  if (poLines instanceof Error) return { error: 'batch_check_failed', message: `Could not check the batch numbers: ${poLines.message}` };
  const poBad = adjustmentPoBatchError(lines, companyDocPrefix(c), poLines);
  if (poBad) return { error: 'batch_po_mismatch', message: poBad };
  const bad = await racksNotInWarehouse(c.get('supabase'), companyId, warehouseId, lines.map((l) => l.rack_id));
  if (bad instanceof Error) return { error: 'rack_check_failed', message: `Could not check the racks: ${bad.message}` };
  return bad.length > 0 ? { error: 'rack_not_in_warehouse', message: 'A line names a rack that is not in this warehouse. Pick the rack again.' } : null;
}

/** Review of #6222: increase lines go onto their rack; decrease lines (write-offs) come off the
    racks holding that item+variant in the warehouse, the line's rack if it names
    one. Answers the rack failures for the response's `rackErrors`. */
export async function syncAdjustmentRacks(c: Ctx, companyId: number, adjustmentNo: string, warehouseId: string, lines: readonly AdjustmentLine[], performedBy: string): Promise<string[]> {
  const sb = c.get('supabase');
  const placed = await syncDocRacks(sb, {
    companyId, docNo: adjustmentNo, performedBy,
    placedReason: RACK_REASONS.adjustment.placed, removedReason: RACK_REASONS.adjustment.removed,
    wanted: lines.filter((l) => l.qty > 0 && l.rack_id).map((l) => ({
      rack_id: l.rack_id as string, item_code: l.item_code, variant_key: l.variant_key, product_name: l.product_name, qty: l.qty, warehouse_id: warehouseId,
    })),
  });
  const writtenOff = await syncDocRackTakeOff(sb, {
    companyId, docNo: adjustmentNo, performedBy, warehouseId,
    outReason: RACK_REASONS.adjustmentOut.out, backReason: RACK_REASONS.adjustmentOut.back,
    wanted: lines.filter((l) => l.qty < 0).map((l) => ({
      item_code: l.item_code, variant_key: l.variant_key, product_name: l.product_name, qty: -l.qty, rack_id: l.rack_id,
    })),
  });
  const errors = [placed.error, writtenOff.error].filter((e): e is string => !!e).map((e) => `Racks of ${adjustmentNo} not updated: ${e}`);
  /* eslint-disable-next-line no-console -- the response carries it too; the log keeps a trace */
  if (errors.length) console.error(`[adj-rack] ${adjustmentNo}:`, errors.join('; '));
  return errors;
}

/** A line ticked "Give DS number" gets its batch (the DS number) from the
 *  system, so the sofa "needs a Batch Number" check does not apply to it. */
export function exemptDsBatchCheck(raw: unknown[], lines: AdjustmentLine[]): void {
  for (const l of lines) {
    if ((raw[l.line_no - 1] as { giveDs?: unknown } | undefined)?.giveDs !== true) continue;
    l.increase_errors = l.increase_errors.filter((e) => !/Batch Number/.test(e));
  }
}

const dsMeta = new WeakMap<AdjustmentLine, { source: string | null; seq: number; size: number; qty: number }>();

const rawOf = (raw: unknown[], l: AdjustmentLine) => (raw[l.line_no - 1] ?? {}) as { giveDs?: unknown; setGroup?: unknown; sourceBatchNo?: unknown };
const textOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Owner 2026-12-15: an increase line ticked "Give DS number" becomes one line
    per piece, each brought in under its DS number as its batch. Lines sharing a
    setGroup are one sofa set and share one number per set (owner 2026-12-16);
    sourceBatchNo (the PO / PCO the goods came from) is kept for the tag. */
async function expandDsLines(c: Ctx, companyId: number, raw: unknown[], lines: AdjustmentLine[]): Promise<AdjustmentLine[] | { error: string; message: string; soDocNo?: string }> {
  const wants = lines.filter((l) => rawOf(raw, l).giveDs === true);
  if (wants.length === 0) return lines;
  const bad = wants.find((l) => l.qty <= 0);
  if (bad) return { error: 'ds_on_write_off', message: `${bad.item_code}: a DS number is given to stock coming in, not to a write-off line.` };
  let held: HeldGoods;
  try {
    held = await heldGoods(c.get('supabase'), c, companyId, wants.map((l) => textOrNull(rawOf(raw, l).sourceBatchNo)));
  } catch (e) {
    return { error: 'ds_check_failed', message: e instanceof Error ? e.message : String(e) };
  }
  for (const l of wants) {
    const by = heldOrderOf(held, l.item_code, [textOrNull(rawOf(raw, l).sourceBatchNo)]);
    if (by) return { error: 'ds_held_by_order', soDocNo: by.soDocNo, message: `${l.item_code}: ${by.batchNo} is held by ${by.soDocNo}. Goods an order stands on cannot get a DS number.` };
  }
  let cats: Map<string, string | null>;
  try {
    cats = await loadDsCategories(c.get('supabase'), companyId, wants.map((l) => l.item_code));
  } catch (e) {
    return { error: 'ds_check_failed', message: e instanceof Error ? e.message : String(e) };
  }
  const bulk = wants.map((l) => isBulkDsCategory(cats.get(l.item_code)));
  const plan = planDsSlots(wants.map((l, k) => ({ group: bulk[k] ? null : textOrNull(rawOf(raw, l).setGroup), key: l.item_code, qty: bulk[k] ? 1 : l.qty })));
  let minted: string[];
  try {
    minted = await mintDsNumbers(c.get('supabase'), companyId, companyDocPrefix(c), plan.count);
  } catch (e) {
    return { error: 'ds_number_failed', message: e instanceof Error ? e.message : String(e) };
  }
  const out: AdjustmentLine[] = [];
  for (const l of lines) {
    const w = wants.indexOf(l);
    if (w < 0) { out.push(l); continue; }
    const source = textOrNull(rawOf(raw, l).sourceBatchNo);
    for (const u of plan.units[w]!) {
      const piece = { ...l, qty: bulk[w] ? l.qty : 1, batch_no: minted[u.slot]!, increase_errors: [...l.increase_errors] };
      dsMeta.set(piece, { source, seq: u.seq, size: u.size, qty: piece.qty });
      out.push(piece);
    }
  }
  return out.map((l, i) => {
    const m = dsMeta.get(l);
    const n = { ...l, line_no: i + 1 };
    if (m) dsMeta.set(n, m);
    return n;
  });
}

/** Owner 2026-12-15 (re-key a variant): an increase line with no cost typed, in a
    document that also writes off the same item, comes in at what the write-off
    takes out (its oldest open lots), so the stock value carries over. */
async function carryWriteOffCost(db: ScopedDb, c: Ctx, warehouseId: string, lines: AdjustmentLine[]): Promise<void> {
  for (const inc of lines) {
    if (inc.qty <= 0 || (inc.unit_cost_sen ?? 0) > 0) continue;
    const outs = lines.filter((o) => o.qty < 0 && o.item_code === inc.item_code);
    let qty = 0;
    let sen = 0;
    for (const o of outs) {
      // eslint-disable-next-line no-await-in-loop -- one read per write-off line of the same item, a handful per document
      const { data, error } = await db.from('v_inventory_lots_open', companyScope(c))
        .select('batch_no, qty_remaining, unit_cost_sen, received_at')
        .eq('warehouse_id', warehouseId).eq('item_code', o.item_code).eq('variant_key', o.variant_key)
        .gt('qty_remaining', 0).order('received_at');
      if (error) continue;
      let left = -o.qty;
      for (const lot of data as Array<{ batch_no: string | null; qty_remaining: number; unit_cost_sen: number | null }>) {
        if (left <= 0) break;
        if (o.batch_no && lot.batch_no !== o.batch_no) continue;
        const take = Math.min(left, Number(lot.qty_remaining));
        qty += take;
        sen += take * Number(lot.unit_cost_sen ?? 0);
        left -= take;
      }
    }
    if (qty > 0 && sen > 0) inc.unit_cost_sen = Math.round(sen / qty);
  }
}

async function writeAdjustmentDsTags(c: Ctx, companyId: number, header: { id: string; adjustment_no: string }, warehouseId: string, lines: readonly AdjustmentLine[], dsBefore: ReadonlySet<string>): Promise<string | null> {
  const fresh = lines.filter((l) => l.qty > 0 && l.batch_no && isDsBatch(l.batch_no) && !dsBefore.has(l.batch_no));
  return insertDsTags(c.get('supabase'), fresh.map((l) => ({
    company_id: companyId, ds_no: l.batch_no as string, item_code: l.item_code, variant_key: l.variant_key, product_name: l.product_name,
    warehouse_id: warehouseId, rack_id: l.rack_id, source_batch_no: dsMeta.get(l)?.source ?? null, set_key: null,
    set_seq: dsMeta.get(l)?.seq ?? 1, set_size: dsMeta.get(l)?.size ?? 1, qty: l.qty,
    source_doc_type: 'ADJUSTMENT' as const, source_doc_id: header.id, source_doc_no: header.adjustment_no,
    created_by: (c.get('user') as { id?: string } | null)?.id ?? null,
  })));
}

const sameInstant = (a: string, b: string): boolean => a === b || Date.parse(a) === Date.parse(b);

const STALE_DOCUMENT = {
  error: 'stale_document',
  message: 'Someone else changed this stock adjustment after you opened it. Reload the page to see their changes, then make your edit again.',
} as const;

const notASku = (codes: string[]) => ({
  error: 'unknown_item_code',
  unknown: codes,
  message: codes.length === 1
    ? `${codes[0]} is not a SKU. Pick one from the list.`
    : `${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]} are not SKUs. Pick them from the list.`,
});

const lineSummary = (lines: ReadonlyArray<{ item_code: string; qty: number; reason_code: string | null }>) =>
  lines.map((l) => `${l.item_code} ${l.qty > 0 ? '+' : ''}${l.qty}${l.reason_code ? ` ${l.reason_code}` : ''}`).join('; ');

inventoryAdjustments.get('/', async (c) => {
  const db = scmDb(c);
  const warehouseId = c.req.query('warehouseId');
  const dateFrom = c.req.query('dateFrom');
  const dateTo = c.req.query('dateTo');
  const win = mytDayWindow(dateFrom, dateTo);
  if (!win) return c.json({ error: 'invalid_date', message: 'Dates must be YYYY-MM-DD.' }, 400);

  const { data, error } = await paginateAll((from, to) => {
    let q = db.from('stock_adjustments', companyScope(c))
      .select(HEADER)
      .order('created_at', { ascending: false });
    if (warehouseId) q = q.eq('warehouse_id', warehouseId);
    if (win.startUtc) q = q.gte('created_at', win.startUtc);
    if (win.endUtc) q = q.lt('created_at', win.endUtc);
    return q.range(from, to);
  });
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const headers = (data ?? []) as unknown as Array<Record<string, unknown> & { id: string }>;

  const ids = headers.map((h) => h.id);
  const { data: lineRows, error: lErr } = await chunkIn<Record<string, unknown>>(ids, (batch, from, to) => db
    .from('stock_adjustment_lines', CENTRALISED(
      'read only for ids the company-scoped header list above returned',
    ))
    .select(LINE)
    .in('stock_adjustment_id', batch)
    .order('line_no')
    .range(from, to) as unknown as PromiseLike<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>);
  if (lErr) return c.json({ error: 'load_failed', reason: lErr.message }, 500);
  const byDoc = new Map<string, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const k = String(l.stock_adjustment_id);
    const list = byDoc.get(k) ?? [];
    list.push(l);
    byDoc.set(k, list);
  }

  return c.json({ adjustments: headers.map((h) => ({ ...h, lines: byDoc.get(h.id) ?? [] })) });
});

inventoryAdjustments.get('/:id/cancel-preview', cancelPreviewHandler);
inventoryAdjustments.post('/:id/cancel', cancelAdjustmentHandler);
inventoryAdjustments.post('/:id/reopen', reopenAdjustmentHandler);

inventoryAdjustments.get('/:id', async (c) => {
  const db = scmDb(c);
  const id = c.req.param('id');
  const { data: header, error } = await db.from('stock_adjustments', companyScope(c))
    .select(HEADER).eq('id', id).maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  if (!header) return c.json(NOT_THIS_COMPANY, 404);
  const { data: lines, error: lErr } = await db.from('stock_adjustment_lines', CENTRALISED(
    'the company-scoped header read above is the gate; these are that document\'s own lines',
  )).select(LINE).eq('stock_adjustment_id', id).order('line_no');
  if (lErr) return c.json({ error: 'load_failed', reason: lErr.message }, 500);
  return c.json({ adjustment: { ...(header as Record<string, unknown>), lines } });
});

/** PURE. The DS numbers (with item) an adjustment's lines touch, once each. */
export function dsPairsOf(lines: ReadonlyArray<{ item_code: string; batch_no: string | null }>): Array<{ dsNo: string; itemCode: string }> {
  const seen = new Map<string, { dsNo: string; itemCode: string }>();
  for (const l of lines) if (l.batch_no && isDsBatch(l.batch_no)) seen.set(`${l.batch_no}\u0000${l.item_code}`, { dsNo: l.batch_no, itemCode: l.item_code });
  return [...seen.values()];
}

inventoryAdjustments.post('/', noWriteUntilMarked, async (c) => {
  const db = scmDb(c);
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }

  const warehouseId = String(body.warehouseId ?? '');
  const raw = linesFromBody(body);
  if (!warehouseId || !raw) return c.json({ error: 'warehouse_and_product_required' }, 400);
  const parsed = parseAdjustmentLines(raw);
  if (!parsed.ok) return c.json({ error: parsed.error, message: parsed.message }, 400);
  exemptDsBatchCheck(raw, parsed.lines);
  const incomplete = parsed.lines.find((l) => l.increase_errors.length > 0);
  if (incomplete) {
    return c.json({ error: 'adjustment_incomplete', message: `${incomplete.item_code}: ${incomplete.increase_errors.join(' ')}` }, 422);
  }

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const whCheck = await assertWarehouseInCompany(c.get('supabase'), warehouseId, co.companyId);
  if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  const skuCheck = await validateItemCodes(c.get('supabase'), parsed.lines.map((l) => l.item_code), co.companyId);
  if (!skuCheck.ok) return c.json(notASku(skuCheck.unknown), 400);
  await resolveIncreaseKeys(c.get('supabase'), co.companyId, warehouseId, parsed.lines);
  const typedDs = parsed.lines.find((l) => l.qty > 0 && isDsBatch(l.batch_no));
  if (typedDs) return c.json({ error: 'ds_typed', message: `${typedDs.item_code}: DS numbers are given by the system. Clear the batch and tick Give DS number.` }, 400);
  const lineBad = await lineRefusal(c, co.companyId, warehouseId, parsed.lines);
  if (lineBad) return c.json(lineBad, 400);
  const dsHeld = await dsHeldRefusal(db.unscoped('library hand-off: dsHeldRefusal filters every read by the companyId passed beside it'), co.companyId, parsed.lines.filter((l) => l.qty < 0).map((l) => l.batch_no ?? ''));
  if (dsHeld) return c.json({ error: 'ds_held', message: dsHeld }, 409);
  await carryWriteOffCost(db, c, warehouseId, parsed.lines);
  const expanded = await expandDsLines(c, co.companyId, raw, parsed.lines);
  if (!Array.isArray(expanded)) return c.json(expanded, 400);
  const lines = expanded;

  const pooling: Pooling = stampsDocBatch(co.companyId) ? null : false;
  const deltas = bucketDeltas([], lines);
  try {
    const short = await shortages(db, c, warehouseId, deltas, pooling);
    if (short.length) return c.json({ error: 'insufficient_bucket', message: `Not enough stock — ${short.join('; ')}.` }, 422);
  } catch (e) {
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }

  const costs = new Map<number, number>();
  for (const l of lines) {
    if (l.qty < 0) continue;
    // eslint-disable-next-line no-await-in-loop -- one read per found-stock line
    const sen = await increaseCostSen(db, c, warehouseId, l, l.unit_cost_sen ?? 0);
    if (sen instanceof Error) return c.json(linesUnreadableBody('the stock cost history', 'adjusted', sen), 503);
    if (sen == null) return c.json(costRequired(l), 422);
    costs.set(l.line_no, sen);
  }

  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'INVENTORY_ADJUSTMENT', action: 'CREATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const performedBy = await performerStaffId(c);
  const notes = String(body.notes ?? '').trim() || null;

  writesFromHere(c);
  const { data: headerData, error: hErr } = await insertWithDocNoRetry<{ id: string; adjustment_no: string }>(
    () => nextAdjustmentNo(db, c),
    (adjustmentNo) => db.from('stock_adjustments', companyScope(c))
      .insert({ adjustment_no: adjustmentNo, warehouse_id: warehouseId, notes, created_by: performedBy })
      .select('id, adjustment_no').single(),
  );
  if (hErr || !headerData) return c.json({ error: 'insert_failed', reason: hErr?.message ?? 'no header' }, 500);
  const header = headerData as unknown as { id: string; adjustment_no: string };
  const dropHeader = () => db.from('stock_adjustments', CENTRALISED(
    'rollback of the header this handler inserted moments ago — a handler-minted id, not caller-supplied',
  )).delete().eq('id', header.id);

  stampDocBatch(lines, header.adjustment_no, [], co.companyId);
  const { error: lErr } = await db.from('stock_adjustment_lines', companyScope(c))
    .insert(lines.map((l) => lineRow(header.id, l, costs.get(l.line_no) ?? null)));
  if (lErr) {
    await dropHeader();
    return c.json({ error: 'lines_insert_failed', reason: lErr.message }, 500);
  }
  const tagErr = await writeAdjustmentDsTags(c, co.companyId, header, warehouseId, lines, new Set());
  if (tagErr) {
    await dropHeader();
    return c.json({ error: 'ds_tags_insert_failed', reason: tagErr }, 500);
  }
  const dropDsTags = () => voidDsTagsOf(c.get('supabase'), co.companyId, header.id, `Stock adjustment ${header.adjustment_no} was not saved`);

  const lineMovements: MovementRow[] = [...lines]
    .sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0))
    .map((l) => ({
      movement_type: 'ADJUSTMENT',
      warehouse_id: warehouseId,
      item_code: l.item_code,
      variant_key: l.variant_key,
      variants: l.variants,
      description2: l.description2,
      batch_no: l.batch_no,
      product_name: l.product_name,
      qty: l.qty,
      unit_cost_sen: l.qty > 0 ? costs.get(l.line_no) ?? 0 : 0,
      source_doc_type: 'ADJUSTMENT',
      source_doc_id: header.id,
      source_doc_no: header.adjustment_no,
      reason_code: l.reason_code,
      notes: l.notes,
      performed_by: performedBy,
    }));
  let movements: MovementRow[];
  try {
    movements = await splitPooled(db, c, warehouseId, lineMovements, pooling);
  } catch (e) {
    await dropDsTags();
    await dropHeader();
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
  const { error: mErr } = await db.from('inventory_movements', companyScope(c)).insert(movements);
  if (mErr) {
    await dropDsTags();
    await dropHeader();
    return c.json({ error: 'insert_failed', reason: mErr.message }, 500);
  }

  await reconcileUncostedAfterIn(c.get('supabase'), movements, performedBy);
  const rackErrors = await syncAdjustmentRacks(c, co.companyId, header.adjustment_no, warehouseId, lines, performedBy);

  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'INVENTORY_ADJUSTMENT',
    entityId: header.id,
    entityDocNo: header.adjustment_no,
    action: 'CREATE',
    actor: c.get('houzsUser'),
    companyId: co.companyId,
    fieldChanges: compactChanges([
      fieldChange('warehouseId', null, warehouseId),
      fieldChange('lines', null, lineSummary(lines)),
      fieldChange('lineCount', null, lines.length),
      fieldChange('netQty', null, lines.reduce((s, l) => s + l.qty, 0)),
      fieldChange('notes', null, notes),
      fieldChange('dsNumbers', null, lines.filter((l) => l.qty > 0 && isDsBatch(l.batch_no)).map((l) => l.batch_no).join(', ') || null),
    ]),
  });

  await syncDsTagQty(c.get('supabase'), co.companyId, dsPairsOf(lines));
  try { await recomputeAllocationAfterSave(c.get('supabase'), 'post-adjustment'); } catch { }
  return c.json({ id: header.id, adjustmentNo: header.adjustment_no, dsNumbers: [...new Set(lines.filter((l) => l.qty > 0 && isDsBatch(l.batch_no)).map((l) => l.batch_no))], rackErrors: rackErrors.length ? rackErrors : undefined }, 201);
});

function lineRow(docId: string, l: AdjustmentLine, costSen: number | null) {
  return {
    stock_adjustment_id: docId,
    line_no: l.line_no,
    item_code: l.item_code,
    product_name: l.product_name,
    item_group: l.item_group,
    variants: l.variants,
    description2: l.description2,
    variant_key: l.variant_key,
    batch_no: l.batch_no,
    qty: l.qty,
    unit_cost_sen: costSen ?? l.unit_cost_sen,
    reason_code: l.reason_code,
    notes: l.notes,
    rack_id: l.rack_id,
  };
}

inventoryAdjustments.patch('/:id', async (c) => {
  const db = scmDb(c);
  const id = c.req.param('id');
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }

  const hasNotes = Object.hasOwn(body, 'notes');
  const raw = Array.isArray(body.lines) ? body.lines : null;
  if (!hasNotes && !raw) return c.json({ error: 'nothing_to_update' }, 400);

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: headerData, error: hErr } = await db.from('stock_adjustments', companyScope(c))
    .select(HEADER).eq('id', id).maybeSingle();
  if (hErr) return c.json({ error: 'load_failed', reason: hErr.message }, 500);
  if (!headerData) return c.json(NOT_THIS_COMPANY, 404);
  /* A stock-take mirror adjustment (owner 2026-11-20) is a read-only RECORD of a
     count: its stock moved through the stock take, not here, so editing it would
     write movements against this document and double-move. Refuse — the stock
     take is where the count is corrected (undo it to unwind the variance). */
  if ((headerData as Record<string, unknown>).source_stock_take_id != null) {
    return c.json({ error: 'stock_take_adjustment_readonly', message: 'This adjustment was created by a stock take and cannot be edited here. Undo the stock take to unwind it.' }, 409);
  }
  if ((headerData as Record<string, unknown>).status === 'CANCELLED') {
    return c.json({ error: 'adjustment_cancelled', message: 'This adjustment is cancelled. Reopen it before editing.' }, 409);
  }
  const header = headerData as unknown as { id: string; adjustment_no: string; warehouse_id: string; notes: string | null; updated_at: string };
  const readVersion = header.updated_at;
  const opened = typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : null;
  if (opened && !sameInstant(opened, readVersion)) return c.json(STALE_DOCUMENT, 409);

  let lines: AdjustmentLine[] = [];
  let oldLines: Array<{ id: string; item_code: string; qty: number; reason_code: string | null; product_name: string | null; variants: Record<string, unknown> | null; description2: string | null }> = [];
  let deltas: BucketDelta[] = [];
  let moved: Array<DocMove & { batch_no: string | null; unit_cost_sen: number | null }> = [];
  let docMoves: DocMove[] = [];
  const costs = new Map<string, number>();
  let dsBefore: Set<string> = new Set();
  const pooling: Pooling = stampsDocBatch(co.companyId) ? header.adjustment_no : false;

  if (raw) {
    const parsed = parseAdjustmentLines(raw);
    if (!parsed.ok) return c.json({ error: parsed.error, message: parsed.message }, 400);
    exemptDsBatchCheck(raw, parsed.lines);
    const lineBad = await lineRefusal(c, co.companyId, header.warehouse_id, parsed.lines);
    if (lineBad) return c.json(lineBad, 400);
    const dsHeld = await dsHeldRefusal(db.unscoped('library hand-off: dsHeldRefusal filters every read by the companyId passed beside it'), co.companyId, parsed.lines.filter((l) => l.qty < 0).map((l) => l.batch_no ?? ''));
    if (dsHeld) return c.json({ error: 'ds_held', message: dsHeld }, 409);
    const { data: ownTags, error: tagReadErr } = await db.from('dead_stock_tags', companyScope(c)).select('ds_no').eq('source_doc_id', id);
    if (tagReadErr) return c.json({ error: 'load_failed', reason: tagReadErr.message }, 500);
    dsBefore = new Set((ownTags as Array<{ ds_no: string }>).map((t) => t.ds_no));
    const typedDs = parsed.lines.find((l) => l.qty > 0 && isDsBatch(l.batch_no) && !dsBefore.has(l.batch_no as string));
    if (typedDs) return c.json({ error: 'ds_typed', message: `${typedDs.item_code}: DS numbers are given by the system. Clear the batch and tick Give DS number.` }, 400);
    await carryWriteOffCost(db, c, header.warehouse_id, parsed.lines);
    const expanded = await expandDsLines(c, co.companyId, raw, parsed.lines);
    if (!Array.isArray(expanded)) return c.json(expanded, 400);
    lines = expanded;

    const { data: ol, error: olErr } = await db.from('stock_adjustment_lines', CENTRALISED(
      'the company-scoped header read above is the gate; these are that document\'s own lines',
    )).select('id, item_code, qty, reason_code, product_name, variants, description2').eq('stock_adjustment_id', id).order('line_no');
    if (olErr) return c.json({ error: 'load_failed', reason: olErr.message }, 500);
    oldLines = ol as unknown as typeof oldLines;
    const held = new Set(oldLines.map((l) => l.item_code));
    const skuCheck = await validateItemCodes(c.get('supabase'), parsed.lines.map((l) => l.item_code).filter((code) => !held.has(code)), co.companyId);
    if (!skuCheck.ok) return c.json(notASku(skuCheck.unknown), 400);

    const { data: mv, error: mvErr } = await db.from('inventory_movements', companyScope(c))
      .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, unit_cost_sen, created_at, reverses_movement_id')
      .eq('source_doc_type', 'ADJUSTMENT')
      .eq('source_doc_id', id);
    if (mvErr) return c.json({ error: 'load_failed', reason: mvErr.message }, 500);
    docMoves = mv as unknown as DocMove[];
    moved = pooling === false ? mv as unknown as typeof moved : asPoolBuckets(mv as unknown as typeof moved, pooling);

    stampDocBatch(lines, header.adjustment_no, moved, co.companyId);
    deltas = bucketDeltas(moved, lines);
    const changed = new Set(deltas.map((d) => bucketKeyOf(d.bucket)));
    const incomplete = lines.find((l) => l.increase_errors.length > 0 && changed.has(bucketKeyOf(l)));
    if (incomplete) {
      return c.json({ error: 'adjustment_incomplete', message: `${incomplete.item_code}: ${incomplete.increase_errors.join(' ')}` }, 422);
    }
    try {
      const short = await shortages(db, c, header.warehouse_id, deltas, pooling);
      if (short.length) return c.json({ error: 'insufficient_stock', message: `Not enough stock — ${short.join('; ')}.` }, 409);
    } catch (e) {
      return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
    }
    for (const d of deltas) {
      if (d.delta < 0) continue;
      const k = bucketKeyOf(d.bucket);
      const typed = lines.find((l) => bucketKeyOf(l) === k && (l.unit_cost_sen ?? 0) > 0)?.unit_cost_sen ?? 0;
      const preferred = typed || writtenOffUnitCostSen(moved, k);
      // eslint-disable-next-line no-await-in-loop -- one read per bucket that gains stock
      const sen = await increaseCostSen(db, c, header.warehouse_id, d.bucket, preferred);
      if (sen instanceof Error) return c.json(linesUnreadableBody('the stock cost history', 'adjusted', sen), 503);
      if (sen == null) return c.json(costRequired(d.bucket), 422);
      costs.set(k, sen);
    }
  }

  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'INVENTORY_ADJUSTMENT', entityId: id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const performedBy = await performerStaffId(c);
  const lotLeft = await ownLotsLeft(c.get('supabase'), co.companyId, docMoves);
  if (lotLeft instanceof Error) return c.json(linesUnreadableBody('the lots this adjustment created', 'edited', lotLeft), 503);
  const planned = adjustmentDeltaRows(deltas, (d, qty): MovementRow => {
    const k = bucketKeyOf(d.bucket);
    const src = lines.find((l) => bucketKeyOf(l) === k);
    return {
      movement_type: 'ADJUSTMENT',
      warehouse_id: header.warehouse_id,
      item_code: d.bucket.item_code,
      variant_key: d.bucket.variant_key,
      variants: src?.variants ?? null,
      description2: src?.description2 ?? null,
      batch_no: d.bucket.batch_no,
      product_name: src?.product_name ?? oldLines.find((o) => o.item_code === d.bucket.item_code)?.product_name ?? null,
      qty,
      unit_cost_sen: qty > 0 ? costs.get(k) ?? 0 : 0,
      source_doc_type: 'ADJUSTMENT',
      source_doc_id: header.id,
      source_doc_no: header.adjustment_no,
      reason_code: src?.reason_code ?? oldLines.find((o) => o.item_code === d.bucket.item_code)?.reason_code ?? null,
      notes: `Edited ${header.adjustment_no}: ${d.oldNet > 0 ? '+' : ''}${d.oldNet} -> ${d.newNet > 0 ? '+' : ''}${d.newNet}`,
      performed_by: performedBy,
    };
  }, docMoves, lotLeft);
  if (planned.short) return c.json({ error: 'goods_already_moved', message: ownLotShortMessage(planned.short, header.adjustment_no) }, 409);

  let movements: MovementRow[];
  try {
    movements = await splitPooled(db, c, header.warehouse_id, planned.rows, pooling);
  } catch (e) {
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }

  /* Compare-and-set on the version read above, before any movement: two saves of one version compute the same delta, and
     only the one that gets the row may post it. */
  const newNotes = hasNotes ? (String(body.notes ?? '').trim() || null) : header.notes;
  const savedAt = new Date().toISOString();
  const { data: claimed, error: claimErr } = await db.from('stock_adjustments', companyScope(c))
    .update({ notes: newNotes, updated_at: savedAt }).eq('id', id).eq('updated_at', readVersion).select('id').maybeSingle();
  if (claimErr) return c.json({ error: 'update_failed', reason: claimErr.message }, 500);
  if (!claimed) return c.json(STALE_DOCUMENT, 409);

  if (movements.length) {
    const { error: mErr } = await db.from('inventory_movements', companyScope(c)).insert(movements);
    if (mErr) {
      const { error: backErr } = await db.from('stock_adjustments', companyScope(c))
        .update({ notes: header.notes, updated_at: readVersion }).eq('id', id).eq('updated_at', savedAt);
      return c.json({ error: 'update_failed', reason: backErr ? `${mErr.message}; ${backErr.message}` : mErr.message }, 500);
    }
  }

  if (raw) {
    const costFor = (l: AdjustmentLine) => (l.qty > 0 ? costs.get(bucketKeyOf(l)) ?? null : null);
    const { error: insErr } = await db.from('stock_adjustment_lines', companyScope(c))
      .insert(lines.map((l) => lineRow(id, l, costFor(l))));
    if (insErr) return c.json({ error: 'lines_replace_failed', reason: insErr.message, stockMoved: movements.length > 0 }, 500);
    if (oldLines.length) {
      const { error: delErr } = await db.from('stock_adjustment_lines', CENTRALISED(
        'deleting this document\'s previous lines by the ids read above, after the company-scoped header gate',
      )).delete().in('id', oldLines.map((o) => o.id));
      if (delErr) return c.json({ error: 'lines_replace_failed', reason: delErr.message, stockMoved: movements.length > 0 }, 500);
    }
    const tagErr = await writeAdjustmentDsTags(c, co.companyId, header, header.warehouse_id, lines, dsBefore);
    if (tagErr) return c.json({ error: 'ds_tags_insert_failed', reason: tagErr, stockMoved: movements.length > 0 }, 500);
  }

  if (movements.length) await reconcileUncostedAfterIn(c.get('supabase'), movements, performedBy);
  const rackErrors = raw ? await syncAdjustmentRacks(c, co.companyId, header.adjustment_no, header.warehouse_id, lines, performedBy) : [];

  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'INVENTORY_ADJUSTMENT',
    entityId: id,
    entityDocNo: header.adjustment_no,
    action: 'UPDATE',
    actor: c.get('houzsUser'),
    companyId: co.companyId,
    note: movements.length
      ? `Stock corrected: ${deltas.map((d) => `${bucketLabel(d.bucket)} ${d.delta > 0 ? '+' : ''}${d.delta}`).join('; ')}`
      : undefined,
    fieldChanges: compactChanges([
      hasNotes ? fieldChange('notes', header.notes, newNotes) : null,
      ...(raw ? [
        fieldChange('lines', lineSummary(oldLines), lineSummary(lines)),
        fieldChange('lineCount', oldLines.length, lines.length),
        fieldChange('netQty', oldLines.reduce((s, l) => s + Number(l.qty), 0), lines.reduce((s, l) => s + l.qty, 0)),
      ] : []),
    ]),
  });

  await syncDsTagQty(c.get('supabase'), co.companyId, dsPairsOf(lines));
  if (movements.length) {
    try { await recomputeAllocationAfterSave(c.get('supabase'), 'post-adjustment-edit'); } catch { }
  }

  const { data: after } = await db.from('stock_adjustments', companyScope(c)).select(HEADER).eq('id', id).maybeSingle();
  return c.json({ adjustment: after, movedBuckets: deltas.length, rackErrors: rackErrors.length ? rackErrors : undefined });
});
