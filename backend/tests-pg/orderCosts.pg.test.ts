import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { pgTransactionSupabase, settleScmStatements } from '../src/scm/lib/pg-supabase-transaction';
import { recomputeTotals } from '../src/scm/routes/mfg-sales-orders';
import { markNoCost, saveOrderCost } from '../src/scm/routes/accounting-order-costs';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* owner 2026-12-16: Finance types one order line's cost and nothing changes it back. The column comes from
 * *_scm_so_line_typed_cost.sql and the save runs on the real transaction client: a save that does not add up
 * leaves the line, the order and the history exactly as they were. SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const CO = 2;
const TOP = '00000000-0000-4000-8000-0000000000a1';
const CHAIR = '00000000-0000-4000-8000-0000000000a2';
const FIXED = '00000000-0000-4000-8000-0000000000a3';
const LEG = '00000000-0000-4000-8000-0000000000a4';
const ctx = {
  get: (k: string) => (k === 'companyId' ? CO : k === 'user' ? { id: '00000000-0000-4000-8000-0000000000ff', user_metadata: { name: 'Finance' } } : undefined),
  json: (body: unknown, status = 200) => new Response(JSON.stringify(body), { status }),
} as unknown as Parameters<typeof saveOrderCost>[0];

const DROP = `
  DROP TABLE IF EXISTS scm.mfg_sales_order_items, scm.mfg_sales_orders, scm.mfg_products, scm.mfg_so_audit_log, scm.so_total_changes, scm.staff CASCADE;
  DROP TYPE IF EXISTS scm.mfg_so_status;`;
const TABLES = `
  CREATE TYPE scm.mfg_so_status AS ENUM ('CONFIRMED', 'DELIVERED', 'CANCELLED');
  CREATE TABLE scm.mfg_sales_orders (
    doc_no text PRIMARY KEY, company_id bigint NOT NULL, so_date date NOT NULL DEFAULT '2026-11-05', status scm.mfg_so_status NOT NULL DEFAULT 'CONFIRMED',
    mattress_sofa_sen integer NOT NULL DEFAULT 0, bedframe_sen integer NOT NULL DEFAULT 0, accessories_sen integer NOT NULL DEFAULT 0, others_sen integer NOT NULL DEFAULT 0,
    service_sen integer NOT NULL DEFAULT 0, service_cost_sen integer NOT NULL DEFAULT 0, mattress_sofa_cost_sen integer NOT NULL DEFAULT 0, bedframe_cost_sen integer NOT NULL DEFAULT 0,
    accessories_cost_sen integer NOT NULL DEFAULT 0, others_cost_sen integer NOT NULL DEFAULT 0, local_total_sen integer NOT NULL DEFAULT 0, balance_sen integer NOT NULL DEFAULT 0,
    total_cost_sen integer NOT NULL DEFAULT 0, total_revenue_sen integer NOT NULL DEFAULT 0, total_margin_sen integer NOT NULL DEFAULT 0, margin_pct_basis integer NOT NULL DEFAULT 0,
    line_count integer NOT NULL DEFAULT 0, delivery_fee_sen integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT '2026-11-05');
  CREATE TABLE scm.mfg_sales_order_items (
    id uuid PRIMARY KEY, company_id bigint NOT NULL, doc_no text NOT NULL, item_code text NOT NULL, item_group text NOT NULL DEFAULT 'others', variants jsonb, qty integer NOT NULL DEFAULT 1,
    total_sen integer NOT NULL DEFAULT 0, unit_cost_sen integer NOT NULL DEFAULT 0, line_cost_sen integer NOT NULL DEFAULT 0, line_margin_sen integer NOT NULL DEFAULT 0,
    set_cost_day date, cost_pct_bp integer, cancelled boolean NOT NULL DEFAULT false);
  CREATE TABLE scm.mfg_products (
    company_id bigint NOT NULL, code text NOT NULL, category text NOT NULL, cost_pct_bp integer, base_price_sen integer, price1_sen integer, cost_price_sen integer);
  CREATE TABLE scm.staff (id uuid PRIMARY KEY, name text);
  CREATE TABLE scm.mfg_so_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), so_doc_no text NOT NULL, company_id bigint NOT NULL, action text NOT NULL, actor_id uuid, actor_name_snapshot text,
    field_changes jsonb NOT NULL DEFAULT '[]', status_snapshot text, source text, note text, created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE scm.so_total_changes (
    id bigserial PRIMARY KEY, company_id bigint, so_doc_no text, before_goods_sen integer, after_goods_sen integer, before_total_sen integer, after_total_sen integer, source text, changed_by text);`;
