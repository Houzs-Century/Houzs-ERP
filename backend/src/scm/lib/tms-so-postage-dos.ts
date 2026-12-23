import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

type DoRow = { id: string; do_number: string; status: string; dispatched_at: string | null; delivered_at: string | null; created_at: string };

/** One postage DO as contract endpoint 2 (`getSoPostageDos`) sends it. No prices. */
export type TmsSoPostageDo = { doId: string; doNumber: string; status: string; dispatchedAt: string | null; deliveredAt: string | null };

export type TmsSoPostageDos = { soNumber: string; customerName: string; deliveryOrders: TmsSoPostageDo[] };

type Failed = { ok: false; reason: 'not_found' | 'load_failed'; message: string };

const isoOrNull = (v: string | null): string | null => (v === null ? null : new Date(v).toISOString());
const loadFailed = (message: string): Failed => ({ ok: false, reason: 'load_failed', message });
const broken = (r: { error: unknown; truncated: boolean }) => Boolean(r.error) || r.truncated;

/**
 * An SO of this company with its postage DOs, newest first, cancelled included.
 *
 * A DO can carry goods of several SOs of one customer, so a DO belongs to every
 * SO one of its lines comes from (`delivery_order_items.so_item_id` to
 * `mfg_sales_order_items.doc_no`), the rule of `resolveDoSourceSos`. The header
 * `so_doc_no` counts only for a DO none of whose lines names an SO item.
 *
 * `not_found` when the SO is not in the company. Any failed or truncated read
 * is `load_failed`, never a 404 or a short list. Every read carries company_id.
 */
export async function readSoPostageDos(sb: Sb, companyId: number, soNumber: string): Promise<{ ok: true; so: TmsSoPostageDos } | Failed> {
  const { data: so, error: soErr } = await scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, debtor_name'), companyId)
    .eq('doc_no', soNumber)
    .maybeSingle();
  if (soErr) return loadFailed('Could not read the SO');
  if (!so) return { ok: false, reason: 'not_found', message: 'No such SO in this company' };
  const head = so as { doc_no: string; debtor_name: string };

  const soItems = await paginateAll<{ id: string }>((from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id'), companyId)
      .eq('doc_no', head.doc_no)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(soItems) || !soItems.data) return loadFailed('Could not read the SO lines');

  const linked = await chunkIn<{ delivery_order_id: string }>(soItems.data.map((i) => i.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id'), companyId)
      .in('so_item_id', batch)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(linked)) return loadFailed('Could not read the DO lines');
  const doIds = new Set(linked.data.map((l) => l.delivery_order_id));

  const byHeader = await paginateAll<{ id: string }>((from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id'), companyId)
      .eq('so_doc_no', head.doc_no)
      .eq('delivery_type', 'POSTAGE')
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(byHeader) || !byHeader.data) return loadFailed('Could not read the DOs');
  const headerOnly = byHeader.data.map((d) => d.id).filter((doId) => !doIds.has(doId));

  const withSoLines = await chunkIn<{ delivery_order_id: string }>(headerOnly, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id'), companyId)
      .in('delivery_order_id', batch)
      .not('so_item_id', 'is', null)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(withSoLines)) return loadFailed('Could not read the DO lines');
  const belongElsewhere = new Set(withSoLines.data.map((l) => l.delivery_order_id));
  for (const doId of headerOnly) if (!belongElsewhere.has(doId)) doIds.add(doId);

  const dos = await chunkIn<DoRow>([...doIds], (batch, from, to) =>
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
