import type { DoShipFlip } from './do-ship-atomic';
import { compactChanges, fieldChange, recordEntityAudit } from './entity-audit';
import { isSoLineOverDelivered } from './so-remaining-by-item';

/**
 * One status change of a postage DO, asked for by the TMS. `dispatchedAt` is null
 * when the move does not say when the parcel left. `unlessHeld`: a DO put on hold
 * since it was read does not move.
 */
export type PostageMove = {
  doId: string;
  doNumber: string;
  companyId: number;
  actor: string;
  from: string;
  to: 'LOADED' | 'IN_TRANSIT' | 'CANCELLED';
  dispatchedAt: string | null;
  unlessHeld: boolean;
  note: string;
};

/** Writes the status and its history row in the caller's transaction, only over the status that was read. */
export const flipPostageDo = (m: PostageMove): DoShipFlip => async (tx) => {
  const write = tx.from('delivery_orders')
    .update({ status: m.to, updated_at: new Date().toISOString(), ...(m.dispatchedAt ? { dispatched_at: m.dispatchedAt } : {}) })
    .eq('id', m.doId).eq('company_id', m.companyId).eq('status', m.from);
  const { data, error } = await (m.unlessHeld ? write.eq('on_hold', false) : write).select('id, status').maybeSingle() as { data: { id: string; status: string } | null; error: { message: string; code?: string } | null };
  if (error) return { ok: false, reason: isSoLineOverDelivered(error) ? 'over_delivery' : 'update_failed', detail: error.message };
  if (!data) return { ok: false, reason: 'status_changed' };
  const audit = await recordEntityAudit(tx as unknown as Parameters<typeof recordEntityAudit>[0], {
    entityType: 'DELIVERY_ORDER',
    entityId: m.doId,
    entityDocNo: m.doNumber,
    action: 'UPDATE',
    actor: { name: m.actor },
    companyId: m.companyId,
    statusSnapshot: m.to,
    source: 'tms',
    note: m.note,
    fieldChanges: compactChanges([fieldChange('status', m.from, m.to), m.dispatchedAt ? fieldChange('dispatchedAt', null, m.dispatchedAt) : null]),
  });
  return audit.recorded ? { ok: true, data } : { ok: false, reason: 'update_failed', detail: `history row refused: ${audit.reason}` };
};
