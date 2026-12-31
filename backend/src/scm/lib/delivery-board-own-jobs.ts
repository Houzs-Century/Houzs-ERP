import type { Sql } from 'postgres';
import { ASSR_LEG_BY_STOP } from './assr-board-scope';
import { scopeMatchesAssignment, type DeliveryScope } from './deliveryScope';
import { lorryPlatesByIds } from './lorry-plate-lookup';
import { chunkIn } from './paginate-all';
import { noteDegradedRead } from './read-failure';

type SelfScope = Extract<DeliveryScope, { mode: 'self' }>;

/** A self-scoped login's jobs. `known`: read up front in one statement; otherwise looked up per case / trip as the board reads them. */
export type OwnJobs =
  | { known: true; soDocs: ReadonlySet<string>; assrLegs: ReadonlySet<string>; dpTripIds: ReadonlySet<string> }
  | { known: false; scope: SelfScope };

const PLATE = (col: string) => `upper(regexp_replace(coalesce(${col}, ''), '[^A-Za-z0-9]', '', 'g')) IN (SELECT id FROM plates)`;
const DRIVER = (col: string) => `${col}::text IN (SELECT id FROM drivers)`;
const HELPER = (col: string) => `${col}::text IN (SELECT id FROM helpers)`;

export const OWN_JOBS_SQL = `
WITH drivers AS (SELECT jsonb_array_elements_text($1::text::jsonb) AS id),
helpers AS (SELECT jsonb_array_elements_text($2::text::jsonb) AS id),
plates AS (SELECT jsonb_array_elements_text($3::text::jsonb) AS id),
so_docs AS (
  SELECT so_doc_no FROM scm.delivery_orders WHERE ${DRIVER('driver_id')}
  UNION
  SELECT o.so_doc_no FROM scm.delivery_order_crew c JOIN scm.delivery_orders o ON o.id = c.do_id
   WHERE ${DRIVER('c.driver_1_id')} OR ${DRIVER('c.driver_2_id')} OR ${HELPER('c.helper_1_id')} OR ${HELPER('c.helper_2_id')} OR ${PLATE('c.lorry_plate')}
),
own_trips AS (
  SELECT t.id FROM scm.trips t LEFT JOIN scm.lorries l ON l.id = t.lorry_id
   WHERE ${DRIVER('t.driver_id')} OR ${HELPER('t.helper_1_id')} OR ${HELPER('t.helper_2_id')} OR ${PLATE('l.plate')}
)
SELECT
  (SELECT coalesce(json_agg(so_doc_no), '[]'::json) FROM so_docs WHERE so_doc_no <> '') AS so_docs,
  (SELECT coalesce(json_agg(x), '[]'::json) FROM (
     SELECT DISTINCT assr_case_id, stop_type::text AS stop_type FROM scm.trip_stops
      WHERE assr_case_id IS NOT NULL AND trip_id IN (SELECT id FROM own_trips)) x) AS legs,
  (SELECT coalesce(json_agg(x.trip_id), '[]'::json) FROM (
     SELECT DISTINCT trip_id::text AS trip_id FROM scm.dp_orders WHERE trip_id IN (SELECT id FROM own_trips)) x) AS dp_trips`;

const legKey = (caseId: number, stopType: string) => `${caseId}#${ASSR_LEG_BY_STOP[stopType] ?? ''}`;

export async function loadOwnJobsSql(sql: Sql, scope: SelfScope): Promise<OwnJobs> {
  const rows = await sql.unsafe(OWN_JOBS_SQL, [scope.driverIds, scope.helperIds, scope.lorryPlates].map((s) => JSON.stringify([...s])) as never[]) as unknown as Array<{
    so_docs: string[]; legs: Array<{ assr_case_id: number; stop_type: string }>; dp_trips: string[];
  }>;
  const row = rows.at(0);
  if (!row) throw new Error('own jobs query returned no row');
  return {
    known: true, soDocs: new Set(row.so_docs), dpTripIds: new Set(row.dp_trips),
    assrLegs: new Set(row.legs.map((l) => legKey(l.assr_case_id, l.stop_type))),
  };
}

/** null for a login that sees the whole board. `openSql` null = the board is served from PostgREST. */
export async function loadOwnJobs(openSql: (() => Sql) | null, scope: DeliveryScope): Promise<OwnJobs | null> {
  if (scope.mode === 'all') return null;
  if (!openSql) return { known: false, scope };
  if (scope.driverIds.size + scope.helperIds.size + scope.lorryPlates.size === 0) {
    return { known: true, soDocs: new Set(), assrLegs: new Set(), dpTripIds: new Set() };
  }
  try {
    return await loadOwnJobsSql(openSql(), scope);
  } catch (e) {
    console.warn(`[delivery-planning] SQL own-jobs failed, served from PostgREST: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    return { known: false, scope };
  }
}

type TripSeats = { id: string; driver_id: string | null; helper_1_id: string | null; helper_2_id: string | null; lorry_id: string | null };

async function ownTripsAmong(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  scope: SelfScope,
  tripIds: string[],
): Promise<{ ids: Set<string>; error: { message: string } | null }> {
  const { data, error } = await chunkIn<TripSeats>(tripIds, (batch, from, to) =>
    sb.from('trips').select('id, driver_id, helper_1_id, helper_2_id, lorry_id').in('id', batch).order('id').range(from, to));
  const plates = scope.lorryPlates.size ? await lorryPlatesByIds(sb, data.map((t) => t.lorry_id)) : new Map<string, string>();
  const own = data.filter((t) => scopeMatchesAssignment(scope, {
    driverIds: [t.driver_id], helperIds: [t.helper_1_id, t.helper_2_id], lorryPlate: t.lorry_id ? plates.get(String(t.lorry_id)) ?? null : null,
  }));
  return { ids: new Set(own.map((t) => String(t.id))), error };
}

/** `caseId#job_kind` of the service-case legs riding one of the login's trips. */
export async function ownAssrLegs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  own: OwnJobs,
  caseIds: number[],
): Promise<ReadonlySet<string>> {
  if (own.known) return own.assrLegs;
  const { data: stops, error } = await chunkIn<{ assr_case_id: number; stop_type: string; trip_id: string | null }, number>([...new Set(caseIds)], (batch, from, to) =>
    sb.from('trip_stops').select('assr_case_id, stop_type, trip_id').in('assr_case_id', batch).order('id').range(from, to));
  if (error) throw new Error(error.message);
  const mine = await ownTripsAmong(sb, own.scope, [...new Set(stops.flatMap((s) => (s.trip_id ? [s.trip_id] : [])))]);
  if (mine.error) throw new Error(mine.error.message);
  return new Set(stops.filter((s) => s.trip_id && mine.ids.has(s.trip_id)).map((s) => legKey(s.assr_case_id, s.stop_type)));
}

/** Which of these DP jobs' trips are the login's own. */
export async function ownDpTrips(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  own: OwnJobs,
  tripIds: string[],
): Promise<ReadonlySet<string>> {
  if (own.known) return own.dpTripIds;
  const mine = await ownTripsAmong(sb, own.scope, [...new Set(tripIds)]);
  noteDegradedRead('dp_trips', mine.error);
  return mine.ids;
}

export const caseIdsOf = (legs: ReadonlySet<string>): Set<number> => new Set([...legs].map((k) => Number(k.split('#')[0])));
