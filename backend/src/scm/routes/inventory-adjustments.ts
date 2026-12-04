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
//   POST   /:id/cancel  reverse every movement exactly; status CANCELLED
//
// EDIT writes one signed ADJUSTMENT per (item, variant, batch) bucket whose net
// changed (new net - what the document already moved), not a reverse-all +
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
import { activeCompanyId, requireActiveCompanyId, companyDocPrefix, NOT_THIS_COMPANY } from '../lib/companyScope';
import { resolveIncreaseKeys } from '../lib/stock-bucket-key';
import { assertWarehouseInCompany } from '../lib/ref-in-company';
import { recordEntityAudit, compactChanges, fieldChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { resolveCallerStaffId } from '../lib/salesScope';
import { scmDb, scmDbOn, companyScope, CENTRALISED, type ScopedDb } from '../lib/scopedDb';
import { mintMonthlyDocNo, insertWithDocNoRetry, docMonthTag } from '../lib/doc-no';
import { paginateAll, chunkIn } from '../lib/paginate-all';
import { mytDayWindow } from '../lib/my-time';
import { linesUnreadableBody } from '../lib/failed-read-refusal';
import {
  linesFromBody,
  parseAdjustmentLines,
  bucketDeltas,
  bucketKeyOf,
  bucketLabel,
  writtenOffUnitCostSen,
  type AdjustmentLine,
  type Bucket,
  type BucketDelta,
} from '../lib/stock-adjustment-doc';
import { syncDocRacks, syncDocRackTakeOff, racksNotInWarehouse, RACK_REASONS } from '../lib/doc-rack-sync';
import { adjustmentDeltaRows, ownLotsLeft, ownLotShortMessage } from '../lib/adjustment-reversal';
import { runScmPgCommand } from '../lib/pg-supabase-transaction';
import { reverseWouldGoNegativeBucketed, type DocMovement } from '../lib/stock-reverse-guard';
import type { DocMove } from '../lib/reversal-pairing';
import type { Env, Variables } from '../env';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export const inventoryAdjustments = new Hono<{ Bindings: Env; Variables: Variables }>();
inventoryAdjustments.use('*', supabaseAuth);

const HEADER = 'id, adjustment_no, warehouse_id, notes, created_by, created_at, updated_at, source_stock_take_id, status, cancelled_at';
const LINE =
  'id, stock_adjustment_id, line_no, item_code, product_name, item_group, variants, description2, ' +
  'variant_key, batch_no, qty, reason_code, notes, rack_id';

const AUDIT_CLIENT = 'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId';

const nextAdjustmentNo = (db: ScopedDb, c: Ctx): Promise<string> =>
  mintMonthlyDocNo(db.unscoped(
    'library hand-off: mintMonthlyDocNo partitions by the per-company DOC-NUMBER PREFIX, not by a predicate — its .like() for HC-SA-2610-% never matches another company\'s numbers',
  ), 'stock_adjustments', 'adjustment_no', `${companyDocPrefix(c)}SA-${docMonthTag(null)}`);

type PoolingOwnDocNoOrExactBuckets = string | null | false;
type Pooling = PoolingOwnDocNoOrExactBuckets;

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

async function shortages(db: ScopedDb, c: Ctx, warehouseId: string, deltas: readonly BucketDelta[], pooling: Pooling): Promise<string[]> {
  const out: string[] = [];
  for (const d of deltas) {
    if (d.delta >= 0) continue;
    // eslint-disable-next-line no-await-in-loop -- a handful of buckets per document; sequential keeps the subrequest count flat
    const open = await openQty(db, c, warehouseId, d.bucket, pooling);
    if (-d.delta > open) out.push(`${bucketLabel(d.bucket)}: only ${open} on hand, this takes out ${-d.delta}`);
  }
  return out;
}

async function splitPooled(db: ScopedDb, c: Ctx, warehouseId: string, rows: MovementRow[], pooling: Pooling): Promise<MovementRow[]> {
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

async function performerStaffId(c: Ctx & { get(k: 'houzsUser'): unknown; get(k: 'supabase'): unknown; get(k: 'user'): unknown }): Promise<string> {
  let staffId: string | null = null;
  try {
    staffId = await resolveCallerStaffId(c.get('supabase'), (c.get('houzsUser') as { id?: number } | null)?.id ?? null);
  } catch { }
  return staffId ?? (c.get('user') as { id: string }).id;
}

type MovementRow = Record<string, unknown> & {
  movement_type: 'ADJUSTMENT'; warehouse_id: string; item_code: string; variant_key: string; qty: number;
  batch_no: string | null; reverses_movement_id?: string | null;
};

async function rackRefusal(c: Ctx, companyId: number, warehouseId: string, lines: readonly AdjustmentLine[]): Promise<{ error: string; message: string } | null> {
  const bad = await racksNotInWarehouse(c.get('supabase'), companyId, warehouseId, lines.map((l) => l.rack_id));
  if (bad instanceof Error) return { error: 'rack_check_failed', message: `Could not check the racks: ${bad.message}` };
  return bad.length > 0 ? { error: 'rack_not_in_warehouse', message: 'A line names a rack that is not in this warehouse. Pick the rack again.' } : null;
}

/** Review of #6222: increase lines go onto their rack; decrease lines (write-offs) come off the
    racks holding that item+variant in the warehouse, the line's rack if it names
    one. Answers the rack failures for the response's `rackErrors`. */
async function syncAdjustmentRacks(c: Ctx, companyId: number, adjustmentNo: string, warehouseId: string, lines: readonly AdjustmentLine[], performedBy: string): Promise<string[]> {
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

inventoryAdjustments.post('/', async (c) => {
  const db = scmDb(c);
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }

  const warehouseId = String(body.warehouseId ?? '');
  const raw = linesFromBody(body);
  if (!warehouseId || !raw) return c.json({ error: 'warehouse_and_product_required' }, 400);
  const parsed = parseAdjustmentLines(raw);
  if (!parsed.ok) return c.json({ error: parsed.error, message: parsed.message }, 400);
  const lines = parsed.lines;
  const incomplete = lines.find((l) => l.increase_errors.length > 0);
  if (incomplete) {
    return c.json({ error: 'adjustment_incomplete', message: `${incomplete.item_code}: ${incomplete.increase_errors.join(' ')}` }, 422);
  }

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const whCheck = await assertWarehouseInCompany(c.get('supabase'), warehouseId, co.companyId);
  if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  await resolveIncreaseKeys(c.get('supabase'), co.companyId, warehouseId, lines);
  const rackBad = await rackRefusal(c, co.companyId, warehouseId, lines);
  if (rackBad) return c.json(rackBad, 400);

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
    await dropHeader();
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
  const { error: mErr } = await db.from('inventory_movements', companyScope(c)).insert(movements);
  if (mErr) {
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
    ]),
  });

  try { await recomputeAllocationAfterSave(c.get('supabase'), 'post-adjustment'); } catch { }
  return c.json({ id: header.id, adjustmentNo: header.adjustment_no, rackErrors: rackErrors.length ? rackErrors : undefined }, 201);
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
  const header = headerData as unknown as { id: string; adjustment_no: string; warehouse_id: string; notes: string | null; status: string | null };
  if (header.status === 'CANCELLED') {
    return c.json({ error: 'adjustment_cancelled', message: `${header.adjustment_no} is cancelled and cannot be edited.` }, 409);
  }

  let lines: AdjustmentLine[] = [];
  let oldLines: Array<{ id: string; item_code: string; qty: number; reason_code: string | null; product_name: string | null; variants: Record<string, unknown> | null; description2: string | null }> = [];
  let deltas: BucketDelta[] = [];
  let moved: Array<DocMove & { batch_no: string | null; unit_cost_sen: number | null }> = [];
  let docMoves: DocMove[] = [];
  const costs = new Map<string, number>();
  const pooling: Pooling = stampsDocBatch(co.companyId) ? header.adjustment_no : false;

  if (raw) {
    const parsed = parseAdjustmentLines(raw);
    if (!parsed.ok) return c.json({ error: parsed.error, message: parsed.message }, 400);
    lines = parsed.lines;
    const rackBad = await rackRefusal(c, co.companyId, header.warehouse_id, lines);
    if (rackBad) return c.json(rackBad, 400);

    const { data: ol, error: olErr } = await db.from('stock_adjustment_lines', CENTRALISED(
      'the company-scoped header read above is the gate; these are that document\'s own lines',
    )).select('id, item_code, qty, reason_code, product_name, variants, description2').eq('stock_adjustment_id', id).order('line_no');
    if (olErr) return c.json({ error: 'load_failed', reason: olErr.message }, 500);
    oldLines = ol as unknown as typeof oldLines;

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
  if (planned.short) return c.json({ error: 'goods_already_moved', message: ownLotShortMessage(planned.short, header.adjustment_no, 'edit') }, 409);

  let movements: MovementRow[];
  try {
    movements = await splitPooled(db, c, header.warehouse_id, planned.rows, pooling);
  } catch (e) {
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }

  const newNotes = hasNotes ? (String(body.notes ?? '').trim() || null) : header.notes;
  const plannedIds = new Set(docMoves.map((m) => m.id));
  const wrote = await runScmPgCommand(c, async (tx) => {
    const tdb = scmDbOn(tx as unknown as Variables['supabase']);
    const { data: locked, error: lockErr } = await tdb.from('stock_adjustments', companyScope(c))
      .update({ notes: newNotes, updated_at: new Date().toISOString() })
      .eq('id', id).neq('status', 'CANCELLED').select('id').maybeSingle();
    if (lockErr) return c.json({ error: 'update_failed', reason: lockErr.message }, 500);
    if (!locked) return c.json({ error: 'adjustment_cancelled', message: `${header.adjustment_no} was cancelled meanwhile and cannot be edited.` }, 409);
    if (raw) {
      const { data: now, error: nowErr } = await tdb.from('inventory_movements', companyScope(c))
        .select('id').eq('source_doc_type', 'ADJUSTMENT').eq('source_doc_id', id);
      if (nowErr) return c.json({ error: 'load_failed', reason: nowErr.message }, 500);
      const ids = now as Array<{ id: string }>;
      if (ids.length !== plannedIds.size || ids.some((m) => !plannedIds.has(m.id))) {
        return c.json({ error: 'adjustment_changed', message: `${header.adjustment_no} was changed meanwhile. Reload it and edit again.` }, 409);
      }
    }
    if (movements.length) {
      const { error: mErr } = await tdb.from('inventory_movements', companyScope(c)).insert(movements);
      if (mErr) return c.json({ error: 'update_failed', reason: mErr.message }, 500);
    }
    if (raw) {
      const costFor = (l: AdjustmentLine) => (l.qty > 0 ? costs.get(bucketKeyOf(l)) ?? null : null);
      const { error: insErr } = await tdb.from('stock_adjustment_lines', companyScope(c))
        .insert(lines.map((l) => lineRow(id, l, costFor(l))));
      if (insErr) return c.json({ error: 'lines_replace_failed', reason: insErr.message }, 500);
      if (oldLines.length) {
        const { error: delErr } = await tdb.from('stock_adjustment_lines', CENTRALISED(
          "deleting this document's previous lines by the ids read above, after the company-scoped header gate",
        )).delete().in('id', oldLines.map((o) => o.id));
        if (delErr) return c.json({ error: 'lines_replace_failed', reason: delErr.message }, 500);
      }
    }
    return c.json({ ok: true });
  });
  if (!wrote.ok) return wrote;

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

  if (movements.length) {
    try { await recomputeAllocationAfterSave(c.get('supabase'), 'post-adjustment-edit'); } catch { }
  }

  const { data: after } = await db.from('stock_adjustments', companyScope(c)).select(HEADER).eq('id', id).maybeSingle();
  return c.json({ adjustment: after, movedBuckets: deltas.length, rackErrors: rackErrors.length ? rackErrors : undefined });
});

