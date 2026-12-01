/* EXECUTES the SQL behind scripts/release-cancelled-so-po-allocations.mjs
 * against real Postgres (2990-PO-2607-018 / 2990-SO-2607-024 reduced). SKIPPED
 * without TEST_DATABASE_URL. */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  boundLinksToCancelled, readSlice, releaseSlice, staleSlices,
} from '../scripts/lib/cancelled-so-po-allocations.mjs';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

let sql: Sql;

async function schema(db: Sql) {
  await db.unsafe(`
    DROP SCHEMA IF EXISTS scm CASCADE;
    CREATE SCHEMA scm;
    CREATE TYPE scm.po_status AS ENUM ('DRAFT', 'SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED', 'ON_HOLD');
    CREATE TYPE scm.so_status AS ENUM ('DRAFT', 'CONFIRMED', 'IN_PRODUCTION', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED', 'INVOICED', 'CANCELLED', 'ON_HOLD', 'CLOSED');
    CREATE TABLE scm.purchase_orders (id uuid PRIMARY KEY, po_number text NOT NULL, status scm.po_status, company_id bigint NOT NULL);
    CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, status scm.so_status, company_id bigint NOT NULL);
    CREATE TABLE scm.mfg_sales_order_items (
      id uuid PRIMARY KEY, doc_no text NOT NULL, item_code text, item_group text, cancelled boolean NOT NULL DEFAULT false, company_id bigint NOT NULL
    );
    CREATE TABLE scm.purchase_order_items (
      id uuid PRIMARY KEY, purchase_order_id uuid NOT NULL REFERENCES scm.purchase_orders(id),
      item_code text, item_group text, qty int, received_qty int, so_item_id uuid, company_id bigint NOT NULL
    );
    CREATE TABLE scm.purchase_order_item_allocations (
      id uuid PRIMARY KEY, company_id bigint NOT NULL,
      purchase_order_item_id uuid NOT NULL REFERENCES scm.purchase_order_items(id) ON DELETE CASCADE,
      seq int NOT NULL, qty int NOT NULL, so_item_id uuid REFERENCES scm.mfg_sales_order_items(id) ON DELETE SET NULL
    );
  `);
}

const ID = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

async function seed(db: Sql) {
  await db.unsafe(`
    TRUNCATE scm.purchase_order_item_allocations, scm.purchase_order_items, scm.purchase_orders,
             scm.mfg_sales_order_items, scm.mfg_sales_orders CASCADE;
    INSERT INTO scm.mfg_sales_orders (doc_no, status, company_id) VALUES
      ('2990-SO-2607-024', 'CANCELLED', 2), ('2990-SO-2607-030', 'CONFIRMED', 2),
      ('HC-SO-1', 'CANCELLED', 1), ('HC-SO-2', 'CONFIRMED', 1);
    INSERT INTO scm.mfg_sales_order_items (id, doc_no, item_code, item_group, cancelled, company_id) VALUES
      ('${ID(1)}', '2990-SO-2607-024', 'XAMMAR-2A', 'sofa', false, 2),
      ('${ID(2)}', '2990-SO-2607-030', 'XAMMAR-2A', 'sofa', false, 2),
      ('${ID(3)}', '2990-SO-2607-030', 'XAMMAR-1A', 'sofa', true, 2),
      ('${ID(4)}', 'HC-SO-1', 'BF-100', 'bedframe', false, 1),
      ('${ID(5)}', 'HC-SO-1', 'MT-9 (SP)', 'mattress', false, 1),
      ('${ID(6)}', 'HC-SO-1', 'MT-1', 'mattress', false, 1),
      ('${ID(7)}', 'HC-SO-2', 'BF-100', 'bedframe', false, 1);
    INSERT INTO scm.purchase_orders (id, po_number, status, company_id) VALUES
      ('${ID(10)}', '2990-PO-2607-018', 'SUBMITTED', 2),
      ('${ID(11)}', 'HC-PO-1', 'PARTIALLY_RECEIVED', 1),
      ('${ID(12)}', 'HC-PO-DEAD', 'CANCELLED', 1);
    INSERT INTO scm.purchase_order_items (id, purchase_order_id, item_code, item_group, qty, received_qty, so_item_id, company_id) VALUES
      ('${ID(20)}', '${ID(10)}', 'XAMMAR-2A', 'sofa', 2, 0, NULL, 2),
      ('${ID(21)}', '${ID(10)}', 'XAMMAR-1A', 'sofa', 1, 0, NULL, 2),
      ('${ID(22)}', '${ID(11)}', 'BF-100', 'bedframe', 3, 1, '${ID(4)}', 1),
      ('${ID(23)}', '${ID(11)}', 'MT-9 (SP)', 'mattress', 1, 1, '${ID(5)}', 1),
      ('${ID(24)}', '${ID(11)}', 'MT-1', 'mattress', 1, 0, '${ID(6)}', 1),
      ('${ID(25)}', '${ID(11)}', 'BF-100', 'bedframe', 1, 0, '${ID(7)}', 1),
      ('${ID(26)}', '${ID(12)}', 'BF-100', 'bedframe', 1, 0, '${ID(4)}', 1);
    INSERT INTO scm.purchase_order_item_allocations (id, company_id, purchase_order_item_id, seq, qty, so_item_id) VALUES
      ('${ID(30)}', 2, '${ID(20)}', 1, 1, '${ID(1)}'),
      ('${ID(31)}', 2, '${ID(20)}', 2, 1, '${ID(2)}'),
      ('${ID(32)}', 2, '${ID(21)}', 1, 1, '${ID(3)}'),
      ('${ID(33)}', 2, '${ID(21)}', 2, 1, NULL);
  `);
}

