import type { Context } from 'hono';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../db/client';
import type { Env, Variables } from '../env';
import { allowedCompanyIds, isRestrictedToNoCompany, scopeToCompany } from '../lib/companyScope';
import { deriveSetCount, normCategory, type SetLine } from '../lib/set-count';
import { loadAvailableLorries, type AvailableLorry } from '../lib/fleet-availability';
import { loadDownWindows, type DownWindow } from '../lib/lorry-down-days';
import { sameBuilding } from '../lib/lorry-warehouses';
import { loadDriverLeave } from '../lib/driver-availability';
import { todayMyt } from '../lib/my-time';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 240;

const dayRoomSchema = z.object({
  soDocNos: z.array(z.string().trim().min(1).max(40)).max(3000),
  from: z.string().regex(ISO_DATE),
  to: z.string().regex(ISO_DATE),
}).refine((b) => {
  const days = (Date.parse(b.to) - Date.parse(b.from)) / 86_400_000;
  return days >= 0 && days <= MAX_RANGE_DAYS;
}, `to must be on or after from, at most ${MAX_RANGE_DAYS} days later`);

export type DayOff = { from: string; to: string };
export type RoomLorry = {
  plate: string;
  warehouseIds: string[];
  maxSets: number | null;
  maxRevenueSen: number | null;
  layer: AvailableLorry['layer'];
  off: DayOff[];
};

/** Sets per order from quantities already summed per category; an order with no furniture is left out. */
export function setsByDoc(rows: ReadonlyArray<{ doc_no: string; category: string | null; qty: number | string | null }>): Record<string, number> {
  const lines = new Map<string, SetLine[]>();
  for (const r of rows) lines.set(r.doc_no, [...(lines.get(r.doc_no) ?? []), { category: normCategory(r.category ?? ''), qty: r.qty }]);
  return Object.fromEntries([...lines].map(([doc, l]) => [doc, deriveSetCount(l).sets] as const).filter(([, n]) => n > 0));
}

/** The days in [from, to] each own lorry cannot go out. A lorry grounded today for a reason with no
 *  end date (expired papers, a breakdown) is off for the whole range; a workshop booking only for its own days. */
export function lorryDaysOff(lorry: Pick<AvailableLorry, 'id' | 'dispatchable'>, windows: readonly DownWindow[], from: string, to: string, today: string): DayOff[] {
  const own = windows.filter((w) => w.lorryId === lorry.id);
  const bookedToday = own.some((w) => w.from <= today && today <= w.to && w.to > today);
  if (!lorry.dispatchable && !bookedToday) return [{ from, to }];
  return own.filter((w) => w.from <= to && w.to >= from).map((w) => ({ from: w.from, to: w.to }));
}

/** POST /delivery-zones/day-room: what limits a delivery day (own lorries, drivers on leave, locked
 *  days) and how many sets each asked order is. The caller holds the orders' dates, so only these
 *  small facts travel. Nothing is written. */
export async function dayRoomHandler(c: Context<{ Bindings: Env; Variables: Variables }>): Promise<Response> {
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = dayRoomSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { soDocNos, from, to } = parsed.data;
  const sb = c.get('supabase');
  const today = todayMyt();
  const companies = allowedCompanyIds(c);

  const readSets = async (): Promise<Record<string, number>> => {
    if (soDocNos.length === 0 || isRestrictedToNoCompany(c)) return {};
    const inCompanies = companies ? sql`AND i.company_id IN (${sql.join(companies.map((id) => sql`${id}`), sql`, `)})` : sql``;
    const rows = await getDb(c.env).execute<{ doc_no: string; category: string | null; qty: string | null }>(sql`
      SELECT l.doc_no, l.category, SUM(l.qty) AS qty
      FROM (
        SELECT i.doc_no, upper(COALESCE(NULLIF(p.category::text, ''), i.item_group::text, '')) AS category, i.qty
        FROM scm.mfg_sales_order_items i
        LEFT JOIN scm.mfg_products p ON p.company_id = i.company_id AND p.code = i.item_code
        WHERE i.doc_no IN (${sql.join(soDocNos.map((d) => sql`${d}`), sql`, `)}) ${inCompanies}
          AND i.cancelled IS NOT TRUE AND i.qty > 0
      ) l
      WHERE l.category LIKE '%BEDFRAME%' OR l.category LIKE '%MATTRESS%' OR l.category LIKE '%SOFA%'
      GROUP BY 1, 2`);
    return setsByDoc([...rows]);
  };

  try {
    const [sets, fleet, serves, buildings, down, leave, drivers, locks] = await Promise.all([
      readSets(),
      loadAvailableLorries(sb, { depotWarehouseId: null, today }),
      sb.from('lorries').select('id, warehouse_ids').eq('active', true).eq('is_internal', true),
      sb.from('warehouses').select('id, name'),
      loadDownWindows(sb, from, to, today),
      loadDriverLeave(sb, { from, to }),
      sb.from('drivers').select('id').eq('active', true).eq('in_house', true),
      scopeToCompany(sb.from('delivery_day_locks').select('warehouse_id, delivery_date'), c).gte('delivery_date', from).lte('delivery_date', to),
    ]);
    const failed = serves.error?.message ?? buildings.error?.message ?? down.error ?? drivers.error?.message ?? locks.error?.message
      ?? (fleet.length === 0 && (serves.data ?? []).length > 0 ? 'the lorries could not be read' : null);
    if (failed) return c.json({ error: 'load_failed', reason: failed }, 500);

    const recordsOf = sameBuilding(buildings.data ?? []);
    const servesOf = new Map((serves.data ?? []).map((l: { id: string; warehouse_ids: string[] | null }) => [l.id, [...new Set((l.warehouse_ids ?? []).flatMap(recordsOf))]]));
    const inHouse = new Set((drivers.data ?? []).map((d: { id: string }) => d.id));
    const lorries: RoomLorry[] = fleet.map((l) => ({
      plate: l.plate,
      warehouseIds: servesOf.get(l.id) ?? [],
      maxSets: l.maxSets,
      maxRevenueSen: l.maxRevenueSen,
      layer: l.layer,
      off: lorryDaysOff(l, down.windows, from, to, today),
    }));
    return c.json({
      from,
      to,
      sets,
      lorries,
      drivers: inHouse.size,
      leave: leave.excludedDrivers.filter((d) => inHouse.has(d.id)).map((d) => ({ driverId: d.id, name: d.name, from: d.from, to: d.to })),
      locks: (locks.data ?? []).map((l: { warehouse_id: string | null; delivery_date: string }) => ({ warehouseId: l.warehouse_id, date: l.delivery_date.slice(0, 10) })),
    });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
}
