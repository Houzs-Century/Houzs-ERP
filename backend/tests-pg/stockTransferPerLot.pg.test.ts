import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { pgTransactionSupabase } from '../src/scm/lib/pg-supabase-transaction';
import { reverseMovementsCore } from '../src/scm/lib/inventory-movements';

/* Symptom: a stock transfer stamped one batch on every unit when the source held exactly one batch (even units
 *   taken from unbatched lots), dropped the batch when the source held two or more, and opened one destination
 *   lot at the blended cost of lots bought at different prices.
 * Cause: scm.fn_stock_transfer_apply (0307) wrote ONE destination IN per line with the payload batch and the
 *   OUT's average cost.
 * Fix (*_scm_stock_transfer_per_lot.sql): one destination IN per (batch, cost) the OUT consumed.
 *
 * The FIFO functions are the live ones (0307 consumers + the 20261123T0100 trigger). Runs against CI's
 * postgres:16 (`backend-postgres` -> `npm run test:pg`); skipped without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function fileEndingWith(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.length}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

/** One CREATE OR REPLACE FUNCTION block out of a migration file (the first, so a commented REVERSAL copy is skipped). */
function functionBlock(sqlText: string, name: string): string {
  const re = new RegExp(`^CREATE OR REPLACE FUNCTION scm\\.${name}\\(`, 'm');
  const m = re.exec(sqlText);
  if (!m) throw new Error(`${name} not found`);
  const open = sqlText.indexOf('$function$', m.index);
  const close = sqlText.indexOf('$function$;', open + 10);
  return sqlText.slice(m.index, close + '$function$;'.length);
}

const SRC = '11111111-1111-1111-1111-111111111111';
const DST = '22222222-2222-2222-2222-222222222222';
const ST = '33333333-3333-3333-3333-333333333333';
const GRN = '44444444-4444-4444-4444-444444444444';
const ITEM = 'SOFA-3S';
let admin: Sql;

async function resetFixture(sql: Sql, transfer: 'old' | 'new'): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG tests refuse a non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG tests require the disposable houzs_test database');
  await sql.unsafe(`
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP TABLE IF EXISTS scm.inventory_lot_consumptions CASCADE;
    DROP TABLE IF EXISTS scm.inventory_lots CASCADE;
    DROP TABLE IF EXISTS scm.inventory_movements CASCADE;
    CREATE TABLE scm.inventory_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint DEFAULT 1,
      movement_type text NOT NULL, warehouse_id uuid NOT NULL, item_code text NOT NULL, variant_key text NOT NULL DEFAULT '',
      product_name text, qty integer NOT NULL, unit_cost_sen integer, total_cost_sen integer, batch_no text,
      source_doc_type text, source_doc_id uuid, source_doc_no text, performed_by uuid, notes text, movement_date date,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE scm.inventory_lots (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint,
      warehouse_id uuid, item_code text, variant_key text, product_name text,
      qty_received integer, qty_remaining integer, unit_cost_sen integer, received_at timestamptz,
      source_doc_type text, source_doc_id uuid, source_doc_no text, movement_id uuid, created_by uuid, batch_no text
    );
    CREATE TABLE scm.inventory_lot_consumptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lot_id uuid, warehouse_id uuid, item_code text, variant_key text,
      qty_consumed integer, unit_cost_sen integer, total_cost_sen integer,
      source_doc_type text, source_doc_id uuid, source_doc_no text, movement_id uuid, created_by uuid
    );
  `);
  const live = await fileEndingWith('0307_item_code_unify.sql');
  await sql.unsafe(functionBlock(live, 'fn_consume_fifo'));
  await sql.unsafe(functionBlock(live, 'fn_consume_fifo_batch'));
  await sql.unsafe(await fileEndingWith('_scm_reversed_short_out_lot_qty.sql'));
  await sql.unsafe(`CREATE TRIGGER trg_inventory_movement_fifo AFTER INSERT ON scm.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION scm.fn_inventory_movement_fifo()`);
  await sql.unsafe(transfer === 'old'
    ? functionBlock(live, 'fn_stock_transfer_apply')
    : await fileEndingWith('_scm_stock_transfer_per_lot.sql'));
}

async function receive(sql: Sql, qty: number, cost: number, batch: string | null): Promise<void> {
  await sql`INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, qty, unit_cost_sen, batch_no, source_doc_type, source_doc_id)
            VALUES ('IN', ${SRC}, ${ITEM}, ${qty}, ${cost}, ${batch}, 'GRN', ${GRN})`;
}

async function transfer(sql: Sql, qty: number, payloadBatch: string | null): Promise<void> {
  const lines = [{ item_code: ITEM, product_name: 'Sofa 3S', variant_key: '', qty, ...(payloadBatch ? { batch_no: payloadBatch } : {}) }];
  await sql`SELECT scm.fn_stock_transfer_apply(${SRC}::uuid, ${DST}::uuid, ${ST}::uuid, 'ST-1', 1::bigint, NULL::uuid, ${sql.json(lines)}::jsonb)`;
}

