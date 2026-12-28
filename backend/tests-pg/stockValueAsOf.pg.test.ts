import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { stockByBucketFromTotals, stockValueByBucketAsOf } from '../src/acc/stock-close';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { StockBucket } from '../src/scm/lib/stock-bucket';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const FN = 'scm.acc_stock_value_as_of(bigint, date)';

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix} migration, found ${files.length}: ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

let admin: Sql;

async function resetToPreState(sql: Sql): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
  await sql.unsafe(`
    DROP FUNCTION IF EXISTS ${FN};
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP TABLE IF EXISTS scm.inventory_movements CASCADE;
    DROP TYPE IF EXISTS scm.inventory_movement_type CASCADE;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plain_reader') THEN CREATE ROLE plain_reader NOLOGIN; END IF; END $$;
    CREATE TYPE scm.inventory_movement_type AS ENUM ('IN', 'OUT', 'ADJUSTMENT', 'TRANSFER');
    CREATE TABLE scm.inventory_movements (id serial PRIMARY KEY, company_id bigint NOT NULL, movement_type scm.inventory_movement_type NOT NULL,
      warehouse_id uuid, qty integer NOT NULL, total_cost_sen integer DEFAULT 0, source_doc_type text, source_doc_no text,
      movement_date date, created_at timestamptz NOT NULL);
  `);
}

const CO = 1;
const MAIN = 'aaaaaaaa-0000-0000-0000-000000000001';
const SHOW = 'aaaaaaaa-0000-0000-0000-000000000002';
const WAREHOUSES: Row[] = [
  { id: MAIN, company_id: CO, type: 'warehouse', stock_bucket: null },
  { id: SHOW, company_id: CO, type: 'showroom', stock_bucket: null },
];
const mv = (over: Row): Row => ({
  company_id: CO, movement_type: 'IN', warehouse_id: MAIN, qty: 1, total_cost_sen: 100, source_doc_type: 'GRN', source_doc_no: 'GRN-1',
  movement_date: '2026-08-10', created_at: '2026-08-10T02:00:00Z', ...over,
});
const MOVES: Row[] = [
  mv({ total_cost_sen: 1_000_000 }),
  mv({ warehouse_id: SHOW, total_cost_sen: 200_000, movement_date: '2026-08-31' }),
  mv({ warehouse_id: null, total_cost_sen: 40_000 }),
  mv({ movement_type: 'OUT', total_cost_sen: 3_000, source_doc_type: 'DO', source_doc_no: 'DO-1', movement_date: '2026-09-01' }),
  mv({ movement_type: 'OUT', total_cost_sen: -500, source_doc_type: null, source_doc_no: null }),
  mv({ movement_type: 'IN', total_cost_sen: -70, qty: -1 }),
  mv({ movement_type: 'ADJUSTMENT', qty: -2, total_cost_sen: 11, source_doc_type: 'AC_CUTOVER' }),
  mv({ movement_type: 'ADJUSTMENT', qty: 2, total_cost_sen: -13 }),
  mv({ movement_type: 'ADJUSTMENT', qty: 0, total_cost_sen: -17 }),
  mv({ movement_type: 'TRANSFER', qty: -1, total_cost_sen: 19 }),
  mv({ total_cost_sen: null }),
  mv({ total_cost_sen: 7_000_001, source_doc_type: 'pc_receive' }),
  mv({ total_cost_sen: 7_000_002, source_doc_type: 'PC_RETURN' }),
  mv({ total_cost_sen: 7_000_003, source_doc_type: 'PURCHASE_CONSIGNMENT_NOTE', source_doc_no: null }),
  mv({ total_cost_sen: 7_000_004, source_doc_type: 'STOCK_TRANSFER', source_doc_no: '2990-pcr-2606-002' }),
  mv({ total_cost_sen: 7_000_005, source_doc_type: 'STOCK_TRANSFER', source_doc_no: 'PCR-2606-001' }),
  mv({ total_cost_sen: 23, source_doc_type: 'STOCK_TRANSFER', source_doc_no: 'XPCR-1' }),
  mv({ total_cost_sen: 29, movement_date: null, created_at: '2026-08-31T23:59:58Z' }),
  mv({ total_cost_sen: 31, movement_date: null, created_at: '2026-09-01T00:00:00Z' }),
  mv({ total_cost_sen: 2_000_000_000 }),
  mv({ total_cost_sen: 2_000_000_000 }),
  mv({ company_id: 2, total_cost_sen: 9_000_009 }),
];
const DATES = ['2026-08-09', '2026-08-10', '2026-08-30', '2026-08-31', '2026-09-01', '9999-12-31'];
const bucketOf = (id: unknown): StockBucket => (id === SHOW ? 'showroom' : 'customer');

describePg('the stock value added up by the database — mig *_acc_stock_value_as_of', () => {
  beforeAll(() => { admin = postgres(url, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end({ timeout: 5 }); });
  beforeEach(async () => {
    await resetToPreState(admin);
    const sql = await migrationSql('_acc_stock_value_as_of.sql');
    await admin.unsafe(sql);
    await admin.unsafe(sql);
  });

  test('on every date the buckets equal the replay of the movements, to the sen', async () => {
    await admin`INSERT INTO scm.inventory_movements ${admin(MOVES, 'company_id', 'movement_type', 'warehouse_id', 'qty', 'total_cost_sen', 'source_doc_type', 'source_doc_no', 'movement_date', 'created_at')}`;
    const fromSql = fakeSb({});
    const totals: unknown[] = [];
    for (const date of DATES) {
      const [row] = await admin.unsafe(`SELECT scm.acc_stock_value_as_of(${CO}, DATE '${date}') AS v`);
      fromSql.rpcHandlers.acc_stock_value_as_of = () => row!.v;
      const got = await stockByBucketFromTotals(fromSql, CO, date, bucketOf);
      const replay = await stockValueByBucketAsOf(fakeSb({ inventory_movements: MOVES.map((r, id) => ({ id, ...r })), warehouses: WAREHOUSES }), CO, date);
      expect(got, date).toEqual(replay);
      totals.push(got.ok && got.totalSen);
    }
    expect(totals).toEqual([0, 4_001_039_559, 4_001_039_559, 4_001_239_588, 4_001_236_619, 4_001_236_619]);
  });

  test('a movement with no date counts up to the last millisecond the replay counted, not after', async () => {
    const at = (created_at: string, total_cost_sen: number) => mv({ movement_date: null, created_at, total_cost_sen });
    const rows = [at('2026-08-31T23:59:59.998999Z', 3), at('2026-08-31T23:59:59.999Z', 5)];
    await admin`INSERT INTO scm.inventory_movements ${admin(rows, 'company_id', 'movement_type', 'warehouse_id', 'qty', 'total_cost_sen', 'source_doc_type', 'source_doc_no', 'movement_date', 'created_at')}`;
    const [row] = await admin.unsafe(`SELECT scm.acc_stock_value_as_of(${CO}, DATE '2026-08-31') AS v`);
    expect((row!.v as { value_sen: number }[]).map((w) => w.value_sen)).toEqual([3]);
  });

  test('only the server may call it', async () => {
    const [may] = await admin.unsafe(`SELECT has_function_privilege('service_role', '${FN}', 'EXECUTE') AS server, has_function_privilege('plain_reader', '${FN}', 'EXECUTE') AS anyone`);
    expect(may).toEqual({ server: true, anyone: false });
  });
});
