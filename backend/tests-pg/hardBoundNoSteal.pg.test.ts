import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

/* Symptom: HC-SO-2610-175 (and SQUARE PILLOW on HC-SO-010070 / HC-SO-011561): in Houzs a PO bought for one
 *   sales order was eaten by another order's document, although the line is hard-bound.
 * Cause: the receipt-time retro-cover (fn_reconcile_uncosted_out) covered an OLD short DO of SO A from ANY open
 *   lot, so SO B's newly received PO lot went to SO A; and a DO OUT's plain-FIFO fallback (fn_consume_fifo) took
 *   the oldest lot even when another live order's binding held it.
 * Fix (20261204T1200_scm_hard_bound_no_steal.sql): a company-1 lot gives a document only what no OTHER sales
 *   order's live hard binding (5 categories) still holds; company 2 and every non-DO movement are unchanged.
 * Then (20261217T1710_scm_c2_bound_no_steal.sql, owner 2026-12-17): a company-2 lot is held the same way by
 *   2990 dining lines and by 2990 bedframe / sofa lines with c2_order_bound; old pooled 2990 lines hold nothing.
 *
 * Runs the real migration against postgres:16 (`backend-postgres` -> `npm run test:pg`); skipped without
 * TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function fileEndingWith(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.length}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

function functionBlock(sqlText: string, name: string): string {
  const m = new RegExp(`^CREATE OR REPLACE FUNCTION scm\\.${name}\\(`, 'm').exec(sqlText);
  if (!m) throw new Error(`${name} not found`);
  const open = sqlText.indexOf('$function$', m.index);
  const close = sqlText.indexOf('$function$;', open + 10);
  return sqlText.slice(m.index, close + '$function$;'.length);
}

const WH = '11111111-1111-1111-1111-111111111111';
const ITEM = 'BF-QUEEN';
const DO_A = 'a0000000-0000-0000-0000-00000000000a';
const DO_B = 'b0000000-0000-0000-0000-00000000000b';
const DO_C = 'c0000000-0000-0000-0000-00000000000c';
const SOI_A = 'a1000000-0000-0000-0000-00000000000a';
const SOI_B = 'b1000000-0000-0000-0000-00000000000b';
const SOI_C = 'c1000000-0000-0000-0000-00000000000c';
const PO_B = 'b2000000-0000-0000-0000-00000000000b';
const POI_B = 'b3000000-0000-0000-0000-00000000000b';
let admin: Sql;

async function resetFixture(sql: Sql): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG tests refuse a non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG tests require the disposable houzs_test database');
  await sql.unsafe(`
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP TABLE IF EXISTS scm.inventory_lot_consumptions, scm.inventory_lots, scm.inventory_movements,
      scm.delivery_order_items, scm.delivery_orders, scm.purchase_order_item_allocations, scm.purchase_order_items,
      scm.purchase_orders, scm.mfg_sales_order_items, scm.mfg_sales_orders CASCADE;
    CREATE TABLE scm.inventory_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint DEFAULT 1,
      movement_type text NOT NULL, warehouse_id uuid NOT NULL, item_code text NOT NULL, variant_key text NOT NULL DEFAULT '',
      product_name text, qty integer NOT NULL, unit_cost_sen integer, total_cost_sen integer, batch_no text,
      source_doc_type text, source_doc_id uuid, source_doc_no text, performed_by uuid, notes text, movement_date date,
      reason_code text, correction_seq integer,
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
      source_doc_type text, source_doc_id uuid, source_doc_no text, movement_id uuid, created_by uuid, company_id bigint,
      consumed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, status text);
    CREATE TABLE scm.mfg_sales_order_items (
      id uuid PRIMARY KEY, doc_no text, company_id bigint, cancelled boolean DEFAULT false,
      qty integer, item_group text, item_code text, c2_order_bound boolean NOT NULL DEFAULT false
    );
    CREATE TABLE scm.purchase_orders (id uuid PRIMARY KEY, company_id bigint, po_number text);
    CREATE TABLE scm.purchase_order_items (
      id uuid PRIMARY KEY, purchase_order_id uuid, so_item_id uuid, item_code text, received_qty integer
    );
    CREATE TABLE scm.purchase_order_item_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_order_item_id uuid, so_item_id uuid, company_id bigint
    );
    CREATE TABLE scm.delivery_orders (id uuid PRIMARY KEY, so_doc_no text, status text, is_dropship boolean DEFAULT false);
    CREATE TABLE scm.delivery_order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_order_id uuid, so_item_id uuid, item_code text, qty integer,
      committed_po_batch_no text, committed_variant_key text, committed_batch_strict boolean
    );
  `);
  const live = await fileEndingWith('0307_item_code_unify.sql');
  await sql.unsafe(functionBlock(live, 'fn_consume_fifo'));
  await sql.unsafe(functionBlock(live, 'fn_consume_fifo_batch'));
  await sql.unsafe(await fileEndingWith('_scm_reversed_short_out_lot_qty.sql'));
  await sql.unsafe(await fileEndingWith('_scm_exact_cancel_reversal.sql'));
  await sql.unsafe(await fileEndingWith('_scm_hard_bound_no_steal.sql'));
  await sql.unsafe(await fileEndingWith('_scm_c2_bound_no_steal.sql'));
  await sql.unsafe(await fileEndingWith('_scm_c2_bound_no_steal_all_groups.sql'));
  await sql.unsafe(`CREATE TRIGGER trg_inventory_movement_fifo AFTER INSERT ON scm.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION scm.fn_inventory_movement_fifo()`);
}

/** Sales order `doc` with one line of `group` / `code`, and a DO of it (status `doStatus`, `doQty` units). */
async function salesOrder(sql: Sql, o: {
  doc: string; soi: string; doId: string; group?: string; code?: string; qty?: number;
  soStatus?: string; cancelled?: boolean; doStatus?: string; doQty?: number; company?: number; c2Bound?: boolean;
}): Promise<void> {
  await sql`INSERT INTO scm.mfg_sales_orders (doc_no, status) VALUES (${o.doc}, ${o.soStatus ?? 'CONFIRMED'})`;
  await sql`INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id, cancelled, qty, item_group, item_code, c2_order_bound)
    VALUES (${o.soi}, ${o.doc}, ${o.company ?? 1}, ${o.cancelled ?? false}, ${o.qty ?? 1}, ${o.group ?? 'bedframe'}, ${o.code ?? ITEM}, ${o.c2Bound ?? false})`;
  await sql`INSERT INTO scm.delivery_orders (id, so_doc_no, status) VALUES (${o.doId}, ${o.doc}, ${o.doStatus ?? 'DRAFT'})`;
  await sql`INSERT INTO scm.delivery_order_items (delivery_order_id, so_item_id, item_code, qty)
    VALUES (${o.doId}, ${o.soi}, ${o.code ?? ITEM}, ${o.doQty ?? o.qty ?? 1})`;
}

