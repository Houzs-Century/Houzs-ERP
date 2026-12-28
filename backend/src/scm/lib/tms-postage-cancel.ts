import { afterResponse } from '../../lib/after-response';
import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import type { DoShipFlip } from './do-ship-atomic';
import { doHasDownstream, DOWNSTREAM_CHECK_FAILED } from './downstream-lock';
import type { PostedMovementRow } from './oversell-retrocost';
import { paginateAll } from './paginate-all';
import { syncSoDeliveredFromDo } from './so-delivery-sync';
import { recomputeAllocationAfterSave } from './stock-allocation-job';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';
import { STOCK_TX_ROLLED_BACK, type StockTx, type StockTxClient } from './stock-post-tx';
import { soNumbersOfDos } from './tms-do-so-membership';
import { flipPostageDo } from './tms-postage-move';
import type { PostageMoveResult } from './tms-postage-picked-up';
import { isoOrNull } from './tms-so-postage-dos';

type Sb = ReturnType<typeof getSupabaseService>;
type Written = PostedMovementRow[] | null | undefined;

/** The lorry DO's own cancel path, handed in by the route that owns it. */
export type PostageCancelRules = {
  reverseStock: (tx: StockTxClient, doId: string, performedBy: string) => Promise<{ errors: string[]; written: Written }>;
  settleReturnedCost: (sb: Sb, written: Written, performedBy: string) => Promise<unknown>;
  returnRacks: (tx: StockTxClient, doId: string, doNumber: string, performedBy: string, companyId: number) => Promise<void>;
};

export type PostageCancelDeps = { sb: Sb; runTx: StockTx; companyId: number; actor: string; rules: PostageCancelRules };

export type PostageCancelled =
  | { ok: true; result: PostageMoveResult }
  | { ok: false; status: 404 | 409 | 503; error: string; message: string };

type DoRow = { id: string; do_number: string; so_doc_no: string | null; status: string; delivery_type: string; dispatched_at: string | null; delivered_at: string | null };

const TRIES = 3;
const MAX_REASON = 500;
const NOT_PICKED_UP = new Set(['DRAFT', 'LOADED']);

/** The body of contract endpoint 7: why the parcel is cancelled, for the DO's history. */
export function parseCancel(body: unknown): { ok: true; reason: string } | { ok: false; message: string } {
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).reason : undefined;
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason || String(raw).length > MAX_REASON) return { ok: false, message: `reason must be a text of 1 to ${MAX_REASON} characters` };
  return { ok: true, reason };
}

async function readDo({ sb, companyId }: PostageCancelDeps, doId: string): Promise<DoRow | null> {
  const { data, error } = await scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, so_doc_no, status, delivery_type, dispatched_at, delivered_at').eq('id', doId), companyId).maybeSingle();
  if (error) throw new Error(`Could not read the DO: ${error.message}`);
  return data as DoRow | null;
}

async function refusalOf({ sb }: PostageCancelDeps, d: DoRow | null): Promise<Extract<PostageCancelled, { ok: false }> | null> {
  if (!d) return { ok: false, status: 404, error: 'not_found_in_company', message: 'This company has no such delivery order.' };
  if (d.delivery_type !== 'POSTAGE') return { ok: false, status: 409, error: 'not_postage', message: `${d.do_number} is not a postage DO.` };
  if (d.status === 'CANCELLED') return null;
  if (!NOT_PICKED_UP.has(d.status)) return { ok: false, status: 409, error: 'wrong_status', message: `${d.do_number} is ${d.status}: the parcel has left, so it cannot be cancelled.` };
  const lock = await doHasDownstream(sb as unknown as Parameters<typeof doHasDownstream>[0], d.id);
  if (!lock) return null;
  return lock.error === DOWNSTREAM_CHECK_FAILED
    ? { ok: false, status: 503, error: lock.error, message: `Could not check ${d.do_number} for a Sales Invoice or Delivery Return. Please try again.` }
    : { ok: false, status: 409, error: lock.error, message: `${d.do_number} has a Sales Invoice or Delivery Return. Cancel that first.` };
}

type Moved = { ok: true; written: Written } | { ok: false; reason: string; detail?: string };

