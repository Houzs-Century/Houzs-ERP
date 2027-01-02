import type { SupabaseClient } from '@supabase/supabase-js';
import { chunkIn } from './paginate-all';

type Sb = SupabaseClient<any, any, any>;

export const LIVE = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase() !== 'CANCELLED';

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
    sb.from('purchase_consignment_receive_items').select('pc_receive_id').in('pc_order_item_id', batch).order('created_at').order('id').range(from, to));
  if (recvLines.error) return failed(recvLines.error.message);
  const recvIds = [...new Set(recvLines.data.map((r) => r.pc_receive_id).filter((x): x is string => !!x))];
  const recvs = await chunkIn<{ status: string | null }>(recvIds, (batch, from, to) =>
    sb.from('purchase_consignment_receives').select('status').in('id', batch).range(from, to));
  if (recvs.error) return failed(recvs.error.message);
  return recvs.data.some((r) => LIVE(r.status)) ? locked : null;
}

type Scope = <Q>(q: Q) => Q;
type Failure = { message: string };

/**
 * Every Consignment Receive (cancelled included) against any of `pcoIds`, found
 * by header OR by line, so a list or detail page shows the same lock
 * pcoHasDownstream enforces. Each row carries the PC Orders it touches.
 */
export async function liveReceivesForPcos(
  sb: Sb,
  scope: Scope,
  pcoIds: string[],
): Promise<{ data: Array<{ id: string; receive_number: string | null; status: string | null; received_at: string | null; pcoIds: string[] }>; error: Failure | null }> {
  if (pcoIds.length === 0) return { data: [], error: null };
  const byHeader = await chunkIn<{ id: string; purchase_consignment_order_id: string | null }>(pcoIds, (b, f, t) =>
    scope(sb.from('purchase_consignment_receives').select('id, purchase_consignment_order_id').in('purchase_consignment_order_id', b)).order('id').range(f, t));
  if (byHeader.error) return { data: [], error: byHeader.error };
  const lines = await chunkIn<{ id: string; purchase_consignment_order_id: string }>(pcoIds, (b, f, t) =>
    scope(sb.from('purchase_consignment_order_items').select('id, purchase_consignment_order_id').in('purchase_consignment_order_id', b)).order('id').range(f, t));
  if (lines.error) return { data: [], error: lines.error };
  const pcoOfLine = new Map(lines.data.map((l) => [l.id, l.purchase_consignment_order_id]));
  const byLine = await chunkIn<{ id: string; pc_receive_id: string | null; pc_order_item_id: string | null }>([...pcoOfLine.keys()], (b, f, t) =>
    scope(sb.from('purchase_consignment_receive_items').select('id, pc_receive_id, pc_order_item_id').in('pc_order_item_id', b)).order('id').range(f, t));
  if (byLine.error) return { data: [], error: byLine.error };

  const touches = new Map<string, Set<string>>();
  const add = (recId: string | null, pcoId: string | null | undefined) => {
    if (!recId || !pcoId) return;
    const s = touches.get(recId) ?? new Set<string>();
    s.add(pcoId);
    touches.set(recId, s);
  };
  for (const h of byHeader.data) add(h.id, h.purchase_consignment_order_id);
  for (const l of byLine.data) add(l.pc_receive_id, l.pc_order_item_id ? pcoOfLine.get(l.pc_order_item_id) : null);

  const heads = await chunkIn<{ id: string; receive_number: string | null; status: string | null; received_at: string | null }>([...touches.keys()], (b, f, t) =>
    scope(sb.from('purchase_consignment_receives').select('id, receive_number, status, received_at').in('id', b)).order('id').range(f, t));
  if (heads.error) return { data: [], error: heads.error };
  return {
    data: heads.data.map((h) => ({ ...h, pcoIds: [...(touches.get(h.id) ?? [])] })),
    error: null,
  };
}