describePg('release-cancelled-so-po-allocations SQL', () => {
  beforeAll(async () => {
    sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    await schema(sql);
  });
  afterAll(async () => { await sql?.end(); });
  beforeEach(async () => { await seed(sql); });

  test('plan names the slices on a cancelled order or a cancelled line, in that company only', async () => {
    const co2 = await staleSlices(sql, 2);
    expect(co2.map((r) => [r.id, r.so_doc_no, r.so_status, r.line_cancelled])).toEqual([
      [ID(32), '2990-SO-2607-030', 'CONFIRMED', true],
      [ID(30), '2990-SO-2607-024', 'CANCELLED', false],
    ]);
    expect(co2.every((r) => r.po_number === '2990-PO-2607-018')).toBe(true);
    expect(await staleSlices(sql, 1)).toEqual([]);
  });

  test('apply turns them into STOCK slices with qty and seq kept, and a second run finds nothing', async () => {
    const planned = await staleSlices(sql, 2);
    for (const r of planned) expect(await releaseSlice(sql, r)).toHaveLength(1);
    for (const r of planned) {
      const [row] = await readSlice(sql, r);
      expect(row).toEqual({ so_item_id: null, qty: r.qty, seq: r.seq });
    }
    const [live] = await readSlice(sql, { id: ID(31), company_id: 2 });
    expect(live!.so_item_id).toBe(ID(2));
    expect(await staleSlices(sql, 2)).toEqual([]);
    for (const r of planned) expect(await releaseSlice(sql, r)).toHaveLength(0);
  });

  test('a release never crosses companies', async () => {
    const [r] = await staleSlices(sql, 2);
    expect(await releaseSlice(sql, { ...r!, company_id: 1 })).toHaveLength(0);
  });

  test('the read-only section lists company-1 hard-bound lines on a cancelled order, open and received, and skips a cancelled PO and a pooled mattress', async () => {
    const rows = await boundLinksToCancelled(sql);
    expect(rows.map((r) => [r.po_number, r.item_code, r.qty, r.received_qty, r.so_doc_no])).toEqual([
      ['HC-PO-1', 'BF-100', 3, 1, 'HC-SO-1'],
      ['HC-PO-1', 'MT-9 (SP)', 1, 1, 'HC-SO-1'],
    ]);
  });
});
