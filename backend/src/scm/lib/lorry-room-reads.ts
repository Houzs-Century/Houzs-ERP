import type { Context } from 'hono';
import { sql } from 'drizzle-orm';
import type { PlanningOrder } from '../../../../shared/src/lib/fleet-day/types';
import { getDb } from '../../db/client';
import type { Env, Variables } from '../env';
import { lorryDaysOff } from '../routes/delivery-day-room';
import { allowedCompanyIds, isRestrictedToNoCompany } from './companyScope';
import { linesOfRow } from './delivery-row-lines';
import { loadAvailableLorries } from './fleet-availability';
import { loadDownWindows } from './lorry-down-days';
import { goodsKeyOf, type GoodsKey } from './lorry-room';
import { normCategory, type SetLine } from './set-count';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export class RoomReadFailed extends Error {}

export type RoomFacts = {
  goods: (c: Ctx, orders: readonly PlanningOrder[]) => Promise<Map<GoodsKey, SetLine[]>>;
  offRoad: (c: Ctx, date: string) => Promise<Set<string>>;
};

/** True when the caller is granted fewer companies than there are, so other companies' orders on a shared lorry are not in the count. */
export function seesOnlySomeCompanies(c: Ctx): boolean {
  const allowed = allowedCompanyIds(c);
  const all = c.get('companies') as unknown[] | undefined;
  return allowed !== undefined && Array.isArray(all) && allowed.length < all.length;
}

/** Each order row's goods with the product master's category (a mattress protector is an accessory, not a mattress). */
export async function readGoods(c: Ctx, orders: readonly PlanningOrder[]): Promise<Map<GoodsKey, SetLine[]>> {
  const out = new Map<GoodsKey, SetLine[]>();
  if (orders.length === 0 || isRestrictedToNoCompany(c)) return out;
  const keys = [...new Set(orders.map(goodsKeyOf))];
  const idsOf = (kind: string) => keys.filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1));
  const doIds = idsOf('do'), balanceDocs = idsOf('balance'), soDocs = [...new Set([...idsOf('so'), ...balanceDocs])];
  const companies = allowedCompanyIds(c);
  const inCompanies = companies ? sql`AND i.company_id IN (${sql.join(companies.map((id) => sql`${id}`), sql`, `)})` : sql``;
  const list = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const db = getDb(c.env);
  try {
    const [onDo, onSo] = await Promise.all([
      doIds.length === 0 ? [] : db.execute<{ owner: string; category: string; qty: number }>(sql`
        SELECT i.delivery_order_id::text AS owner, COALESCE(NULLIF(p.category::text, ''), i.item_group, '') AS category, i.qty
        FROM scm.delivery_order_items i
        LEFT JOIN scm.mfg_products p ON p.company_id = i.company_id AND p.code = i.item_code
        WHERE i.delivery_order_id IN (${sql.join(doIds.map((id) => sql`${id}::uuid`), sql`, `)}) ${inCompanies} AND i.qty > 0`),
      soDocs.length === 0 ? [] : db.execute<{ id: string; owner: string; category: string; qty: number }>(sql`
        SELECT i.id::text AS id, i.doc_no AS owner, COALESCE(NULLIF(p.category::text, ''), i.item_group::text, '') AS category, i.qty
        FROM scm.mfg_sales_order_items i
        LEFT JOIN scm.mfg_products p ON p.company_id = i.company_id AND p.code = i.item_code
        WHERE i.doc_no IN (${list(soDocs)}) ${inCompanies} AND i.cancelled IS NOT TRUE AND i.qty > 0`),
    ]);
    const line = (r: { category: string; qty: number }): SetLine => ({ category: normCategory(r.category), qty: r.qty });
    const soLines = [...onSo];
    for (const id of doIds) out.set(`do:${id}`, [...onDo].filter((r) => r.owner === id).map(line));
    for (const doc of idsOf('so')) out.set(`so:${doc}`, soLines.filter((r) => r.owner === doc).map(line));
    await Promise.all(balanceDocs.map(async (doc) => {
      const left = await linesOfRow(c, c.get('supabase'), doc, 'BALANCE', soLines.filter((r) => r.owner === doc));
      out.set(`balance:${doc}`, left.map(line));
    }));
    return out;
  } catch (e) {
    throw new RoomReadFailed(e instanceof Error ? e.message : String(e));
  }
}

/** The own lorries that cannot go out on `date`. */
export async function readOffRoad(c: Ctx, date: string): Promise<Set<string>> {
  const sb = c.get('supabase');
  const [fleet, down] = await Promise.all([
    loadAvailableLorries(sb, { depotWarehouseId: null, today: date }),
    loadDownWindows(sb, date, date, date),
  ]);
  const failed = fleet.error ?? down.error;
  if (failed) throw new RoomReadFailed(failed);
  return new Set(fleet.lorries.filter((l) => lorryDaysOff(l, down.windows, date, date).length > 0).map((l) => l.id));
}
