import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { resyncInventoryForDo } from '../src/scm/routes/delivery-orders-mfg';
import { autocommitClient } from './lib/autocommit-client';

vi.mock('../src/scm/lib/stock-allocation-job', async (original) => ({
  ...(await original<object>()), recomputeAllocationAfterSave: async () => {},
}));

/** Symptom: a delivery order shipped 2 units; lowering the line to 1 left the line costed at 2 and took 2 from stock.
 *  Cause: fn_return_do_units_at_cost gave the unit back to its lot, then fn_reconcile_uncosted_out, blind to the
 *  balancing IN, read the OUT as short by that same unit and took it again.
 *  Fix (*_scm_reconcile_nets_do_returns.sql): units the delivery order gave back are not a shortage.
 *  Runs the real resyncInventoryForDo over the real SQL functions; skipped without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const FUNCTIONS = [
  'fn_consume_fifo', 'fn_consume_fifo_batch', 'fn_consume_fifo_unheld', 'fn_consume_reversed_addition',
  'fn_restore_reversed_removal', 'fn_hard_bound_held_qty', 'fn_hard_bound_lot_free_qty', 'fn_inventory_movement_fifo',
  'fn_return_do_units_at_cost', 'fn_do_bucket_short', 'fn_reconcile_uncosted_out', 'fn_reconcile_dropship_batch',
];

const WH = '11111111-1111-1111-1111-111111111111';
const DO_ID = '33333333-3333-3333-3333-333333333333';
const OTHER_DO = '55555555-5555-5555-5555-555555555555';
const LINE = '66666666-6666-6666-6666-666666666666';
const GRN = '77777777-7777-7777-7777-777777777777';
const USER = '44444444-4444-4444-4444-444444444444';
const ITEM = 'TEST-CHAIR';

let sql: Sql;

async function newestFunction(name: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  const start = new RegExp(`^CREATE OR REPLACE FUNCTION scm\\.${name}\\(`, 'm');
  let found = '';
  for (const f of files) {
    const body = await readFile(join(migrationsDir, f), 'utf8');
    const m = start.exec(body);
    if (!m) continue;
    const open = body.indexOf('$function$', m.index);
    found = body.slice(m.index, body.indexOf('$function$;', open + 10) + '$function$;'.length);
  }
  if (!found) throw new Error(`no migration defines scm.${name}`);
  return found;
}

function client() {
  const base = autocommitClient(sql);
  return {
    ...base,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      const names = Object.keys(args);
      try {
        const rows = await sql.unsafe(
          `SELECT * FROM scm.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`,
          names.map((n) => args[n]) as never[],
        );
        return { data: fn === 'fn_reconcile_uncosted_out' ? Object.values(rows[0]!)[0] : rows, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  };
}

async function createWorld(): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG tests refuse a non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG tests require the disposable houzs_test database');
  await sql.unsafe(`
    DROP SCHEMA IF EXISTS scm CASCADE;
    CREATE SCHEMA scm;
    CREATE TABLE scm.inventory_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, movement_type text NOT NULL, warehouse_id uuid NOT NULL,
      item_code text NOT NULL, variant_key text NOT NULL DEFAULT '', product_name text, qty integer NOT NULL,
      unit_cost_sen integer, total_cost_sen integer, batch_no text, source_doc_type text, source_doc_id uuid, source_doc_no text,
      performed_by uuid, notes text, movement_date date, reason_code text, correction_seq integer, reverses_movement_id uuid,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE UNIQUE INDEX uq_inv_mov_do_source_v2 ON scm.inventory_movements
      (source_doc_type, source_doc_id, item_code, variant_key, COALESCE(correction_seq, 0)) WHERE source_doc_type = 'DO';
    CREATE TABLE scm.inventory_lots (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, warehouse_id uuid, item_code text, variant_key text,
      product_name text, qty_received integer, qty_remaining integer, unit_cost_sen integer, received_at timestamptz,
      source_doc_type text, source_doc_id uuid, source_doc_no text, movement_id uuid, created_by uuid, batch_no text
    );
    CREATE TABLE scm.inventory_lot_consumptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, lot_id uuid, warehouse_id uuid, item_code text, variant_key text,
      qty_consumed integer, unit_cost_sen integer, total_cost_sen integer, source_doc_type text, source_doc_id uuid,
      source_doc_no text, movement_id uuid, created_by uuid, consumed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE VIEW scm.inventory_balances AS
      SELECT company_id, warehouse_id, item_code, variant_key,
             SUM(CASE WHEN movement_type = 'OUT' THEN -qty ELSE qty END)::integer AS qty
        FROM scm.inventory_movements GROUP BY 1, 2, 3, 4;
    CREATE TABLE scm.delivery_orders (
      id uuid PRIMARY KEY, do_number text, company_id bigint, status text, so_doc_no text, warehouse_id uuid,
      is_dropship boolean DEFAULT false, migrated_no_stock boolean DEFAULT false, updated_at timestamptz,
      local_total_sen bigint, total_cost_sen bigint, total_margin_sen bigint, margin_pct_basis integer
    );
    CREATE TABLE scm.delivery_order_items (
      id uuid PRIMARY KEY, delivery_order_id uuid, company_id bigint, so_item_id uuid, item_code text, description text, qty integer,
      item_group text, variants jsonb, line_total_sen bigint DEFAULT 0, ship_cost_sen bigint, unit_cost_sen bigint, line_cost_sen bigint,
      line_margin_sen bigint, committed_po_batch_no text, committed_variant_key text, committed_batch_strict boolean
    );
    CREATE TABLE scm.warehouses (id uuid PRIMARY KEY, code text, name text, company_id bigint, is_default boolean);
    CREATE TABLE scm.mfg_products (code text, category text, company_id bigint);
    CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, status text);
    CREATE TABLE scm.mfg_sales_order_items (
      id uuid PRIMARY KEY, doc_no text, company_id bigint, cancelled boolean DEFAULT false, qty integer, item_group text,
      item_code text, c2_order_bound boolean NOT NULL DEFAULT false, warehouse_id uuid, allocated_batch_no text
    );
    CREATE TABLE scm.purchase_orders (id uuid PRIMARY KEY, company_id bigint, po_number text);
    CREATE TABLE scm.purchase_order_items (id uuid PRIMARY KEY, purchase_order_id uuid, so_item_id uuid, item_code text, received_qty integer);
    CREATE TABLE scm.purchase_order_item_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_order_item_id uuid, so_item_id uuid, company_id bigint
    );
  `);
  for (const name of FUNCTIONS) await sql.unsafe(await newestFunction(name));
  await sql.unsafe(`CREATE TRIGGER trg_inventory_movement_fifo AFTER INSERT ON scm.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION scm.fn_inventory_movement_fifo()`);
}

/** The reconcile cutoff is this process's clock, the row stamps are the database's: age the rows so skew cannot matter. */
const age = () => sql`UPDATE scm.inventory_movements SET created_at = created_at - interval '1 hour'`;

