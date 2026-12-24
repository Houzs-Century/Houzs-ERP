import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { doIdsOfSo } from './tms-do-so-membership';

type Sb = ReturnType<typeof getSupabaseService>;

type DoRow = { id: string; do_number: string; status: string; dispatched_at: string | null; delivered_at: string | null; created_at: string };

/** One postage DO as contract endpoint 2 (`getSoPostageDos`) sends it. No prices. */
export type TmsSoPostageDo = { doId: string; doNumber: string; status: string; dispatchedAt: string | null; deliveredAt: string | null };

export type TmsSoPostageDos = { soNumber: string; customerName: string; deliveryOrders: TmsSoPostageDo[] };

type Failed = { ok: false; reason: 'not_found' | 'load_failed'; message: string };

/** A stored time as the contract sends it: ISO 8601 in UTC. */
export const isoOrNull = (v: string | null): string | null => (v === null ? null : new Date(v).toISOString());
const loadFailed = (message: string): Failed => ({ ok: false, reason: 'load_failed', message });
const broken = (r: { error: unknown; truncated: boolean }) => Boolean(r.error) || r.truncated;

/**
 * An SO of this company with its postage DOs, newest first, cancelled included.
 * Which DOs belong to the SO is decided by `doIdsOfSo` (tms-do-so-membership.ts),
 * the rule endpoint 1 shares. `not_found` when the SO is not in the company; any
 * failed or truncated read is `load_failed`, never a 404 or a short list.
 */
export async function readSoPostageDos(sb: Sb, companyId: number, soNumber: string): Promise<{ ok: true; so: TmsSoPostageDos } | Failed> {
  const { data: so, error: soErr } = await scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, debtor_name'), companyId)
    .eq('doc_no', soNumber)
    .maybeSingle();
  if (soErr) return loadFailed('Could not read the SO');
  if (!so) return { ok: false, reason: 'not_found', message: 'No such SO in this company' };
  const head = so as { doc_no: string; debtor_name: string };

  const members = await doIdsOfSo(sb, companyId, head.doc_no);
  if (!members.ok) return loadFailed(members.message);

  const dos = await chunkIn<DoRow>([...members.doIds], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status, dispatched_at, delivered_at, created_at'), companyId)
      .in('id', batch)
      .eq('delivery_type', 'POSTAGE')
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(dos)) return loadFailed('Could not read the DOs');

  const newestFirst = [...new Map(dos.data.map((d) => [d.id, d])).values()].sort((a, b) =>
    Date.parse(b.created_at) - Date.parse(a.created_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  return {
    ok: true,
    so: {
      soNumber: head.doc_no,
      customerName: head.debtor_name,
      deliveryOrders: newestFirst.map((d) => ({
        doId: d.id,
        doNumber: d.do_number,
        status: d.status,
        dispatchedAt: isoOrNull(d.dispatched_at),
        deliveredAt: isoOrNull(d.delivered_at),
      })),
    },
  };
}