type Lot = { batch_no: string | null; qty: number; unit_cost_sen: number };
async function lotsAt(sql: Sql, wh: string): Promise<Lot[]> {
  return sql<Lot[]>`SELECT batch_no, qty_remaining::int AS qty, unit_cost_sen FROM scm.inventory_lots
                    WHERE warehouse_id = ${wh} AND qty_remaining > 0 ORDER BY batch_no NULLS LAST, unit_cost_sen`;
}
async function balanceAt(sql: Sql, wh: string): Promise<{ balance: number; lots: number }> {
  const [b] = await sql<{ q: number }[]>`SELECT coalesce(sum(CASE WHEN movement_type = 'OUT' THEN -qty ELSE qty END), 0)::int AS q FROM scm.inventory_movements WHERE warehouse_id = ${wh}`;
  const [l] = await sql<{ q: number }[]>`SELECT coalesce(sum(qty_remaining), 0)::int AS q FROM scm.inventory_lots WHERE warehouse_id = ${wh}`;
  return { balance: b!.q, lots: l!.q };
}

describePg('a stock transfer carries each consumed lot to the destination', () => {
  beforeAll(() => { admin = postgres(url, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end(); });

  describe('the live (0307) function', () => {
    beforeEach(async () => { await resetFixture(admin, 'old'); });
    test('two batches at two costs arrive as ONE unbatched lot at the blended cost (the defect)', async () => {
      await receive(admin, 2, 1000, 'B1');
      await receive(admin, 3, 1500, 'B2');
      await transfer(admin, 5, null);
      expect(await lotsAt(admin, DST)).toEqual([{ batch_no: null, qty: 5, unit_cost_sen: 1300 }]);
    });
    test('one batch plus unbatched units: every unit is stamped with the batch (the defect)', async () => {
      await receive(admin, 2, 1000, 'B1');
      await receive(admin, 1, 800, null);
      await transfer(admin, 3, 'B1');
      expect(await lotsAt(admin, DST)).toEqual([{ batch_no: 'B1', qty: 3, unit_cost_sen: 933 }]);
    });
  });

  describe('with the per-lot function', () => {
    beforeEach(async () => { await resetFixture(admin, 'new'); });

    test('two batches at two costs: two destination lots, each with its own batch and cost', async () => {
      await receive(admin, 2, 1000, 'B1');
      await receive(admin, 3, 1500, 'B2');
      await transfer(admin, 5, null);
      expect(await lotsAt(admin, DST)).toEqual([
        { batch_no: 'B1', qty: 2, unit_cost_sen: 1000 },
        { batch_no: 'B2', qty: 3, unit_cost_sen: 1500 },
      ]);
      expect(await balanceAt(admin, SRC)).toEqual({ balance: 0, lots: 0 });
      expect(await balanceAt(admin, DST)).toEqual({ balance: 5, lots: 5 });
    });

    test('a batched lot plus an unbatched lot: the unbatched units arrive with no batch', async () => {
      await receive(admin, 2, 1000, 'B1');
      await receive(admin, 1, 800, null);
      await transfer(admin, 3, 'B1');
      expect(await lotsAt(admin, DST)).toEqual([
        { batch_no: 'B1', qty: 2, unit_cost_sen: 1000 },
        { batch_no: null, qty: 1, unit_cost_sen: 800 },
      ]);
    });

    test('a short source: the residual arrives unbatched at the consumed average, quantities still match the line', async () => {
      await receive(admin, 1, 1000, 'B1');
      await transfer(admin, 3, 'B1');
      expect(await lotsAt(admin, DST)).toEqual([
        { batch_no: 'B1', qty: 1, unit_cost_sen: 1000 },
        { batch_no: null, qty: 2, unit_cost_sen: 1000 },
      ]);
      expect(await balanceAt(admin, DST)).toEqual({ balance: 3, lots: 3 });
    });

    test('the transfer cancel (reverseMovementsCore) still puts every unit back exactly', async () => {
      await receive(admin, 2, 1000, 'B1');
      await receive(admin, 3, 1500, 'B2');
      await receive(admin, 1, 800, null);
      await transfer(admin, 6, null);
      expect(await lotsAt(admin, DST)).toHaveLength(3);
      const rev = await admin.begin((tx) => reverseMovementsCore(pgTransactionSupabase(tx), 'STOCK_TRANSFER', ST, null));
      expect(rev).toMatchObject({ ok: true, failed: 0, reversed: 4 });
      expect(await balanceAt(admin, DST)).toEqual({ balance: 0, lots: 0 });
      expect(await balanceAt(admin, SRC)).toEqual({ balance: 6, lots: 6 });
    });
  });
});
