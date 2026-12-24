import { afterResponse } from '../../lib/after-response';
import type { getSupabaseService } from '../../db/supabase';
import { doCountsAsDelivered, doHasArrived } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import type { DoShipFailure, DoShipFlip, DoShipTail } from './do-ship-atomic';
import { compactChanges, fieldChange, recordEntityAudit } from './entity-audit';
import { chunkIn } from './paginate-all';
import { syncSoDeliveredFromDo } from './so-delivery-sync';
import { isSoLineOverDelivered } from './so-remaining-by-item';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';
import type { StockTx, StockTxClient, StockTxFailure } from './stock-post-tx';
import { soNumbersOfDos } from './tms-do-so-membership';
import { blockedSos, cancelledRefusal, postageRefusals, unitsInStock, type CheckedLine, type PostageRefusal } from './tms-postage-check';
import { MAX_DO_IDS } from './tms-postage-do-lines';
import { isUuid } from './tms-postage-drafts-parse';

type Sb = ReturnType<typeof getSupabaseService>;

/** The lorry DO's own ship path, handed in by the route that owns it. */
export type PostageShipRules = {
  shipInTx: (tx: StockTx, doId: string, performedBy: string, flip: DoShipFlip) => Promise<{ ok: true; tail: DoShipTail } | DoShipFailure | StockTxFailure>;
  finishShips: (sb: Sb, tails: readonly DoShipTail[]) => Promise<void>;
};

export type ConfirmPostageDeps = { sb: Sb; runTx: StockTx; companyId: number; actor: string; rules: PostageShipRules };

/** One DO's answer. A DO whose outcome is not known has none, and the TMS asks again. */
export type ConfirmedDo = { doId: string; confirmed: boolean; refusal: PostageRefusal | null };

type DoRow = { id: string; do_number: string; so_doc_no: string | null; status: string; on_hold: boolean; delivery_type: string; warehouse_id: string | null; courier_tracking_no: string | null };
type Verdict = { doId: string; doNumber: string; soNumbers: readonly string[]; warehouseId: string | null; onTheWay: boolean; outcome: 'confirmed' | 'ship' | PostageRefusal };

/** The body of contract endpoint 9: 1 to 100 distinct DO ids, or the reason it is refused. */
export function parseConfirmPostage(body: unknown): { ok: true; ids: string[] } | { ok: false; message: string } {
  const doIds = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>).doIds : undefined;
  if (!Array.isArray(doIds) || doIds.length === 0) return { ok: false, message: 'doIds must be a list of at least one DO id' };
  if (doIds.length > MAX_DO_IDS) return { ok: false, message: `doIds has ${doIds.length} DOs, at most ${MAX_DO_IDS}` };
  if (!doIds.every(isUuid)) return { ok: false, message: 'doIds has a value that is not a DO id' };
  const ids = doIds.map((id) => id.toLowerCase());
  if (new Set(ids).size < ids.length) return { ok: false, message: 'doIds names the same DO twice' };
  return { ok: true, ids };
}

function statusOutcome(d: DoRow): Verdict['outcome'] {
  if (d.delivery_type !== 'POSTAGE') return { error: 'not_postage', message: `${d.do_number} is not a postage DO.` };
  if (d.status === 'CANCELLED') return cancelledRefusal(d.do_number);
  if (doCountsAsDelivered(d.status)) return 'confirmed';
  if (!d.courier_tracking_no?.trim()) return { error: 'wrong_status', message: `${d.do_number} has no courier tracking number yet.` };
  return 'ship';
}

