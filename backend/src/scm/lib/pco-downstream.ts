import type { SupabaseClient } from '@supabase/supabase-js';
import { chunkIn } from './paginate-all';

type Sb = SupabaseClient<any, any, any>;

const LIVE = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase() !== 'CANCELLED';

/**
 * A PC Order locks on any live Consignment Receive against it, found by the
 * receive header OR by any receive line's pc_order_item_id. A receive covering
 * several PC Orders names only the FIRST on its header, so the header alone let
 * the other orders be cancelled while their goods sat received.
 */
export async function pcoHasDownstream(sb: Sb, pcoId: string): Promise<{ error: string; message: string } | null> {
  const failed = (why: string) => ({
    error: 'downstream_check_failed',
    message: `Could not check whether this PC Order has a Consignment Receive, so it is locked for safety — try again (${why}).`,
  });
  const locked = { error: 'pco_has_downstream', message: 'PC Order has a Consignment Receive — cancel it first to edit' };

  const { count, error } = await sb.from('purchase_consignment_receives')
    .select('id', { head: true, count: 'exact' })
    .eq('purchase_consignment_order_id', pcoId)
    .neq('status', 'CANCELLED');
  if (error) return failed(error.message);
  if ((count ?? 0) > 0) return locked;

  const { data: lines, error: lErr } = await sb.from('purchase_consignment_order_items')
    .select('id').eq('purchase_consignment_order_id', pcoId);
  if (lErr) return failed(lErr.message);
  const lineIds = ((lines ?? []) as Array<{ id: string }>).map((l) => l.id);
  const recvLines = await chunkIn<{ pc_receive_id: string | null }>(lineIds, (batch, from, to) =>
    sb.from('purchase_consignment_receive_items').select('pc_receive_id').in('pc_order_item_id', batch).range(from, to));
  if (recvLines.error) return failed(recvLines.error.message);
  const recvIds = [...new Set(recvLines.data.map((r) => r.pc_receive_id).filter((x): x is string => !!x))];
  const recvs = await chunkIn<{ status: string | null }>(recvIds, (batch, from, to) =>
    sb.from('purchase_consignment_receives').select('status').in('id', batch).range(from, to));
  if (recvs.error) return failed(recvs.error.message);
  return recvs.data.some((r) => LIVE(r.status)) ? locked : null;
}
