import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { scmDb, companyScope, CENTRALISED } from '../lib/scopedDb';
import { recordEntityAudit, compactChanges, fieldChange, statusChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { reverseWouldGoNegative } from '../lib/stock-reverse-guard';
import { reconcileUncostedAfterIn } from '../lib/oversell-retrocost';
import { recomputeAllocationAfterSave } from '../lib/stock-allocation-job';
import { stampsDocBatch } from '../lib/stock-source-doc';
import { linesUnreadableBody } from '../lib/failed-read-refusal';
import { bucketDeltas, bucketLabel, type AdjustmentLine } from '../lib/stock-adjustment-doc';
import { isDsBatch, voidDsTagsOf, syncDsTagQty, dsHeldRefusal } from '../lib/dead-stock-tags';
import {
  adjustmentUndoRows, soLinesLosingStock, undoSummary,
  type AdjMove, type HeldSoLine, type UndoRow,
} from '../lib/stock-adjustment-cancel';
import {
  dsPairsOf, increaseCostSen, performerStaffId, shortages, splitPooled, syncAdjustmentRacks,
  type MovementRow, type Pooling,
} from './inventory-adjustments';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Header = {
  id: string; adjustment_no: string; warehouse_id: string; status: string | null;
  cancelled_at: string | null; cancelled_by: string | null; cancel_reason: string | null; source_stock_take_id: string | null;
};

const REASON_MAX = 500;
const AUDIT_CLIENT = 'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId';
const HEAD_COLS = 'id, adjustment_no, warehouse_id, status, cancelled_at, cancelled_by, cancel_reason, source_stock_take_id';
const MOVE_COLS = 'id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, created_at, reverses_movement_id, product_name, reason_code';
const LINE_COLS = 'line_no, item_code, product_name, item_group, variants, description2, variant_key, batch_no, qty, unit_cost_sen, reason_code, notes, rack_id';

async function readReason(c: Ctx, verb: 'cancelled' | 'reopened'): Promise<{ ok: true; reason: string } | { ok: false; res: Response }> {
  let body: Record<string, unknown> = {};
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { body = {}; }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return { ok: false, res: c.json({ error: 'reason_required', message: `Type why this adjustment is being ${verb}.` }, 400) };
  if (reason.length > REASON_MAX) return { ok: false, res: c.json({ error: 'reason_too_long', message: `Keep the reason under ${REASON_MAX} characters.` }, 400) };
  return { ok: true, reason };
}

async function loadHeader(c: Ctx, id: string): Promise<{ ok: true; head: Header } | { ok: false; res: Response }> {
  const { data, error } = await scmDb(c).from('stock_adjustments', companyScope(c)).select(HEAD_COLS).eq('id', id).maybeSingle();
  if (error) return { ok: false, res: c.json({ error: 'load_failed', reason: error.message }, 500) };
  if (!data) return { ok: false, res: c.json(NOT_THIS_COMPANY, 404) };
  const head = { ...(data as unknown as Header) };
  if (head.source_stock_take_id != null) {
    return { ok: false, res: c.json({ error: 'stock_take_adjustment_readonly', message: 'This adjustment was created by a stock take. Undo the stock take to unwind it.' }, 409) };
  }
  return { ok: true, head };
}

async function loadMoves(c: Ctx, id: string): Promise<AdjMove[] | Error> {
  const { data, error } = await scmDb(c).from('inventory_movements', companyScope(c))
    .select(MOVE_COLS).eq('source_doc_type', 'ADJUSTMENT').eq('source_doc_id', id);
  return error ? new Error(error.message) : (data as unknown as AdjMove[]);
}

async function loadLines(c: Ctx, id: string): Promise<AdjustmentLine[] | Error> {
  const { data, error } = await scmDb(c).from('stock_adjustment_lines', CENTRALISED(
    'the company-scoped header read above is the gate; these are that document\'s own lines',
  )).select(LINE_COLS).eq('stock_adjustment_id', id).order('line_no');
  if (error) return new Error(error.message);
  return (data as unknown as AdjustmentLine[]).map((l) => ({ ...l, qty: Number(l.qty), increase_errors: [] }));
}

async function heldSoLines(c: Ctx, warehouseId: string, rows: ReadonlyArray<UndoRow>): Promise<HeldSoLine[] | Error> {
  const items = [...new Set(rows.filter((r) => r.qty < 0).map((r) => r.item_code))];
  if (items.length === 0) return [];
  const { data, error } = await scmDb(c).from('mfg_sales_order_items', companyScope(c))
    .select('doc_no, item_code, qty, warehouse_id, allocated_batch_no, stock_status, cancelled')
    .eq('warehouse_id', warehouseId).in('item_code', items).eq('cancelled', false).in('stock_status', ['READY', 'PARTIAL']);
  return error ? new Error(error.message) : (data as unknown as HeldSoLine[]);
}

async function warehouseName(c: Ctx, warehouseId: string): Promise<string | Error> {
  const { data, error } = await scmDb(c).from('warehouses', companyScope(c)).select('name, code').eq('id', warehouseId).maybeSingle();
  if (error) return new Error(error.message);
  const w = data as { name: string | null; code: string | null } | null;
  return w?.name ?? w?.code ?? 'the warehouse';
}

/** GET /inventory/adjustments/:id/cancel-preview: what Cancel would move and which sales orders may lose stock. */
export async function cancelPreviewHandler(c: Ctx) {
  const id = c.req.param('id') ?? '';
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const h = await loadHeader(c, id);
  if (!h.ok) return h.res;
  const moves = await loadMoves(c, id);
  if (moves instanceof Error) return c.json(linesUnreadableBody('the stock this adjustment moved', 'cancelled', moves), 503);
  const rows = adjustmentUndoRows(moves);
  const held = await heldSoLines(c, h.head.warehouse_id, rows);
  if (held instanceof Error) return c.json({ error: 'load_failed', reason: held.message }, 500);
  const negative = h.head.status === 'CANCELLED' ? null : await reverseWouldGoNegative(scmDb(c).unscoped(
    'library hand-off: reverseWouldGoNegative filters every read by the companyId passed beside it',
  ), { sourceDocTypes: ['ADJUSTMENT'], docId: id, docNo: h.head.adjustment_no, companyId: co.companyId });
  const refusal = negative ? String((negative.body as { message?: string }).message ?? 'This adjustment cannot be cancelled now.') : null;
  const warehouse = await warehouseName(c, h.head.warehouse_id);
  if (warehouse instanceof Error) return c.json({ error: 'load_failed', reason: warehouse.message }, 500);
  return c.json({ warehouse, moves: undoSummary(rows), soLosing: soLinesLosingStock(rows, held), refusal });
}

/** POST /inventory/adjustments/:id/cancel: every unit goes back exactly where it came from; the document stays on record as CANCELLED. */
export async function cancelAdjustmentHandler(c: Ctx) {
  const db = scmDb(c);
  const sb = c.get('supabase');
  const id = c.req.param('id') ?? '';
  const r = await readReason(c, 'cancelled');
  if (!r.ok) return r.res;
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const h = await loadHeader(c, id);
  if (!h.ok) return h.res;
  const head = h.head;
  if (head.status === 'CANCELLED') return c.json({ error: 'already_cancelled', message: `${head.adjustment_no} is already cancelled.` }, 409);

  const moves = await loadMoves(c, id);
  if (moves instanceof Error) return c.json(linesUnreadableBody('the stock this adjustment moved', 'cancelled', moves), 503);
  const lines = await loadLines(c, id);
  if (lines instanceof Error) return c.json(linesUnreadableBody('the lines of this adjustment', 'cancelled', lines), 503);
  const rows = adjustmentUndoRows(moves);

  const negative = await reverseWouldGoNegative(db.unscoped(
    'library hand-off: reverseWouldGoNegative filters every read by the companyId passed beside it',
  ), { sourceDocTypes: ['ADJUSTMENT'], docId: id, docNo: head.adjustment_no, companyId: co.companyId });
  if (negative) return c.json(negative.body, negative.status);

  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'INVENTORY_ADJUSTMENT', entityId: id, action: 'CANCEL', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const performedBy = await performerStaffId(c);
  const now = new Date().toISOString();
  const { data: won, error: wonErr } = await db.from('stock_adjustments', companyScope(c))
    .update({ status: 'CANCELLED', cancelled_at: now, cancelled_by: performedBy, cancel_reason: r.reason })
    .eq('id', id).eq('status', 'POSTED').select('id').maybeSingle();
  if (wonErr) return c.json({ error: 'cancel_failed', reason: wonErr.message }, 500);
  if (!won) return c.json({ error: 'cancel_conflict', message: 'Someone else changed this adjustment just now. Open it again and check its status.' }, 409);

  const movements = rows.map((row) => ({
    ...row,
    unit_cost_sen: 0,
    source_doc_type: 'ADJUSTMENT',
    source_doc_id: id,
    source_doc_no: head.adjustment_no,
    notes: `Cancelled ${head.adjustment_no}`,
    performed_by: performedBy,
  }));
  if (movements.length) {
    const { error: mErr } = await db.from('inventory_movements', companyScope(c)).insert(movements);
    if (mErr) {
      await db.from('stock_adjustments', companyScope(c))
        .update({ status: 'POSTED', cancelled_at: null, cancelled_by: null, cancel_reason: null }).eq('id', id);
      return c.json({ error: 'cancel_failed', message: `${head.adjustment_no} was NOT cancelled: its stock could not be put back. Nothing was changed.`, reason: mErr.message }, 500);
    }
  }

  const back = movements.filter((m) => m.qty > 0);
  if (back.length) await reconcileUncostedAfterIn(sb, back, performedBy);
  const rackErrors = await syncAdjustmentRacks(c, co.companyId, head.adjustment_no, head.warehouse_id, [], performedBy);
  const raw = db.unscoped('library hand-off: the DS tag helpers filter every read and write by the companyId passed beside them');
  await voidDsTagsOf(raw, co.companyId, id, `Stock adjustment ${head.adjustment_no} was cancelled`);
  await syncDsTagQty(raw, co.companyId, dsPairsOf(lines));
  const moved = undoSummary(rows).map((s) => `${bucketLabel({ item_code: s.itemCode, variant_key: '', batch_no: s.batchNo })} ${s.qty > 0 ? '+' : ''}${s.qty}`);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'INVENTORY_ADJUSTMENT', entityId: id, entityDocNo: head.adjustment_no, action: 'CANCEL', actor: c.get('houzsUser'),
    companyId: co.companyId, statusSnapshot: 'CANCELLED',
    note: `Reason: ${r.reason}${moved.length ? `. Stock put back: ${moved.join('; ')}` : ''}`,
    fieldChanges: compactChanges([...statusChange('POSTED', 'CANCELLED')]),
  });
  if (movements.length) {
    try { await recomputeAllocationAfterSave(sb, 'post-adjustment-cancel'); } catch { }
  }
  return c.json({ adjustment: { id, status: 'CANCELLED' }, rackErrors: rackErrors.length ? rackErrors : undefined });
}

