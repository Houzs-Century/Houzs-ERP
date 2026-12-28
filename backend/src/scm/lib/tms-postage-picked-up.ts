import { afterResponse } from '../../lib/after-response';
import type { getSupabaseService } from '../../db/supabase';
import { doCountsAsDelivered, doHasArrived } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { paginateAll } from './paginate-all';
import { syncSoDeliveredFromDo } from './so-delivery-sync';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';
import type { StockTx } from './stock-post-tx';
import { soNumbersOfDos } from './tms-do-so-membership';
import type { PostageShipRules } from './tms-postage-confirm';
import { cancelledRefusal } from './tms-postage-check';
import { flipPostageDo } from './tms-postage-move';
import { isoOrNull } from './tms-so-postage-dos';

type Sb = ReturnType<typeof getSupabaseService>;

export type PostagePickedUpDeps = {
  sb: Sb;
  runTx: StockTx;
  companyId: number;
  actor: string;
  rules: PostageShipRules;
  emailCustomer: (sb: Sb, doId: string) => Promise<unknown>;
};

/** The contract's `MoveResult`. */
export type PostageMoveResult = { doId: string; status: string; dispatchedAt: string | null; deliveredAt: string | null; soDelivered: boolean; alreadyDone: boolean };

export type PostagePickedUp =
  | { ok: true; result: PostageMoveResult }
  | { ok: false; status: 404 | 409 | 503; error: string; message: string };

/** What the moves of a postage DO read of it. */
export type PostageDoRow = { id: string; do_number: string; so_doc_no: string | null; status: string; delivery_type: string; courier_tracking_no: string | null; dispatched_at: string | null; delivered_at: string | null; customer_delivered_date: string | null };

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
export const MOVE_TRIES = 3;

/** One UTC time of a request body, as the database keeps it; null when it is missing or not a real time. */
export function utcTimeIn(body: unknown, field: string): string | null {
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[field] : undefined;
  const at = typeof raw === 'string' && UTC_TIME.test(raw) ? new Date(raw) : null;
  const iso = at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
  return iso && iso.slice(0, 19) === String(raw).slice(0, 19) ? iso : null;
}

/** The body of contract endpoint 5: when the courier collected the parcel, in UTC. */
export function parsePickedUp(body: unknown): { ok: true; pickedUpAt: string } | { ok: false; message: string } {
  const pickedUpAt = utcTimeIn(body, 'pickedUpAt');
  return pickedUpAt ? { ok: true, pickedUpAt } : { ok: false, message: 'pickedUpAt must be a UTC time such as 2026-12-22T03:15:00.000Z' };
}

/** The DO of this company, or null. A failed read throws. */
export async function readPostageDo({ sb, companyId }: PostagePickedUpDeps, doId: string): Promise<PostageDoRow | null> {
  const { data, error } = await scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, so_doc_no, status, delivery_type, courier_tracking_no, dispatched_at, delivered_at, customer_delivered_date').eq('id', doId), companyId).maybeSingle();
  if (error) throw new Error(`Could not read the DO: ${error.message}`);
  return data as PostageDoRow | null;
}

/** Why the courier's news cannot move this DO; null when it can. */
export function courierMoveRefusal(d: PostageDoRow | null): Extract<PostagePickedUp, { ok: false }> | null {
  if (!d) return { ok: false, status: 404, error: 'not_found_in_company', message: 'This company has no such delivery order.' };
  if (d.delivery_type !== 'POSTAGE') return { ok: false, status: 409, error: 'not_postage', message: `${d.do_number} is not a postage DO.` };
  if (d.status === 'CANCELLED') return { ok: false, status: 409, ...cancelledRefusal(d.do_number) };
  if (!doCountsAsDelivered(d.status) && !d.courier_tracking_no?.trim()) return { ok: false, status: 409, error: 'wrong_status', message: `${d.do_number} has no courier tracking number yet.` };
  return null;
}

