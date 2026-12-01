import type { SupabaseClient } from '@supabase/supabase-js';
import { chunkIn } from './paginate-all';

type Sb = SupabaseClient<any, any, any>;

/**
 * Every Sales Order a Delivery Return touches: the header DO's SO plus the SO of
 * every returned line. A return merged from several DOs names only the FIRST DO
 * on its header (convertDoLinesToReturn), so the header alone left the other
 * orders stuck at SHIPPED/DELIVERED with the returned qty owed again.
 * Throws on a failed read so the caller cannot mistake it for "no orders".
 */
export async function soDocNosTouchedByReturn(sb: Sb, deliveryReturnId: string): Promise<string[]> {
  const docs = new Set<string>();
  const { data: drHdr, error: hErr } = await sb.from('delivery_returns')
    .select('delivery_order_id').eq('id', deliveryReturnId).maybeSingle();
  if (hErr) throw new Error(`delivery_returns: ${hErr.message}`);
  const { data: drItems, error: iErr } = await sb.from('delivery_return_items')
    .select('do_item_id').eq('delivery_return_id', deliveryReturnId);
  if (iErr) throw new Error(`delivery_return_items: ${iErr.message}`);

  const doItemIds = [...new Set(((drItems ?? []) as Array<{ do_item_id: string | null }>)
    .map((r) => r.do_item_id).filter((x): x is string => !!x))];
  const doIds = new Set<string>();
  const headerDo = (drHdr as { delivery_order_id: string | null } | null)?.delivery_order_id ?? null;
  if (headerDo) doIds.add(headerDo);

  const doItems = await chunkIn<{ delivery_order_id: string | null; so_item_id: string | null }>(doItemIds, (batch, from, to) =>
    sb.from('delivery_order_items').select('delivery_order_id, so_item_id').in('id', batch).range(from, to));
  if (doItems.error) throw new Error(`delivery_order_items: ${doItems.error.message}`);
  const soItemIds = new Set<string>();
  for (const r of doItems.data) {
    if (r.delivery_order_id) doIds.add(r.delivery_order_id);
    if (r.so_item_id) soItemIds.add(r.so_item_id);
  }

  const dos = await chunkIn<{ so_doc_no: string | null }>([...doIds], (batch, from, to) =>
    sb.from('delivery_orders').select('so_doc_no').in('id', batch).range(from, to));
  if (dos.error) throw new Error(`delivery_orders: ${dos.error.message}`);
  for (const r of dos.data) if (r.so_doc_no) docs.add(r.so_doc_no);

  const soItems = await chunkIn<{ doc_no: string | null }>([...soItemIds], (batch, from, to) =>
    sb.from('mfg_sales_order_items').select('doc_no').in('id', batch).range(from, to));
  if (soItems.error) throw new Error(`mfg_sales_order_items: ${soItems.error.message}`);
  for (const r of soItems.data) if (r.doc_no) docs.add(r.doc_no);

  return [...docs].sort();
}