/** POST /inventory/adjustments/:id/reopen: a CANCELLED adjustment posts its lines again under the same number. */
export async function reopenAdjustmentHandler(c: Ctx) {
  const db = scmDb(c);
  const sb = c.get('supabase');
  const id = c.req.param('id') ?? '';
  const r = await readReason(c, 'reopened');
  if (!r.ok) return r.res;
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const h = await loadHeader(c, id);
  if (!h.ok) return h.res;
  const head = h.head;
  if (head.status !== 'CANCELLED') return c.json({ error: 'not_cancelled', message: 'Only a cancelled adjustment can be reopened.' }, 409);

  const lines = await loadLines(c, id);
  if (lines instanceof Error) return c.json(linesUnreadableBody('the lines of this adjustment', 'reopened', lines), 503);
  if (lines.length === 0) return c.json({ error: 'no_lines', message: 'This adjustment has no lines to post.' }, 409);
  if (lines.some((l) => l.qty > 0 && isDsBatch(l.batch_no))) {
    return c.json({ error: 'ds_adjustment_locked', message: 'This adjustment gave DS numbers, so it cannot be reopened. Make a new adjustment.' }, 409);
  }
  const moves = await loadMoves(c, id);
  if (moves instanceof Error) return c.json(linesUnreadableBody('the stock this adjustment moved', 'reopened', moves), 503);
  if (adjustmentUndoRows(moves).length) {
    return c.json({ error: 'cancel_unfinished', message: 'The cancel of this adjustment has not finished putting the stock back. Cancel it again first.' }, 409);
  }

  const dsHeld = await dsHeldRefusal(db.unscoped('library hand-off: dsHeldRefusal filters every read by the companyId passed beside it'), co.companyId, lines.filter((l) => l.qty < 0).map((l) => l.batch_no ?? ''));
  if (dsHeld) return c.json({ error: 'ds_held', message: dsHeld }, 409);
  const pooling: Pooling = stampsDocBatch(co.companyId) ? null : false;
  try {
    const short = await shortages(db, c, head.warehouse_id, bucketDeltas([], lines), pooling);
    if (short.length) {
      const wh = await warehouseName(c, head.warehouse_id);
      if (wh instanceof Error) throw wh;
      return c.json({ error: 'insufficient_stock', message: `${wh} does not have enough stock to write off again - ${short.join('; ')}.`, shortages: short }, 409);
    }
  } catch (e) {
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
  const costs = new Map<number, number>();
  for (const l of lines) {
    if (l.qty < 0) continue;
    // eslint-disable-next-line no-await-in-loop -- one read per found-stock line
    const sen = await increaseCostSen(db, c, head.warehouse_id, l, Number(l.unit_cost_sen ?? 0));
    if (sen instanceof Error) return c.json(linesUnreadableBody('the stock cost history', 'reopened', sen), 503);
    if (sen == null) return c.json({ error: 'cost_required', message: `${bucketLabel(l)} has no known cost. Make a new adjustment with its unit cost.` }, 422);
    costs.set(l.line_no, sen);
  }

  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'INVENTORY_ADJUSTMENT', entityId: id, action: 'REOPEN', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const performedBy = await performerStaffId(c);
  const claim = db.from('stock_adjustments', companyScope(c))
    .update({ status: 'POSTED', cancelled_at: null, cancelled_by: null, cancel_reason: null })
    .eq('id', id).eq('status', 'CANCELLED');
  const { data: won, error: wonErr } = await (head.cancelled_at ? claim.eq('cancelled_at', head.cancelled_at) : claim.is('cancelled_at', null))
    .select('id').maybeSingle();
  if (wonErr) return c.json({ error: 'reopen_failed', reason: wonErr.message }, 500);
  if (!won) return c.json({ error: 'reopen_conflict', message: 'Someone else changed this adjustment just now. Open it again and check its status.' }, 409);

  const restore = () => db.from('stock_adjustments', companyScope(c))
    .update({ status: 'CANCELLED', cancelled_at: head.cancelled_at, cancelled_by: head.cancelled_by, cancel_reason: head.cancel_reason }).eq('id', id);
  const lineMovements: MovementRow[] = [...lines]
    .sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0))
    .map((l) => ({
      movement_type: 'ADJUSTMENT',
      warehouse_id: head.warehouse_id,
      item_code: l.item_code,
      variant_key: l.variant_key,
      variants: l.variants,
      description2: l.description2,
      batch_no: l.batch_no,
      product_name: l.product_name,
      qty: l.qty,
      unit_cost_sen: l.qty > 0 ? costs.get(l.line_no) ?? 0 : 0,
      source_doc_type: 'ADJUSTMENT',
      source_doc_id: id,
      source_doc_no: head.adjustment_no,
      reason_code: l.reason_code,
      notes: `Reopened ${head.adjustment_no}`,
      performed_by: performedBy,
    }));
  let movements: MovementRow[];
  try {
    movements = await splitPooled(db, c, head.warehouse_id, lineMovements, pooling);
  } catch (e) {
    await restore();
    return c.json({ error: 'stock_check_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
  const { error: mErr } = await db.from('inventory_movements', companyScope(c)).insert(movements);
  if (mErr) {
    await restore();
    return c.json({ error: 'reopen_failed', message: `${head.adjustment_no} stays cancelled: its stock could not be posted. Nothing was changed.`, reason: mErr.message }, 500);
  }

  await reconcileUncostedAfterIn(sb, movements, performedBy);
  const rackErrors = await syncAdjustmentRacks(c, co.companyId, head.adjustment_no, head.warehouse_id, lines, performedBy);
  await syncDsTagQty(db.unscoped('library hand-off: syncDsTagQty filters by the companyId passed beside it'), co.companyId, dsPairsOf(lines));
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'INVENTORY_ADJUSTMENT', entityId: id, entityDocNo: head.adjustment_no, action: 'REOPEN', actor: c.get('houzsUser'),
    companyId: co.companyId, statusSnapshot: 'POSTED', note: `Reason: ${r.reason}`,
    fieldChanges: compactChanges([
      ...statusChange('CANCELLED', 'POSTED'),
      fieldChange('netQty', null, lines.reduce((s, l) => s + l.qty, 0)),
    ]),
  });
  try { await recomputeAllocationAfterSave(sb, 'post-adjustment-reopen'); } catch { }
  return c.json({ adjustment: { id, status: 'POSTED' }, rackErrors: rackErrors.length ? rackErrors : undefined });
}