/* Cancel (owner 2026-12-02, 4A): every movement the document wrote is undone
   exactly - found stock leaves the very lot it created, written-off stock goes
   back into the lots it came from, and its rack placements come off. Refused
   when the goods it added were already used (as every cancel is, #6185).
   The claim, the reversal and its audit are ONE transaction, so a cancel is
   never left CANCELLED with its stock still moved. The movements are read
   after the claim (an edit that committed first is included; one that comes
   later is refused by its own claim). A cancel of a CANCELLED document reverses
   whatever net is still left and nothing more, so it is safe to run again. */
type CancelPlan = { rows: MovementRow[]; labels: string[]; claimed: boolean };
type TxClient = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];

async function cancelAdjustmentCommand(
  c: Ctx, tx: TxClient,
  header: { id: string; adjustment_no: string; warehouse_id: string; status: string | null },
  performedBy: string, pooling: Pooling,
): Promise<Response> {
  const txc = tx as unknown as Variables['supabase'];
  const tdb = scmDbOn(txc);
  const id = header.id;
  const now = new Date().toISOString();
  const { data: claimedRow, error: claimErr } = await tdb.from('stock_adjustments', companyScope(c))
    .update({ status: 'CANCELLED', cancelled_at: now, cancelled_by: performedBy, updated_at: now })
    .eq('id', id).neq('status', 'CANCELLED').select('id').maybeSingle();
  if (claimErr) return c.json({ error: 'cancel_failed', reason: claimErr.message }, 500);
  if (!claimedRow) {
    const { data: lockedRow, error: lockErr } = await tdb.from('stock_adjustments', companyScope(c))
      .update({ updated_at: now }).eq('id', id).select('id').maybeSingle();
    if (lockErr) return c.json({ error: 'cancel_failed', reason: lockErr.message }, 500);
    if (!lockedRow) return c.json(NOT_THIS_COMPANY, 404);
  }

  const { data: mv, error: mvErr } = await tdb.from('inventory_movements', companyScope(c))
    .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, created_at, reverses_movement_id, product_name, reason_code')
    .eq('source_doc_type', 'ADJUSTMENT')
    .eq('source_doc_id', id);
  if (mvErr) return c.json(linesUnreadableBody('the stock this adjustment moved', 'cancelled', mvErr), 503);
  const docMoves = mv as Array<DocMove & { batch_no: string | null; product_name: string | null; reason_code: string | null }>;
  const here = docMoves.filter((m) => m.warehouse_id === header.warehouse_id);
  const deltas = bucketDeltas(pooling === false ? here : asPoolBuckets(here, pooling), []);

  const lotLeft = await ownLotsLeft(txc, Number(activeCompanyId(c)), docMoves);
  if (lotLeft instanceof Error) return c.json(linesUnreadableBody('the lots this adjustment created', 'cancelled', lotLeft), 503);
  const planned = adjustmentDeltaRows(deltas, (d, qty): MovementRow => {
    const src = docMoves.find((m) => m.item_code === d.bucket.item_code && (m.variant_key ?? '') === d.bucket.variant_key);
    return {
      movement_type: 'ADJUSTMENT',
      warehouse_id: header.warehouse_id,
      item_code: d.bucket.item_code,
      variant_key: d.bucket.variant_key,
      batch_no: d.bucket.batch_no,
      product_name: src?.product_name ?? null,
      qty,
      unit_cost_sen: 0,
      source_doc_type: 'ADJUSTMENT',
      source_doc_id: header.id,
      source_doc_no: header.adjustment_no,
      reason_code: src?.reason_code ?? null,
      notes: `Cancelled ${header.adjustment_no}`,
      performed_by: performedBy,
    };
  }, docMoves, lotLeft);
  if (planned.short) return c.json({ error: 'goods_already_moved', message: ownLotShortMessage(planned.short, header.adjustment_no, 'cancel') }, 409);
  const rows = await splitPooled(tdb, c, header.warehouse_id, planned.rows, pooling);

  if (rows.length) {
    const { error: mErr } = await tdb.from('inventory_movements', companyScope(c)).insert(rows);
    if (mErr) return c.json({ error: 'cancel_failed', message: `${header.adjustment_no} was NOT cancelled: its stock could not be put back. Please try again.`, reason: mErr.message }, 500);
  }
  const labels = deltas.map((d) => `${bucketLabel(d.bucket)} ${d.delta > 0 ? '+' : ''}${d.delta}`);
  if (claimedRow || rows.length) {
    await recordEntityAudit(txc, {
      entityType: 'INVENTORY_ADJUSTMENT',
      entityId: id,
      entityDocNo: header.adjustment_no,
      action: 'CANCEL',
      actor: c.get('houzsUser'),
      companyId: activeCompanyId(c),
      statusSnapshot: 'CANCELLED',
      note: labels.length ? `Stock put back: ${labels.join('; ')}` : undefined,
      fieldChanges: compactChanges([fieldChange('status', claimedRow ? header.status ?? 'POSTED' : 'CANCELLED', 'CANCELLED')]),
    });
  }
  const plan: CancelPlan = { rows, labels, claimed: Boolean(claimedRow) };
  return c.json(plan);
}

