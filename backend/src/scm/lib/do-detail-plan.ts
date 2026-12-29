/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and Hono context, as in list-mrp-source.ts */
import type { MrpResult } from '../routes/mrp';
import { isServiceItemGroup } from '../shared/service-sku';
import { scopeToCompany } from './companyScope';
import { coverageMrp, LIST_MRP_MAX_AGE_MS } from './list-mrp-source';
import { chunkIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';

export type DoPlanLine = { so_item_id: string | null; item_code: string | null; item_group: string | null };

const latest = (times: readonly (string | null | undefined)[]): string | null =>
  times.filter((t): t is string => !!t).reduce<string | null>((a, b) => (a && Date.parse(a) >= Date.parse(b) ? a : b), null);

/**
 * The MRP run the delivery order page reads its would-take source from: the
 * stored list plan the Sales Order page uses, or a live run when something that
 * decides who takes this order's stock is newer than that plan: this delivery
 * order, a sales order on its lines or for the same items, or a stock movement
 * of those items. When that cannot be read, the run is live.
 */
export async function doDetailMrp(
  sb: any,
  c: any,
  doSavedAt: string | null,
  lines: readonly DoPlanLine[],
  now: () => number,
): Promise<MrpResult> {
  const since = new Date(now() - LIST_MRP_MAX_AGE_MS).toISOString();
  const soItemIds = [...new Set(lines.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const codes = [...new Set(lines.filter((l) => !isServiceItemGroup(l.item_group)).map((l) => l.item_code).filter((x): x is string => !!x))];
  type SavedRow = { id: string; so: { updated_at: string | null } | null };
  const savedSince = () => scopeToCompany(
    sb.from('mfg_sales_order_items').select('id, so:mfg_sales_orders!inner(updated_at)'), c,
  ).gte('so.updated_at', since);
  const [own, sameItem, moved] = await Promise.all([
    chunkIn<SavedRow>(soItemIds, (part, from, to) => savedSince().in('id', part).order('id').range(from, to)),
    chunkIn<SavedRow>(codes, (part, from, to) => pgrestIn(savedSince(), 'item_code', part).order('id').range(from, to)),
    chunkIn<{ id: string; created_at: string }>(codes, (part, from, to) => pgrestIn(
      scopeToCompany(sb.from('inventory_movements').select('id, created_at'), c), 'item_code', part,
    ).gte('created_at', since).order('id').range(from, to)),
  ]);
  const changedAt = own.error || sameItem.error || moved.error
    ? new Date(now()).toISOString()
    : latest([doSavedAt, ...[...own.data, ...sameItem.data].map((r) => r.so?.updated_at), ...moved.data.map((m) => m.created_at)]);
  return coverageMrp(sb, c, changedAt, now);
}
