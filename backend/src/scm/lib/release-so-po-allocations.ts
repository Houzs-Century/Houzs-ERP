import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';

/**
 * Turns every purchase-order allocation slice (mig 0235) that names one of these
 * Sales Order lines into a STOCK slice (`so_item_id` NULL), inside one company.
 * Cancelling a Sales Order calls this so the PO page stops naming the cancelled
 * order. The slice keeps its qty and seq; only the customer goes. Returns how
 * many slices were released. Throws on a failed read or write.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function releasePoAllocationsForSoLines(sb: any, companyId: number, soItemIds: string[]): Promise<number> {
  const ids = [...new Set(soItemIds.filter(Boolean))];
  if (ids.length === 0) return 0;
  const { data, error } = await chunkIn<{ id: string }>(ids, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_order_item_allocations').select('id'), companyId)
      .in('so_item_id', batch).order('id').range(from, to));
  if (error) throw new Error(`po allocation read failed: ${error.message}`);
  const sliceIds = data.map((r) => r.id);
  if (sliceIds.length === 0) return 0;
  for (let i = 0; i < sliceIds.length; i += 200) {
    const batch = sliceIds.slice(i, i + 200);
    const { error: upErr } = await scopeToCompanyId(
      sb.from('purchase_order_item_allocations').update({ so_item_id: null }), companyId,
    ).in('id', batch);
    if (upErr) throw new Error(`po allocation release failed: ${upErr.message}`);
  }
  return sliceIds.length;
}

/**
 * Sales Order statuses a purchase-order line may not be linked to: the order is
 * cancelled or closed, so there is nothing left to buy for it.
 */
export const SO_LINK_DEAD_STATUSES: ReadonlySet<string> = new Set(['CANCELLED', 'CLOSED']);

/** The same set as a PostgREST `in` list, for `.not('status', 'in', ...)`. */
export const SO_LINK_DEAD_SQL = `(${[...SO_LINK_DEAD_STATUSES].map((s) => `"${s}"`).join(',')})`;

type SliceLine = { id: string; cancelled: boolean | null; so: { status: string | null } | Array<{ status: string | null }> | null };

/**
 * The idempotent repair half of a cancel's slice release: every slice in
 * `companyId` that still names a cancelled Sales Order line (the line, or its
 * whole order, CANCELLED) becomes a STOCK slice — exactly what the two cancel
 * paths release. A CLOSED order keeps its slices. The allocation sweep runs it,
 * so a release that failed after a line cancel was saved is retried within one
 * sweep instead of leaving the PO page naming a cancelled order (#6182). Returns how
 * many slices were released. Throws on a failed read or write.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function releaseSlicesOfDeadSoLines(sb: any, companyId: number): Promise<number> {
  const { data: slices, error } = await paginateAll<{ so_item_id: string | null }>((from, to) =>
    scopeToCompanyId(sb.from('purchase_order_item_allocations').select('so_item_id'), companyId)
      .not('so_item_id', 'is', null).order('id').range(from, to));
  if (error) throw new Error(`po allocation read failed: ${error.message}`);
  const soIds = [...new Set((slices ?? []).map((r) => r.so_item_id).filter((x): x is string => !!x))];
  if (soIds.length === 0) return 0;
  const { data: lines, error: lineErr } = await chunkIn<SliceLine>(soIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, cancelled, so:mfg_sales_orders!inner(status)'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (lineErr) throw new Error(`po allocation line read failed: ${lineErr.message}`);
  const dead = lines.filter((l) => {
    const so = Array.isArray(l.so) ? l.so[0] : l.so;
    return l.cancelled === true || String(so?.status ?? '').toUpperCase() === 'CANCELLED';
  }).map((l) => String(l.id));
  return releasePoAllocationsForSoLines(sb, companyId, dead);
}
