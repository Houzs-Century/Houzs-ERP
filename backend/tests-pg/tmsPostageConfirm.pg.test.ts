import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { stockTxOver } from '../src/scm/lib/stock-post-tx';
import { savedDoLockRefusal } from '../src/scm/lib/postage-goods-lock';
import { confirmPostageDos, type ConfirmPostageDeps } from '../src/scm/lib/tms-postage-confirm';
import { cancelPostageDo } from '../src/scm/lib/tms-postage-cancel';
import { markPostageDelivered } from '../src/scm/lib/tms-postage-delivered';
import { markPostagePickedUp } from '../src/scm/lib/tms-postage-picked-up';
import { returnDoRacksOnCancel, reverseInventoryCore, shipDoInTx } from '../src/scm/routes/delivery-orders-mfg';
import { autocommitClient } from './lib/autocommit-client';

/** Contract endpoints 5, 7 and 9 on real Postgres: the over-delivery guard of the migrations, and two calls at the same moment. */
const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'tms_postage_confirm';
const migrations = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = id(901);

let admin: Sql;
let sql: Sql;

const deps = (): ConfirmPostageDeps => ({
  sb: autocommitClient(sql) as unknown as ConfirmPostageDeps['sb'], runTx: stockTxOver(sql), companyId: 1, actor: 'TMS (user-7)',
  rules: { shipInTx: shipDoInTx, finishShips: async () => {} },
});
const statuses = async () => (await sql`SELECT status FROM scm.delivery_orders ORDER BY id`).map((r) => r.status);
const units = async () => Number((await sql`SELECT sum(qty) AS n FROM scm.inventory_balances WHERE item_code = 'PILLOW'`)[0]!.n);
const inLots = async () => Number((await sql`SELECT sum(qty_remaining) AS n FROM scm.inventory_lots`)[0]!.n);
const outs = async () => Number((await sql`SELECT count(*) AS n FROM scm.inventory_movements WHERE movement_type = 'OUT'`)[0]!.n);

async function addDo(n: number, soItem: number, qty: number) {
  await sql`INSERT INTO scm.delivery_orders (id, do_number, company_id, status, delivery_type, warehouse_id, courier_tracking_no) VALUES (${id(n)}, ${`DO-${n}`}, 1, 'DRAFT', 'POSTAGE', ${WH}, ${`MY${n}`})`;
  await sql`INSERT INTO scm.delivery_order_items (id, delivery_order_id, company_id, so_item_id, item_code, item_group, description, qty) VALUES (${id(1000 + n)}, ${id(n)}, 1, ${id(soItem)}, 'PILLOW', 'accessory', 'Pillow', ${qty})`;
}
async function stock(qty: number) {
  await sql`INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, variant_key, qty) VALUES (1, 'IN', ${WH}, 'PILLOW', '', ${qty})`;
  await sql`INSERT INTO scm.inventory_lots (company_id, warehouse_id, item_code, variant_key, qty_received, qty_remaining) VALUES (1, ${WH}, 'PILLOW', '', ${qty}, ${qty})`;
}

