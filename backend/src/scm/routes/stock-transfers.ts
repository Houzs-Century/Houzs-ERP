
import { yymmFor } from '../../services/documentRefs';
import { Hono, type Context } from 'hono';
import { stockTransferDeliveryPodHandler, stockTransferDeliveryPhotoHandler } from './delivery-job-progress';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { reverseMovements } from '../lib/inventory-movements';
import { reverseWouldGoNegative } from '../lib/stock-reverse-guard';
import { buildTransferPayload } from '../lib/stock-transfer-atomic';
import { planDsRelabel, mintDsNumbers, insertDsTags, voidDsTagsOf, reviveDsTagsOf, restoreDsSetSize, syncDsTagQty, dsNumbersPutBack, planDsSlots, isDsBatch, isBulkDsCategory, bulkBuckets, loadDsCategories, type DsSlot, type DsTagInsert } from '../lib/dead-stock-tags';
import { reconcileUncostedAfterIn } from '../lib/oversell-retrocost';
import { activeCompanyId, companyDocPrefix, requireActiveCompanyId,
  NOT_THIS_COMPANY, type CompanyScopeCtx } from '../lib/companyScope';
import { scmDb, companyScope, companyIdScope, CENTRALISED,
  type ScmClient, type ScopedDb } from '../lib/scopedDb';
