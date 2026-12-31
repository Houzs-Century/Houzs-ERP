import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix} migration, found ${files.length}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

const TABLES = ['purchase_consignment_return_items', 'purchase_consignment_returns', 'purchase_consignment_receive_items',
  'purchase_consignment_receives', 'purchase_consignment_order_items', 'purchase_consignment_orders'];

let sql: Sql | null = null;

const orders = async (db: Sql) => Object.fromEntries((await db<Array<{ id: string; status: string; at: string | null; rec: number }>>`
  SELECT o.id, o.status::text AS status, to_char(o.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS at,
         SUM(i.received_qty)::int AS rec
    FROM scm.purchase_consignment_orders o JOIN scm.purchase_consignment_order_items i ON i.purchase_consignment_order_id = o.id
   GROUP BY o.id`).map((r) => [r.id, `${r.status} ${r.rec} ${r.at ?? '-'}`]));

describePg('backfill: returns raised before the replacement question do not hold a PC Order open', () => {
  beforeEach(async () => {
    const parsed = new URL(url);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname !== '/houzs_test') {
      throw new Error('PG integration tests require the disposable local houzs_test database');
    }
    sql ??= postgres(url, { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      ${TABLES.map((t) => `DROP TABLE IF EXISTS scm.${t} CASCADE;`).join('\n')}
      DO $$ BEGIN
        IF to_regtype('scm.po_status') IS NULL THEN
          CREATE TYPE scm.po_status AS ENUM ('DRAFT', 'SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED', 'ON_HOLD');
        END IF;
      END $$;
      CREATE TABLE scm.purchase_consignment_orders (id text PRIMARY KEY, status scm.po_status NOT NULL, received_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE scm.purchase_consignment_order_items (id text PRIMARY KEY, purchase_consignment_order_id text NOT NULL, qty integer NOT NULL, received_qty integer NOT NULL DEFAULT 0);
      CREATE TABLE scm.purchase_consignment_receives (id text PRIMARY KEY, status text NOT NULL, posted_at timestamptz);
      CREATE TABLE scm.purchase_consignment_receive_items (id text PRIMARY KEY, pc_receive_id text NOT NULL, pc_order_item_id text, qty_accepted integer NOT NULL, returned_qty integer NOT NULL DEFAULT 0);
      CREATE TABLE scm.purchase_consignment_returns (id text PRIMARY KEY, status text NOT NULL);
      CREATE TABLE scm.purchase_consignment_return_items (id text PRIMARY KEY, purchase_consignment_return_id text NOT NULL, pc_receive_item_id text, qty_returned integer NOT NULL);

      INSERT INTO scm.purchase_consignment_orders (id, status, received_at) VALUES
        ('all-back', 'SUBMITTED', NULL), ('part-back', 'PARTIALLY_RECEIVED', NULL), ('hand-closed', 'RECEIVED', NULL),
        ('short', 'PARTIALLY_RECEIVED', NULL), ('short-back', 'SUBMITTED', NULL), ('never', 'SUBMITTED', NULL),
        ('return-cancelled', 'RECEIVED', '2026-11-05'), ('on-hold', 'ON_HOLD', NULL);
      INSERT INTO scm.purchase_consignment_order_items VALUES
        ('i1', 'all-back', 2, 0), ('i2a', 'part-back', 6, 6), ('i2b', 'part-back', 2, 0), ('i3', 'hand-closed', 3, 0),
        ('i4', 'short', 14, 12), ('i5', 'short-back', 5, 0), ('i6', 'never', 13, 0), ('i7', 'return-cancelled', 1, 1), ('i8', 'on-hold', 1, 0);
      INSERT INTO scm.purchase_consignment_receives VALUES
        ('r-void', 'CANCELLED', '2026-12-30'), ('r1', 'POSTED', '2026-12-18'), ('r2', 'POSTED', '2026-11-02'),
        ('r3', 'POSTED', '2026-06-12'), ('r4', 'POSTED', '2026-12-08'), ('r8', 'POSTED', '2026-12-09');
      INSERT INTO scm.purchase_consignment_receive_items VALUES
        ('l0', 'r-void', 'i1', 2, 0), ('l1', 'r1', 'i1', 2, 2), ('l2a', 'r2', 'i2a', 6, 0), ('l2b', 'r2', 'i2b', 2, 2),
        ('l3', 'r3', 'i3', 3, 3), ('l4', 'r4', 'i4', 12, 0), ('l5', 'r4', 'i5', 3, 3), ('l7', 'r4', 'i7', 1, 0), ('l8', 'r8', 'i8', 1, 1);
      INSERT INTO scm.purchase_consignment_returns VALUES ('t1', 'POSTED'), ('t2', 'POSTED'), ('t-void', 'CANCELLED');
      INSERT INTO scm.purchase_consignment_return_items VALUES
        ('x1', 't1', 'l1', 2), ('x2', 't1', 'l2b', 2), ('x3a', 't1', 'l3', 2), ('x3b', 't2', 'l3', 1), ('x5', 't2', 'l5', 3),
        ('x7', 't-void', 'l7', 1), ('x8', 't2', 'l8', 1), ('x9', 't2', NULL, 4);
    `);
  });

  afterAll(async () => {
    if (!sql) return;
    for (const t of TABLES) await sql.unsafe(`DROP TABLE IF EXISTS scm.${t} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  const EXPECTED = {
    'all-back': 'RECEIVED 2 2026-12-18',
    'part-back': 'RECEIVED 8 2026-11-02',
    'hand-closed': 'RECEIVED 3 2026-06-12',
    short: 'PARTIALLY_RECEIVED 12 -',
    'short-back': 'PARTIALLY_RECEIVED 3 -',
    never: 'SUBMITTED 0 -',
    'return-cancelled': 'RECEIVED 1 2026-11-05',
    'on-hold': 'ON_HOLD 1 -',
  };

  test('closes the orders received in full, leaves every other order as it was, and a re-run changes nothing', async () => {
    const db = sql!;
    const body = await migrationSql('_scm_pc_return_supplier_replaces.sql');
    await db.unsafe(body);
    expect(await orders(db)).toEqual(EXPECTED);
    const stamps = await db`SELECT id, updated_at::text FROM scm.purchase_consignment_orders ORDER BY id`;
    await db.unsafe(body);
    expect(await orders(db)).toEqual(EXPECTED);
    expect(await db`SELECT id, updated_at::text FROM scm.purchase_consignment_orders ORDER BY id`).toEqual(stamps);
  });
});
