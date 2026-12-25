import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { latestTripFixes } from '../src/scm/lib/trip-location-latest';
import { latestPerDriver } from '../src/scm/lib/tripLocation';
import { FRESH_READ } from '../src/scm/lib/pgrest-sql';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
let sql: Sql;
const statements: string[] = [];

type Ping = { company_id: number; trip_id: string; driver_id: string | null; lat: number; lng: number; accuracy_m: number | null; recorded_at: string; received_at: string };
const uuid = (p: string, n: number) => `${p}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TRIP_A = uuid('a', 1);
const TRIP_B = uuid('b', 2);
const TRIP_OTHER_CO = uuid('c', 3);
const TRIP_IDLE = uuid('d', 4);
const DRIVER_1 = uuid('1', 11);
const DRIVER_2 = uuid('2', 12);
const DRIVER_3 = uuid('3', 13);

function pings(): Ping[] {
  const out: Ping[] = [];
  const at = (min: number) => new Date(Date.UTC(2026, 11, 16, 0, min, 0, 123)).toISOString();
  const crews: Array<[number, string, string | null]> = [[1, TRIP_A, DRIVER_1], [1, TRIP_A, DRIVER_2], [1, TRIP_A, null], [1, TRIP_B, DRIVER_3], [2, TRIP_OTHER_CO, DRIVER_1]];
  crews.forEach(([company_id, trip_id, driver_id], k) => {
    for (let i = 0; i < 300; i += 1) {
      out.push({ company_id, trip_id, driver_id, lat: 3 + k + i / 1000, lng: 101 + i / 1000, accuracy_m: i % 7 === 0 ? null : 5 + (i % 20), recorded_at: at(i * 2 + k), received_at: at(i * 2 + k + 1) });
    }
  });
  return out;
}
const PINGS = pings();

function oldRead(tripIds: string[]) {
  const rows = PINGS.filter((p) => tripIds.includes(p.trip_id))
    .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at))
    .slice(0, 1000);
  return latestPerDriver(rows);
}

const asInstants = (xs: ReturnType<typeof latestPerDriver>) =>
  xs.map((x) => ({ ...x, recordedAt: new Date(x.recordedAt).toISOString(), receivedAt: new Date(x.receivedAt).toISOString() }));

describePg('latest fix per driver on active trips (DISTINCT ON)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
    sql = postgres(url, { max: 1, onnotice: () => undefined, debug: (_c, query) => { statements.push(query); } });
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      DROP TABLE IF EXISTS scm.trip_locations CASCADE;
      CREATE TABLE scm.trip_locations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint NOT NULL,
        trip_id uuid NOT NULL, driver_id uuid NULL, user_id bigint NULL, lat double precision NOT NULL, lng double precision NOT NULL,
        accuracy_m double precision NULL, recorded_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX idx_trip_locations_trip_recorded ON scm.trip_locations (trip_id, recorded_at DESC);`);
    await sql`INSERT INTO scm.trip_locations ${sql(PINGS)}`;
  });
  afterAll(async () => { await sql?.end(); });

  test('the response equals latestPerDriver of the old 1,000-row read', async () => {
    const trips = [TRIP_A, TRIP_B];
    const got = latestPerDriver(await latestTripFixes(sql, trips, [1, 2]));
    expect(asInstants(got)).toEqual(asInstants(oldRead(trips)));
    expect(got.map((l) => [l.tripId, l.driverId])).toEqual([[TRIP_B, DRIVER_3], [TRIP_A, null], [TRIP_A, DRIVER_2], [TRIP_A, DRIVER_1]]);
  });

  test('the database sends one row per trip and driver, not every ping', async () => {
    const rows = await latestTripFixes(sql, [TRIP_A, TRIP_B], [1, 2]);
    expect(PINGS.filter((p) => p.trip_id === TRIP_A || p.trip_id === TRIP_B)).toHaveLength(1200);
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => `${r.trip_id}::${r.driver_id}`)).size).toBe(rows.length);
  });

  test('timestamps keep the ISO shape PostgREST sent (T separator, offset)', async () => {
    const [row] = await latestTripFixes(sql, [TRIP_B], undefined);
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}:\d{2}$/;
    expect(row!.recorded_at).toMatch(iso);
    expect(row!.received_at).toMatch(iso);
  });

  test('a company the caller is not granted reads nothing; an unresolved allow-list reads all', async () => {
    expect(await latestTripFixes(sql, [TRIP_OTHER_CO], [1])).toEqual([]);
    expect(await latestTripFixes(sql, [TRIP_OTHER_CO], [])).toEqual([]);
    expect(await latestTripFixes(sql, [TRIP_OTHER_CO], undefined)).toHaveLength(1);
  });

  test('the read names a volatile function, so Hyperdrive never serves a cached position', async () => {
    statements.length = 0;
    await latestTripFixes(sql, [TRIP_A], [1]);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain(FRESH_READ);
  });

  test('no trips or a trip with no pings: empty answer', async () => {
    expect(await latestTripFixes(sql, [], [1])).toEqual([]);
    expect(await latestTripFixes(sql, [TRIP_IDLE], [1])).toEqual([]);
  });
});
