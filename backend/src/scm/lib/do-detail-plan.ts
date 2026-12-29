/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and Hono context, as in list-mrp-source.ts */
import type { MrpResult } from '../routes/mrp';
import { scopeToCompany } from './companyScope';
import { coverageMrp } from './list-mrp-source';
import { chunkIn } from './paginate-all';

const latest = (times: readonly (string | null | undefined)[]): string | null =>
  times.filter((t): t is string => !!t).reduce<string | null>((a, b) => (a && Date.parse(a) >= Date.parse(b) ? a : b), null);

/**
 * The MRP run the delivery order page reads its would-take source from: the
 * stored list plan the Sales Order page uses, or a live run when this delivery
 * order or a sales order on its lines was saved after that plan. When the sales
 * orders cannot be read, the run is live.
 */
export async function doDetailMrp(
  sb: any,
  c: any,
  doSavedAt: string | null,
  soItemIds: readonly (string | null)[],
  now: () => number,
): Promise<MrpResult> {
  const ids = [...new Set(soItemIds.filter((x): x is string => !!x))];
  type SavedRow = { id: string; so: { updated_at: string | null } | null };
  const { data, error } = await chunkIn<SavedRow>(ids, (part, from, to) => scopeToCompany(
    sb.from('mfg_sales_order_items').select('id, so:mfg_sales_orders!inner(updated_at)'), c,
  ).in('id', part).order('id').range(from, to));
  const savedAt = error ? new Date(now()).toISOString() : latest([doSavedAt, ...data.map((r) => r.so?.updated_at)]);
  return coverageMrp(sb, c, savedAt, now);
}
