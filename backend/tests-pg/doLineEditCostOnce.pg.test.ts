import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadCommittedShipments } from '../src/scm/lib/committed-shipments';
import { applyCommittedSupply } from '../src/scm/lib/ship-commitment';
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

/** The newest definition of scm.`name`, or the one a single migration carries. */
async function newestFunction(name: string, migration = '.sql'): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(migration)).sort();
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
      variants jsonb, description2 text, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE UNIQUE INDEX uq_inv_mov_do_source_v2 ON scm.inventory_movements
      (source_doc_type, source_doc_id, item_code, variant_key, COALESCE(correction_seq, 0)) WHERE source_doc_type = 'DO';
    CREATE TABLE scm.inventory_lots (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, warehouse_id uuid, item_code text, variant_key text,
      product_name text, qty_received integer, qty_remaining integer, unit_cost_sen integer, received_at timestamptz,
      source_doc_type text, source_doc_id uuid, source_doc_no text, movement_id uuid, created_by uuid, batch_no text, notes text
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
      is_dropship boolean DEFAULT false, migrated_no_stock boolean DEFAULT false, created_at timestamptz DEFAULT now(), updated_at timestamptz,
      local_total_sen bigint, total_cost_sen bigint, total_margin_sen bigint, margin_pct_basis integer
    );
    CREATE TABLE scm.delivery_order_items (
      id uuid PRIMARY KEY, delivery_order_id uuid, company_id bigint, so_item_id uuid, item_code text, description text, qty integer,
      item_group text, variants jsonb, line_total_sen bigint DEFAULT 0, ship_cost_sen bigint, unit_cost_sen bigint, line_cost_sen bigint,
      line_margin_sen bigint, committed_po_batch_no text, committed_variant_key text, committed_batch_strict boolean,
      shipped_from jsonb, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE scm.warehouses (id uuid PRIMARY KEY, code text, name text, company_id bigint, is_default boolean);
    CREATE TABLE scm.mfg_products (code text, category text, company_id bigint);
    CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, status text, company_id bigint, amended_delivery_date date, customer_delivery_date date);
    CREATE TABLE scm.journal_entries (company_id bigint, source_type text, source_doc_no text, reversed boolean, posted boolean);
    CREATE TABLE scm.mfg_sales_order_items (
      id uuid PRIMARY KEY, doc_no text, company_id bigint, cancelled boolean DEFAULT false, qty integer, item_group text,
      item_code text, variants jsonb, line_no integer, stock_status text, stock_qty_ready integer, c2_order_bound boolean NOT NULL DEFAULT false, warehouse_id uuid, allocated_batch_no text
    );
    CREATE TABLE scm.purchase_orders (id uuid PRIMARY KEY, company_id bigint, po_number text, status text);
    CREATE TABLE scm.purchase_order_items (id uuid PRIMARY KEY, purchase_order_id uuid, so_item_id uuid, item_code text, received_qty integer,
      unit_cost_sen integer, unit_price_sen integer, created_at timestamptz, company_id bigint, item_group text);
    CREATE TABLE scm.grns (id uuid PRIMARY KEY, company_id bigint, grn_number text, status text, migrated_no_stock boolean);
    CREATE TABLE scm.consignment_delivery_returns (id uuid PRIMARY KEY, consignment_do_id uuid);
    CREATE TABLE scm.consignment_delivery_return_items (consignment_delivery_return_id uuid, consignment_do_item_id uuid);
    CREATE TABLE scm.consignment_delivery_order_items (id uuid PRIMARY KEY, consignment_delivery_order_id uuid);
    CREATE TABLE scm.grn_items (grn_id uuid, purchase_order_item_id uuid, item_code text);
    CREATE TABLE scm.stock_adjustments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, adjustment_no text, warehouse_id uuid, notes text, created_by uuid);
    CREATE TABLE scm.stock_adjustment_lines (stock_adjustment_id uuid, company_id bigint, line_no integer, item_code text, product_name text, item_group text,
      variants jsonb, description2 text, variant_key text, batch_no text, qty integer, unit_cost_sen integer, reason_code text, notes text);
    CREATE TABLE scm.stock_allocation_recompute_queue (job_key text PRIMARY KEY, requested_at timestamptz, reason text, request_token uuid);
    CREATE FUNCTION scm.next_doc_no_n(text, integer) RETURNS integer LANGUAGE sql AS 'SELECT $2 + 1';
    CREATE TABLE scm.purchase_order_item_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_order_item_id uuid, so_item_id uuid, company_id bigint
    );
  `);
  for (const name of FUNCTIONS) await sql.unsafe(await newestFunction(name));
  await sql.unsafe(await newestFunction('fn_hard_bound_held_qty', '20261204T1200_scm_hard_bound_no_steal.sql'));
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

async function returnUnits(qty: number, seq: number, batch: string | null = 'PO-1'): Promise<void> {
  await sql`SELECT * FROM scm.fn_return_do_units_at_cost(${DO_ID}::uuid, ${WH}::uuid, ${ITEM}, '', ${batch}, ${qty}, ${seq}, ${USER}::uuid, 'test')`;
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
/** The three figures MRP nets: units a shipment still owes PO-1, stock on hand and stock still coming, given what the PO has left. */
async function mrp(poLeft: number) {
  const committed = await loadCommittedShipments(client(), (q) => q, ['PO-1']);
  const bucketKey = `${WH}|${ITEM}|`;
  const { entries, stockAddBack } = applyCommittedSupply(
    [{ bucketKey, poNumber: 'PO-1', eta: null, qtyLeft: poLeft, supplierId: null }], committed);
  return {
    outstanding: [...committed.values()].reduce((a, c) => a + c.qty, 0),
    onHand: (await state()).ledger + (stockAddBack.get(bucketKey) ?? 0),
    incoming: entries.reduce((a, e) => a + e.qtyLeft, 0),
  };
}

/** Runs the real script file, the way the runner does, on the disposable database. */
function runScript(name: string, env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(`../scripts/${name}`, import.meta.url))], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_URL: url, ...env },
    }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, out: stdout + stderr }));
  });
}
const check = () => runScript('check-do-out-unconsumed-lot.mjs', { ALARM: '1' });
const repair = () => runScript('repair-do-out-phantom-lot.mjs', { MODE: 'apply', CONFIRM: 'I HAVE REVIEWED THE DRY-RUN' });

/** A PO-1 receipt whose lot nothing consumes yet, and the delivery order line stamped as shipped from PO-1. */
async function openLot(company: number, qty: number, variant = ''): Promise<void> {
  await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, variant_key, qty, unit_cost_sen, batch_no, source_doc_type, source_doc_id, source_doc_no)
    VALUES (${company}, 'IN', ${WH}, ${ITEM}, ${variant}, ${qty}, 100000, 'PO-1', 'GRN', ${GRN}, 'GRN-1')`;
}
const stampPo = () => sql`UPDATE scm.delivery_order_items SET shipped_from = '{"pos":[{"po":"PO-1","qty":1}]}'::jsonb`;
const buckets = () => sql`
  SELECT b.variant_key AS vk, b.qty AS ledger,
         (SELECT COALESCE(SUM(l.qty_remaining), 0)::int FROM scm.inventory_lots l WHERE l.variant_key = b.variant_key) AS lots
    FROM scm.inventory_balances b ORDER BY 1`.then((r) => r.map((x) => ({ ...x })));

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

        test(`${kind}, lowered before arrival: MRP owes it nothing once the unit still out is covered`, async () => {
          await ship(company, 2, DO_ID, 'PO-1');
          await mark();
          expect(await mrp(5)).toEqual({ outstanding: 2, onHand: 0, incoming: 3 });
          await returnUnits(1, 1);
          expect(await mrp(5)).toEqual({ outstanding: 1, onHand: 0, incoming: 4 });
          await receiveBatch(company, 2);
          expect(await mrp(3)).toEqual({ outstanding: 0, onHand: 1, incoming: 3 });
        });

        test(`${kind}, never lowered: MRP owes it exactly what the receipt left short`, async () => {
          await ship(company, 3, DO_ID, 'PO-1');
          await mark();
          await receiveBatch(company, 2);
          expect(await mrp(3)).toEqual({ outstanding: 1, onHand: 0, incoming: 2 });
        });

        test(`${kind}, an old return that opened its own lot: MRP still owes the shipment`, async () => {
          await ship(company, 2, DO_ID, 'PO-1');
          await mark();
          await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, unit_cost_sen, batch_no, source_doc_type, source_doc_id, source_doc_no, correction_seq)
            VALUES (${company}, 'IN', ${WH}, ${ITEM}, 1, 100000, 'PO-1', 'DO', ${DO_ID}, 'DO-3', 1)`;
          const [r] = await sql`SELECT scm.fn_do_bucket_short(${DO_ID}, ${WH}, ${ITEM}, '', 'PO-1') AS n`;
          expect(await mrp(5)).toMatchObject({ outstanding: Number(r!.n) });
          expect(Number(r!.n)).toBe(2);
        });

        test(`${kind}, not lowered: the receipt covers every unit`, async () => {
          await ship(company, 2, DO_ID, 'PO-1');
          await mark();
          expect(await receiveBatch(company, 3)).toBe(2);
          expect(await state()).toEqual({ ledger: 1, lots: 1, consumed: 2, cost: 200000 });
        });
      }

      describe('the stock scripts', () => {
        test('a lowered delivery order is not a finding, and the repair takes nothing', async () => {
          await openLot(company, 5);
          await ship(company, 2);
          await stampPo();
          await editQty(1);
          const first = await check();
          expect(first.out).toContain('DO OUTs with units no lot covers: 0');
          expect(first.code).toBe(0);
          await editQty(2);
          await editQty(1);
          expect(await state()).toMatchObject({ ledger: 4, lots: 4 });
          expect(await check()).toMatchObject({ code: 0 });
          const fixed = await repair();
          expect(fixed.out).toContain('to repair: 0 movement(s), 0 unit(s); left alone: 0');
          expect(fixed.code).toBe(0);
          expect(await state()).toEqual({ ledger: 4, lots: 4, consumed: 1, cost: 100000 });
        });

        test('a lowered delivery order is not listed as uncosted', async () => {
          await openLot(company, 5);
          await ship(company, 2);
          await editQty(1);
          const [integrity, uncosted, backfill] = await Promise.all([
            runScript('check-inventory-integrity.mjs'), runScript('check-uncosted-cogs.mjs'), runScript('backfill-fifo-divergence.mjs'),
          ]);
          expect(integrity.out).toMatch(/buckets with uncosted OUT units +: 0\n/);
          expect(uncosted.out).toMatch(/total flagged OUT movements +: 0\n/);
          expect(backfill.out).toMatch(/buckets with uncosted OUT units .*: 0\n/);
        });

        test('a line deleted before any lot covered it is not listed either', async () => {
          await ship(company, 2);
          await returnUnits(2, 1, null);
          expect((await runScript('check-uncosted-cogs.mjs')).out).toMatch(/total flagged OUT movements +: 0\n/);
        });

        test('a genuinely short delivery order is still listed, by every script', async () => {
          await ship(company, 2);
          await stampPo();
          await openLot(company, 5);
          await age();
          const [phantom, integrity, uncosted, backfill] = await Promise.all([
            check(), runScript('check-inventory-integrity.mjs'), runScript('check-uncosted-cogs.mjs'), runScript('backfill-fifo-divergence.mjs'),
          ]);
          expect(phantom.out).toContain('PHANTOM 2/2');
          expect(phantom.code).toBe(1);
          expect(integrity.out).toMatch(/total uncosted OUT units +: 2\n/);
          expect(uncosted.out).toContain('units with no lot consumed: 2');
          expect(backfill.out).toMatch(/units retro-costed \(reconciled\) +: 2\n/);
        });

        test('a genuinely short delivery order is still repaired', async () => {
          await ship(company, 2);
          await stampPo();
          await openLot(company, 5);
          const fixed = await repair();
          expect(fixed.out).toContain('VERIFIED');
          expect(fixed.code).toBe(0);
          expect(await state()).toEqual({ ledger: 3, lots: 3, consumed: 2, cost: 200000 });
          expect(await check()).toMatchObject({ code: 0 });
        });

        for (const variant of ['', 'SPEC']) {
          test(`short by 2 then lowered to 1, open lot variant "${variant}": only the unit still out is reported and repaired`, async () => {
            await ship(company, 2);
            await stampPo();
            await returnUnits(1, 1, null);
            await openLot(company, 5, variant);
            expect((await check()).out).toContain('PHANTOM 1/1');
            const fixed = await repair();
            expect(fixed.out).toContain('to repair: 1 movement(s), 1 unit(s)');
            expect(fixed.out).toContain('VERIFIED');
            expect(fixed.code).toBe(0);
            expect(await state()).toEqual({ ledger: 4, lots: 4, consumed: 1, cost: 100000 });
            for (const b of await buckets()) expect(b.lots).toBe(b.ledger);
            expect(await check()).toMatchObject({ code: 0 });
            expect((await repair()).out).toContain('to repair: 0 movement(s)');
            expect(await reconcile()).toBe(0);
          });
        }

        test('returned units shared by two stock-outs, open lot under another variant: left for a person, nothing written', async () => {
          await ship(company, 2);
          await stampPo();
          await returnUnits(1, 1, null);
          await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, source_doc_type, source_doc_id, source_doc_no, correction_seq)
            VALUES (${company}, 'OUT', ${WH}, ${ITEM}, 1, 'DO', ${DO_ID}, 'DO-3', 2)`;
          await openLot(company, 5, 'SPEC');
          const before = await buckets();
          const fixed = await repair();
          expect(fixed.out).toContain('to repair: 0 movement(s)');
          expect(fixed.out).toContain('units given back cannot be moved');
          expect(await buckets()).toEqual(before);
        });

        /** One stock-out of a delivery order shipped from PO-1; `seq` null is the first shipment. */
        const outMovement = (doId: string, variant: string, qty: number, seq: number | null) => sql`
          INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, variant_key, qty, source_doc_type, source_doc_id, source_doc_no, correction_seq)
          VALUES (${company}, 'OUT', ${WH}, ${ITEM}, ${variant}, ${qty}, 'DO', ${doId}, ${`DO-${doId.slice(0, 1)}`}, ${seq})`;
        const specialOrder = async (doId: string, qty: number) => {
          await sql`INSERT INTO scm.delivery_orders (id, do_number, company_id, status, warehouse_id) VALUES (${doId}, ${`DO-${doId.slice(0, 1)}`}, ${company}, 'LOADED', ${WH})`;
          await sql`INSERT INTO scm.delivery_order_items (id, delivery_order_id, company_id, item_code, qty, item_group) VALUES (${doId}, ${doId}, ${company}, ${ITEM}, ${qty}, 'chair')`;
          await outMovement(doId, 'SPEC', qty, null);
        };

        test('give-back moved to a variant whose correction number is taken: renumbered, and the next delivery order is repaired too', async () => {
          await openLot(company, 6);
          await specialOrder(DO_ID, 3);
          await outMovement(DO_ID, '', 1, 1);
          for (const seq of [1, 2]) await sql`SELECT * FROM scm.fn_return_do_units_at_cost(${DO_ID}::uuid, ${WH}::uuid, ${ITEM}, 'SPEC', NULL, 1, ${seq}, ${USER}::uuid, 'test')`;
          await specialOrder(OTHER_DO, 1);
          await stampPo();
          const fixed = await repair();
          expect(fixed.out.match(/VERIFIED/g)).toHaveLength(2);
          expect(fixed.code).toBe(0);
          expect(await sql`SELECT correction_seq AS seq FROM scm.inventory_movements WHERE source_doc_type = 'DO' AND movement_type = 'IN' ORDER BY 1`.then((r) => r.map((x) => Number(x.seq)))).toEqual([2, 3]);
          for (const b of await buckets()) expect(b.lots).toBe(b.ledger);
          expect((await repair()).out).toContain('to repair: 0 movement(s)');
        });

        test('a first shipment already in the lot\'s variant: that one is left for a person, the next delivery order is still repaired', async () => {
          await openLot(company, 6);
          await specialOrder(DO_ID, 1);
          await outMovement(DO_ID, '', 1, null);
          await specialOrder(OTHER_DO, 1);
          await stampPo();
          const fixed = await repair();
          expect(fixed.out).toContain("the DO already has a stock-out in the lot's variant");
          expect(fixed.out.match(/VERIFIED/g)).toHaveLength(1);
          expect(fixed.code).toBe(0);
        });

        const transferOut = (doc: string, id: string) => sql`
          INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, source_doc_type, source_doc_id, source_doc_no)
          VALUES (${company}, 'OUT', ${WH}, ${ITEM}, 1, 'STOCK_TRANSFER', ${id}, ${doc})`;

        test('the named cost repair targets the short transfer, not the delivery order that gave a unit back', async () => {
          await transferOut('ST-1', '88888888-8888-8888-8888-888888888888');
          await age();
          await receive(company, 3, 100000);
          await ship(company, 2);
          await editQty(1);
          await transferOut('ST-2', '99999999-9999-9999-9999-999999999999');
          const [named, dup] = await Promise.all([
            runScript('repair-uncosted-out-named.mjs', { COMPANY_ID: String(company), ITEM_CODE: ITEM, WAREHOUSE_IDS: WH }),
            runScript('check-duplicate-movements.mjs'),
          ]);
          expect(named.out).toContain('qty=2 consumed=1 returned=1 outstanding=0');
          expect(named.out.match(/TARGET .*/g)).toEqual([expect.stringContaining('ST-1')]);
          expect(dup.out).toMatch(/outgoing movements short of consume : 1\n/);
        });

        test('a drop-ship delivery order that gave a unit back is covered', async () => {
          await ship(company, 2, DO_ID, 'PO-1');
          await sql`UPDATE scm.delivery_orders SET is_dropship = true`;
          await returnUnits(1, 1);
          await receiveBatch(company, 2);
          const [committed, uncovered] = await Promise.all([runScript('check-hard-committed-po.mjs'), runScript('check-dropship-uncovered-outs.mjs')]);
          expect(committed.out).toMatch(/short OUTs total +: 0 /);
          if (company === 1) expect(uncovered.out).toContain('summary: {"COVERED":1}');
        });

        if (company === 1) {
          /** The order line, PO-1 line and AutoCount mirror GRN (no stock written) behind DO-3's line. */
          const mirrorReceipt = async () => {
            const so = '55555555-5555-5555-5555-555555555555', po = '66666666-6666-6666-6666-666666666666';
            await sql`TRUNCATE scm.mfg_sales_order_items, scm.purchase_orders, scm.purchase_order_items, scm.grns, scm.grn_items, scm.stock_adjustments, scm.stock_adjustment_lines`;
            await sql`INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id, line_no, qty, item_code) VALUES (${so}, 'SO-1', 1, 1, 2, ${ITEM})`;
            await sql`UPDATE scm.delivery_order_items SET so_item_id = ${so}`;
            await sql`INSERT INTO scm.purchase_orders (id, company_id, po_number, status) VALUES (${po}, 1, 'PO-1', 'RECEIVED')`;
            await sql`INSERT INTO scm.purchase_order_items (id, company_id, purchase_order_id, so_item_id, item_code, unit_cost_sen) VALUES (${po}, 1, ${po}, ${so}, ${ITEM}, 100000)`;
            await sql`INSERT INTO scm.grns (id, company_id, grn_number, status, migrated_no_stock) VALUES (${GRN}, 1, 'GRN-1', 'POSTED', true)`;
            await sql`INSERT INTO scm.grn_items (grn_id, purchase_order_item_id, item_code) VALUES (${GRN}, ${po}, ${ITEM})`;
          };

          test('the drop-ship repair receives only the unit still out, not the one given back', async () => {
            await ship(1, 2, DO_ID, 'PO-1');
            await sql`UPDATE scm.delivery_orders SET is_dropship = true`;
            await returnUnits(1, 1);
            await mirrorReceipt();
            const env = { MODE: 'apply', CONFIRM: 'REPAIR DROP-SHIP HOLES', ONLY_DOS: 'DO-3' };
            const fixed = await runScript('repair-dropship-holes.mjs', env);
            expect(fixed.out).toContain('1 unit(s) (RECEIVE)');
            expect(fixed.out).toContain('ok (DO bucket shelf 0');
            expect(fixed.code).toBe(0);
            expect(await state()).toEqual({ ledger: 0, lots: 0, consumed: 1, cost: 100000 });
            expect((await runScript('repair-dropship-holes.mjs', env)).out).toContain('summary: {"COVERED":1}');
          });

          test('the blank-stock re-key moves only the unit still out, not the one given back', async () => {
            await receive(1, 5, 100000);
            await specialOrder(DO_ID, 2);
            await sql`SELECT * FROM scm.fn_return_do_units_at_cost(${DO_ID}::uuid, ${WH}::uuid, ${ITEM}, 'SPEC', NULL, 1, 1, ${USER}::uuid, 'test')`;
            await mirrorReceipt();
            const env = { SCOPE: 'census', MODE: 'apply', CONFIRM: 'REKEY BLANK STOCK TO FULL SPEC' };
            const fixed = await runScript('rekey-blank-stock.mjs', env);
            expect(fixed.out).toContain('units shipped from this bucket for mirror-received order lines: 1\n');
            expect(fixed.out).toContain('1 unit(s) re-keyed; retro-cost took 1 unit(s) for DO-3');
            expect(fixed.out).toContain('re-plan NOTHING');
            expect(fixed.code).toBe(0);
            for (const b of await buckets()) expect(b.lots).toBe(b.ledger);
          });
        }

        test('the short stock-out repair does not list a delivery order that gave the unit back', async () => {
          await receive(company, 5, 100000);
          await ship(company, 2);
          await editQty(1);
          await sql`UPDATE scm.inventory_lots SET qty_remaining = qty_remaining + 1 WHERE source_doc_type = 'GRN'`;
          expect((await runScript('repair-short-out-lots.mjs', { COMPANY: String(company) })).out).toContain('POSITIONS: 0 position(s), 0 line(s), 0 unit(s) short');
        });

        test('the hard-bound cost check counts only the unit still out', async () => {
          await ship(company, 2);
          await returnUnits(1, 1, null);
          await sql`UPDATE scm.inventory_movements SET created_at = now()`;
          const r = await runScript('check-hard-bound-cost-vs-lot.mjs', { COMPANY_ID: String(company) });
          expect(r.out).toMatch(/uncosted DO OUT units: hard-bound (0, pooled 1|1, pooled 0)\n/);
        });

        test('the cutover no-spec repair costs the delivery order still short, not the one that gave a unit back', async () => {
          const spec = 'fabriccode=a';
          const move = (type: string, variant: string, qty: number, doc: string, id: string) => sql`
            INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, variant_key, qty, unit_cost_sen, source_doc_type, source_doc_id, source_doc_no)
            VALUES (${company}, ${type}, ${WH}, ${ITEM}, ${variant}, ${qty}, 100000, ${doc}, ${id}, ${doc})`;
          await sql`UPDATE scm.warehouses SET company_id = ${company}`;
          for (const id of [DO_ID, OTHER_DO]) {
            await sql`INSERT INTO scm.delivery_orders (id, do_number, company_id, status, warehouse_id) VALUES (${id}, ${`DO-${id.slice(0, 1)}`}, ${company}, 'LOADED', ${WH})`;
          }
          await move('IN', '', 5, 'GRN', GRN);
          await move('IN', spec, 2, 'GRN', GRN);
          await move('OUT', spec, 2, 'DO', DO_ID);
          await sql`SELECT * FROM scm.fn_return_do_units_at_cost(${DO_ID}::uuid, ${WH}::uuid, ${ITEM}, ${spec}, NULL, 1, 1, ${USER}::uuid, 'test')`;
          await move('OUT', spec, 2, 'DO', OTHER_DO);
          const run = () => runScript('repair-cutover-nospec-stock.mjs', {
            COMPANY_ID: String(company), MODE: 'apply', CONFIRM: 'MOVE CUTOVER NO-SPEC STOCK TO THE SHIPPED SPEC',
          });
          const fixed = await run();
          expect(fixed.out).toContain('DO OUT costed: DO-5 x1');
          expect(fixed.out).toContain('committed: 1 of 1');
          expect(await state()).toEqual({ ledger: 4, lots: 4, consumed: 1, cost: 100000 });
          expect(await state(OTHER_DO)).toMatchObject({ consumed: 2, cost: 200000 });
          expect((await run()).out).toContain('Nothing to repair');
        });

        test('a reference-cost lot is seeded for the unit still out only', async () => {
          await receive(company, 1, 100000);
          await ship(company, 1, OTHER_DO);
          await ship(company, 2);
          await returnUnits(1, 1, null);
          const r = await runScript('backfill-fifo-divergence.mjs', { MODE: 'basis-cost', DOS: 'DO-3' });
          expect(r.out).toContain('named shortfall 1 unit(s)');
          expect(r.out).toContain('DRY-RUN VERIFIED');
        });
      });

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
