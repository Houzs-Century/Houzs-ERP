import { PgDialect } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ownLorriesQuery } from '../src/services/gpsWatch';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const MIDNIGHT = Date.parse('2027-01-05T00:00:00+08:00');

describePg('own lorries whose other tracker shows them driving', () => {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  beforeAll(() => assertDisposableTestDatabase(url));
  afterAll(() => sql.end());

  test('only a lorry driving for 30 minutes after this tracker stopped is marked, and only own lorries in use are listed', async () => {
    const read = await sql.begin(async (tx) => {
      await tx.unsafe(`
        DROP SCHEMA IF EXISTS scm CASCADE;
        CREATE SCHEMA scm;
        CREATE TABLE scm.lorries (id int PRIMARY KEY, plate text, is_internal boolean, active boolean);
        CREATE TABLE scm.lorry_positions (lorry_id int, device_id text, recorded_at timestamptz, speed_kmh double precision);
        INSERT INTO scm.lorries VALUES
          (1, 'STUCK', true, true), (2, 'BOTH', true, true), (3, 'PARKED', true, true), (4, 'SHORT', true, true),
          (5, 'OUTSIDE', false, true), (6, 'NOT USED', true, false);
        INSERT INTO scm.lorry_positions
          SELECT l, '11', timestamptz '2027-01-05 08:00+08' + m * interval '5 minutes', CASE WHEN l = 3 THEN 0 ELSE 40 END
            FROM unnest(ARRAY[1, 2, 3, 5, 6]) l, generate_series(0, 12) m;
        INSERT INTO scm.lorry_positions SELECT 4, '11', timestamptz '2027-01-05 08:00+08' + m * interval '5 minutes', 40 FROM generate_series(0, 4) m;
        INSERT INTO scm.lorry_positions VALUES
          (1, 'itrack:1', '2027-01-05 08:02+08', 40), (2, 'itrack:2', '2027-01-05 08:58+08', 40);`);
      const ask = async (vendor: 'velocity' | 'itrack') => {
        const q = new PgDialect().sqlToQuery(ownLorriesQuery(vendor, MIDNIGHT));
        const rows = await tx.unsafe<Array<{ plate: string; drives_without: boolean }>>(q.sql, q.params as never[]);
        return Object.fromEntries(rows.map((r) => [r.plate, r.drives_without]));
      };
      const result = { itrack: await ask('itrack'), velocity: await ask('velocity') };
      await tx.unsafe('DROP SCHEMA scm CASCADE');
      return result;
    });
    expect(read.itrack).toEqual({ STUCK: true, BOTH: false, PARKED: false, SHORT: false });
    expect(read.velocity).toEqual({ STUCK: false, BOTH: false, PARKED: false, SHORT: false });
  });
});
