import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { PO_DRIFT_SQL, judgePoDrift } from '../scripts/lib/po-receipt-drift.mjs';
import {
  NO_ORDER_SQL, NO_WAREHOUSE_SQL, ORPHAN_SQL, judgeNoOrder, judgeNoWarehouse, judgeOrphans,
} from '../scripts/lib/do-link-orphans.mjs';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
let sql: Sql;

const TABLES = `
  CREATE TABLE public.companies (id bigint, code text);
  CREATE TABLE scm.purchase_orders (id text, company_id bigint, po_number text, status text, linked_ac_docno text, created_at timestamptz);
  CREATE TABLE scm.purchase_order_items (id text, purchase_order_id text, qty int, received_qty int, linked_ac_dtlkey bigint, so_item_id text);
  CREATE TABLE scm.grns (id text, status text, migrated_no_stock boolean DEFAULT false, created_at timestamptz);
  CREATE TABLE scm.grn_items (id text, grn_id text, purchase_order_item_id text, qty_accepted int, returned_qty int DEFAULT 0, returned_closed_qty int DEFAULT 0);
  CREATE TABLE scm.purchase_returns (id text, kind text, status text, created_at timestamptz);
  CREATE TABLE scm.purchase_return_items (purchase_return_id text, grn_item_id text, qty_returned int);
  CREATE TABLE scm.delivery_orders (id text, company_id bigint, do_number text, so_doc_no text, status text);
  CREATE TABLE scm.delivery_order_items (delivery_order_id text, so_item_id text, item_code text, qty int, item_group text, created_at timestamptz DEFAULT '2026-12-01');
  CREATE TABLE scm.mfg_sales_orders (doc_no text, company_id bigint, customer_state text, sales_location text, status text);
  CREATE TABLE scm.mfg_sales_order_items (id text, doc_no text, item_code text, qty int, item_group text, warehouse_id text, cancelled boolean DEFAULT false, created_at timestamptz DEFAULT '2026-12-01');
  CREATE TABLE scm.mfg_so_item_deletions (doc_no text, item_code text);
  CREATE TABLE scm.inventory_movements (id text, source_doc_type text, source_doc_id text, item_code text);
  CREATE TABLE scm.inventory_lot_consumptions (movement_id text, lot_id text, qty_consumed int DEFAULT 1);
  CREATE TABLE scm.inventory_lots (id text, batch_no text);
  CREATE TABLE scm.warehouses (company_id bigint, code text, name text);
  INSERT INTO public.companies VALUES (1, 'HOUZS'), (2, '2990'), (5, 'DEMO');
  INSERT INTO scm.warehouses VALUES (2, 'KL', 'KL WAREHOUSE');
`;

const NAMES = [...TABLES.matchAll(/CREATE TABLE (\S+)/g)].map((m) => m[1]).join(', ');