describePg('confirmPostageDos on Postgres', () => {
  beforeAll(async () => {
    const host = new URL(url).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('refusing a non-local TEST_DATABASE_URL');
    admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${DB}`);
    const own = new URL(url);
    own.pathname = `/${DB}`;
    sql = postgres(own.toString(), {
      max: 4, prepare: false, fetch_types: false, onnotice: () => {},
      types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number | string) => String(x) } },
    });
    await sql.unsafe(`
      CREATE SCHEMA scm;
      CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint, status text, on_hold boolean NOT NULL DEFAULT false);
      CREATE TABLE scm.mfg_sales_order_items (id uuid PRIMARY KEY, company_id bigint, doc_no text, item_code text, item_group text, qty integer NOT NULL, cancelled boolean DEFAULT false, warehouse_id uuid, allocated_batch_no text);
      CREATE TABLE scm.delivery_orders (id uuid PRIMARY KEY, do_number text, company_id bigint, status text NOT NULL, on_hold boolean NOT NULL DEFAULT false, delivery_type text, so_doc_no text, warehouse_id uuid, courier_tracking_no text, courier_order_ref text, courier_status text,
        is_dropship boolean DEFAULT false, migrated_no_stock boolean DEFAULT false, updated_at timestamptz, dispatched_at timestamptz, delivered_at timestamptz, customer_delivered_date date);
      CREATE TABLE scm.delivery_order_items (id uuid PRIMARY KEY, delivery_order_id uuid, company_id bigint, so_item_id uuid, item_code text, item_group text, description text, qty integer, variants jsonb, rack_id uuid, committed_po_batch_no text, shipped_from jsonb);
      CREATE TABLE scm.delivery_returns (id uuid PRIMARY KEY, status text, delivery_order_id uuid);
      CREATE TABLE scm.delivery_return_items (id uuid PRIMARY KEY, delivery_return_id uuid, do_item_id uuid, qty_returned integer);
      CREATE TABLE scm.consignment_delivery_order_items (id uuid PRIMARY KEY, so_item_id uuid, item_code text, qty integer, consignment_delivery_order_id uuid);
      CREATE TABLE scm.sales_invoices (id uuid PRIMARY KEY, status text, delivery_order_id uuid);
      CREATE TABLE scm.sales_invoice_items (id uuid PRIMARY KEY, sales_invoice_id uuid, do_item_id uuid);
      CREATE TABLE scm.warehouses (id uuid PRIMARY KEY, code text, company_id bigint, is_default boolean, is_loan boolean DEFAULT false);
      CREATE TABLE scm.warehouse_racks (id uuid PRIMARY KEY, rack text, warehouse_id uuid, company_id bigint, reserved boolean, status text, updated_at timestamptz);
      CREATE TABLE scm.warehouse_rack_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rack_id uuid NOT NULL REFERENCES scm.warehouse_racks (id) ON DELETE CASCADE, item_code text, variant_key text, product_name text, source_doc_no text, qty integer CHECK (qty < 100), stocked_in_date date, notes text, company_id bigint);
      CREATE TABLE scm.warehouse_rack_movements (id bigserial PRIMARY KEY, company_id bigint, movement_type text, rack_id uuid, rack_label text, warehouse_id uuid, item_code text, variant_key text, product_name text, source_doc_no text, quantity integer, reason text, performed_by text);
      CREATE TABLE scm.mfg_products (code text, category text, company_id bigint);
      CREATE TABLE scm.purchase_order_items (id uuid PRIMARY KEY, so_item_id uuid, item_code text, purchase_order_id uuid, received_qty integer);
      CREATE TABLE scm.purchase_orders (id uuid PRIMARY KEY, po_number text, status text);
      CREATE TABLE scm.inventory_lots (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, warehouse_id uuid, item_code text, variant_key text, batch_no text, qty_received integer, qty_remaining integer, movement_id uuid);
      CREATE TABLE scm.inventory_lot_consumptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), movement_id uuid, lot_id uuid, qty_consumed integer);
      CREATE TABLE scm.inventory_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, movement_type text NOT NULL, warehouse_id uuid, item_code text, variant_key text, product_name text, qty integer,
        unit_cost_sen bigint, batch_no text, movement_date date, source_doc_type text, source_doc_id uuid, source_doc_no text, performed_by text, notes text, correction_seq integer, total_cost_sen bigint);
      CREATE VIEW scm.inventory_balances AS SELECT warehouse_id, item_code, variant_key, sum(CASE WHEN movement_type = 'OUT' THEN -qty ELSE qty END) AS qty, company_id FROM scm.inventory_movements GROUP BY 1, 2, 3, 5;
      CREATE TABLE scm.entity_audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity_type text, entity_id text, entity_doc_no text, company_id bigint, action text, actor_id uuid, actor_name_snapshot text,
        field_changes jsonb, status_snapshot text, source text, note text, session_id text, ip text, user_agent text, created_at timestamptz DEFAULT now());
      CREATE FUNCTION scm.take_lot() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.movement_type = 'OUT' THEN
          PERFORM 1 FROM scm.inventory_lots WHERE warehouse_id = NEW.warehouse_id AND item_code = NEW.item_code AND qty_remaining > 0 FOR UPDATE;
          INSERT INTO scm.inventory_lot_consumptions (movement_id, lot_id, qty_consumed)
            SELECT NEW.id, id, least(qty_remaining, NEW.qty) FROM scm.inventory_lots WHERE warehouse_id = NEW.warehouse_id AND item_code = NEW.item_code AND qty_remaining > 0;
          UPDATE scm.inventory_lots SET qty_remaining = greatest(0, qty_remaining - NEW.qty) WHERE warehouse_id = NEW.warehouse_id AND item_code = NEW.item_code;
          PERFORM pg_sleep(0.2);
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER take_lot AFTER INSERT ON scm.inventory_movements FOR EACH ROW EXECUTE FUNCTION scm.take_lot();`).simple();
    const guard = (await readdir(migrations)).filter((f) => f.endsWith('_scm_so_line_over_delivery_guard.sql'));
    for (const s of splitSqlStatements(await readFile(join(migrations, guard[0]!), 'utf8')) as string[]) await sql.unsafe(s);
    const reversal = (splitSqlStatements(await readFile(join(migrations, '0307_item_code_unify.sql'), 'utf8')) as string[]).filter((s) => s.includes('FUNCTION scm.fn_reverse_do_out('));
    if (reversal.length !== 1) throw new Error(`expected one fn_reverse_do_out, found ${reversal.length}`);
    await sql.unsafe(reversal[0]!);
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin?.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await sql.unsafe('TRUNCATE scm.delivery_orders, scm.delivery_order_items, scm.mfg_sales_order_items, scm.inventory_movements, scm.inventory_lots, scm.inventory_lot_consumptions, scm.entity_audit_log, scm.warehouses, scm.warehouse_racks, scm.warehouse_rack_items, scm.warehouse_rack_movements').simple();
    await sql`INSERT INTO scm.warehouses (id, code, company_id, is_default) VALUES (${WH}, 'KL', 1, true)`;
    await sql`INSERT INTO scm.mfg_sales_order_items (id, company_id, doc_no, item_code, item_group, qty, warehouse_id) VALUES (${id(1)}, 1, 'SO-1', 'PILLOW', 'accessory', 2, ${WH}), (${id(2)}, 1, 'SO-2', 'PILLOW', 'accessory', 2, ${WH})`;
  });

  test('Confirmed, stock out and history commit together', async () => {
    await stock(5);
    await addDo(10, 1, 2);
    expect(await confirmPostageDos(deps(), [id(10)])).toEqual([{ doId: id(10), confirmed: true, refusal: null }]);
    expect([await statuses(), await units(), await outs()]).toEqual([['LOADED'], 3, 1]);
    expect(await sql`SELECT status_snapshot, source FROM scm.entity_audit_log`).toEqual([{ status_snapshot: 'LOADED', source: 'tms' }]);
  });

  test('the same DO twice at the same moment: both answers confirmed, stock out once', async () => {
    await stock(5);
    await addDo(10, 1, 2);
    const both = await Promise.all([confirmPostageDos(deps(), [id(10)]), confirmPostageDos(deps(), [id(10)])]);
    expect(both.map((r) => r?.[0]?.confirmed)).toEqual([true, true]);
    expect([await units(), await outs()]).toEqual([3, 1]);
  });

  test('two DOs for the same SO goods at the same moment: one confirmed, one refused', async () => {
    await stock(9);
    await addDo(10, 1, 2);
    await addDo(11, 1, 2);
    const both = (await Promise.all([confirmPostageDos(deps(), [id(10)]), confirmPostageDos(deps(), [id(11)])])).map((r) => r![0]!);
    expect(both.filter((a) => a.confirmed)).toHaveLength(1);
    expect(both.find((a) => !a.confirmed)!.refusal).toEqual({ error: 'over_remaining', message: 'SO-1 has no Pillow left to deliver.' });
    expect([(await statuses()).sort(), await units()]).toEqual([['DRAFT', 'LOADED'], 7]);
  });

  test('two SOs and stock for one, at the same moment: one confirmed, one refused, never below zero', async () => {
    await stock(3);
    await addDo(10, 1, 2);
    await addDo(11, 2, 2);
    const both = (await Promise.all([confirmPostageDos(deps(), [id(10)]), confirmPostageDos(deps(), [id(11)])])).map((r) => r![0]!);
    expect(both.filter((a) => a.confirmed)).toHaveLength(1);
    expect(both.find((a) => !a.confirmed)!.refusal).toMatchObject({ error: 'short_stock', message: expect.stringContaining('its warehouse has 1.') });
    expect([(await statuses()).sort(), await units(), await outs()]).toEqual([['DRAFT', 'LOADED'], 1, 1]);
  });

  test('goods set aside while the courier is asked: another SO is refused, the parcel itself still ships', async () => {
    await stock(3);
    await addDo(10, 1, 2);
    await addDo(11, 2, 2);
    await sql`UPDATE scm.delivery_orders SET delivery_type = 'LORRY' WHERE id = ${id(11)}`;
    const lorry = () => savedDoLockRefusal(deps().sb, 1, id(11));
    expect(await lorry()).toBeNull();
    await sql`UPDATE scm.delivery_orders SET courier_order_ref = 'R-10' WHERE id = ${id(10)}`;
    expect(await lorry()).toMatchObject({ status: 409, body: { error: 'held_for_postage', message: expect.stringContaining('DO-10') } });
    expect((await confirmPostageDos(deps(), [id(10)]))![0]!.confirmed).toBe(true);
    expect(await lorry()).toBeNull();
  });

  test('a database without the TMS columns holds nothing', async () => {
    await stock(2);
    await addDo(11, 2, 2);
    await sql.unsafe('ALTER TABLE scm.delivery_orders DROP COLUMN courier_order_ref').simple();
    try {
      expect(await savedDoLockRefusal(deps().sb, 1, id(11))).toBeNull();
    } finally {
      await sql.unsafe('ALTER TABLE scm.delivery_orders ADD COLUMN courier_order_ref text').simple();
    }
  });

  describe('endpoint 5, the courier collected the parcel', () => {
    const AT = '2026-12-22T03:15:00.000Z';
    const pickedUp = (n: number) => markPostagePickedUp({ ...deps(), emailCustomer: async () => null }, id(n), AT);
    const dispatched = async () => (await sql`SELECT dispatched_at FROM scm.delivery_orders ORDER BY id`).map((r) => (r.dispatched_at ? new Date(r.dispatched_at).toISOString() : null));

    test('Confirmed, then collected: In Transit at the pickup time, stock out only once', async () => {
      await stock(5);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      expect(await pickedUp(10)).toMatchObject({ ok: true, result: { status: 'IN_TRANSIT', dispatchedAt: AT, alreadyDone: false } });
      expect(await pickedUp(10)).toMatchObject({ ok: true, result: { dispatchedAt: AT, alreadyDone: true } });
      expect([await statuses(), await dispatched(), await units(), await outs()]).toEqual([['IN_TRANSIT'], [AT], 3, 1]);
      expect((await sql`SELECT status_snapshot FROM scm.entity_audit_log ORDER BY created_at`).map((r) => r.status_snapshot)).toEqual(['LOADED', 'IN_TRANSIT']);
    });

    test('still a draft and no stock: In Transit, stock below zero', async () => {
      await addDo(10, 1, 2);
      expect(await pickedUp(10)).toMatchObject({ ok: true, result: { status: 'IN_TRANSIT', alreadyDone: false } });
      expect([await statuses(), await dispatched(), await units(), await outs()]).toEqual([['IN_TRANSIT'], [AT], -2, 1]);
    });

    test('confirmed and collected at the same moment: In Transit in the end, stock out once', async () => {
      await stock(5);
      await addDo(10, 1, 2);
      const [collected] = await Promise.all([pickedUp(10), confirmPostageDos(deps(), [id(10)])]);
      expect(collected).toMatchObject({ ok: true });
      expect([await statuses(), await units(), await outs()]).toEqual([['IN_TRANSIT'], 3, 1]);
    });

    test('a draft whose SO goods another DO took: not moved, nothing written, the TMS asks again', async () => {
      await stock(9);
      await addDo(10, 1, 2);
      await addDo(11, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      expect(await pickedUp(11)).toMatchObject({ ok: false, status: 503, error: 'not_moved' });
      expect([await statuses(), await units(), await outs()]).toEqual([['LOADED', 'DRAFT'], 7, 1]);
    });
  });

  describe('endpoint 6, the parcel reached the customer', () => {
    const AT = '2026-12-24T16:40:00.000Z';
    const PICKED = '2026-12-22T03:15:00.000Z';
    const tms = () => ({ ...deps(), emailCustomer: async () => null });
    const delivered = (n: number) => markPostageDelivered(tms(), id(n), AT);
    const row = async () => (await sql`SELECT status, dispatched_at::text, delivered_at::text, customer_delivered_date::text AS day FROM scm.delivery_orders WHERE id = ${id(10)}`)[0]!;

    test('collected, then delivered twice: both times and the Malaysian day on file, one history row', async () => {
      await stock(5);
      await addDo(10, 1, 1);
      await confirmPostageDos(deps(), [id(10)]);
      await markPostagePickedUp(tms(), id(10), PICKED);
      await delivered(10);
      await delivered(10);
      expect(await row()).toMatchObject({ status: 'DELIVERED', day: '2026-12-25' });
      expect(await outs()).toBe(1);
      expect(Number((await sql`SELECT count(*) AS n FROM scm.entity_audit_log WHERE status_snapshot = 'DELIVERED'`)[0]!.n)).toBe(1);
    });

    test('still a draft: Delivered and stock out in one step', async () => {
      await stock(5);
      await addDo(10, 1, 1);
      await delivered(10);
      expect(await row()).toMatchObject({ status: 'DELIVERED' });
      expect([await outs(), await units()]).toEqual([1, 4]);
    });

    test('collected and delivered at the same moment, still a draft: Delivered in the end, stock out once', async () => {
      await stock(5);
      await addDo(10, 1, 1);
      await Promise.all([delivered(10), markPostagePickedUp(tms(), id(10), PICKED)]);
      expect(await row()).toMatchObject({ status: 'DELIVERED' });
      expect([await outs(), await units()]).toEqual([1, 4]);
    });
  });

  describe('endpoint 7, the parcel is cancelled', () => {
    const cancel = (n: number) => cancelPostageDo({
      ...deps(), rules: { reverseStock: reverseInventoryCore, settleReturnedCost: async () => null, returnRacks: (tx, doId, doNumber, by, companyId) => returnDoRacksOnCancel(tx, doId, doNumber, by, companyId, 'cancel') },
    }, id(n), 'Customer changed the address');
    const onRack = async () => Number((await sql`SELECT sum(qty) AS n FROM scm.warehouse_rack_items`)[0]!.n);
    async function rack(qty: number) {
      await sql`INSERT INTO scm.warehouse_racks (id, rack, warehouse_id, company_id, reserved) VALUES (${id(801)}, 'A-01', ${WH}, 1, false)`;
      await sql`INSERT INTO scm.warehouse_rack_items (rack_id, item_code, variant_key, qty, stocked_in_date, company_id) VALUES (${id(801)}, 'PILLOW', '', ${qty}, '2026-12-01', 1)`;
    }

    test('goods taken off a rack go back on it once, also when two cancels come at the same moment', async () => {
      await stock(5);
      await rack(5);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      expect(await onRack()).toBe(3);
      await sql`UPDATE scm.delivery_order_items SET shipped_from = ${sql.json({ item_code: 'PILLOW', pos: [], racks: [] })}`;
      await Promise.all([cancel(10), cancel(10)]);
      await cancel(10);
      expect([await statuses(), await units(), await onRack()]).toEqual([['CANCELLED'], 5, 5]);
      expect((await sql`SELECT jsonb_typeof(shipped_from) AS kind, shipped_from::text LIKE '%cancel%' AS noted FROM scm.delivery_order_items`)[0]).toEqual({ kind: 'object', noted: true });
    });

    test('the rack was deleted after the parcel emptied it: Cancelled, stock back, the return on file', async () => {
      await stock(2);
      await rack(2);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      await sql`DELETE FROM scm.warehouse_racks`;
      expect(await cancel(10)).toMatchObject({ ok: true, result: { status: 'CANCELLED' } });
      expect([await statuses(), await units(), await onRack()]).toEqual([['CANCELLED'], 2, 0]);
      expect((await sql`SELECT quantity, rack_label FROM scm.warehouse_rack_movements WHERE movement_type = 'STOCK_IN'`).map((r) => ({ ...r }))).toEqual([{ quantity: 2, rack_label: 'A-01' }]);
    });

    test('the rack cannot take the goods back: still Confirmed, no stock moved, the TMS asks again', async () => {
      await stock(5);
      await rack(5);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      await sql`UPDATE scm.warehouse_rack_movements SET quantity = 100`;
      expect(await cancel(10)).toMatchObject({ ok: false, status: 503, error: 'not_cancelled' });
      expect([await statuses(), await units(), await inLots(), await onRack()]).toEqual([['LOADED'], 3, 3, 3]);
    });

    test('Confirmed, then cancelled twice: stock back once, both history rows', async () => {
      await stock(5);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      expect(await units()).toBe(3);
      expect(await cancel(10)).toMatchObject({ ok: true, result: { status: 'CANCELLED', alreadyDone: false } });
      expect(await cancel(10)).toMatchObject({ ok: true, result: { status: 'CANCELLED', alreadyDone: true } });
      expect([await statuses(), await units(), await inLots()]).toEqual([['CANCELLED'], 5, 5]);
      expect((await sql`SELECT status_snapshot FROM scm.entity_audit_log ORDER BY created_at`).map((r) => r.status_snapshot)).toEqual(['LOADED', 'CANCELLED']);
    });

    test('two cancels at the same moment: stock back once', async () => {
      await stock(5);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      expect((await Promise.all([cancel(10), cancel(10)])).map((r) => r.ok)).toEqual([true, true]);
      expect([await statuses(), await units(), await inLots()]).toEqual([['CANCELLED'], 5, 5]);
    });

    test('confirmed and cancelled at the same moment: Cancelled in the end, all stock there', async () => {
      await stock(5);
      await addDo(10, 1, 2);
      const [cancelled] = await Promise.all([cancel(10), confirmPostageDos(deps(), [id(10)])]);
      expect(cancelled).toMatchObject({ ok: true });
      expect([await statuses(), await units(), await inLots()]).toEqual([['CANCELLED'], 5, 5]);
    });

    test('collected and cancelled at the same moment: one wins, and the stock fits it', async () => {
      await stock(5);
      await addDo(10, 1, 2);
      await confirmPostageDos(deps(), [id(10)]);
      const [cancelled, collected] = await Promise.all([cancel(10), markPostagePickedUp({ ...deps(), emailCustomer: async () => null }, id(10), '2026-12-22T03:15:00.000Z')]);
      expect([cancelled.ok, collected.ok].filter(Boolean)).toHaveLength(1);
      expect([await statuses(), await units(), await inLots()]).toEqual(cancelled.ok ? [['CANCELLED'], 5, 5] : [['IN_TRANSIT'], 3, 3]);
    });

    test('goods of a cancelled parcel are free for another DO', async () => {
      await stock(2);
      await addDo(10, 1, 2);
      await addDo(11, 2, 2);
      await sql`UPDATE scm.delivery_orders SET courier_order_ref = 'R-10' WHERE id = ${id(10)}`;
      expect(await savedDoLockRefusal(deps().sb, 1, id(11))).not.toBeNull();
      await cancel(10);
      expect(await savedDoLockRefusal(deps().sb, 1, id(11))).toBeNull();
    });
  });
});