/** PO-B raised from SO B's line, `received` units received. */
async function poForB(sql: Sql, received = 1, company = 1, code = ITEM): Promise<void> {
  await sql`INSERT INTO scm.purchase_orders (id, company_id, po_number) VALUES (${PO_B}, ${company}, 'PO-B')`;
  await sql`INSERT INTO scm.purchase_order_items (id, purchase_order_id, so_item_id, item_code, received_qty)
    VALUES (${POI_B}, ${PO_B}, ${SOI_B}, ${code}, ${received})`;
}

async function move(sql: Sql, m: {
  type: 'IN' | 'OUT'; qty: number; cost?: number; batch?: string | null; docType: string; docId: string; company?: number; code?: string;
}): Promise<string> {
  const [r] = await sql<{ id: string }[]>`
    INSERT INTO scm.inventory_movements (company_id, movement_type, warehouse_id, item_code, qty, unit_cost_sen, batch_no, source_doc_type, source_doc_id, source_doc_no)
    VALUES (${m.company ?? 1}, ${m.type}, ${WH}, ${m.code ?? ITEM}, ${m.qty}, ${m.cost ?? null}, ${m.batch ?? null}, ${m.docType}, ${m.docId}, 'DOC')
    RETURNING id`;
  return r!.id;
}
const receive = (sql: Sql, qty: number, batch: string | null, cost = 50000, company = 1, code = ITEM) =>
  move(sql, { type: 'IN', qty, cost, batch, docType: 'GRN', docId: PO_B, company, code });

async function retroCover(sql: Sql, code = ITEM): Promise<number> {
  const [r] = await sql<{ n: number }[]>`SELECT scm.fn_reconcile_uncosted_out(${WH}::uuid, ${code}, '', clock_timestamp(), NULL) AS n`;
  return Number(r!.n);
}
async function lotQty(sql: Sql, batch: string | null): Promise<number> {
  const [r] = await sql<{ q: number }[]>`
    SELECT COALESCE(SUM(qty_remaining), 0)::int AS q FROM scm.inventory_lots WHERE batch_no IS NOT DISTINCT FROM ${batch}`;
  return Number(r!.q);
}
async function consumedBy(sql: Sql, movementId: string): Promise<number> {
  const [r] = await sql<{ q: number }[]>`
    SELECT COALESCE(SUM(qty_consumed), 0)::int AS q FROM scm.inventory_lot_consumptions WHERE movement_id = ${movementId}`;
  return Number(r!.q);
}

