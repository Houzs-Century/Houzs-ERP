import type { SupabaseClient } from '@supabase/supabase-js';
import { DO_NOT_DELIVERED_IN_LIST } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { markedDelivered } from './delivery-arrival';
import { chunkIn } from './paginate-all';

/** What the rule reads of a DO. */
export type GoodsCarrier = { status: string | null; customer_delivered_date: string | null; delivery_type: string | null };
type Carrier = GoodsCarrier & { id: string };

export const isParcel = (d: GoodsCarrier): boolean => d.delivery_type === 'POSTAGE';

/**
 * Pure: did the goods of an SO arrive? `named`: the live DOs whose header names the
 * SO; `linked`: the other live DOs with a line of it. One lorry DO of the header
 * marked delivered is enough, as before the TMS. A parcel that arrived counts only
 * when no lorry DO of the SO is still out: a pillow at the door says nothing about
 * the mattress on the lorry.
 */
export function goodsArrived(named: readonly GoodsCarrier[], linked: readonly GoodsCarrier[]): boolean {
  if (named.some((d) => !isParcel(d) && markedDelivered(d))) return true;
  const all = [...named, ...linked];
  return all.some((d) => isParcel(d) && markedDelivered(d)) && all.every((d) => isParcel(d) || markedDelivered(d));
}

/** The live DOs of one SO, as `goodsArrived` takes them. `carrierIds`: the live DOs its lines are on. A failed read throws. */
export async function soCarriers(sb: SupabaseClient, docNo: string, companyId: number, carrierIds: readonly string[]): Promise<{ named: GoodsCarrier[]; linked: GoodsCarrier[] }> {
  const dos = () => scopeToCompanyId(sb.from('delivery_orders').select('id, status, customer_delivered_date, delivery_type'), companyId);
  const named = await dos().eq('so_doc_no', docNo).not('status', 'in', DO_NOT_DELIVERED_IN_LIST);
  if (named.error) throw new Error(named.error.message);
  const rows = (named.data ?? []) as Carrier[];
  const seen = new Set(rows.map((d) => d.id));
  const linked = await chunkIn<Carrier>([...new Set(carrierIds)].filter((id) => !seen.has(id)), (part, from, to) =>
    dos().in('id', part).order('id').range(from, to));
  if (linked.error || linked.truncated) throw new Error('Could not read the DOs of the SO lines');
  return { named: rows, linked: linked.data };
}
