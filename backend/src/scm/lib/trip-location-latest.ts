import type { Sql } from 'postgres';
import { FRESH_READ } from './pgrest-sql';

export type TripFixRow = {
  trip_id: string;
  driver_id: string | null;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  recorded_at: string;
  received_at: string;
};

/** Newest ping per trip and driver, newest first: one row each, not every ping (egress, 2026-12-16). */
export async function latestTripFixes(sql: Sql, tripIds: string[], companyIds: number[] | undefined): Promise<TripFixRow[]> {
  if (!tripIds.length) return [];
  return sql<TripFixRow[]>`
    SELECT latest.trip_id, latest.driver_id, latest.lat, latest.lng, latest.accuracy_m,
           to_json(latest.recorded_at) #>> '{}' AS recorded_at, to_json(latest.received_at) #>> '{}' AS received_at
      FROM (SELECT DISTINCT ON (trip_id, driver_id) trip_id, driver_id, lat, lng, accuracy_m, recorded_at, received_at
              FROM scm.trip_locations
             WHERE ${sql.unsafe(FRESH_READ)}
               AND trip_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(tripIds)}::text::jsonb)::uuid)
               AND (${companyIds === undefined ? null : JSON.stringify(companyIds)}::text IS NULL
                    OR company_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(companyIds ?? [])}::text::jsonb)::bigint))
             ORDER BY trip_id, driver_id, recorded_at DESC) latest
     ORDER BY latest.recorded_at DESC`;
}
