import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { DO_ARRIVED_STATES } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { postageLocks } from './postage-locks';

/** What staff can no longer see once postage by SPX is off: postage DOs not sent yet, SOs with stock locked for postage, parcels on their way. */
export type PostageStillOpen = { draftDos: number; lockedSos: number; parcels: number };

/** Counts it for the dialog that turns the switch off. */
export async function postageStillOpen(
  c: Context<{ Bindings: Env; Variables: Variables }>, companyId: number,
): Promise<{ ok: true; open: PostageStillOpen } | { ok: false; what: string }> {
  const sb = c.get('supabase');
  const postageDos = () => scopeToCompanyId(sb.from('delivery_orders').select('id', { count: 'exact', head: true }), companyId).eq('delivery_type', 'POSTAGE');
  const [drafts, underWay, locks] = await Promise.all([
    postageDos().eq('status', 'DRAFT'),
    postageDos().not('status', 'in', `(DRAFT,CANCELLED,${DO_ARRIVED_STATES.join(',')})`),
    postageLocks(c, companyId, null, null),
  ]);
  if (drafts.error || drafts.count === null || underWay.error || underWay.count === null) return { ok: false, what: 'the postage DOs' };
  if (!locks.ok) return locks;
  return { ok: true, open: { draftDos: drafts.count, lockedSos: locks.locks.length, parcels: underWay.count } };
}