async function receive(company: number, qty: number, cost: number): Promise<void> {
  await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, unit_cost_sen, source_doc_type, source_doc_id, source_doc_no)
    VALUES (${company}, 'IN', ${WH}, ${ITEM}, ${qty}, ${cost}, 'GRN', ${GRN}, 'GRN-1')`;
}

async function ship(company: number, qty: number, doId = DO_ID, batch: string | null = null): Promise<void> {
  await sql`INSERT INTO scm.delivery_orders (id, do_number, company_id, status, warehouse_id) VALUES (${doId}, ${`DO-${doId.slice(0, 1)}`}, ${company}, 'LOADED', ${WH})`;
  await sql`INSERT INTO scm.delivery_order_items (id, delivery_order_id, company_id, item_code, description, qty, item_group, line_total_sen)
    VALUES (${doId === DO_ID ? LINE : doId}, ${doId}, ${company}, ${ITEM}, 'Test chair', ${qty}, 'chair', 500000)`;
  await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, product_name, qty, batch_no, source_doc_type, source_doc_id, source_doc_no)
    VALUES (${company}, 'OUT', ${WH}, ${ITEM}, 'Test chair', ${qty}, ${batch}, 'DO', ${doId}, ${`DO-${doId.slice(0, 1)}`})`;
}

