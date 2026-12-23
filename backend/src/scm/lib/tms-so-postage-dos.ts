import type { getSupabaseService } from '../../db/supabase';
import { paginateAll } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

type DoRow = { id: string; do_number: string; status: string; dispatched_at: string | null; delivered_at: string | null };

/** One postage DO as contract endpoint 2 (`getSoPostageDos`) sends it. No prices. */
export type TmsSoPostageDo = { doId: string; doNumber: string; status: string; dispatchedAt: string | null; deliveredAt: string | null };

export type TmsSoPostageDos = { soNumber: string; customerName: string; deliveryOrders: TmsSoPostageDo[] };

const isoOrNull = (v: string | null): string | null => (v === null ? null : new Date(v).toISOString());

/**
 * An SO of this company with its postage DOs, newest first, cancelled included.
 * `not_found` when the SO is not in the company; a failed or truncated read is a
 * failure, never a 404 or a short list.
 */
export async function readSoPostageDos(
  sb: Sb,
  companyId: number,
  soNumber: string,
): Promise<{ ok: true; so: TmsSoPostageDos } | { ok: false; reason: 'not_found' | 'load_failed'; message: string }> {
  const { data: so, error: soErr } = await sb.from('mfg_sales_orders')
    .select('doc_no, debtor_name')
    .eq('company_id', companyId)
    .eq('doc_no', soNumber)
    .maybeSingle();
  if (soErr) return { ok: false, reason: 'load_failed', message: 'Could not read the SO' };
  if (!so) return { ok: false, reason: 'not_found', message: 'No such SO in this company' };
  const head = so as { doc_no: string; debtor_name: string };

  const dos = await paginateAll<DoRow>((from, to) =>
    sb.from('delivery_orders')
      .select('id, do_number, status, dispatched_at, delivered_at')
      .eq('company_id', companyId)
      .eq('so_doc_no', head.doc_no)
      .eq('delivery_type', 'POSTAGE')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to));
  if (dos.error || dos.truncated || !dos.data) return { ok: false, reason: 'load_failed', message: 'Could not read the DOs' };

  return {
    ok: true,
    so: {
      soNumber: head.doc_no,
      customerName: head.debtor_name,
      deliveryOrders: dos.data.map((d) => ({
        doId: d.id,
        doNumber: d.do_number,
        status: d.status,
        dispatchedAt: isoOrNull(d.dispatched_at),
        deliveredAt: isoOrNull(d.delivered_at),
      })),
    },
  };
}
