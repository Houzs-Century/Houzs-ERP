import type { getSupabaseService } from '../../db/supabase';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import type { DeliveryType } from './delivery-type';
import { chunkIn } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

/** How many of one SO line a DRAFT DO holds, and which kind of DO it is. */
export type DraftHolding = { doNumber: string; deliveryType: DeliveryType; qty: number };

/** What DOs hold of one SO line: on DRAFT DOs (lorry or postage), and on DOs that count as delivered. */
export type TakenByDos = { draftQty: number; drafts: DraftHolding[]; deliveredQty: number };

const NOTHING: TakenByDos = { draftQty: 0, drafts: [], deliveredQty: 0 };

const withDraft = (at: TakenByDos, d: DraftHolding): TakenByDos => {
  const same = at.drafts.find((x) => x.doNumber === d.doNumber);
  const drafts = [...at.drafts.filter((x) => x !== same), { ...d, qty: d.qty + (same?.qty ?? 0) }];
  return { ...at, draftQty: at.draftQty + d.qty, drafts: drafts.sort((a, b) => a.doNumber.localeCompare(b.doNumber)) };
};

/**
 * SO line id to what DOs hold of it. `ownDoIds` (the DOs this request itself
 * makes) are left out. Null when a read failed. Two plain reads, no embedded
 * one: the transaction client drops an embedded table without an error, which is
 * why `soDeliverableRemaining` finds nothing delivered there.
 */
export async function takenByDos(sb: Sb, companyId: number, soItemIds: readonly string[], ownDoIds: readonly string[]): Promise<ReadonlyMap<string, TakenByDos> | null> {
  const lines = await chunkIn<{ delivery_order_id: string; so_item_id: string; qty: number }>([...soItemIds], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id, qty'), companyId).in('so_item_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return null;
  const doIds = [...new Set(lines.data.map((l) => l.delivery_order_id))].filter((id) => !ownDoIds.includes(id));
  const dos = await chunkIn<{ id: string; do_number: string; status: string; delivery_type: DeliveryType }>(doIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status, delivery_type'), companyId).in('id', batch).order('id').range(from, to));
  if (dos.error || dos.truncated) return null;
  const doOf = new Map(dos.data.map((d) => [d.id, d]));
  const taken = new Map<string, TakenByDos>();
  for (const l of lines.data) {
    const own = doOf.get(l.delivery_order_id);
    const qty = Number(l.qty);
    if (!own || !(qty > 0)) continue;
    const at = taken.get(l.so_item_id) ?? NOTHING;
    if (own.status === 'DRAFT') {
      taken.set(l.so_item_id, withDraft(at, { doNumber: own.do_number, deliveryType: own.delivery_type, qty }));
    } else if (doCountsAsDelivered(own.status)) {
      taken.set(l.so_item_id, { ...at, deliveredQty: at.deliveredQty + qty });
    }
  }
  return taken;
}

/**
 * What is left of an SO line now. `remaining` was read after `first`; whatever
 * has become delivered between `first` and `now` comes off it, and so does every
 * draft of `now`.
 */
export function leftToDeliver(soItemId: string, remaining: number, first: ReadonlyMap<string, TakenByDos>, now: ReadonlyMap<string, TakenByDos>): { left: number; drafts: DraftHolding[] } {
  const held = now.get(soItemId) ?? NOTHING;
  const deliveredSince = Math.max(0, held.deliveredQty - (first.get(soItemId) ?? NOTHING).deliveredQty);
  return { left: Math.max(0, remaining - deliveredSince - held.draftQty), drafts: held.drafts };
}