const ORDERS = `
  INSERT INTO scm.mfg_products VALUES (${CO}, 'DT-TOP', 'DINING', 5500, NULL, NULL, NULL), (${CO}, 'DC-1', 'DINING', NULL, 12000, NULL, NULL),
    (${CO}, 'DL-1', 'DINING', NULL, NULL, NULL, NULL);
  INSERT INTO scm.mfg_sales_orders (doc_no, company_id, others_sen, others_cost_sen, local_total_sen, balance_sen, total_revenue_sen, total_cost_sen, total_margin_sen, margin_pct_basis, line_count)
    VALUES ('SO-1', ${CO}, 450000, 232000, 450000, 450000, 450000, 232000, 218000, 4844, 2), ('SO-2', ${CO}, 100000, 30000, 100000, 100000, 100000, 30000, 70000, 7000, 1);
  INSERT INTO scm.mfg_sales_order_items (id, company_id, doc_no, item_code, total_sen, unit_cost_sen, line_cost_sen, line_margin_sen, cost_pct_bp) VALUES
    ('${TOP}', ${CO}, 'SO-1', 'DT-TOP', 400000, 220000, 220000, 180000, 5500), ('${CHAIR}', ${CO}, 'SO-1', 'DC-1', 50000, 12000, 12000, 38000, NULL),
    ('${FIXED}', ${CO}, 'SO-2', 'DT-TOP', 100000, 30000, 30000, 70000, NULL), ('${LEG}', ${CO}, 'SO-1', 'DL-1', 0, 0, 0, 0, NULL);`;

let sql: Sql;

const statements = async (): Promise<string[]> => {
  const out: string[] = [];
  for (const name of ['_scm_so_line_typed_cost.sql', '_scm_so_line_no_cost_mark.sql']) {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(name));
    if (files.length !== 1) throw new Error(`expected one *${name}, found ${files.length}`);
    out.push(...splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[]);
  }
  return out;
};
const migrate = async () => {
  const stmts = await statements();
  await sql.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
};

/** runScmPgCommand's own shape: one transaction, and a refused answer rolls it back. */
type Run = (tx: ReturnType<typeof pgTransactionSupabase>) => Promise<Response>;
const command = async (run: Run): Promise<{ status: number; body: Record<string, unknown> }> => {
  let refused: Response | null = null;
  const answer = await sql.begin(async (tx) => {
    const res = await run(pgTransactionSupabase(tx as unknown as Sql));
    await settleScmStatements(tx as unknown as Sql);
    if (!res.ok) { refused = res; throw new Error('refused'); }
    return res;
  }).catch((e: unknown) => { if (refused) return refused; throw e; });
  return { status: answer.status, body: await answer.json() as Record<string, unknown> };
};
const save = (itemId: string, costSen: number | null) => command((tx) => saveOrderCost(ctx, tx, CO, itemId, costSen));
const mark = (itemId: string, marked: boolean) => command((tx) => markNoCost(ctx, tx, CO, itemId, marked));
const line = async (id: string) => ({ ...(await sql`SELECT cost_typed_sen, cost_pct_bp, unit_cost_sen, line_cost_sen, line_margin_sen FROM scm.mfg_sales_order_items WHERE id = ${id}`)[0]! });
const order = async (doc: string) => ({ ...(await sql`
  SELECT others_cost_sen, total_cost_sen, total_margin_sen, margin_pct_basis, local_total_sen, total_revenue_sen FROM scm.mfg_sales_orders WHERE doc_no = ${doc}`)[0]! });