inventoryAdjustments.post('/:id/cancel', async (c) => {
  const db = scmDb(c);
  const sb = c.get('supabase');
  const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: headerData, error: hErr } = await db.from('stock_adjustments', companyScope(c))
    .select(HEADER).eq('id', id).maybeSingle();
  if (hErr) return c.json({ error: 'load_failed', reason: hErr.message }, 500);
  if (!headerData) return c.json(NOT_THIS_COMPANY, 404);
  const header = headerData as unknown as { id: string; adjustment_no: string; warehouse_id: string; status: string | null; source_stock_take_id: string | null };
  if (header.source_stock_take_id != null) {
    return c.json({ error: 'stock_take_adjustment_readonly', message: 'This adjustment was created by a stock take and cannot be cancelled here. Undo the stock take to unwind it.' }, 409);
  }

  const pooling: Pooling = stampsDocBatch(co.companyId) ? header.adjustment_no : false;
  const refusal = await reverseWouldGoNegativeBucketed(sb, { sourceDocTypes: ['ADJUSTMENT'], docId: id, docNo: header.adjustment_no, companyId: co.companyId },
    (movs: DocMovement[]) => (pooling === false ? movs : asPoolBuckets(movs.map((m) => ({ ...m, batch_no: m.batch_no ?? null })), pooling)));
  if (refusal) return c.json(refusal.body, refusal.status);

  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'INVENTORY_ADJUSTMENT', entityId: id, action: 'CANCEL', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const performedBy = await performerStaffId(c);
  const res = await runScmPgCommand(c, (tx) => cancelAdjustmentCommand(c, tx, header, performedBy, pooling));
  if (!res.ok) return res;
  const plan = await res.json() as CancelPlan;

  if (plan.rows.length) {
    await reconcileUncostedAfterIn(sb, plan.rows, performedBy);
    try { await recomputeAllocationAfterSave(sb, 'post-adjustment-cancel'); } catch { }
  }
  const rackErrors = await syncAdjustmentRacks(c, co.companyId, header.adjustment_no, header.warehouse_id, [], performedBy);

  const { data: after, error: afterErr } = await db.from('stock_adjustments', companyScope(c)).select(HEADER).eq('id', id).maybeSingle();
  if (afterErr) console.warn(`[stock-adjustment-cancel] ${id} cancelled; re-read failed: ${afterErr.message}`);
  return c.json({ adjustment: after, reversedBuckets: plan.rows.length ? plan.labels.length : 0, rackErrors: rackErrors.length ? rackErrors : undefined });
});
