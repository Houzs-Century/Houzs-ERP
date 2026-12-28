import { afterResponse } from '../../lib/after-response';
import { doCountsAsDelivered, doHasArrived } from '../shared/do-shipped-states';
import { mytDateOf } from './my-time';
import { syncSoDeliveredFromDo } from './so-delivery-sync';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';
import { flipPostageDo } from './tms-postage-move';
import { courierMoveRefusal, MOVE_TRIES, readPostageDo, soNumbersOfParcel, utcTimeIn, type PostageDoRow, type PostagePickedUp, type PostagePickedUpDeps } from './tms-postage-picked-up';
import { isoOrNull } from './tms-so-postage-dos';

/** The body of contract endpoint 6: when the parcel reached the customer, in UTC. */
export function parseDelivered(body: unknown): { ok: true; deliveredAt: string } | { ok: false; message: string } {
  const deliveredAt = utcTimeIn(body, 'deliveredAt');
  return deliveredAt ? { ok: true, deliveredAt } : { ok: false, message: 'deliveredAt must be a UTC time such as 2026-12-24T06:40:00.000Z' };
}

async function move(deps: PostagePickedUpDeps, d: PostageDoRow, deliveredAt: string): Promise<{ ok: true } | { ok: false; reason: string; detail?: string }> {
  const waiting = !doCountsAsDelivered(d.status);
  const flip = flipPostageDo({
    doId: d.id, doNumber: d.do_number, companyId: deps.companyId, actor: deps.actor, from: d.status, to: 'DELIVERED',
    dispatchedAt: d.status === 'IN_TRANSIT' ? null : deliveredAt,
    delivered: { at: deliveredAt, day: d.customer_delivered_date ? null : mytDateOf(deliveredAt) },
    unlessHeld: false,
    note: waiting ? 'Courier delivered the parcel before it was confirmed: stock out' : 'Courier delivered the parcel',
  });
  return waiting ? deps.rules.shipInTx(deps.runTx, d.id, SCM_SYSTEM_STAFF_ID, flip) : deps.runTx(flip);
}

async function pickupWork(deps: PostagePickedUpDeps, d: PostageDoRow, shipWork: boolean): Promise<void> {
  await deps.emailCustomer(deps.sb, d.id);
  if (shipWork) await deps.rules.finishShips(deps.sb, [{ deliveryOrderId: d.id, companyId: deps.companyId, wroteOut: true }]);
}

/** True when an SO of the parcel became Delivered here; null when one could not be checked. */
async function checkSos(deps: PostagePickedUpDeps, d: PostageDoRow): Promise<boolean | null> {
  let open = await soNumbersOfParcel(deps, d);
  let delivered = false;
  for (let left = MOVE_TRIES; left > 0 && open.length > 0; left -= 1) {
    const done = await syncSoDeliveredFromDo(deps.sb as unknown as Parameters<typeof syncSoDeliveredFromDo>[0], open, SCM_SYSTEM_STAFF_ID);
    delivered ||= done.delivered.length > 0;
    open = done.unsure;
  }
  return open.length > 0 ? null : delivered;
}

/**
 * Contract endpoint 6 (Houzs-TMS D3): the parcel reached the customer. The DO goes
 * to DELIVERED with `delivered_at`, then each SO with goods in it is checked: it is
 * Delivered once all its goods are, a lorry DO still out keeps it Shipped.
 *
 * A DO still DRAFT or Confirmed (the ERP missed the pickup) does endpoint 5's work in
 * the same step, with `dispatched_at` = the delivery time. A move or an SO check that
 * failed is a 503 and the TMS asks again. A repeat checks the SOs again, and a DO that
 * missed its pickup, told by its two equal times, gets the work after the response again.
 */
export async function markPostageDelivered(deps: PostagePickedUpDeps, doId: string, deliveredAt: string): Promise<PostagePickedUp> {
  for (let left = MOVE_TRIES; left > 0; left -= 1) {
    const d = await readPostageDo(deps, doId);
    const refusal = courierMoveRefusal(d);
    if (refusal || !d) return refusal!;
    const alreadyDone = doHasArrived(d.status);
    const dispatched = alreadyDone || d.status === 'IN_TRANSIT' ? isoOrNull(d.dispatched_at) : deliveredAt;
    const arrived = alreadyDone ? isoOrNull(d.delivered_at) : deliveredAt;
    const missedPickup = alreadyDone ? dispatched !== null && dispatched === arrived : d.status !== 'IN_TRANSIT';
    const shipWork = alreadyDone || !doCountsAsDelivered(d.status);
    const answer = { doId: d.id, status: alreadyDone ? d.status : 'DELIVERED', dispatchedAt: dispatched, deliveredAt: arrived, alreadyDone };
    const moved = alreadyDone ? { ok: true as const } : await move(deps, d, deliveredAt);
    if (moved.ok) {
      if (missedPickup) await afterResponse('tms postage delivered', () => pickupWork(deps, d, shipWork));
      const soDelivered = await checkSos(deps, d);
      if (soDelivered === null) return { ok: false, status: 503, error: 'so_not_checked', message: `${d.do_number} is Delivered, but its sales order could not be checked. Please try again` };
      return { ok: true, result: { ...answer, soDelivered } };
    }
    if (moved.reason !== 'status_changed') {
      console.error(`[tms-postage-delivered] ${d.do_number} is still ${d.status}, the TMS will ask again:`, moved.reason, moved.detail ?? '');
      break;
    }
  }
  return { ok: false, status: 503, error: 'not_moved', message: 'The delivery order was not changed. Please try again' };
}