async function editQty(qty: number): Promise<void> {
  await age();
  await sql`UPDATE scm.delivery_order_items SET qty = ${qty} WHERE id = ${LINE}`;
  await resyncInventoryForDo(client(), DO_ID, USER);
}

async function deleteLine(): Promise<void> {
  await age();
  await sql`DELETE FROM scm.delivery_order_items WHERE id = ${LINE}`;
  await resyncInventoryForDo(client(), DO_ID, USER);
}

async function receiveBatch(company: number, qty: number): Promise<number> {
  await age();
  await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, unit_cost_sen, batch_no, source_doc_type, source_doc_id, source_doc_no)
    VALUES (${company}, 'IN', ${WH}, ${ITEM}, ${qty}, 100000, 'PO-1', 'GRN', ${GRN}, 'GRN-1')`;
  const [r] = await sql`SELECT scm.fn_reconcile_dropship_batch(${WH}, ${ITEM}, '', 'PO-1', NULL) AS n`;
  return Number(r!.n);
}

async function returnUnits(qty: number, seq: number): Promise<void> {
  await sql`SELECT * FROM scm.fn_return_do_units_at_cost(${DO_ID}::uuid, ${WH}::uuid, ${ITEM}, '', 'PO-1', ${qty}, ${seq}, ${USER}::uuid, 'test')`;
}

async function reconcile(): Promise<number> {
  await age();
  const [r] = await sql`SELECT scm.fn_reconcile_uncosted_out(${WH}, ${ITEM}, '', clock_timestamp(), NULL) AS n`;
  return Number(r!.n);
}

/** What the four figures of the repro read: ledger and open lots, units the delivery order still consumes, their cost. */
async function state(doId = DO_ID) {
  const [r] = await sql`
    SELECT (SELECT COALESCE(SUM(qty), 0) FROM scm.inventory_balances)::int AS ledger,
           (SELECT COALESCE(SUM(qty_remaining), 0) FROM scm.inventory_lots)::int AS lots,
           (SELECT COALESCE(SUM(qty_consumed), 0) FROM scm.inventory_lot_consumptions WHERE source_doc_id = ${doId})::int AS consumed,
           (SELECT COALESCE(SUM(CASE WHEN movement_type = 'OUT' THEN total_cost_sen ELSE -total_cost_sen END), 0)
              FROM scm.inventory_movements WHERE source_doc_id = ${doId} AND source_doc_type = 'DO')::int AS cost`;
  return { ledger: Number(r!.ledger), lots: Number(r!.lots), consumed: Number(r!.consumed), cost: Number(r!.cost) };
}
const lineCost = async () => Number((await sql`SELECT line_cost_sen FROM scm.delivery_order_items WHERE id = ${LINE}`)[0]!.line_cost_sen);

describePg('editing the qty of a shipped delivery order costs each unit once', () => {
  beforeAll(async () => {
    sql = postgres(url, {
      max: 1, prepare: false, fetch_types: false, onnotice: () => {},
      types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number | string) => String(x) } },
    });
    await createWorld();
  });
  afterAll(async () => {
    await sql?.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
    await sql?.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await sql`TRUNCATE scm.inventory_movements, scm.inventory_lots, scm.inventory_lot_consumptions, scm.delivery_orders, scm.delivery_order_items, scm.warehouses`;
    await sql`INSERT INTO scm.warehouses (id, code, name, company_id, is_default) VALUES (${WH}, 'WH', 'Test', 1, true)`;
  });

  for (const company of [1, 2]) {
    describe(`company ${company}`, () => {
      test('2 to 1: one unit back in stock, the line costs one unit', async () => {
        await receive(company, 5, 100000);
        await ship(company, 2);
        expect(await state()).toEqual({ ledger: 3, lots: 3, consumed: 2, cost: 200000 });
        await editQty(1);
        expect(await state()).toEqual({ ledger: 4, lots: 4, consumed: 1, cost: 100000 });
        expect(await lineCost()).toBe(100000);
      });

      test('2 to 1 and back to 2: two units, two costs', async () => {
        await receive(company, 5, 100000);
        await ship(company, 2);
        await editQty(1);
        await editQty(2);
        expect(await state()).toEqual({ ledger: 3, lots: 3, consumed: 2, cost: 200000 });
        expect(await lineCost()).toBe(200000);
        await editQty(1);
        expect(await state()).toEqual({ ledger: 4, lots: 4, consumed: 1, cost: 100000 });
      });

      test('line deleted: everything is back, and later stock is not taken either', async () => {
        await receive(company, 5, 100000);
        await ship(company, 2);
        await deleteLine();
        expect(await state()).toEqual({ ledger: 5, lots: 5, consumed: 0, cost: 0 });
        await receive(company, 3, 120000);
        expect(await reconcile()).toBe(0);
        expect(await state()).toEqual({ ledger: 8, lots: 8, consumed: 0, cost: 0 });
      });

      test('a genuinely short shipment is still costed by later stock', async () => {
        await receive(company, 1, 100000);
        await ship(company, 3);
        expect(await state()).toEqual({ ledger: -2, lots: 0, consumed: 1, cost: 100000 });
        await receive(company, 5, 120000);
        expect(await reconcile()).toBe(2);
        expect(await state()).toEqual({ ledger: 3, lots: 3, consumed: 3, cost: 340000 });
      });

      test('short, then lowered: only the units still shipped are costed', async () => {
        await receive(company, 1, 100000);
        await ship(company, 3);
        await editQty(2);
        expect(await state()).toEqual({ ledger: -1, lots: 0, consumed: 1, cost: 100000 });
        await receive(company, 5, 120000);
        expect(await reconcile()).toBe(1);
        expect(await state()).toEqual({ ledger: 4, lots: 4, consumed: 2, cost: 220000 });
        expect(await reconcile()).toBe(0);
      });

      test('a returned unit still covers another delivery order that shipped short', async () => {
        await receive(company, 2, 100000);
        await ship(company, 2);
        await ship(company, 1, OTHER_DO);
        await editQty(1);
        expect(await state()).toMatchObject({ ledger: 0, lots: 0, consumed: 1, cost: 100000 });
        expect(await state(OTHER_DO)).toMatchObject({ consumed: 1, cost: 100000 });
      });

      for (const [kind, mark] of [
        ['a drop-ship delivery order', () => sql`UPDATE scm.delivery_orders SET is_dropship = true`],
        ['a line committed to its PO', () => sql`UPDATE scm.delivery_order_items SET committed_po_batch_no = 'PO-1', committed_variant_key = '', committed_batch_strict = true`],
      ] as const) {
        test(`${kind}, shipped before the goods arrived, then lowered: the receipt covers only what is still out`, async () => {
          await ship(company, 2, DO_ID, 'PO-1');
          await mark();
          await returnUnits(1, 1);
          expect(await receiveBatch(company, 2)).toBe(1);
          expect(await state()).toEqual({ ledger: 1, lots: 1, consumed: 1, cost: 100000 });
        });

        test(`${kind}, not lowered: the receipt covers every unit`, async () => {
          await ship(company, 2, DO_ID, 'PO-1');
          await mark();
          expect(await receiveBatch(company, 3)).toBe(2);
          expect(await state()).toEqual({ ledger: 1, lots: 1, consumed: 2, cost: 200000 });
        });
      }

      test('an old return that opened its own lot does not hide a real shortage', async () => {
        await receive(company, 2, 100000);
        await ship(company, 2);
        await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, unit_cost_sen, source_doc_type, source_doc_id, source_doc_no, correction_seq)
          VALUES (${company}, 'IN', ${WH}, ${ITEM}, 1, 100000, 'DO', ${DO_ID}, 'DO-3', 1)`;
        await ship(company, 1, OTHER_DO);
        await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, source_doc_type, source_doc_id, source_doc_no, correction_seq)
          VALUES (${company}, 'OUT', ${WH}, ${ITEM}, 1, 'DO', ${DO_ID}, 'DO-3', 2)`;
        await receive(company, 1, 120000);
        expect(await reconcile()).toBe(1);
        expect(await state()).toMatchObject({ ledger: 0, lots: 0, consumed: 3 });
      });
    });
  }
});