function move(deps: PostageCancelDeps, d: DoRow, reason: string): Promise<Moved> {
  const flip: DoShipFlip = flipPostageDo({
    doId: d.id, doNumber: d.do_number, companyId: deps.companyId, actor: deps.actor, from: d.status, to: 'CANCELLED', dispatchedAt: null, delivered: null, unlessHeld: false,
    note: `Parcel cancelled: ${reason}`,
  });
  return deps.runTx(async (tx): Promise<Moved> => {
    const flipped = await flip(tx);
    if (!flipped.ok) return flipped;
    if (d.status === 'DRAFT') return { ok: true, written: [] };
    const back = await deps.rules.reverseStock(tx, d.id, SCM_SYSTEM_STAFF_ID);
    if (back.errors.length > 0) return { ok: false, reason: STOCK_TX_ROLLED_BACK, detail: back.errors.join('; ') };
    await deps.rules.returnRacks(tx, d.id, d.do_number, SCM_SYSTEM_STAFF_ID, deps.companyId);
    return { ok: true, written: back.written };
  });
}

async function afterCancel({ sb, companyId, rules }: PostageCancelDeps, d: DoRow, written: Written): Promise<void> {
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['cost', async () => (written?.length ? rules.settleReturnedCost(sb, written, SCM_SYSTEM_STAFF_ID) : null)],
    ['SO status', async () => {
      const lines = await paginateAll<{ delivery_order_id: string; so_item_id: string | null }>((from, to) =>
        scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id'), companyId).eq('delivery_order_id', d.id).order('id').range(from, to));
      if (lines.error || lines.truncated || !lines.data) throw new Error('Could not read the DO lines');
      const members = await soNumbersOfDos(sb, companyId, [d], lines.data);
      if (!members.ok) throw new Error(members.message);
      await syncSoDeliveredFromDo(sb as unknown as Parameters<typeof syncSoDeliveredFromDo>[0], members.byDo.get(d.id) ?? [], SCM_SYSTEM_STAFF_ID);
    }],
    ['stock allocation', () => recomputeAllocationAfterSave(sb as unknown as Parameters<typeof recomputeAllocationAfterSave>[0], 'post-postage-cancel')],
  ];
  for (const [what, step] of steps) {
    try {
      await step();
    } catch (e) {
      console.error(`[tms-postage-cancel] ${d.do_number} is cancelled, but its ${what} was not updated:`, e);
    }
  }
}

/**
 * Contract endpoint 7 (Houzs-TMS D3, D15): the courier order is cancelled, or there
 * never was one. A DRAFT or Confirmed (LOADED) postage DO becomes CANCELLED; the
 * stock a Confirmed one took goes back, in the count and on its racks, in the same
 * transaction, on the lorry DO's own reversal. Once the parcel is picked up it is refused.
 *
 * A DO with a live Sales Invoice or Delivery Return is refused, as in the office.
 * A cancel that could not be written changed nothing and is a 503. A repeat changes
 * nothing, but does the work after the response again: a call cut off may not have.
 */
export async function cancelPostageDo(deps: PostageCancelDeps, doId: string, reason: string): Promise<PostageCancelled> {
  for (let left = TRIES; left > 0; left -= 1) {
    const d = await readDo(deps, doId);
    const refusal = await refusalOf(deps, d);
    if (refusal || !d) return refusal!;
    const alreadyDone = d.status === 'CANCELLED';
    const moved: Moved = alreadyDone ? { ok: true, written: [] } : await move(deps, d, reason);
    if (moved.ok) {
      await afterResponse('tms postage cancel', () => afterCancel(deps, d, moved.written));
      return { ok: true, result: { doId: d.id, status: 'CANCELLED', dispatchedAt: isoOrNull(d.dispatched_at), deliveredAt: isoOrNull(d.delivered_at), soDelivered: false, alreadyDone } };
    }
    console.error(`[tms-postage-cancel] ${d.do_number} is still ${d.status}:`, moved.reason, moved.detail ?? '');
  }
  return { ok: false, status: 503, error: 'not_cancelled', message: 'The delivery order was not cancelled. Please try again' };
}
