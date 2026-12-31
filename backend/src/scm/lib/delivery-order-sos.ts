import type { SupabaseClient } from '@supabase/supabase-js';
import { chunkIn } from './paginate-all';
import { syncSoDeliveredFromDo } from './so-delivery-sync';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm client's schema generics, as in the routes that call this
type Sb = SupabaseClient<any, any, any>;

/**
 * Every Sales Order a Delivery Order carries: the header's plus the order of every line, and of lines just taken off
 * it (`removed`). One delivery can serve several orders and its header names only the first.
 * Throws on a failed read.
 */
export async function soDocNosOnDelivery(sb: Sb, deliveryOrderId: string, removed: ReadonlyArray<string | null | undefined> = []): Promise<string[]> {
  const { data: head, error: hErr } = await sb.from('delivery_orders').select('so_doc_no').eq('id', deliveryOrderId).maybeSingle();
  if (hErr) throw new Error(`delivery_orders: ${hErr.message}`);
  const { data: lines, error: lErr } = await sb.from('delivery_order_items').select('so_item_id').eq('delivery_order_id', deliveryOrderId);
  if (lErr) throw new Error(`delivery_order_items: ${lErr.message}`);
  const linked = [...(lines as Array<{ so_item_id: string | null }>).map((l) => l.so_item_id), ...removed];
  const soItems = await chunkIn<{ doc_no: string | null }>([...new Set(linked.filter((x): x is string => !!x))], (batch, from, to) =>
    sb.from('mfg_sales_order_items').select('doc_no').in('id', batch).order('id').range(from, to));
  if (soItems.error) throw new Error(`mfg_sales_order_items: ${soItems.error.message}`);
  const docs = [(head as { so_doc_no: string | null } | null)?.so_doc_no, ...soItems.data.map((r) => r.doc_no)];
  return [...new Set(docs.filter((d): d is string => !!d))].sort();
}

/** Recount the delivered status of every Sales Order on a Delivery Order. Best-effort: it never blocks the delivery. */
export async function syncSosOnDelivery(sb: Sb, deliveryOrderId: string, actorId: string | null | undefined, removed: ReadonlyArray<string | null | undefined> = []): Promise<void> {
  try {
    await syncSoDeliveredFromDo(sb, await soDocNosOnDelivery(sb, deliveryOrderId, removed), actorId);
  } catch (e) {
    console.error(`[so-delivery-sync] orders of delivery ${deliveryOrderId} not recounted:`, e instanceof Error ? e.message : e);
  }
}