async function move(deps: PostagePickedUpDeps, d: PostageDoRow, pickedUpAt: string): Promise<{ ok: true } | { ok: false; reason: string; detail?: string }> {
  const waiting = !doCountsAsDelivered(d.status);
  const flip = flipPostageDo({
    doId: d.id, doNumber: d.do_number, companyId: deps.companyId, actor: deps.actor, from: d.status, to: 'IN_TRANSIT', dispatchedAt: pickedUpAt, delivered: null, unlessHeld: false,
    note: waiting ? 'Courier collected the parcel before it was confirmed: stock out' : 'Courier collected the parcel',
  });
  return waiting ? deps.rules.shipInTx(deps.runTx, d.id, SCM_SYSTEM_STAFF_ID, flip) : deps.runTx(flip);
}

/** Every SO with goods in this parcel. A failed read throws. */
export async function soNumbersOfParcel({ sb, companyId }: Pick<PostagePickedUpDeps, 'sb' | 'companyId'>, d: Pick<PostageDoRow, 'id' | 'so_doc_no'>): Promise<string[]> {
  const lines = await paginateAll<{ delivery_order_id: string; so_item_id: string | null }>((from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id'), companyId).eq('delivery_order_id', d.id).order('id').range(from, to));
  if (lines.error || lines.truncated || !lines.data) throw new Error('Could not read the DO lines');
  const members = await soNumbersOfDos(sb, companyId, [d], lines.data);
  if (!members.ok) throw new Error(members.message);
  return members.byDo.get(d.id) ?? [];
}

async function afterPickup(deps: PostagePickedUpDeps, d: PostageDoRow, shipWork: boolean): Promise<void> {
  await deps.emailCustomer(deps.sb, d.id);
  await syncSoDeliveredFromDo(deps.sb as unknown as Parameters<typeof syncSoDeliveredFromDo>[0], await soNumbersOfParcel(deps, d), SCM_SYSTEM_STAFF_ID);
  if (shipWork) await deps.rules.finishShips(deps.sb, [{ deliveryOrderId: d.id, companyId: deps.companyId, wroteOut: true }]);
}

/**
 * Contract endpoint 5 (Houzs-TMS D3, D15): the courier collected the parcel. A
 * Confirmed postage DO goes to IN_TRANSIT with `dispatched_at` = the pickup time;
 * its stock already left. The customer email goes out here, once per DO.
 *
 * A DO still DRAFT (the ERP missed endpoint 9) ships in the same transaction. The
 * parcel has left the building, so a hold, a closed SO and short stock do not stop
 * it, and stock may go below zero. A move that could not be written is a 503 and
 * the TMS asks again. A repeat changes nothing, but does the work after the
 * response again while the parcel is on its way: a call cut off may not have done it.
 */
export async function markPostagePickedUp(deps: PostagePickedUpDeps, doId: string, pickedUpAt: string): Promise<PostagePickedUp> {
  for (let left = MOVE_TRIES; left > 0; left -= 1) {
    const d = await readPostageDo(deps, doId);
    const refusal = courierMoveRefusal(d);
    if (refusal || !d) return refusal!;
    const arrived = doHasArrived(d.status);
    const alreadyDone = arrived || d.status === 'IN_TRANSIT';
    const moved = alreadyDone ? { ok: true as const } : await move(deps, d, pickedUpAt);
    if (moved.ok) {
      if (!arrived) await afterResponse('tms postage picked up', () => afterPickup(deps, d, d.status !== 'LOADED' && d.status !== 'DISPATCHED'));
      return { ok: true, result: { doId: d.id, status: alreadyDone ? d.status : 'IN_TRANSIT', dispatchedAt: alreadyDone ? isoOrNull(d.dispatched_at) : pickedUpAt, deliveredAt: isoOrNull(d.delivered_at), soDelivered: false, alreadyDone } };
    }
    if (moved.reason !== 'status_changed') {
      console.error(`[tms-postage-picked-up] ${d.do_number} is still ${d.status}, the TMS will ask again:`, moved.reason, moved.detail ?? '');
      break;
    }
  }
  return { ok: false, status: 503, error: 'not_moved', message: 'The delivery order was not changed. Please try again' };
}