const history = async () => (await sql`SELECT so_doc_no, company_id::int AS company_id, action, field_changes, note FROM scm.mfg_so_audit_log ORDER BY created_at, id`).map((r) => ({ ...r }));

describePg('the cost Finance types on an order line', () => {
  beforeAll(() => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
  });
  beforeEach(async () => {
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP} ${TABLES} ${ORDERS}`);
    await migrate();
  });
  afterAll(async () => {
    await sql.unsafe(DROP);
    await sql.end({ timeout: 5 });
  });

  test('the columns are empty on every line, run twice, and hold a typed cost of 0 or more on any line', async () => {
    await migrate();
    expect((await sql`SELECT count(*)::int AS n FROM scm.mfg_sales_order_items WHERE cost_typed_sen IS NOT NULL OR no_cost_marked_at IS NOT NULL`)[0]!.n).toBe(0);
    const type = (id: string, sen: number) => sql.begin((tx) => tx`UPDATE scm.mfg_sales_order_items SET cost_typed_sen = ${sen} WHERE id = ${id}`);
    await expect(type(TOP, -1)).rejects.toThrow(/cost_typed_sen_check/);
    await type(TOP, 0);
    await type(FIXED, 100);
    expect([(await line(FIXED)).cost_typed_sen, (await line(TOP)).cost_typed_sen]).toEqual([100, 0]);
    await expect(sql.begin((tx) => tx`UPDATE scm.mfg_sales_order_items SET no_cost_marked_by_name = 'Finance' WHERE id = ${LEG}`)).rejects.toThrow(/no_cost_mark_check/);
  });

  test('a free line with no cost: typed, kept through a re-sum, emptied back to none; marked and taken back (owner 2026-12-17)', async () => {
    expect((await save(LEG, 15000)).body).toMatchObject({ costSen: 15000, pctBp: null, source: 'typed' });
    expect(await line(LEG)).toEqual({ cost_typed_sen: 15000, cost_pct_bp: null, unit_cost_sen: 15000, line_cost_sen: 15000, line_margin_sen: -15000 });
    expect((await order('SO-1')).total_cost_sen).toBe(247000);
    await sql.begin(async (tx) => {
      await recomputeTotals(pgTransactionSupabase(tx as unknown as Sql), 'SO-1', ctx);
      await settleScmStatements(tx as unknown as Sql);
    });
    expect((await line(LEG)).line_cost_sen).toBe(15000);
    expect((await save(LEG, null)).body).toMatchObject({ costSen: 0, source: 'none' });
    expect(await line(LEG)).toEqual({ cost_typed_sen: null, cost_pct_bp: null, unit_cost_sen: 0, line_cost_sen: 0, line_margin_sen: 0 });
    expect((await order('SO-1')).total_cost_sen).toBe(232000);

    expect((await mark(LEG, true)).body).toMatchObject({ ok: true, marked: { by: 'Finance' } });
    expect({ ...(await sql`SELECT no_cost_marked_by::text AS by, no_cost_marked_by_name AS name, no_cost_marked_at IS NOT NULL AS at FROM scm.mfg_sales_order_items WHERE id = ${LEG}`)[0]! })
      .toEqual({ by: '00000000-0000-4000-8000-0000000000ff', name: 'Finance', at: true });
    expect(await mark(TOP, true)).toMatchObject({ status: 409, body: { error: 'has_cost_rule' } });
    expect((await mark(LEG, false)).body).toMatchObject({ ok: true, marked: null });
    expect((await history()).map((h) => h.note)).toEqual([
      'Order costs: cost typed by Finance', 'Order costs: typed cost cleared', 'Order costs: no cost needed', 'Order costs: no cost needed taken back',
    ]);
  });

  test('typed, then the order re-summed by a later edit, then emptied', async () => {
    expect((await save(TOP, 198000)).body).toMatchObject({ costSen: 198000, source: 'typed' });
    const typed = { cost_typed_sen: 198000, cost_pct_bp: 5500, unit_cost_sen: 198000, line_cost_sen: 198000, line_margin_sen: 202000 };
    expect(await line(TOP)).toEqual(typed);
    expect(await order('SO-1')).toEqual({ others_cost_sen: 210000, total_cost_sen: 210000, total_margin_sen: 240000, margin_pct_basis: 5333, local_total_sen: 450000, total_revenue_sen: 450000 });

    await sql`UPDATE scm.mfg_sales_order_items SET total_sen = 420000, line_cost_sen = 231000 WHERE id = ${TOP}`;
    await sql.begin(async (tx) => {
      await recomputeTotals(pgTransactionSupabase(tx as unknown as Sql), 'SO-1', ctx);
      await settleScmStatements(tx as unknown as Sql);
    });
    expect(await line(TOP)).toEqual({ ...typed, line_margin_sen: 222000 });
    expect(await order('SO-1')).toMatchObject({ total_cost_sen: 210000, local_total_sen: 470000 });

    expect((await save(TOP, null)).body).toMatchObject({ costSen: 231000, source: 'pct' });
    expect(await line(TOP)).toMatchObject({ cost_typed_sen: null, line_cost_sen: 231000, line_margin_sen: 189000 });
    expect((await order('SO-1')).total_cost_sen).toBe(243000);
    expect(await history()).toEqual([
      { so_doc_no: 'SO-1', company_id: CO, action: 'UPDATE_LINE', note: 'Order costs: cost typed by Finance', field_changes: [{ field: 'itemCode', to: 'DT-TOP' }, { field: 'lineCostSen', from: 220000, to: 198000 }] },
      { so_doc_no: 'SO-1', company_id: CO, action: 'UPDATE_LINE', note: 'Order costs: back to the cost %', field_changes: [{ field: 'itemCode', to: 'DT-TOP' }, { field: 'lineCostSen', from: 198000, to: 231000 }] },
    ]);
  });

  test('a line sold at a fixed cost takes the product\'s % with the typed cost', async () => {
    expect((await save(FIXED, 42000)).body).toMatchObject({ costSen: 42000, pctBp: 5500 });
    expect(await line(FIXED)).toMatchObject({ cost_typed_sen: 42000, cost_pct_bp: 5500, line_cost_sen: 42000 });
  });

  test('refused, everything stays as it was: the order does not add up, is cancelled, or the product has no %', async () => {
    await sql`UPDATE scm.mfg_sales_orders SET local_total_sen = 460000 WHERE doc_no = 'SO-1'`;
    const before = [await line(TOP), await order('SO-1')];
    expect(await save(TOP, 198000)).toMatchObject({ status: 409, body: { error: 'order_not_added_up' } });
    expect([await line(TOP), await order('SO-1')]).toEqual(before);

    expect(await save(CHAIR, 9000)).toMatchObject({ status: 409, body: { error: 'no_cost_pct' } });
    await sql`UPDATE scm.mfg_sales_orders SET status = 'CANCELLED' WHERE doc_no = 'SO-2'`;
    expect(await save(FIXED, 9000)).toMatchObject({ status: 409, body: { error: 'not_a_live_order' } });
    expect((await sql`SELECT to_char(updated_at, 'YYYY-MM-DD') AS day FROM scm.mfg_sales_orders ORDER BY doc_no`).map((r) => r.day)).toEqual(['2026-11-05', '2026-11-05']);
    expect(await history()).toEqual([]);
  });

  test('the history cannot be written: the cost is not saved either', async () => {
    await sql`ALTER TABLE scm.mfg_so_audit_log ADD CONSTRAINT no_more CHECK (action <> 'UPDATE_LINE')`;
    await expect(save(TOP, 198000)).rejects.toThrow(/no_more/);
    expect(await line(TOP)).toMatchObject({ cost_typed_sen: null, line_cost_sen: 220000 });
    expect((await order('SO-1')).total_cost_sen).toBe(232000);
  });
});