describePg('a hard-bound PO batch is never eaten by another sales order (companies 1 and 2)', () => {
  beforeAll(() => { admin = postgres(url, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end(); });
  beforeEach(async () => { await resetFixture(admin); });

  /* SO A shipped short; SO B's PO arrives. */
  async function hcSo2610175Shape(sql: Sql, o: { company?: number; groupB?: string; codeB?: string; soStatusB?: string; c2BoundB?: boolean } = {}) {
    const company = o.company ?? 1;
    const code = o.codeB ?? ITEM;
    await salesOrder(sql, { doc: 'SO-A', soi: SOI_A, doId: DO_A, doStatus: 'DELIVERED', company, code });
    await salesOrder(sql, { doc: 'SO-B', soi: SOI_B, doId: DO_B, group: o.groupB, code, soStatus: o.soStatusB, company, c2Bound: o.c2BoundB });
    const outA = await move(sql, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_A, company, code });
    expect(await consumedBy(sql, outA)).toBe(0);
    await poForB(sql, 1, company, code);
    await receive(sql, 1, 'PO-B', 50000, company, code);
    return outA;
  }

  test("retro-cover leaves SO B's PO lot alone and the old DO uncosted (HC-SO-2610-175)", async () => {
    const outA = await hcSo2610175Shape(admin);
    expect(await retroCover(admin)).toBe(0);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
    expect(await consumedBy(admin, outA)).toBe(0);
  });

  test('a later free lot covers the old DO; the bound lot still survives', async () => {
    const outA = await hcSo2610175Shape(admin);
    await retroCover(admin);
    await receive(admin, 1, null, 47000);
    expect(await retroCover(admin)).toBe(1);
    expect(await consumedBy(admin, outA)).toBe(1);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
    expect(await lotQty(admin, null)).toBe(0);
    const [m] = await admin<{ c: number }[]>`SELECT total_cost_sen AS c FROM scm.inventory_movements WHERE id = ${outA}`;
    expect(Number(m!.c)).toBe(47000);
  });

  test('units beyond what SO B still needs are free', async () => {
    await salesOrder(admin, { doc: 'SO-A', soi: SOI_A, doId: DO_A, doStatus: 'DELIVERED' });
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B });
    await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_A });
    await poForB(admin, 2);
    await receive(admin, 2, 'PO-B');
    expect(await retroCover(admin)).toBe(1);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
  });

  test('a stock PO line held through an allocation slice is protected too', async () => {
    await salesOrder(admin, { doc: 'SO-A', soi: SOI_A, doId: DO_A, doStatus: 'DELIVERED' });
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B });
    await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_A });
    await admin`INSERT INTO scm.purchase_orders (id, company_id, po_number) VALUES (${PO_B}, 1, 'PO-B')`;
    await admin`INSERT INTO scm.purchase_order_items (id, purchase_order_id, so_item_id, item_code, received_qty) VALUES (${POI_B}, ${PO_B}, NULL, ${ITEM}, 1)`;
    await admin`INSERT INTO scm.purchase_order_item_allocations (purchase_order_item_id, so_item_id, company_id) VALUES (${POI_B}, ${SOI_B}, 1)`;
    await receive(admin, 1, 'PO-B');
    expect(await retroCover(admin)).toBe(0);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
  });

  test('the binding ends when SO B is cancelled, delivered, or not one of the five categories', async () => {
    await hcSo2610175Shape(admin, { soStatusB: 'CANCELLED' });
    expect(await retroCover(admin)).toBe(1);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { groupB: 'accessory' });
    expect(await retroCover(admin)).toBe(1);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { groupB: 'mattress', codeB: 'DREAM MATT (K)' });
    expect(await retroCover(admin, 'DREAM MATT (K)')).toBe(1);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { groupB: 'mattress', codeB: 'DREAM MATT (SP)' });
    expect(await retroCover(admin, 'DREAM MATT (SP)')).toBe(0);

    await resetFixture(admin);
    await hcSo2610175Shape(admin);
    await admin`UPDATE scm.delivery_orders SET status = 'DELIVERED' WHERE id = ${DO_B}`;
    expect(await retroCover(admin)).toBe(1);
  });

  test("SO B's own old short DO takes its own batch", async () => {
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B, qty: 2, doQty: 1, doStatus: 'DELIVERED' });
    await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_B });
    await poForB(admin, 1);
    await receive(admin, 1, 'PO-B');
    expect(await retroCover(admin)).toBe(1);
  });

  test('2990 bedframe on an OLD order stays pooled: retro-cover takes the PO lot as before', async () => {
    await hcSo2610175Shape(admin, { company: 2 });
    expect(await retroCover(admin)).toBe(1);
    expect(await lotQty(admin, 'PO-B')).toBe(0);
  });

  test('2990 bound lines (owner 2026-12-17): on a new order every Houzs-bound group keeps its PO lot, and dining always', async () => {
    const outA = await hcSo2610175Shape(admin, { company: 2, c2BoundB: true });
    expect(await retroCover(admin)).toBe(0);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
    expect(await consumedBy(admin, outA)).toBe(0);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { company: 2, groupB: 'sofa', c2BoundB: true });
    expect(await retroCover(admin)).toBe(0);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { company: 2, groupB: 'dining' });
    expect(await retroCover(admin)).toBe(0);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { company: 2, groupB: 'mattress', codeB: 'DREAM MATT (SP)', c2BoundB: true });
    expect(await retroCover(admin, 'DREAM MATT (SP)')).toBe(0);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { company: 2, groupB: 'fabric_accessory', c2BoundB: true });
    expect(await retroCover(admin)).toBe(0);

    await resetFixture(admin);
    await hcSo2610175Shape(admin, { company: 2, groupB: 'mattress', codeB: 'DREAM MATT (Q)', c2BoundB: true });
    expect(await retroCover(admin, 'DREAM MATT (Q)')).toBe(1);
  });

  test("2990 ship: an old pooled order's DO skips a new bound order's PO lot, and takes a free lot", async () => {
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B, company: 2, c2Bound: true });
    await salesOrder(admin, { doc: 'SO-C', soi: SOI_C, doId: DO_C, company: 2, doStatus: 'DELIVERED' });
    await poForB(admin, 1, 2);
    await receive(admin, 1, 'PO-B', 50000, 2);
    const outC = await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_C, company: 2 });
    expect(await consumedBy(admin, outC)).toBe(0);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
    await receive(admin, 1, null, 45000, 2);
    const outC2 = await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_C, company: 2 });
    expect(await consumedBy(admin, outC2)).toBe(1);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
  });

  test("ship: SO C's unbatched DO skips SO B's bound lot and ships short", async () => {
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B });
    await salesOrder(admin, { doc: 'SO-C', soi: SOI_C, doId: DO_C, doStatus: 'DELIVERED' });
    await poForB(admin, 1);
    await receive(admin, 1, 'PO-B');
    const outC = await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_C });
    expect(await consumedBy(admin, outC)).toBe(0);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
  });

  test("ship: a DO whose own batch is short does not fall back into SO B's batch, but takes a free lot", async () => {
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B });
    await salesOrder(admin, { doc: 'SO-C', soi: SOI_C, doId: DO_C, qty: 2, doStatus: 'DELIVERED' });
    await poForB(admin, 1);
    await receive(admin, 1, 'PO-B');
    await receive(admin, 1, 'PO-C');
    await receive(admin, 1, null, 45000);
    const outC = await move(admin, { type: 'OUT', qty: 3, batch: 'PO-C', docType: 'DO', docId: DO_C });
    expect(await consumedBy(admin, outC)).toBe(2);
    expect(await lotQty(admin, 'PO-B')).toBe(1);
    expect(await lotQty(admin, 'PO-C')).toBe(0);
    expect(await lotQty(admin, null)).toBe(0);
  });

  test('ship: non-DO OUTs, and company 2 DOs against an old pooled order, keep plain FIFO', async () => {
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B });
    await poForB(admin, 1);
    await receive(admin, 1, 'PO-B');
    const st = await move(admin, { type: 'OUT', qty: 1, docType: 'STOCK_TRANSFER', docId: DO_C });
    expect(await consumedBy(admin, st)).toBe(1);

    await resetFixture(admin);
    await salesOrder(admin, { doc: 'SO-B', soi: SOI_B, doId: DO_B, company: 2 });
    await salesOrder(admin, { doc: 'SO-C', soi: SOI_C, doId: DO_C, company: 2, doStatus: 'DELIVERED' });
    await poForB(admin, 1, 2);
    await receive(admin, 1, 'PO-B', 50000, 2);
    const outC = await move(admin, { type: 'OUT', qty: 1, docType: 'DO', docId: DO_C, company: 2 });
    expect(await consumedBy(admin, outC)).toBe(1);
  });
});