async function reset(s: Sql) {
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname !== '/houzs_test') {
    throw new Error('PG integration tests require the local disposable houzs_test database');
  }
  await s.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; DROP TABLE IF EXISTS ${NAMES} CASCADE; ${TABLES}`);
}

type Judged = { fresh: unknown[]; known: Array<{ rule: { key: string }; count: number }> };
const counts = (r: Judged) => ({
  fresh: r.fresh.length,
  ...Object.fromEntries(r.known.filter((k) => k.count > 0).map((k) => [k.rule.key, k.count])),
});
const po = async () => counts(judgePoDrift(await sql.unsafe(PO_DRIFT_SQL)));
const orphans = async () => counts(judgeOrphans(await sql.unsafe(ORPHAN_SQL)));
const noOrder = async () => counts(judgeNoOrder(await sql.unsafe(NO_ORDER_SQL)));
const noWarehouse = async () => counts(judgeNoWarehouse(await sql.unsafe(NO_WAREHOUSE_SQL)));

describePg('the accuracy checks, against real Postgres', () => {
  beforeAll(() => { sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} }); });
  beforeEach(() => reset(sql));
  afterAll(async () => {
    await sql.unsafe(`DROP TABLE IF EXISTS ${NAMES} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  test('a quantity copied at the changeover is known until the ERP receives on that line', async () => {
    await sql.unsafe(`
      INSERT INTO scm.purchase_orders VALUES ('p1', 1, 'PO-1', 'RECEIVED', 'AC-1', '2026-08-28T10:00:00+08:00');
      INSERT INTO scm.purchase_order_items VALUES ('l1', 'p1', 3, 3, 11), ('l2', 'p1', 1, 1, 12);
      INSERT INTO scm.grns VALUES ('g1', 'POSTED', true, '2026-08-30');
      INSERT INTO scm.grn_items VALUES ('gi1', 'g1', 'l2', 1);`);
    expect(await po()).toEqual({ fresh: 0, autocount_cutover: 1 });
    await sql.unsafe(`
      INSERT INTO scm.grns VALUES ('g2', 'CANCELLED', false, '2026-12-30');
      INSERT INTO scm.grn_items VALUES ('gi2', 'g2', 'l1', 3);`);
    expect(await po()).toEqual({ fresh: 1 });
  });

  test('a new order whose receipt was not counted is red, even when another line hides it in the total', async () => {
    await sql.unsafe(`
      INSERT INTO scm.purchase_orders VALUES ('p1', 2, 'PO-1', 'RECEIVED', NULL, '2026-12-30');
      INSERT INTO scm.purchase_order_items VALUES ('l1', 'p1', 1, 0, NULL), ('l2', 'p1', 1, 1, NULL);
      INSERT INTO scm.grns VALUES ('g1', 'POSTED', false, '2026-12-31');
      INSERT INTO scm.grn_items VALUES ('gi1', 'g1', 'l1', 1);`);
    expect(await po()).toEqual({ fresh: 2 });
  });

  test('a return the supplier will not replace still counts as received', async () => {
    await sql.unsafe(`
      INSERT INTO scm.purchase_orders VALUES ('p1', 2, 'PO-1', 'RECEIVED', NULL, '2026-12-01');
      INSERT INTO scm.purchase_order_items VALUES ('l1', 'p1', 2, 2, NULL);
      INSERT INTO scm.grns VALUES ('g1', 'POSTED', false, '2026-12-02');
      INSERT INTO scm.grn_items VALUES ('gi1', 'g1', 'l1', 2, 1, 1);`);
    expect(await po()).toEqual({ fresh: 0 });
    await sql`UPDATE scm.purchase_order_items SET received_qty = 1`;
    expect(await po()).toEqual({ fresh: 1 });
  });

  test('a repair received back is known only while the repair return is live', async () => {
    await sql.unsafe(`
      INSERT INTO scm.purchase_orders VALUES ('p1', 1, 'PO-1', 'RECEIVED', NULL, '2026-09-07');
      INSERT INTO scm.purchase_order_items VALUES ('l1', 'p1', 1, 1, NULL);
      INSERT INTO scm.grns VALUES ('g1', 'POSTED', false, '2026-09-21'), ('g2', 'POSTED', false, '2026-10-06');
      INSERT INTO scm.grn_items VALUES ('gi1', 'g1', 'l1', 1), ('gi2', 'g2', 'l1', 1);
      INSERT INTO scm.purchase_returns VALUES ('r1', 'REPAIR', 'POSTED', '2026-10-05');
      INSERT INTO scm.purchase_return_items VALUES ('r1', 'gi1', 1);`);
    expect(await po()).toEqual({ fresh: 0, repair_return_received_back: 1 });
    await sql`UPDATE scm.purchase_returns SET status = 'CANCELLED'`;
    expect(await po()).toEqual({ fresh: 1 });
    await sql`UPDATE scm.purchase_returns SET status = 'POSTED', kind = 'CREDIT'`;
    expect(await po()).toEqual({ fresh: 1 });
  });

  test('a delivery line without its link: lost, never ordered, already delivered, deleted', async () => {
    await sql.unsafe(`
      INSERT INTO scm.mfg_sales_orders VALUES ('SO-1', 1, 'Selangor', 'KL', 'CONFIRMED');
      INSERT INTO scm.mfg_sales_order_items VALUES ('s1', 'SO-1', 'BED', 1, 'bedframe', 'w');
      INSERT INTO scm.delivery_orders VALUES ('d1', 1, 'DO-1', 'SO-1', 'DELIVERED');
      INSERT INTO scm.delivery_order_items VALUES ('d1', NULL, 'bed ', 1, 'bedframe'), ('d1', NULL, 'DISPOSAL', 1, 'service');`);
    expect(await orphans()).toEqual({ fresh: 1, item_not_on_order: 1 });
    await sql.unsafe(`
      INSERT INTO scm.delivery_orders VALUES ('d2', 1, 'DO-2', 'SO-1', 'DELIVERED');
      INSERT INTO scm.delivery_order_items VALUES ('d2', 's1', 'BED', 1, 'bedframe');`);
    expect(await orphans()).toEqual({ fresh: 0, item_not_on_order: 1, order_line_already_delivered: 1 });
    await sql`UPDATE scm.delivery_orders SET status = 'CANCELLED' WHERE id = 'd2'`;
    await sql`INSERT INTO scm.mfg_so_item_deletions VALUES ('SO-1', 'DISPOSAL')`;
    expect(await orphans()).toEqual({ fresh: 2 });
    await sql`UPDATE scm.delivery_orders SET company_id = 5`;
    expect(await orphans()).toEqual({ fresh: 0, demo_company: 2 });
  });

  test('a sofa set with no sales order is known only from one batch', async () => {
    await sql.unsafe(`
      INSERT INTO scm.delivery_orders VALUES ('d1', 2, 'DO-1', NULL, 'LOADED');
      INSERT INTO scm.delivery_order_items VALUES ('d1', NULL, 'S-L', 1, 'sofa'), ('d1', NULL, 'S-R', 1, 'sofa');
      INSERT INTO scm.inventory_movements VALUES ('m1', 'DO', 'd1', 'S-L'), ('m2', 'DO', 'd1', 'S-R');
      INSERT INTO scm.inventory_lots VALUES ('a', 'B1'), ('b', 'B1'), ('c', 'B2'), ('n', NULL);
      INSERT INTO scm.inventory_lot_consumptions VALUES ('m1', 'a'), ('m2', 'b');`);
    expect(await noOrder()).toEqual({ fresh: 0, sofa_from_one_batch: 2 });
    for (const lot of ['c', 'n']) {
      await sql`UPDATE scm.inventory_lot_consumptions SET lot_id = ${lot} WHERE movement_id = 'm2'`;
      expect(await noOrder()).toEqual({ fresh: 2 });
    }
    await sql`UPDATE scm.inventory_lot_consumptions SET lot_id = 'b' WHERE movement_id = 'm2'`;
    await sql`UPDATE scm.delivery_order_items SET qty = 2 WHERE item_code = 'S-R'`;
    expect(await noOrder()).toEqual({ fresh: 1, sofa_from_one_batch: 1 });
    await sql`UPDATE scm.delivery_order_items SET qty = 1`;
    await sql.unsafe(`
      INSERT INTO scm.purchase_orders VALUES ('p1', 2, 'B1', 'RECEIVED', NULL, '2026-10-01');
      INSERT INTO scm.purchase_order_items VALUES ('l1', 'p1', 1, 1, NULL, NULL);`);
    expect(await noOrder()).toEqual({ fresh: 0, sofa_from_one_batch: 2 });
    await sql`UPDATE scm.purchase_order_items SET so_item_id = 's1'`;
    expect(await noOrder()).toEqual({ fresh: 2 });
    await sql`DELETE FROM scm.purchase_order_items`;
    await sql`UPDATE scm.delivery_order_items SET created_at = now() + interval '1 year' WHERE item_code = 'S-R'`;
    expect(await noOrder()).toEqual({ fresh: 1, sofa_from_one_batch: 1 });
    await sql`DELETE FROM scm.inventory_lot_consumptions`;
    expect(await noOrder()).toEqual({ fresh: 2 });
  });

  test('a goods line with no warehouse: no State needed, taken from the order, or nowhere', async () => {
    await sql.unsafe(`
      INSERT INTO scm.mfg_sales_orders VALUES
        ('A', 2, ' ', NULL, 'CONFIRMED'), ('B', 2, 'Selangor', 'kl warehouse', 'CONFIRMED'),
        ('C', 1, NULL, NULL, 'CONFIRMED'), ('D', 2, 'Johor', NULL, 'CONFIRMED'), ('E', 1, 'Selangor', 'KL', 'CONFIRMED');
      INSERT INTO scm.mfg_sales_order_items (id, doc_no, item_code, qty, item_group)
        SELECT doc_no, doc_no, 'X', 1, 'mattress' FROM scm.mfg_sales_orders;`);
    expect(await noWarehouse()).toEqual({ fresh: 3, order_without_state: 1, warehouse_from_order: 1 });
    await sql`INSERT INTO scm.mfg_sales_order_items VALUES ('A2', 'A', 'Y', 1, 'mattress', 'w')`;
    expect(await noWarehouse()).toEqual({ fresh: 4, warehouse_from_order: 1 });
  });
});
