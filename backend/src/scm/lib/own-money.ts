import { resolvePositionPolicy } from '../../services/positionPolicy';
import { resolveDeliveryScope, scopeMatchesAssignment, type DeliveryScopeCaller } from './deliveryScope';
import { scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import { lorryPlatesByIds } from './lorry-plate-lookup';
import { chunkIn } from './paginate-all';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null || v === '' ? null : String(v));

/** Drivers, helpers and storekeepers (the restricted position cohort) see money only for their own deliveries. */
export function seesOwnMoneyOnly(caller: DeliveryScopeCaller | null | undefined): boolean {
  if (!caller || caller.permissions_set?.has('*')) return false;
  return resolvePositionPolicy(
    { position_name: caller.position_name ?? null, department_name: caller.department_name ?? null },
    caller.position_policy ?? null,
  ).cohort === 'restricted';
}

/** A copy with every money field (`…Sen`, `…_sen`) left out, at any depth. */
export function stripMoney<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripMoney) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !/(Sen|_sen)$/.test(k)).map(([k, v]) => [k, stripMoney(v)])) as T;
}

const isStorekeeper = (caller: DeliveryScopeCaller) =>
  caller.position_policy
    ? String(caller.position_policy.profile ?? '').startsWith('storekeeper')
    : /^\s*(storekeeper|warehouse crew)/i.test(caller.position_name ?? '');

/**
 * Of these delivery orders, the caller's own: crew or lorry run names them, or (storekeeper) it ships from the
 * warehouse on their fleet record. A lookup that fails owns nothing, so the page still opens without money.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every scm route
export async function ownDeliveryIds(sb: any, c: CompanyScopeCtx, caller: DeliveryScopeCaller, doIds: string[]): Promise<Set<string>> {
  const own = new Set<string>();
  const read = async (table: string, cols: string, key: string, ids: string[]): Promise<Row[]> => {
    const r = await chunkIn<Row>(ids, (b, f, t) => scopeToAllowedCompanies(sb.from(table).select(cols).in(key, b), c).order('id').range(f, t));
    if (r.error) throw new Error(`${table}: ${r.error.message}`);
    return r.data;
  };
  try {
    if (isStorekeeper(caller) && caller.id != null) {
      const links = await sb.from('helpers').select('warehouse_id').eq('user_id', Number(caller.id));
      if (links.error) throw new Error(`helpers: ${links.error.message}`);
      const homes = new Set(((links.data ?? []) as Row[]).map((r) => str(r.warehouse_id)).filter(Boolean));
      if (homes.size) for (const d of await read('delivery_orders', 'id, warehouse_id', 'id', doIds)) if (homes.has(str(d.warehouse_id))) own.add(String(d.id));
    }
    const scope = await resolveDeliveryScope(sb, caller);
    if (scope.mode !== 'self') return own;
    for (const r of await read('delivery_order_crew', 'do_id, driver_1_id, driver_2_id, helper_1_id, helper_2_id, lorry_plate', 'do_id', doIds)) {
      const crew = { driverIds: [str(r.driver_1_id), str(r.driver_2_id)], helperIds: [str(r.helper_1_id), str(r.helper_2_id)], lorryPlate: str(r.lorry_plate) };
      if (scopeMatchesAssignment(scope, crew)) own.add(String(r.do_id));
    }
    const stops = await read('trip_stops', 'do_id, trip_id', 'do_id', doIds);
    const trips = await chunkIn<Row>([...new Set(stops.map((s) => String(s.trip_id)))], (b, f, t) => scopeToAllowedCompanies(
      sb.from('trips').select('id, driver_id, helper_1_id, helper_2_id, lorry_id').in('id', b).neq('status', 'CANCELLED'), c).order('id').range(f, t));
    if (trips.error) throw new Error(`trips: ${trips.error.message}`);
    const plates = await lorryPlatesByIds(sb, trips.data.map((t) => str(t.lorry_id)));
    const mine = new Set(trips.data
      .filter((t) => scopeMatchesAssignment(scope, { driverIds: [str(t.driver_id)], helperIds: [str(t.helper_1_id), str(t.helper_2_id)], lorryPlate: plates.get(String(t.lorry_id)) ?? null }))
      .map((t) => String(t.id)));
    for (const s of stops) if (mine.has(String(s.trip_id))) own.add(String(s.do_id));
  } catch (e) {
    console.error('[own-money] own-delivery lookup failed', e instanceof Error ? e.message : e);
    return new Set();
  }
  return own;
}

/** The Logistic Overview for someone who sees only their own money: counts stay, totals go, own delivery rows keep their amount. */
export function ownMoneyOverview<B extends { period: { doList: Array<{ id: string; amountSen: number }> } }>(body: B, own: ReadonlySet<string>) {
  const bare = stripMoney(body);
  const doList = body.period.doList.map((d) => (own.has(d.id) ? d : stripMoney(d)));
  return { ...bare, period: byCounts({ ...bare.period, doList }), moneyScope: 'own' as const };
}

/** The lists the full view ranks by amount, ranked by counts and names instead; own lorries stay first. */
function byCounts<P extends object>(period: P): P {
  const out = { ...period } as Record<string, unknown>;
  const num = (v: unknown) => Number(v ?? 0);
  const text = (a: unknown, b: unknown) => String(a ?? '').localeCompare(String(b ?? ''));
  const sort = (rows: unknown, by: (a: Row, b: Row) => number) => [...(rows as Row[])].sort(by);
  const category = (a: Row, b: Row) => num(b.orders) - num(a.orders) || text(a.category, b.category);
  if (out.byRegion) out.byRegion = sort(out.byRegion, (a, b) => num(b.orders) - num(a.orders) || text(a.region, b.region));
  if (out.byCategory) out.byCategory = sort(out.byCategory, category);
  if (out.byLorry) out.byLorry = sort(out.byLorry, (a, b) => num(b.internal) - num(a.internal) || num(b.trips) - num(a.trips) || text(a.lorry, b.lorry));
  if (out.lorryDayList) out.lorryDayList = sort(out.lorryDayList, (a, b) => text(b.date, a.date) || text(a.lorry, b.lorry));
  if (out.categoryByRegion) {
    out.categoryByRegion = Object.fromEntries(Object.entries(out.categoryByRegion as Record<string, Row>)
      .map(([region, v]) => [region, { ...v, byCategory: sort(v.byCategory, category) }]));
  }
  return out as P;
}