async function judge(deps: ConfirmPostageDeps, ids: readonly string[]): Promise<Verdict[]> {
  const { sb, companyId } = deps;
  const read = await chunkIn<DoRow>(ids, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, so_doc_no, status, on_hold, delivery_type, warehouse_id, courier_tracking_no'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (read.error || read.truncated) throw new Error('Could not read the DOs');
  const byId = new Map(read.data.map((d) => [d.id, d]));
  const outcomes = new Map(read.data.map((d) => [d.id, statusOutcome(d)]));
  const live = read.data.filter((d) => ['confirmed', 'ship'].includes(String(outcomes.get(d.id))));

  const lines = await chunkIn<CheckedLine>(live.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_code, item_group, description, qty'), companyId)
      .in('delivery_order_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) throw new Error('Could not read the DO lines');
  const members = await soNumbersOfDos(sb, companyId, live, lines.data);
  if (!members.ok) throw new Error(members.message);
  const soNumbers = (id: string) => members.byDo.get(id) ?? [];
  const toShip = live.filter((d) => outcomes.get(d.id) === 'ship').map((d) => ({ ...d, soNumbers: soNumbers(d.id) }));
  const refusals = await postageRefusals(sb, companyId, toShip, lines.data);

  return ids.map((doId): Verdict => {
    const d = byId.get(doId);
    if (!d) return { doId, doNumber: '', soNumbers: [], warehouseId: null, onTheWay: false, outcome: { error: 'not_found_in_company', message: 'This company has no such delivery order.' } };
    return {
      doId, doNumber: d.do_number, soNumbers: soNumbers(doId), warehouseId: d.warehouse_id,
      onTheWay: doCountsAsDelivered(d.status) && !doHasArrived(d.status),
      outcome: refusals.get(doId) ?? outcomes.get(doId)!,
    };
  });
}

const flipTo = (deps: ConfirmPostageDeps, v: Verdict): DoShipFlip => async (tx) => {
  const { data, error } = await tx.from('delivery_orders').update({ status: 'LOADED', updated_at: new Date().toISOString() })
    .eq('id', v.doId).eq('company_id', deps.companyId).eq('status', 'DRAFT').eq('on_hold', false).select('id, status').maybeSingle() as { data: { id: string; status: string } | null; error: { message: string; code?: string } | null };
  if (error) return { ok: false, reason: isSoLineOverDelivered(error) ? 'over_delivery' : 'update_failed', detail: error.message };
  if (!data) return { ok: false, reason: 'status_changed' };
  const audit = await recordEntityAudit(tx as unknown as Parameters<typeof recordEntityAudit>[0], {
    entityType: 'DELIVERY_ORDER',
    entityId: v.doId,
    entityDocNo: v.doNumber,
    action: 'UPDATE',
    actor: { name: deps.actor },
    companyId: deps.companyId,
    statusSnapshot: 'LOADED',
    source: 'tms',
    note: 'Courier order made: confirmed, stock out',
    fieldChanges: compactChanges([fieldChange('status', 'DRAFT', 'LOADED')]),
  });
  return audit.recorded ? { ok: true, data } : { ok: false, reason: 'update_failed', detail: `history row refused: ${audit.reason}` };
};

async function tookOtherStock(tx: StockTxClient, companyId: number, { doId, warehouseId }: Verdict): Promise<boolean> {
  const { data, error } = await scopeToCompanyId(tx.from('inventory_movements').select('warehouse_id, item_code').eq('source_doc_id', doId), companyId)
    .eq('source_doc_type', 'DO').eq('movement_type', 'OUT') as { data: Array<{ warehouse_id: string; item_code: string }> | null; error: { message: string } | null };
  if (error) throw new Error(error.message);
  const moved = data ?? [];
  const inStock = await unitsInStock(tx as unknown as Sb, companyId, moved.map((m) => m.warehouse_id), moved.map((m) => m.item_code));
  return moved.some((m) => m.warehouse_id !== warehouseId || inStock(m.warehouse_id, m.item_code) < 0);
}

const stillAllowed = (deps: ConfirmPostageDeps, verdict: Verdict): StockTx => <R extends { ok: boolean }>(work: (tx: StockTxClient) => Promise<R>) =>
  deps.runTx<R | DoShipFailure>(async (tx) => {
    if ((await blockedSos(tx as unknown as Sb, deps.companyId, verdict.soNumbers)).size > 0) return { ok: false, reason: 'status_changed' };
    const out = await work(tx);
    return out.ok && await tookOtherStock(tx, deps.companyId, verdict) ? { ok: false, reason: 'short_stock' } : out;
  }) as Promise<R | StockTxFailure>;

async function shipOne(deps: ConfirmPostageDeps, verdict: Verdict): Promise<Verdict | null> {
  const { doId } = verdict;
  let why: string;
  try {
    const out = await deps.rules.shipInTx(stillAllowed(deps, verdict), doId, SCM_SYSTEM_STAFF_ID, flipTo(deps, verdict));
    if (out.ok) return { ...verdict, onTheWay: true, outcome: 'confirmed' };
    why = `${out.reason} ${out.detail ?? ''}`;
    const [now] = await judge(deps, [doId]);
    if (now.outcome !== 'ship') return now;
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  console.error(`[tms-postage-confirm] ${verdict.doNumber} is still a draft, the TMS will ask again:`, why);
  return null;
}

/**
 * Contract endpoint 9 (Houzs-TMS D15): the courier took the order, so each DRAFT
 * postage DO becomes Confirmed (LOADED) and its stock goes out, on the lorry DO's
 * ship path, one transaction per DO. No customer email: that waits for the
 * pickup. A DO that is Confirmed or further answers confirmed and is not changed.
 *
 * The TMS cancels the courier order of a refused DO, so a refusal is given only
 * for a reason that was read. After a ship that failed, the DO is judged again;
 * when that finds no reason, the DO is left out of the answer and the TMS asks
 * again. Null when no DO could be answered. The after-ship work is done for every
 * DO of the call that has left and not arrived: a call cut off half-way did not do
 * it, and the TMS asks again.
 */
export async function confirmPostageDos(deps: ConfirmPostageDeps, ids: readonly string[]): Promise<ConfirmedDo[] | null> {
  const answered: Verdict[] = [];
  for (const verdict of await judge(deps, ids)) {
    const known = verdict.outcome === 'ship' ? await shipOne(deps, verdict) : verdict;
    if (known) answered.push(known);
  }
  const confirmed = answered.filter((v) => v.outcome === 'confirmed');
  if (confirmed.length > 0) {
    await afterResponse('tms postage confirm', async () => {
      await syncSoDeliveredFromDo(deps.sb as unknown as Parameters<typeof syncSoDeliveredFromDo>[0], confirmed.flatMap((v) => v.soNumbers), SCM_SYSTEM_STAFF_ID);
      await deps.rules.finishShips(deps.sb, confirmed.filter((v) => v.onTheWay).map((v) => ({ deliveryOrderId: v.doId, companyId: deps.companyId, wroteOut: true })));
    });
  }
  if (answered.length === 0) return null;
  return answered.map(({ doId, outcome }) => (typeof outcome === 'string' ? { doId, confirmed: true, refusal: null } : { doId, confirmed: false, refusal: outcome }));
}
