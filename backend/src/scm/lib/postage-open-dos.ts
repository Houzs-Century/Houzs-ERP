import type { getSupabaseService } from '../../db/supabase';
import { doHasArrived } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { lorryDosOnly } from './delivery-type';
import { chunkIn } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

/**
 * The postage DOs already made with goods of these SOs that have not arrived, by SO number: their address does not follow
 * the SO any more. Null when they cannot be read.
 */
export const openPostageDos = (sb: Sb, companyId: number, docNos: readonly string[]) => openDosWithGoodsOf(sb, companyId, docNos, 'POSTAGE');

/**
 * The DO numbers of one delivery type with goods of these SOs that have not arrived, by SO number. Found through the lines,
 * because a DO with goods of two SOs names only one of them on its header. Null when they cannot be read.
 */
export async function openDosWithGoodsOf(sb: Sb, companyId: number, docNos: readonly string[], type: 'POSTAGE' | 'LORRY'): Promise<Map<string, string[]> | null> {
  const items = await chunkIn<{ id: string; doc_no: string }>([...docNos], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), companyId).in('doc_no', batch).order('id').range(from, to));
  if (items.error || items.truncated) return null;
  const docOf = new Map(items.data.map((i) => [i.id, i.doc_no]));
  const lines = await chunkIn<{ so_item_id: string; delivery_order_id: string }>([...docOf.keys()], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('so_item_id, delivery_order_id'), companyId).in('so_item_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return null;
  const dos = await chunkIn<{ id: string; do_number: string; status: string }>([...new Set(lines.data.map((l) => l.delivery_order_id))], (batch, from, to) => {
    const live = scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status'), companyId).neq('status', 'CANCELLED').in('id', batch);
    return (type === 'POSTAGE' ? live.eq('delivery_type', 'POSTAGE') : lorryDosOnly(live)).order('id').range(from, to);
  });
  if (dos.error || dos.truncated) return null;
  const open = new Map(dos.data.filter((d) => !doHasArrived(d.status)).map((d) => [d.id, d.do_number]));
  const out = new Map<string, Set<string>>();
  for (const l of lines.data) {
    const name = open.get(l.delivery_order_id);
    const docNo = docOf.get(l.so_item_id)!;
    if (name !== undefined) out.set(docNo, (out.get(docNo) ?? new Set()).add(name));
  }
  return new Map([...out].map(([docNo, names]) => [docNo, [...names].sort()]));
}