import { mintMonthlyDocNo, insertWithDocNoRetry } from '../lib/doc-no';
import { paginateAll, chunkIn } from '../lib/paginate-all';
import { unreadableMovementError } from '../lib/failed-read-refusal';
import { recordEntityAudit, compactChanges, fieldChange, statusChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { syncDocRacks, syncDocRackTakeOff, racksNotInWarehouse, rackLabelsById, RACK_REASONS } from '../lib/doc-rack-sync';
import { transferRackChanges } from '../lib/transfer-rack-changes';
import { canAcknowledgeTransfer, TRANSFER_ACK_REFUSAL, TRANSFER_AWAITING_ACK_SQL } from '../lib/transfer-acknowledge';
import { badgeCountViaSql, countSql } from '../lib/badge-counts-sql';
import { createShortageMessage, reopenShortages, type OpenLot } from '../lib/stock-transfer-reopen';
import { markIdempotencyNoWrite } from '../../middleware/idempotency';
import { reopenStockTransferHandler } from './stock-transfer-reopen';
import { canArrangeTransferDelivery, needsDeliveryInput, TRANSFER_ARRANGE_REFUSAL } from '../lib/transfer-delivery-need';

export const stockTransfers = new Hono<{ Bindings: Env; Variables: Variables }>();
stockTransfers.use('*', supabaseAuth);

const HEADER =
  'id, transfer_no, status, from_warehouse_id, to_warehouse_id, transfer_date, ' +
  'notes, posted_at, cancelled_at, created_at, created_by, ' +
  'ack_required, acknowledged_at, acknowledged_by, acknowledged_by_name, needs_delivery';
const LINE =
  'id, stock_transfer_id, item_code, product_name, variant_key, qty, notes, rack_id, created_at, batch_no, relabel_batch_no';

const VALID_STATUS = new Set(['POSTED', 'CANCELLED']);

type TransferRackLine = { item_code: string; product_name: string | null; variant_key: string | null; qty: number; rack_id: string | null };

/** The rack ledger follows the transfer: off the racks the goods sat on in the
    sending warehouse, onto the rack each line names in the receiving one. An
    empty line list (a cancel) puts everything back. Never fails the transfer
    (racks are placement only); the failures come back for `rackErrors`. A line's
    rack is the RECEIVING rack, so the sending side may take from any rack. */
export async function syncTransferRacks(
  sb: unknown, companyId: number,
  header: { transfer_no: string; from_warehouse_id: string; to_warehouse_id: string },
  lines: readonly TransferRackLine[], userId: string,
): Promise<string[]> {
  const common = { companyId, docNo: header.transfer_no, performedBy: userId };
  const out = await syncDocRackTakeOff(sb, {
    ...common, warehouseId: header.from_warehouse_id,
    outReason: RACK_REASONS.transferOut.out, backReason: RACK_REASONS.transferOut.back,
    wanted: lines.map((l) => ({ item_code: l.item_code, variant_key: l.variant_key ?? '', product_name: l.product_name, qty: Number(l.qty), rack_id: null })),
  });
  const into = await syncDocRacks(sb, {
    ...common, placedReason: RACK_REASONS.transferIn.placed, removedReason: RACK_REASONS.transferIn.removed,
    wanted: lines.filter((l) => l.rack_id).map((l) => ({
      rack_id: l.rack_id as string, item_code: l.item_code, variant_key: l.variant_key ?? '', product_name: l.product_name,
      qty: Number(l.qty), warehouse_id: header.to_warehouse_id,
    })),
  });
  const errors = [out.error, into.error].filter((e): e is string => !!e).map((e) => `Racks of ${header.transfer_no} not updated: ${e}`);
  /* eslint-disable-next-line no-console -- the response carries it too; the log keeps a trace */
  if (errors.length) console.error(`[transfer-rack] ${header.transfer_no}:`, errors.join('; '));
  return errors;
}

const rackOf = (it: Record<string, unknown>): string | null => (typeof it.rackId === 'string' && it.rackId.trim() ? it.rackId.trim() : null);
const batchOf = (it: Record<string, unknown>): string | null => (typeof it.batchNo === 'string' && it.batchNo.trim() ? it.batchNo.trim() : null);
const givesDs = (it: Record<string, unknown>): boolean => it.giveDs === true;
const takesDsOff = (it: Record<string, unknown>): boolean => it.unDs === true;

async function transferRackRefusal(sb: unknown, companyId: number, toWarehouseId: string, rackIds: ReadonlyArray<string | null>): Promise<{ status: 400 | 500; body: { error: string; message: string } } | null> {
  const bad = await racksNotInWarehouse(sb, companyId, toWarehouseId, rackIds);
  if (bad instanceof Error) return { status: 500, body: { error: 'rack_check_failed', message: `Could not check the racks: ${bad.message}` } };
  return bad.length > 0 ? { status: 400, body: { error: 'rack_not_in_warehouse', message: 'A line names a rack that is not in the receiving warehouse. Pick the rack again.' } } : null;
}

const nextTransferNo = async (sb: ScmClient, c: CompanyScopeCtx): Promise<string> => {
  const yymm = yymmFor();
  const p = companyDocPrefix(c);
  return mintMonthlyDocNo(sb, 'stock_transfers', 'transfer_no', `${p}ST-${yymm}`);
};

stockTransfers.get('/', async (c) => {
  const db = scmDb(c);
  const status            = c.req.query('status');
  const fromWarehouseId   = c.req.query('fromWarehouseId');
  const toWarehouseId     = c.req.query('toWarehouseId');
  const dateFrom          = c.req.query('dateFrom');
  const dateTo            = c.req.query('dateTo');
  const awaitingAck       = c.req.query('ack') === 'pending';

  const { data, error } = await paginateAll((pFrom, pTo) => {
    let q = db.from('stock_transfers', companyScope(c))
      .select(
        `${HEADER}, ` +
        `from_warehouse:warehouses!stock_transfers_from_warehouse_id_fkey(id, code, name), ` +
        `to_warehouse:warehouses!stock_transfers_to_warehouse_id_fkey(id, code, name)`,
      )
      .order('transfer_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (status && VALID_STATUS.has(status)) q = q.eq('status', status);
    if (fromWarehouseId) q = q.eq('from_warehouse_id', fromWarehouseId);
    if (toWarehouseId)   q = q.eq('to_warehouse_id',   toWarehouseId);
    if (dateFrom)        q = q.gte('transfer_date', dateFrom);
    if (dateTo)          q = q.lte('transfer_date', dateTo);
    if (awaitingAck)     q = q.eq('status', 'POSTED').eq('ack_required', true).is('acknowledged_at', null);
    return q.range(pFrom, pTo);
  });
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);

  const rows = (data as unknown as Array<Record<string, unknown>>) ?? [];
  const ids  = rows.map((r) => r.id as string);
  const countByXfer = new Map<string, number>();
  if (ids.length > 0) {
    const { data: lineRows } = await chunkIn<{ stock_transfer_id: string }>(ids, (batch, pFrom, pTo) => db
      .from('stock_transfer_lines', CENTRALISED(
        'counted only for ids the company-scoped list read above already returned; a predicate here would ALSO drop pre-0061 lines whose company_id is null and understate line_count',
      ))
      .select('stock_transfer_id')
      .in('stock_transfer_id', batch)
      .range(pFrom, pTo));
    const lineList = (lineRows as unknown as Array<{ stock_transfer_id: string }>) ?? [];
    for (const l of lineList) {
      countByXfer.set(l.stock_transfer_id, (countByXfer.get(l.stock_transfer_id) ?? 0) + 1);
    }
  }

  const transfers = rows.map((r) => ({
    ...r,
    line_count: countByXfer.get(r.id as string) ?? 0,
  }));

  return c.json({ transfers });
});

stockTransfers.get('/awaiting-ack/count', async (c) => {
  if (!canAcknowledgeTransfer(c.get('houzsUser'))) return c.json({ count: 0 });
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json({ count: 0 });
  const viaSql = await badgeCountViaSql(c, (sql, id) => countSql(sql, TRANSFER_AWAITING_ACK_SQL, id));
  if (viaSql != null) return c.json({ count: viaSql });
  const { count, error } = await scmDb(c).from('stock_transfers', companyIdScope(co.companyId))
    .select('id', { count: 'exact', head: true })
    .eq('status', 'POSTED').eq('ack_required', true).is('acknowledged_at', null);
  if (error) return c.json({ count: 0 });
  return c.json({ count: count ?? 0 });
});

stockTransfers.post('/:id/acknowledge', async (c) => {
  const db = scmDb(c);
  const id = c.req.param('id');
  const caller = c.get('houzsUser');
  if (!canAcknowledgeTransfer(caller)) return c.json(TRANSFER_ACK_REFUSAL, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: beforeRow, error: beforeErr } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .select(HEADER).eq('id', id).maybeSingle();
  if (beforeErr) return c.json({ error: 'load_failed', reason: beforeErr.message }, 500);
  if (!beforeRow) return c.json(NOT_THIS_COMPANY, 404);
  const before = beforeRow as unknown as { transfer_no: string; status: string; acknowledged_at: string | null };
  if (before.status !== 'POSTED') {
    return c.json({ error: 'not_posted', message: `A ${before.status} transfer cannot be acknowledged.` }, 409);
  }
  if (before.acknowledged_at) return c.json({ transfer: beforeRow, alreadyAcknowledged: true });

  const pf = await assertAuditWritable(db.unscoped(
    'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId',
  ), { entityType: 'STOCK_TRANSFER', entityId: id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const byName = caller?.name?.trim() || caller?.email || null;
  const { data: after, error } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .update({ acknowledged_at: new Date().toISOString(), acknowledged_by: caller?.id ?? null, acknowledged_by_name: byName })
    .eq('id', id).eq('status', 'POSTED').is('acknowledged_at', null)
    .select(HEADER).maybeSingle();
  if (error) return c.json({ error: 'acknowledge_failed', reason: error.message }, 500);
  if (!after) {
    return c.json({ error: 'changed_meanwhile', message: 'This transfer was acknowledged or cancelled a moment ago. Open it again.' }, 409);
  }

  await recordEntityAudit(db.unscoped(
    'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
  ), {
    entityType: 'STOCK_TRANSFER',
    entityId: id,
    entityDocNo: before.transfer_no,
    action: 'UPDATE',
    actor: caller,
    companyId: co.companyId,
    statusSnapshot: 'POSTED',
    note: 'Goods acknowledged at the receiving warehouse',
    fieldChanges: compactChanges([fieldChange('acknowledgedBy', null, byName)]),
  });

  return c.json({ transfer: after });
});

async function liveDeliveryJobsByTransfer(
  db: ScopedDb, companyId: number, transferIds: string[],
): Promise<Map<string, { id: string; dp_no: string | null; status: string | null }> | Error> {
  const out = new Map<string, { id: string; dp_no: string | null; status: string | null }>();
  if (!transferIds.length) return out;
  const { data, error } = await db.from('dp_orders', companyIdScope(companyId))
    .select('id, dp_no, status, stock_transfer_id')
    .in('stock_transfer_id', transferIds).neq('status', 'CANCELLED');
  if (error) return new Error(error.message);
  for (const r of data as unknown as Array<{ id: string; dp_no: string | null; status: string | null; stock_transfer_id: string }>) {
    if (!out.has(r.stock_transfer_id)) out.set(r.stock_transfer_id, { id: r.id, dp_no: r.dp_no, status: r.status });
  }
  return out;
}

stockTransfers.get('/awaiting-delivery', async (c) => {
  if (!canArrangeTransferDelivery(c.get('houzsUser'))) return c.json({ transfers: [] });
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json({ transfers: [] });
  const db = scmDb(c);
  const { data, error } = await db.from('stock_transfers', companyIdScope(co.companyId))
    .select(
      'id, transfer_no, transfer_date, created_at, notes, ' +
      'from_warehouse:warehouses!stock_transfers_from_warehouse_id_fkey(code), ' +
      'to_warehouse:warehouses!stock_transfers_to_warehouse_id_fkey(code)',
    )
    .eq('status', 'POSTED').eq('needs_delivery', true)
    .order('created_at', { ascending: true }).limit(200);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const rows = data as unknown as Array<{
    id: string; transfer_no: string; transfer_date: string | null; created_at: string; notes: string | null;
    from_warehouse: { code: string | null } | null; to_warehouse: { code: string | null } | null;
  }>;
  const jobs = await liveDeliveryJobsByTransfer(db, co.companyId, rows.map((r) => r.id));
  if (jobs instanceof Error) return c.json({ error: 'load_failed', reason: jobs.message }, 500);
  return c.json({
    transfers: rows.filter((r) => !jobs.has(r.id)).map((r) => ({
      id: r.id, transferNo: r.transfer_no, transferDate: r.transfer_date, createdAt: r.created_at, notes: r.notes,
      fromCode: r.from_warehouse?.code ?? null, toCode: r.to_warehouse?.code ?? null,
    })),
  });
});

stockTransfers.post('/:id/delivery-not-needed', async (c) => {
  const db = scmDb(c);
  const id = c.req.param('id');
  const caller = c.get('houzsUser');
  if (!canArrangeTransferDelivery(caller)) return c.json(TRANSFER_ARRANGE_REFUSAL, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: beforeRow, error: beforeErr } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .select(HEADER).eq('id', id).maybeSingle();
  if (beforeErr) return c.json({ error: 'load_failed', reason: beforeErr.message }, 500);
  if (!beforeRow) return c.json(NOT_THIS_COMPANY, 404);
  const before = beforeRow as unknown as { transfer_no: string; status: string; needs_delivery: boolean | null };
  if (before.needs_delivery !== true) return c.json({ transfer: beforeRow, alreadyCleared: true });

  const pf = await assertAuditWritable(db.unscoped(
    'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId',
  ), { entityType: 'STOCK_TRANSFER', entityId: id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const { data: after, error } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .update({ needs_delivery: false })
    .eq('id', id).eq('needs_delivery', true)
    .select(HEADER).maybeSingle();
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  if (!after) return c.json({ error: 'changed_meanwhile', message: 'This transfer was changed a moment ago. Open it again.' }, 409);

  await recordEntityAudit(db.unscoped(
    'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
  ), {
    entityType: 'STOCK_TRANSFER',
    entityId: id,
    entityDocNo: before.transfer_no,
    action: 'UPDATE',
    actor: caller,
    companyId: co.companyId,
    statusSnapshot: before.status,
    note: 'Marked as not needing a lorry',
    fieldChanges: compactChanges([fieldChange('needsDelivery', true, false)]),
  });

  return c.json({ transfer: after });
});

stockTransfers.get('/:id/delivery-pod', stockTransferDeliveryPodHandler);

stockTransfers.get('/:id/delivery-pod/:dpId/photo/:n', stockTransferDeliveryPhotoHandler);

stockTransfers.get('/:id', async (c) => {
  const db = scmDb(c);
  const id = c.req.param('id');

  const [headerRes, linesRes] = await Promise.all([
    db.from('stock_transfers', companyScope(c))
      .select(
        `${HEADER}, ` +
        `from_warehouse:warehouses!stock_transfers_from_warehouse_id_fkey(id, code, name), ` +
        `to_warehouse:warehouses!stock_transfers_to_warehouse_id_fkey(id, code, name)`,
      )
      .eq('id', id).maybeSingle(),
    db.from('stock_transfer_lines', CENTRALISED(
      'the header read beside this one IS the company gate: a miss there returns 404 before these lines are used, and a predicate here would additionally hide pre-0061 lines with a null company_id',
    )).select(LINE).eq('stock_transfer_id', id).order('created_at'),
  ]);

  if (headerRes.error) return c.json({ error: 'load_failed', reason: headerRes.error.message }, 500);
  if (!headerRes.data) return c.json({ error: 'not_found' }, 404);

  let stockNotBack = false;
  if (String((headerRes.data as { status?: string }).status ?? '').toUpperCase() === 'CANCELLED') {
    const { data: movs, error: movsErr } = await db.unscoped(
      'library hand-off: the movements are read by this document id, which the company-scoped header read above proved is ours',
    ).from('inventory_movements').select('movement_type, warehouse_id, item_code, variant_key, batch_no, qty')
      .eq('source_doc_type', 'STOCK_TRANSFER').eq('source_doc_id', id);
    if (movsErr) return c.json({ error: 'load_failed', reason: movsErr.message }, 500);
    stockNotBack = transferStockNotBack(movs as unknown as TransferMovementRow[]);
  }
  const lines = (linesRes.data ?? []) as Array<Record<string, unknown> & { rack_id: string | null }>;
  const companyId = activeCompanyId(c);
  const labels = companyId == null ? new Map<string, string>() : await rackLabelsById(
    db.unscoped('library hand-off: the rack read filters by the companyId passed beside it'), companyId, lines.map((l) => l.rack_id));
  const rackLabels = labels instanceof Error ? new Map<string, string>() : labels;
  const jobs = companyId == null ? new Map<string, { id: string; dp_no: string | null; status: string | null }>()
    : await liveDeliveryJobsByTransfer(db, companyId, [id]);
  return c.json({
    transfer: headerRes.data,
    lines: lines.map((l) => ({ ...l, rack_label: l.rack_id ? (rackLabels.get(l.rack_id) ?? null) : null })),
    stockNotBack,
    deliveryJob: jobs instanceof Error ? null : (jobs.get(id) ?? null),
  });
});

export const TRANSFER_REVERSAL_LEASE_MS = 60_000;

async function putDsBack(c: Context<{ Bindings: Env; Variables: Variables }>, companyId: number, id: string, transferNo: string): Promise<string | null> {
  const db = scmDb(c);
  const { data, error } = await db.from('stock_transfer_lines', CENTRALISED(
    'the cancel handler read this transfer company-scoped before calling here, so its lines are ours',
  )).select('item_code, batch_no, relabel_batch_no').eq('stock_transfer_id', id);
  if (error) return error.message;
  const lines = data as Array<{ item_code: string; batch_no: string | null; relabel_batch_no: string | null }>;
  const res = await reviveDsTagsOf(db.unscoped('library hand-off: reviveDsTagsOf filters by the companyId passed beside it'), companyId, lines);
  for (const t of res.revived) {
    // eslint-disable-next-line no-await-in-loop -- one audit row per revived number, usually one
    await recordEntityAudit(db.unscoped('library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId'), {
      entityType: 'DS_NUMBER', entityId: t.id, entityDocNo: t.dsNo, action: 'UPDATE', actor: c.get('houzsUser'), companyId,
      note: `${transferNo} cancelled: the piece is back on ${t.dsNo}`, fieldChanges: compactChanges([fieldChange('status', 'VOID', 'ACTIVE')]),
    });
  }
  if (res.error) return res.error;
  const sizeErr = await restoreDsSetSize(db.unscoped('library hand-off: restoreDsSetSize filters by the companyId passed beside it'), companyId, res.revived.map((t) => t.dsNo));
  if (sizeErr) return sizeErr;
  return await syncDsTagQty(db.unscoped('library hand-off: syncDsTagQty filters by the companyId passed beside it'), companyId, dsNumbersPutBack(lines));
}

async function claimTransferReversal(
  db: ReturnType<typeof scmDb>, companyId: number, id: string,
): Promise<{ ok: true } | { ok: false; status: 409 | 500; body: { error: string; message: string } }> {
  const busy = {
    ok: false as const, status: 409 as const,
    body: { error: 'cancel_in_progress', message: 'This transfer\'s stock is being moved back by another cancel right now. Wait a minute, open it again, and press Finish cancel only if it is still offered.' },
  };
  const { data: cur, error: curErr } = await db.from('stock_transfers', companyIdScope(companyId))
    .select('status, cancelled_at').eq('id', id).maybeSingle();
  if (curErr) return { ok: false, status: 500, body: { error: 'cancel_failed', message: `Could not read the transfer: ${curErr.message}` } };
  const prev = (cur as { status?: string; cancelled_at?: string | null } | null)?.cancelled_at ?? null;
  const prevMs = prev ? Date.parse(prev) : NaN;
  if (Number.isFinite(prevMs) && Date.now() - prevMs < TRANSFER_REVERSAL_LEASE_MS) return busy;
  const flip = db.from('stock_transfers', companyIdScope(companyId))
    .update({ cancelled_at: new Date().toISOString() }).eq('id', id).eq('status', 'CANCELLED');
  const { data: won, error: wonErr } = await (prev ? flip.eq('cancelled_at', prev) : flip.is('cancelled_at', null))
    .select('id').maybeSingle();
  if (wonErr) return { ok: false, status: 500, body: { error: 'cancel_failed', message: `Could not claim the transfer: ${wonErr.message}` } };
  return won ? { ok: true } : busy;
}

type TransferMovementRow = { movement_type: string; warehouse_id: string; item_code: string; variant_key: string | null; batch_no?: string | null; qty: number };

/** Some (warehouse, item, variant, batch) bucket of the transfer's own IN/OUT rows does not net to zero. */
export function transferStockNotBack(movs: TransferMovementRow[]): boolean {
  const net = new Map<string, number>();
  for (const m of movs) {
    if (m.movement_type !== 'IN' && m.movement_type !== 'OUT') continue;
    const k = `${m.warehouse_id}::${m.item_code}::${m.variant_key ?? ''}::${m.batch_no ?? ''}`;
    net.set(k, (net.get(k) ?? 0) + (m.movement_type === 'IN' ? Number(m.qty) : -Number(m.qty)));
  }
  return [...net.values()].some((v) => v !== 0);
}

stockTransfers.patch('/:id', async (c) => {
  const db = scmDb(c);
  const user = c.get('user');
  const id = c.req.param('id');
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; }
  catch { return c.json({ error: 'invalid_json' }, 400); }

  const hasHeaderNotes = Object.hasOwn(body, 'notes');
  const itemsInput = body.items as Array<Record<string, unknown>> | undefined;
  if (!hasHeaderNotes && !itemsInput) return c.json({ error: 'nothing_to_update' }, 400);

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: beforeRow, error: beforeErr } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .select('transfer_no, notes, status, from_warehouse_id, to_warehouse_id, company_id, ds_relabel')
    .eq('id', id)
    .maybeSingle();
  if (beforeErr) return c.json({ error: 'load_failed', reason: beforeErr.message }, 500);
  if (!beforeRow) return c.json(NOT_THIS_COMPANY, 404);
  const before = beforeRow as {
    transfer_no: string; notes: string | null; status: string;
    from_warehouse_id: string; to_warehouse_id: string; company_id: number | null; ds_relabel: boolean | null;
  };

  if (itemsInput && before.status !== 'POSTED') {
    return c.json({ error: 'not_posted', message: `Cannot edit items on a ${before.status} transfer.` }, 409);
  }
  if (itemsInput && before.ds_relabel === true) {
    return c.json({ error: 'ds_transfer_locked', message: 'This transfer moves DS numbers (a relabel or a return to supplier), so its lines cannot be edited. Cancel it and make a new one.' }, 409);
  }
  if (itemsInput) {
    const { count: dsLines, error: dsErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
      .select('id', { count: 'exact', head: true }).eq('source_doc_id', id);
    if (dsErr) return c.json({ error: 'load_failed', reason: dsErr.message }, 500);
    if ((dsLines ?? 0) > 0) {
      return c.json({ error: 'ds_transfer_locked', message: 'This transfer gave DS numbers, so its lines cannot be edited. Cancel it (the DS numbers are voided and the stock goes back to its old batch) and make a new one.' }, 409);
    }
  }

  let newLineRows: Array<{ item_code: string; product_name: string | null; variant_key: string; qty: number; notes: string | null; rack_id: string | null }> = [];
  if (itemsInput) {
    if (itemsInput.length === 0) return c.json({ error: 'items_required' }, 400);
    try {
      newLineRows = itemsInput.map((it) => {
        const qty = Math.max(0, Math.floor(Number(it.qty ?? 0)));
        if (qty <= 0) throw new Error('qty must be > 0');
        if (!it.itemCode) throw new Error('itemCode required per line');
        return {
          item_code: String(it.itemCode),
          product_name: (it.productName as string | undefined) ?? null,
          variant_key: (it.variantKey as string | undefined) ?? '',
          qty,
          notes: (it.notes as string | undefined) ?? null,
          rack_id: rackOf(it),
        };
      });
    } catch (e) {
      return c.json({ error: 'invalid_line', message: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  if (itemsInput) {
    const rackBad = await transferRackRefusal(db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'), co.companyId, before.to_warehouse_id, newLineRows.map((l) => l.rack_id));
    if (rackBad) return c.json(rackBad.body, rackBad.status);
  }

  const pf = await assertAuditWritable(db.unscoped(
    'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId',
  ), { entityType: 'STOCK_TRANSFER', entityId: id, action: 'UPDATE', companyId: before.company_id });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  let oldLineRows: Array<{ id: string; item_code: string; variant_key: string | null; qty: number; rack_id: string | null }> = [];
  let sameBuckets = false;
  if (itemsInput) {
    const { data: oldLines, error: oldLinesErr } = await db
      .from('stock_transfer_lines', CENTRALISED(
        'the header read above already proved this transfer is this company\'s — its own lines are that document\'s by construction',
      ))
      .select('id, item_code, variant_key, qty, rack_id')
      .eq('stock_transfer_id', id)
      .order('created_at');
    if (oldLinesErr) return c.json({ error: 'load_failed', reason: oldLinesErr.message }, 500);
    oldLineRows = (oldLines ?? []) as typeof oldLineRows;

    sameBuckets = oldLineRows.length === newLineRows.length && oldLineRows.every((o, i) =>
      o.item_code === newLineRows[i]!.item_code
      && (o.variant_key ?? '') === newLineRows[i]!.variant_key
      && Number(o.qty) === newLineRows[i]!.qty);

    if (!sameBuckets) {
      const bucketKey = (itemCode: string, variantKey: string | null) => `${itemCode}::${variantKey ?? ''}`;
      const oldByBucket = new Map<string, number>();
      for (const l of oldLineRows) {
        const k = bucketKey(l.item_code, l.variant_key);
        oldByBucket.set(k, (oldByBucket.get(k) ?? 0) + Number(l.qty));
      }
      const newByBucket = new Map<string, number>();
      for (const l of newLineRows) {
        const k = bucketKey(l.item_code, l.variant_key);
        newByBucket.set(k, (newByBucket.get(k) ?? 0) + l.qty);
      }

      const shortages: Array<{ itemCode: string; variantKey: string; requested: number; available: number }> = [];
      for (const [k, requested] of newByBucket.entries()) {
        const [itemCode, variantKey] = k.split('::');
        const { data: lots, error: lotsErr } = await db
          .from('v_inventory_lots_open', companyScope(c))
          .select('qty_remaining')
          .eq('warehouse_id', before.from_warehouse_id)
          .eq('item_code', itemCode)
          .eq('variant_key', variantKey);
        if (lotsErr) return c.json({ error: 'stock_check_failed', reason: lotsErr.message }, 500);
        const currentOpen = (lots ?? []).reduce((s: number, r: { qty_remaining: number | null }) => s + Number(r.qty_remaining ?? 0), 0);
        const available = currentOpen + (oldByBucket.get(k) ?? 0);
        if (requested > available) shortages.push({ itemCode: itemCode!, variantKey: variantKey ?? '', requested, available });
      }
      if (shortages.length) {
        const message = shortages
          .map((s) => `${s.itemCode}${s.variantKey ? ` (${s.variantKey})` : ''}: requested ${s.requested}, only ${s.available} available at the source warehouse`)
          .join('; ');
        return c.json({ error: 'insufficient_stock', message, shortages }, 409);
      }
    }
  }

  if (hasHeaderNotes) {
    const { error } = await db
      .from('stock_transfers', companyIdScope(co.companyId))
      .update({ notes: (body.notes as string | null) ?? null })
      .eq('id', id);
    if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  }

  let movementErrors: string[] = [];
  if (itemsInput && sameBuckets) {
    for (let i = 0; i < oldLineRows.length; i++) {
      const { error } = await db
        .from('stock_transfer_lines', CENTRALISED(
          'the header read above already proved this transfer is this company\'s — updating its own line by id',
        ))
        .update({ product_name: newLineRows[i]!.product_name, notes: newLineRows[i]!.notes, rack_id: newLineRows[i]!.rack_id })
        .eq('id', oldLineRows[i]!.id);
      if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
    }
  } else if (itemsInput) {
    const rev = await reverseMovements(db.unscoped(
      'library hand-off: reverseMovements resolves the rows to reverse from this document id, which the company-scoped read above already proved is ours',
    ), 'STOCK_TRANSFER', id, user?.id ?? null);
    if (!rev.ok || rev.failed > 0) {
      return c.json({ error: 'reversal_incomplete', reason: rev.reason ?? 'partial reversal', reversal: rev }, 500);
    }

    const { error: delErr } = await db
      .from('stock_transfer_lines', CENTRALISED(
        'the header read above already proved this transfer is this company\'s — replacing its own lines',
      ))
      .delete().eq('stock_transfer_id', id);
    if (delErr) return c.json({ error: 'lines_replace_failed', reason: delErr.message }, 500);

    const { error: insErr } = await db
      .from('stock_transfer_lines', companyScope(c))
      .insert(newLineRows.map((l) => ({ ...l, stock_transfer_id: id })));
    if (insErr) return c.json({ error: 'lines_replace_failed', reason: insErr.message }, 500);

    movementErrors = await writeTransferMovements(
      db,
      { id, transfer_no: before.transfer_no, from_warehouse_id: before.from_warehouse_id, to_warehouse_id: before.to_warehouse_id },
      user?.id ?? '', before.company_id, c,
    );
  }

  const rackNames = itemsInput ? await rackLabelsById(
    db.unscoped('library hand-off: the rack read filters by the companyId passed beside it'),
    co.companyId, [...oldLineRows.map((l) => l.rack_id), ...newLineRows.map((l) => l.rack_id)],
  ) : new Map<string, string>();
  const rackChanges = itemsInput
    ? transferRackChanges(oldLineRows, newLineRows, (rid) => (rackNames instanceof Error ? rid : (rackNames.get(rid) ?? rid)))
    : [];

  await recordEntityAudit(db.unscoped(
    'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
  ), {
    entityType: 'STOCK_TRANSFER',
    entityId: id,
    entityDocNo: before.transfer_no,
    action: 'UPDATE',
    actor: c.get('houzsUser'),
    companyId: before.company_id,
    note: movementErrors.length ? `Item edit — movement re-apply INCOMPLETE: ${movementErrors.join('; ')}` : undefined,
    fieldChanges: compactChanges([
      ...(hasHeaderNotes ? [fieldChange('notes', before.notes, (body.notes as string | null) ?? null)] : []),
      ...(itemsInput ? [
        fieldChange('lineCount', oldLineRows.length, newLineRows.length),
        fieldChange('totalQty', oldLineRows.reduce((s, l) => s + Number(l.qty), 0), newLineRows.reduce((s, l) => s + l.qty, 0)),
      ] : []),
      ...rackChanges,
    ]),
  });

  if (movementErrors.length) {
    return c.json({ error: 'transfer_movements_failed', id, transferNo: before.transfer_no, movementErrors }, 422);
  }
  const rackErrors = itemsInput ? await syncTransferRacks(db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'), co.companyId, before, newLineRows, user.id) : [];

  const { data: after, error: afterErr } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .select(HEADER).eq('id', id).maybeSingle();
  if (afterErr) return c.json({ error: 'load_failed', reason: afterErr.message }, 500);
  return c.json({ transfer: after, rackErrors: rackErrors.length ? rackErrors : undefined });
});

export async function writeTransferMovements(
  db: ScopedDb,
  header: { id: string; transfer_no: string; from_warehouse_id: string; to_warehouse_id: string },
  userId: string,
  companyId: number | null,
  c: CompanyScopeCtx,
): Promise<string[]> {
  const movementErrors: string[] = [];
  const readLines = (cols: string) => db
    .from('stock_transfer_lines', CENTRALISED(
      'header.id was minted by the company-scoped insert in the caller moments ago, so these lines are that document\'s by construction',
    ))
    .select(cols)
    .eq('stock_transfer_id', header.id);
  let { data: lines, error: linesErr } = await readLines('item_code, product_name, variant_key, qty, batch_no, strict_batch, relabel_batch_no');
  if (linesErr?.code === '42703') ({ data: lines, error: linesErr } = await readLines('item_code, product_name, variant_key, qty, batch_no, strict_batch'));
  if (linesErr?.code === '42703') ({ data: lines, error: linesErr } = await readLines('item_code, product_name, variant_key, qty'));
  if (linesErr) return [unreadableMovementError(`the lines of transfer ${header.transfer_no}`, linesErr)];
  const lineList = (lines as unknown as Array<{ item_code: string; product_name: string | null; variant_key: string | null; qty: number; batch_no?: string | null; strict_batch?: boolean | null; relabel_batch_no?: string | null }> | null) ?? [];

  const batchByBucket = new Map<string, string | null>();
  try {
    const { data: lots, error: lotsErr } = await db
      .from('v_inventory_lots_open', companyScope(c))
      .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining')
      .eq('warehouse_id', header.from_warehouse_id)
      .not('batch_no', 'is', null)
      .gt('qty_remaining', 0);
    if (!lotsErr) {
      const batchesByBucket = new Map<string, Set<string>>();
      /* eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- the scoped builder types `data` as non-null on this branch, but PostgREST really does return a null body (a 42703 on a column this view lacks pre-0120 is the case this whole try/catch exists for). The type is the optimistic one; the `?? []` is the true one. */
      for (const r of (lots ?? []) as Array<{
        item_code: string; variant_key: string | null; batch_no: string | null;
      }>) {
        if (!r.batch_no) continue;
        const k = `${r.item_code}::${r.variant_key ?? ''}`;
        const set = batchesByBucket.get(k) ?? new Set<string>();
        set.add(r.batch_no);
        batchesByBucket.set(k, set);
      }
      for (const [k, set] of batchesByBucket.entries()) {
        batchByBucket.set(k, set.size === 1 ? [...set][0]! : null);
      }
    }
  } catch { }

  const payload = buildTransferPayload(lineList, batchByBucket);
  if (payload.length > 0) {
    try {
      const { error: rpcErr } = await db.unscoped(
        'an RPC, which this wrapper deliberately does not cover: fn_stock_transfer_apply takes p_company_id explicitly and scopes inside the transaction',
      ).rpc('fn_stock_transfer_apply', {
        p_from_warehouse_id: header.from_warehouse_id,
        p_to_warehouse_id:   header.to_warehouse_id,
        p_source_doc_id:     header.id,
        p_source_doc_no:     header.transfer_no,
        p_company_id:        companyId ?? null,
        p_performed_by:      userId,
        p_lines:             payload,
      });
      /* eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- PostgrestError types `message` as a plain string, but an RPC that fails at the edge (transport, 502 from the pooler) surfaces an error object without one, and an operator reading "TRANSFER ST-2608-001: undefined" learns nothing. */
      if (rpcErr) movementErrors.push(`TRANSFER ${header.transfer_no}: ${rpcErr.message ?? 'movement apply failed'}`);
      if (!rpcErr) {
        await reconcileUncostedAfterIn(
          db.unscoped(
            'library hand-off: the retro-cost walker takes the raw client and resolves lots from the movement rows this transfer just wrote',
          ),
          payload.map((p) => ({
            movement_type: 'IN',
            warehouse_id: header.to_warehouse_id,
            item_code: p.item_code,
            variant_key: p.variant_key,
            qty: p.qty,
          })),
          userId,
        );
      }
    } catch (e) {
      movementErrors.push(`TRANSFER ${header.transfer_no}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  try {
    const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
    await recomputeAllocationAfterSave(db.unscoped(
      'library hand-off: the B2C allocation walker is a system-wide recompute across both companies by design',
    ), 'post-transfer');
  } catch (e) { /* eslint-disable-next-line no-console */ console.error('[so-allocation] post-transfer failed:', e); }
  return movementErrors;
}

stockTransfers.post('/', async (c) => {
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; }
  catch { return c.json({ error: 'invalid_json' }, 400); }
  if (body.status === 'DRAFT') return c.json({ error: 'draft_status_not_supported', message: 'DRAFT was removed in migration 0078.' }, 400);
  const res = await createStockTransfer(c, body);
  if (res.body.error === 'insufficient_stock') markIdempotencyNoWrite(c);
  return c.json(res.body, res.status);
});

type CreateTransferStatus = 201 | 400 | 403 | 404 | 409 | 422 | 500;
export type CreateTransferResult = { status: CreateTransferStatus; body: Record<string, unknown> };

/** THE create path for a stock transfer (POSTED at once, movements written by
 *  fn_stock_transfer_apply): the manual POST and MRP's approved transfer
 *  suggestions both run it. An item may carry `batchNo`: the line then stores
 *  it and its OUT must draw exactly that batch (strict). */
export async function createStockTransfer(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  body: Record<string, unknown>,
): Promise<CreateTransferResult> {
  /* company-scope: the only by-id write here is the ROLLBACK — the header this
     handler inserted moments earlier is deleted when the child insert fails.
     insertHeader / insertWithDocNoRetry stamp the active company on that row, so
     the id is not caller-supplied and cannot name another company's document.
     Verified 2026-08-13 by reading the handler end to end. Each of those two
     statements now SAYS so, as a CENTRALISED reason the compiler made
     unavoidable, instead of relying on this paragraph being re-read. */
  const db = scmDb(c);
  const user = c.get('user');
  const fromWarehouseId = body.fromWarehouseId as string | undefined;
  const toWarehouseId   = body.toWarehouseId   as string | undefined;
  if (!fromWarehouseId) return { status: 400, body: { error: 'from_warehouse_required' } };
  if (!toWarehouseId)   return { status: 400, body: { error: 'to_warehouse_required' } };
  const items = (body.items as Array<Record<string, unknown>> | undefined) ?? [];
  if (items.length === 0) return { status: 400, body: { error: 'items_required' } };
  if (fromWarehouseId === toWarehouseId && !items.every((it) => givesDs(it) || takesDsOff(it))) {
    return { status: 400, body: { error: 'same_warehouse', message: 'Pick a different warehouse to send to. Only lines that give DS numbers may stay in the same warehouse.' } };
  }
  if (fromWarehouseId !== toWarehouseId && items.some(takesDsOff)) {
    return { status: 400, body: { error: 'ds_off_cross_warehouse', message: 'A DS number goes back to its batch inside one warehouse. Send it to another warehouse as a separate transfer.' } };
  }
  const createCo = requireActiveCompanyId(c);
  if (!createCo.ok) return { status: 409, body: createCo.refusal };

  const wanted = [...new Set([fromWarehouseId, toWarehouseId])];
  const { data: ownWhs, error: whErr } = await db
    .from('warehouses', companyScope(c)).select('id, code, name').in('id', wanted);
  if (whErr) return { status: 500, body: { error: 'warehouse_check_failed', reason: whErr.message } };
  if ((ownWhs ?? []).length !== wanted.length) return { status: 404, body: NOT_THIS_COMPANY };
  const rackBad = await transferRackRefusal(db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'), createCo.companyId, toWarehouseId, items.map(rackOf));
  if (rackBad) return { status: rackBad.status, body: rackBad.body };
  for (const it of items) {
    const qty = Number(it.qty ?? 0);
    if (!it.itemCode) return { status: 400, body: { error: 'invalid_line', message: 'Every line needs an item.' } };
    if (!Number.isInteger(qty) || qty <= 0) return { status: 400, body: { error: 'invalid_line', message: `${String(it.itemCode)}: qty must be a whole number above 0.` } };
  }

  const offItems = items.filter(takesDsOff);
  if (offItems.length > 0) {
    const offNos = offItems.map((it) => batchOf(it) ?? '');
    const { data: offTags, error: offErr } = await db.from('dead_stock_tags', companyScope(c)).select('ds_no, source_batch_no, status').in('ds_no', offNos);
    if (offErr) return { status: 500, body: { error: 'ds_check_failed', reason: offErr.message } };
    const byNo = new Map((offTags as Array<{ ds_no: string; source_batch_no: string | null; status: string }>).map((t) => [t.ds_no, t]));
    const bad = offItems.find((it) => {
      const t = byNo.get(batchOf(it) ?? '');
      return !t || t.status !== 'ACTIVE' || !t.source_batch_no || t.source_batch_no !== it.relabelTo || Number(it.qty) !== 1;
    });
    if (bad) return { status: 400, body: { error: 'ds_off_invalid', message: `${String(batchOf(bad))}: a DS number can only go back to the batch it was given from, one piece at a time.` } };
  }

  if (!items.every(givesDs)) {
    const { data: lots, error: lotErr } = await db.from('v_inventory_lots_open', companyScope(c))
      .select('item_code, variant_key, batch_no, qty_remaining')
      .eq('warehouse_id', fromWarehouseId)
      .in('item_code', [...new Set(items.map((it) => String(it.itemCode)))])
      .gt('qty_remaining', 0);
    if (lotErr) return { status: 500, body: { error: 'stock_check_failed', reason: lotErr.message } };
    const shortages = reopenShortages(items.map((it) => ({
      item_code: String(it.itemCode), variant_key: (it.variantKey as string | undefined) ?? '', qty: Number(it.qty),
      batch_no: batchOf(it), strict_batch: takesDsOff(it) || it.strictBatch === true,
    })), lots as unknown as OpenLot[]);
    if (shortages.length > 0) {
      const from = (ownWhs as unknown as Array<{ id: string; code: string | null; name: string | null }>).find((w) => w.id === fromWarehouseId);
      const warehouse = from?.code ?? from?.name ?? 'The sending warehouse';
      return { status: 409, body: { error: 'insufficient_stock', warehouse, message: createShortageMessage(warehouse, shortages), shortages } };
    }
  }

  const dsIndex = new Map<number, number>();
  let ds: { sources: Array<Array<string | null>>; numbers: string[][]; slots: DsSlot[][]; bulk: boolean[] } | null = null;
  const dsItems = items.map((it, i) => ({ it, i })).filter(({ it }) => givesDs(it));
  if (dsItems.length > 0) {
    dsItems.forEach(({ i }, k) => dsIndex.set(i, k));
    const sb = db.unscoped('library hand-off: planDsRelabel and mintDsNumbers filter every read by the companyId passed beside it');
    const plan = await planDsRelabel(sb, c, createCo.companyId, fromWarehouseId, dsItems.map(({ it }) => ({
      item_code: String(it.itemCode), variant_key: (it.variantKey as string | undefined) ?? '', qty: Number(it.qty), batch_no: batchOf(it),
      split: typeof it.splitFrom === 'string' && it.splitFrom === batchOf(it) && isDsBatch(batchOf(it)),
    })));
    if (!plan.ok) return plan.heldBy ? { status: 400, body: { error: 'ds_held_by_order', soDocNo: plan.heldBy, message: plan.message } } : { status: 409, body: { error: 'ds_source_short', message: plan.message } };
    let cats: Map<string, string | null>;
    try {
      cats = await loadDsCategories(sb, createCo.companyId, dsItems.map(({ it }) => String(it.itemCode)));
    } catch (e) {
      return { status: 500, body: { error: 'ds_check_failed', reason: e instanceof Error ? e.message : String(e) } };
    }
    const bulk = dsItems.map(({ it }) => isBulkDsCategory(cats.get(String(it.itemCode))));
    const slotSources = plan.sources.map((src, k) => (bulk[k] ? bulkBuckets(src).map((b) => b.batch) : src));
    const slots = planDsSlots(dsItems.map(({ it }, k) => ({ group: !bulk[k] && typeof it.setGroup === 'string' && it.setGroup.trim() ? it.setGroup.trim() : null, key: String(it.itemCode), qty: slotSources[k]!.length })));
    let minted: string[];
    try {
      minted = await mintDsNumbers(sb, createCo.companyId, companyDocPrefix(c), slots.count);
    } catch (e) {
      return { status: 500, body: { error: 'ds_number_failed', message: e instanceof Error ? e.message : String(e) } };
    }
    ds = { sources: plan.sources, slots: slots.units, numbers: slots.units.map((us) => us.map((u) => minted[u.slot]!)), bulk };
  }

  const relabelOnly = fromWarehouseId === toWarehouseId;
  const headerInsert: Record<string, unknown> = {
    status:             'POSTED',
    posted_at:          new Date().toISOString(),
    ack_required:       !relabelOnly,
    needs_delivery:     relabelOnly ? false : needsDeliveryInput(body.needsDelivery),
    ds_relabel:         relabelOnly,
    from_warehouse_id:  fromWarehouseId,
    to_warehouse_id:    toWarehouseId,
    notes:              (body.notes as string | undefined) ?? null,
    created_by:         user.id,
  };
  if (body.transferDate) headerInsert.transfer_date = body.transferDate;

  const pf = await assertAuditWritable(db.unscoped(
    'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId',
  ), { entityType: 'STOCK_TRANSFER', action: 'CREATE', companyId: activeCompanyId(c) });
  if (!pf.ok) return { status: 409, body: auditUnavailableBody() };

  const { data: headerData, error: hErr } = await insertWithDocNoRetry<{ id: string; transfer_no: string; from_warehouse_id: string; to_warehouse_id: string }>(
    () => nextTransferNo(db.unscoped(
      'library hand-off: mintMonthlyDocNo partitions by the per-company DOC-NUMBER PREFIX (companyDocPrefix), not by a predicate — its .like() for HC-ST-2608-% never matches 2990\'s numbers',
    ), c),
    (transferNo) => db
      .from('stock_transfers', companyScope(c))
      .insert({ transfer_no: transferNo, ...headerInsert }).select(HEADER).single(),
  );
  if (hErr) {
    if (hErr.code === '42501') return { status: 403, body: { error: 'forbidden', reason: hErr.message } };
    return { status: 500, body: { error: 'insert_failed', reason: hErr.message } };
  }
  const header = headerData as unknown as { id: string; transfer_no: string; from_warehouse_id: string; to_warehouse_id: string };

  const lineRows: Array<{
    stock_transfer_id: string; item_code: string; product_name: string | null; variant_key: string; qty: number;
    notes: string | null; rack_id: string | null; batch_no?: string | null; strict_batch?: boolean; relabel_batch_no?: string;
  }> = [];
  const dsTags: DsTagInsert[] = [];
  items.forEach((it, i) => {
    const base = {
      stock_transfer_id: header.id,
      item_code: String(it.itemCode),
      product_name: (it.productName as string | undefined) ?? null,
      variant_key: (it.variantKey as string | undefined) ?? '',
      notes: (it.notes as string | undefined) ?? null,
      rack_id: rackOf(it),
    };
    if (takesDsOff(it)) {
      lineRows.push({ ...base, qty: 1, batch_no: batchOf(it), strict_batch: true, relabel_batch_no: String(it.relabelTo) });
      return;
    }
    if (!givesDs(it)) {
      lineRows.push({
        ...base, qty: Math.max(0, Math.floor(Number(it.qty ?? 0))),
        ...(batchOf(it) ? { batch_no: batchOf(it) } : {}),
        ...(it.strictBatch === true ? { strict_batch: true } : {}),
      });
      return;
    }
    const k = dsIndex.get(i)!;
    if (ds?.bulk[k]) {
      bulkBuckets(ds.sources[k]!).forEach((bucket, u) => {
        const dsNo = ds!.numbers[k]![u]!;
        lineRows.push({ ...base, qty: bucket.qty, batch_no: bucket.batch, strict_batch: true, relabel_batch_no: dsNo });
        dsTags.push({
          company_id: createCo.companyId, ds_no: dsNo, item_code: base.item_code, variant_key: base.variant_key, product_name: base.product_name,
          warehouse_id: toWarehouseId, rack_id: base.rack_id, source_batch_no: bucket.batch, set_key: bucket.batch, set_seq: 1, set_size: 1, qty: bucket.qty,
          source_doc_type: 'STOCK_TRANSFER', source_doc_id: header.id, source_doc_no: header.transfer_no, created_by: user.id,
        });
      });
      return;
    }
    (ds?.sources[k] ?? []).forEach((src, u) => {
      const dsNo = ds!.numbers[k]![u]!;
      const slot = ds!.slots[k]![u]!;
      lineRows.push({ ...base, qty: 1, batch_no: src, strict_batch: true, relabel_batch_no: dsNo });
      dsTags.push({
        company_id: createCo.companyId, ds_no: dsNo, item_code: base.item_code, variant_key: base.variant_key, product_name: base.product_name,
        warehouse_id: toWarehouseId, rack_id: base.rack_id, source_batch_no: src, set_key: src, set_seq: slot.seq, set_size: slot.size,
        source_doc_type: 'STOCK_TRANSFER', source_doc_id: header.id, source_doc_no: header.transfer_no, created_by: user.id,
      });
    });
  });
  const { error: lErr } = await db
    .from('stock_transfer_lines', companyScope(c)).insert(lineRows);
  const tagErr = lErr ? null : await insertDsTags(db.unscoped('library hand-off: every tag row carries company_id = the active company, stamped above'), dsTags);
  if (lErr || tagErr) {
    await db.from('stock_transfers', CENTRALISED(
      'the ROLLBACK of the header this handler inserted seconds ago: the id was minted here, is not caller-supplied, and cannot name another company\'s document — while a predicate WOULD strand the row whenever the active company is unresolved',
    )).delete().eq('id', header.id);
    return { status: 500, body: { error: lErr ? 'lines_insert_failed' : 'ds_tags_insert_failed', reason: lErr?.message ?? tagErr } };
  }

  const movementErrors = await writeTransferMovements(db, header, user.id, activeCompanyId(c) ?? null, c);

  const transferChanges = compactChanges([
    fieldChange('fromWarehouseId', null, fromWarehouseId),
    fieldChange('toWarehouseId', null, toWarehouseId),
    fieldChange('transferDate', null, (body.transferDate as string | undefined) ?? null),
    fieldChange('lineCount', null, lineRows.length),
    fieldChange('totalQty', null, lineRows.reduce((s, l) => s + l.qty, 0)),
    fieldChange('notes', null, (body.notes as string | undefined) ?? null),
    fieldChange('needsDelivery', null, needsDeliveryInput(body.needsDelivery)),
    ...(dsTags.length ? [fieldChange('dsNumbers', null, [...new Set(dsTags.map((t) => t.ds_no))].join(', '))] : []),
  ]);

  if (movementErrors.length) {
    await db.from('stock_transfers', CENTRALISED(
      'auto-cancel of the header this handler inserted seconds ago — the same handler-minted id as the rollback above, not caller-supplied',
    ))
      .update({ status: 'CANCELLED', cancelled_at: new Date().toISOString() })
      .eq('id', header.id);
    if (dsTags.length) await voidDsTagsOf(db.unscoped('library hand-off: voidDsTagsOf filters by the companyId passed beside it'), createCo.companyId, header.id, 'Stock transfer auto-cancelled: its stock moves failed');
    await recordEntityAudit(db.unscoped(
      'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
    ), {
      entityType: 'STOCK_TRANSFER',
      entityId: header.id,
      entityDocNo: header.transfer_no,
      action: 'CREATE',
      actor: c.get('houzsUser'),
      companyId: activeCompanyId(c),
      statusSnapshot: 'CANCELLED',
      note: `Auto-cancelled — movements failed: ${movementErrors.join('; ')}`,
      fieldChanges: transferChanges,
    });
    return { status: 422, body: {
      error: 'transfer_movements_failed',
      id: header.id,
      transferNo: header.transfer_no,
      status: 'CANCELLED',
      movementErrors,
    } };
  }

  await recordEntityAudit(db.unscoped(
    'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
  ), {
    entityType: 'STOCK_TRANSFER',
    entityId: header.id,
    entityDocNo: header.transfer_no,
    action: 'CREATE',
    actor: c.get('houzsUser'),
    companyId: activeCompanyId(c),
    statusSnapshot: 'POSTED',
    fieldChanges: transferChanges,
  });

  const rackErrors = await syncTransferRacks(db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'), createCo.companyId, header, lineRows, user.id);

  await syncDsTagQty(db.unscoped('library hand-off: syncDsTagQty filters by the companyId passed beside it'), createCo.companyId, dsNumbersPutBack(lineRows));
  return { status: 201, body: {
    id: header.id,
    transferNo: header.transfer_no,
    dsNumbers: [...new Set(dsTags.map((t) => t.ds_no))],
    rackErrors: rackErrors.length ? rackErrors : undefined,
  } };
}

stockTransfers.patch('/:id/cancel', async (c) => {
  const db = scmDb(c);
  const user = c.get('user');
  const id = c.req.param('id');

  /* Company scope. This handler was missed by the 2026-07-22 owner audit that
     scoped every sibling flow: the before-read and the CANCELLED flip were both
     id-only, so a caller in company A holding B's transfer UUID could cancel B's
     POSTED transfer AND drive reverseMovements over B's stock. stock-takes.ts:437
     carries the same fix and its comment names this exact class. Found 2026-08-13
     by a code audit, verified against both handlers before fixing. */
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: beforeRow } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .select('transfer_no, status, from_warehouse_id, to_warehouse_id, company_id')
    .eq('id', id)
    .maybeSingle();
  if (!beforeRow) return c.json(NOT_THIS_COMPANY, 404);
  const beforeTransfer = beforeRow as {
    transfer_no: string; status: string;
    from_warehouse_id: string | null; to_warehouse_id: string | null; company_id: number | null;
  } | null;

  const pf = await assertAuditWritable(db.unscoped(
    'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId',
  ), { entityType: 'STOCK_TRANSFER', entityId: id, action: 'CANCEL', companyId: beforeTransfer?.company_id ?? null });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  if (String(beforeTransfer?.status ?? '').toUpperCase() !== 'CANCELLED') {
    const moved = await reverseWouldGoNegative(db.unscoped(
      'library hand-off: the guard reads the movements of this transfer and the lots they would drain, each under the company predicate it is given',
    ), { sourceDocTypes: ['STOCK_TRANSFER'], docId: id, docNo: beforeTransfer?.transfer_no ?? 'this transfer', companyId: co.companyId });
    if (moved) return c.json(moved.body, moved.status);
  }

  const { data, error } = await db
    .from('stock_transfers', companyIdScope(co.companyId))
    .update({ status: 'CANCELLED', cancelled_at: new Date().toISOString() })
    .eq('id', id).neq('status', 'CANCELLED')
    .select('id, status, cancelled_at').maybeSingle();
  if (error) return c.json({ error: 'cancel_failed', reason: error.message }, 500);
  if (!data) {
    if (String(beforeTransfer?.status ?? '').toUpperCase() !== 'CANCELLED') return c.json({ error: 'already_cancelled' }, 409);
    const claim = await claimTransferReversal(db, co.companyId, id);
    if (!claim.ok) return c.json(claim.body, claim.status);
    const again = await reverseMovements(db.unscoped(
      'library hand-off: reverseMovements resolves the rows to reverse from this document id, which the company-scoped read above already proved is ours',
    ), 'STOCK_TRANSFER', id, user.id);
    const stillShort = !again.ok || again.failed > 0;
    if (!stillShort) {
      await voidDsTagsOf(db.unscoped('library hand-off: voidDsTagsOf filters by the companyId passed beside it'), co.companyId, id, `Stock transfer ${beforeTransfer?.transfer_no ?? id} cancelled`);
      await putDsBack(c, co.companyId, id, beforeTransfer?.transfer_no ?? id);
    }
    const rackErrors = beforeTransfer?.from_warehouse_id && beforeTransfer.to_warehouse_id
      ? await syncTransferRacks(db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'), co.companyId, { transfer_no: beforeTransfer.transfer_no, from_warehouse_id: beforeTransfer.from_warehouse_id, to_warehouse_id: beforeTransfer.to_warehouse_id }, [], user.id)
      : [];
    if (again.reversed > 0 || stillShort) {
      await recordEntityAudit(db.unscoped(
        'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
      ), {
        entityType: 'STOCK_TRANSFER', entityId: id, entityDocNo: beforeTransfer?.transfer_no ?? null,
        action: 'CANCEL', actor: c.get('houzsUser'), companyId: beforeTransfer?.company_id ?? null, statusSnapshot: 'CANCELLED',
        note: stillShort
          ? `Stock reversal retried, still INCOMPLETE — ${again.failed} failed: ${again.reason ?? 'partial reversal'}`
          : `Stock reversal finished on retry — ${again.reversed} movement(s) reversed`,
        fieldChanges: compactChanges([fieldChange('movementsReversed', null, again.reversed), fieldChange('movementsFailed', null, again.failed)]),
      });
    }
    return c.json({
      transfer: { id, status: 'CANCELLED' },
      resumed: true,
      reversal: { reversed: again.reversed, skipped: again.skipped, failed: again.failed },
      reversalErrors: stillShort ? [again.reason ?? 'partial reversal'] : undefined,
      rackErrors: rackErrors.length ? rackErrors : undefined,
    });
  }

  const rev = await reverseMovements(db.unscoped(
    'library hand-off: reverseMovements resolves the rows to reverse from this document id, which the company-scoped flip directly above already proved is ours',
  ), 'STOCK_TRANSFER', id, user?.id ?? null);
  const revIncomplete = !rev.ok || rev.failed > 0;
  const rackErrors = beforeTransfer?.from_warehouse_id && beforeTransfer.to_warehouse_id
    ? await syncTransferRacks(db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'), co.companyId, { transfer_no: beforeTransfer.transfer_no, from_warehouse_id: beforeTransfer.from_warehouse_id, to_warehouse_id: beforeTransfer.to_warehouse_id }, [], user.id)
    : [];

  await recordEntityAudit(db.unscoped(
    'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId',
  ), {
    entityType: 'STOCK_TRANSFER',
    entityId: id,
    entityDocNo: beforeTransfer?.transfer_no ?? null,
    action: 'CANCEL',
    actor: c.get('houzsUser'),
    companyId: beforeTransfer?.company_id ?? null,
    statusSnapshot: 'CANCELLED',
    note: revIncomplete
      ? `Stock reversal INCOMPLETE — ${rev.failed} failed: ${rev.reason ?? 'partial reversal'}`
      : undefined,
    fieldChanges: compactChanges([
      ...statusChange(beforeTransfer?.status, 'CANCELLED'),
      fieldChange('movementsReversed', null, rev.reversed),
      fieldChange('movementsSkipped', null, rev.skipped),
      fieldChange('movementsFailed', null, rev.failed),
    ]),
  });

  const dsVoidError = revIncomplete ? null : await voidDsTagsOf(db.unscoped('library hand-off: voidDsTagsOf filters by the companyId passed beside it'), co.companyId, id, `Stock transfer ${beforeTransfer?.transfer_no ?? id} cancelled`);
  const dsBackError = revIncomplete ? null : await putDsBack(c, co.companyId, id, beforeTransfer?.transfer_no ?? id);
  try {
    const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
    await recomputeAllocationAfterSave(db.unscoped(
      'library hand-off: the B2C allocation walker is a system-wide recompute across both companies by design',
    ), 'post-transfer-cancel');
  } catch (e) { /* eslint-disable-next-line no-console */ console.error('[so-allocation] post-cancel failed:', e); }

  return c.json({
    transfer: data,
    reversal: { reversed: rev.reversed, skipped: rev.skipped, failed: rev.failed },
    reversalErrors: revIncomplete ? [rev.reason ?? 'partial reversal'] : undefined,
    rackErrors: rackErrors.length ? rackErrors : undefined,
    dsVoidError: dsVoidError ?? dsBackError ?? undefined,
  });
});

stockTransfers.patch('/:id/reopen', reopenStockTransferHandler);

stockTransfers.patch('/:id/post', async (c) => {
  const db = scmDb(c);
  const id = c.req.param('id');
  const { data } = await db
    .from('stock_transfers', companyScope(c)).select(HEADER).eq('id', id).maybeSingle();
  if (!data) return c.json({ error: 'not_found' }, 404);
  const row = data as unknown as { status: string };
  if (row.status === 'POSTED') return c.json({ transfer: data });
  return c.json({ error: 'cannot_post', message: `Cannot post a ${row.status} transfer.` }, 409);
});
