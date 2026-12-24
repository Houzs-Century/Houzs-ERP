import type { getSupabaseService } from '../../db/supabase';
import { DO_NOT_DELIVERED_IN_LIST, doHasArrived } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';
import { soNumbersOfDos } from './tms-do-so-membership';

/**
 * The SOs of this company with a parcel still on its way: a postage DO that is
 * Confirmed or further but has not arrived. Such an SO is not Delivered yet,
 * whatever its lorry DO says (Houzs-TMS D3). A parcel can hold goods of several
 * SOs, so its lines decide, not only its header. Null when a read failed.
 */
export async function sosWithPostageOnTheWay(sb: ReturnType<typeof getSupabaseService>, companyId: number): Promise<ReadonlySet<string> | null> {
  type Parcel = { id: string; so_doc_no: string | null; status: string };
  const parcels = await paginateAll<Parcel>((from, to) => scopeToCompanyId(sb.from('delivery_orders').select('id, so_doc_no, status'), companyId)
    .eq('delivery_type', 'POSTAGE').not('status', 'in', DO_NOT_DELIVERED_IN_LIST).order('id').range(from, to));
  if (parcels.error || parcels.truncated || !parcels.data) return null;
  const out = parcels.data.filter((d) => !doHasArrived(d.status));
  if (out.length === 0) return new Set();
  const lines = await chunkIn<{ delivery_order_id: string; so_item_id: string | null }>(out.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id'), companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return null;
  const members = await soNumbersOfDos(sb, companyId, out, lines.data);
  return members.ok ? new Set([...members.byDo.values()].flat()) : null;
}
