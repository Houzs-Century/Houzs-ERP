import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { scmDb, companyScope, companyIdScope, CENTRALISED } from '../lib/scopedDb';
import { recordEntityAudit, compactChanges, fieldChange, statusChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { reopenShortages, reopenShortageMessage, type ReopenLine, type OpenLot } from '../lib/stock-transfer-reopen';
import { syncTransferRacks, transferStockNotBack, writeTransferMovements } from './stock-transfers';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Header = {
  transfer_no: string; status: string; from_warehouse_id: string; to_warehouse_id: string; company_id: number | null;
  ds_relabel: boolean | null; ack_required: boolean | null; acknowledged_at: string | null; acknowledged_by: string | null; acknowledged_by_name: string | null; cancelled_at: string | null;
};
type Line = ReopenLine & { product_name: string | null; rack_id: string | null; relabel_batch_no: string | null };

const REASON_MAX = 500;

/** PATCH /stock-transfers/:id/reopen: a CANCELLED transfer moves its goods again under the same number and is POSTED. */
export async function reopenStockTransferHandler(c: Ctx) {
  const db = scmDb(c);
  const user = c.get('user');
  const id = c.req.param('id') ?? '';
  let body: Record<string, unknown> = {};
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { body = {}; }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return c.json({ error: 'reason_required', message: 'Type why this transfer is being reopened.' }, 400);
  if (reason.length > REASON_MAX) return c.json({ error: 'reason_too_long', message: `Keep the reason under ${REASON_MAX} characters.` }, 400);

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: headRow, error: headErr } = await db.from('stock_transfers', companyIdScope(co.companyId))
    .select('transfer_no, status, from_warehouse_id, to_warehouse_id, company_id, ds_relabel, ack_required, acknowledged_at, acknowledged_by, acknowledged_by_name, cancelled_at')
    .eq('id', id).maybeSingle();
  if (headErr) return c.json({ error: 'load_failed', reason: headErr.message }, 500);
  if (!headRow) return c.json(NOT_THIS_COMPANY, 404);
  const head = { ...(headRow as unknown as Header) };
  if (head.status !== 'CANCELLED') return c.json({ error: 'not_cancelled', message: `Only a cancelled transfer can be reopened. This one is ${head.status}.` }, 409);
  if (head.from_warehouse_id === head.to_warehouse_id || head.ds_relabel === true) {
    return c.json({ error: 'ds_transfer_locked', message: 'This transfer moved DS numbers, so it cannot be reopened. Make a new transfer.' }, 409);
  }

  const { data: lineRows, error: lineErr } = await db.from('stock_transfer_lines', CENTRALISED(
    'the company-scoped header read above proved this transfer is ours; these are its own lines',
  )).select('item_code, product_name, variant_key, qty, batch_no, strict_batch, relabel_batch_no, rack_id').eq('stock_transfer_id', id).order('created_at');
  if (lineErr) return c.json({ error: 'load_failed', reason: lineErr.message }, 500);
  const lines = lineRows as unknown as Line[];
  if (lines.length === 0) return c.json({ error: 'no_lines', message: 'This transfer has no lines to move.' }, 409);
  if (lines.some((l) => l.relabel_batch_no)) {
    return c.json({ error: 'ds_transfer_locked', message: 'This transfer moved DS numbers, so it cannot be reopened. Make a new transfer.' }, 409);
  }

  const { data: movs, error: movErr } = await db.unscoped(
    'library hand-off: the movements are read by this document id, which the company-scoped header read above proved is ours',
  ).from('inventory_movements').select('movement_type, warehouse_id, item_code, variant_key, batch_no, qty')
    .eq('source_doc_type', 'STOCK_TRANSFER').eq('source_doc_id', id);
  if (movErr) return c.json({ error: 'load_failed', reason: movErr.message }, 500);
  if (transferStockNotBack(movs as unknown as Parameters<typeof transferStockNotBack>[0])) {
    return c.json({ error: 'cancel_unfinished', message: 'The cancel of this transfer has not finished moving the stock back. Finish the cancel first.' }, 409);
  }

  const { data: lots, error: lotErr } = await db.from('v_inventory_lots_open', companyScope(c))
    .select('item_code, variant_key, batch_no, qty_remaining')
    .eq('warehouse_id', head.from_warehouse_id)
    .in('item_code', [...new Set(lines.map((l) => l.item_code))])
    .gt('qty_remaining', 0);
  if (lotErr) return c.json({ error: 'stock_check_failed', reason: lotErr.message }, 500);
  const shortages = reopenShortages(lines, lots as unknown as OpenLot[]);
  const { data: wh, error: whErr } = await db.from('warehouses', companyIdScope(co.companyId)).select('name, code').eq('id', head.from_warehouse_id).maybeSingle();
  if (whErr) return c.json({ error: 'load_failed', reason: whErr.message }, 500);
  const whRow = wh as { name: string | null; code: string | null } | null;
  const whName = whRow?.code ?? whRow?.name ?? 'The sending warehouse';
  if (shortages.length) {
    return c.json({ error: 'insufficient_stock', warehouse: whName, message: reopenShortageMessage(whName, shortages), shortages }, 409);
  }

  const pf = await assertAuditWritable(db.unscoped(
    'library hand-off: the audit sink takes the raw client and is told the company explicitly as companyId',
  ), { entityType: 'STOCK_TRANSFER', entityId: id, action: 'REOPEN', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const reset: Record<string, unknown> = { status: 'POSTED', cancelled_at: null };
  if (head.ack_required) Object.assign(reset, { acknowledged_at: null, acknowledged_by: null, acknowledged_by_name: null });
  const claim = db.from('stock_transfers', companyIdScope(co.companyId)).update(reset).eq('id', id).eq('status', 'CANCELLED');
  const { data: won, error: wonErr } = await (head.cancelled_at ? claim.eq('cancelled_at', head.cancelled_at) : claim.is('cancelled_at', null))
    .select('id').maybeSingle();
  if (wonErr) return c.json({ error: 'reopen_failed', reason: wonErr.message }, 500);
  if (!won) return c.json({ error: 'reopen_conflict', message: 'Someone else changed this transfer just now. Open it again and check its status.' }, 409);

  const movementErrors = await writeTransferMovements(
    db, { id, transfer_no: head.transfer_no, from_warehouse_id: head.from_warehouse_id, to_warehouse_id: head.to_warehouse_id },
    user.id, co.companyId, c,
  );
  const auditDb = db.unscoped('library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId');
  if (movementErrors.length) {
    await db.from('stock_transfers', companyIdScope(co.companyId))
      .update({
        status: 'CANCELLED', cancelled_at: head.cancelled_at ?? new Date().toISOString(),
        acknowledged_at: head.acknowledged_at, acknowledged_by: head.acknowledged_by, acknowledged_by_name: head.acknowledged_by_name,
      })
      .eq('id', id);
    await recordEntityAudit(auditDb, {
      entityType: 'STOCK_TRANSFER', entityId: id, entityDocNo: head.transfer_no, action: 'REOPEN', actor: c.get('houzsUser'),
      companyId: co.companyId, statusSnapshot: 'CANCELLED',
      note: `Reopen failed, nothing moved, still cancelled: ${movementErrors.join('; ')}`,
    });
    return c.json({ error: 'transfer_movements_failed', message: 'The stock could not be moved, so the transfer stays cancelled. Nothing was changed.', movementErrors }, 409);
  }

  const rackErrors = await syncTransferRacks(
    db.unscoped('library hand-off: the rack ledger sync filters every read and write by the companyId passed beside it'),
    co.companyId, head, lines, user.id,
  );
  await recordEntityAudit(auditDb, {
    entityType: 'STOCK_TRANSFER', entityId: id, entityDocNo: head.transfer_no, action: 'REOPEN', actor: c.get('houzsUser'),
    companyId: co.companyId, statusSnapshot: 'POSTED', note: `Reason: ${reason}`,
    fieldChanges: compactChanges([
      ...statusChange('CANCELLED', 'POSTED'),
      fieldChange('totalQty', null, lines.reduce((s, l) => s + Number(l.qty), 0)),
      ...(head.ack_required && head.acknowledged_at ? [fieldChange('acknowledgedAt', head.acknowledged_at, null)] : []),
    ]),
  });
  return c.json({ transfer: { id, status: 'POSTED' }, rackErrors: rackErrors.length ? rackErrors : undefined });
}
