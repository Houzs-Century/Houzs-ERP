import { paginateAll, chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';

/**
 * The SO line ids that sit on a DRAFT delivery order, for these companies.
 * The one input stockClaimKey's `onDraftDo` reads, so the stored allocator and
 * MRP hold the same goods for a draft (owner 2026-12-10). Throws on a failed read.
 */
export async function loadDraftDoLineIds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  companyIds: readonly number[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const companyId of [...new Set(companyIds)]) {
    const dos = await paginateAll<{ id: string }>((from, to) =>
      scopeToCompanyId(sb.from('delivery_orders').select('id').eq('status', 'DRAFT'), companyId).order('id').range(from, to));
    if (dos.error) throw new Error(`draft DOs read failed: ${dos.error.message}`);
    const ids = (dos.data ?? []).map((d) => d.id);
    if (ids.length === 0) continue;
    const lines = await chunkIn<{ so_item_id: string | null }>(ids, (part, from, to) =>
      scopeToCompanyId(sb.from('delivery_order_items').select('so_item_id').in('delivery_order_id', part), companyId)
        .order('id').range(from, to));
    if (lines.error) throw new Error(`draft DO lines read failed: ${lines.error.message}`);
    for (const l of lines.data) if (l.so_item_id) out.add(l.so_item_id);
  }
  return out;
}
