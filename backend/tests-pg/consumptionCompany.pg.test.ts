/* A lot draw is booked to the lot's company (migration 20261227T1200), the
 * readers that must still see draws made before it, and their repair. Draws run
 * through the real stock trigger and functions; the column default is set to
 * company 1 as production has it. Invented data. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { companyClause } from '../scripts/lib/consumption-company.mjs';
import { applyRepair, planRepair, verifyRepair } from '../scripts/lib/consumption-company-repair.mjs';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { renameCompanyLotConsumptions } from '../src/scm/lib/company-lot-consumptions';
import { writeMovements } from '../src/scm/lib/inventory-movements';
import { pcReceiveCancelBlocker } from '../src/scm/lib/pc-receive-cancel-guard';
import { allLots, connect, installStockSchema, restClient, totals } from './lib/stock-world';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const dir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const read = (file: string) => readFile(`${dir}${file}`, 'utf8');
const MIGRATION = '20261227T1200_scm_consumption_company.sql';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = { 1: uid(101), 2: uid(201) } as const;
const USER = uid(7);
type Co = keyof typeof WH;

let sql: Sql;
let seq = 1000;
const nextId = () => uid(++seq);

const block = (text: string, head: RegExp, end: string) => {
  const at = text.search(head);
  if (at < 0) throw new Error(`no ${head.source}`);
  const rest = text.slice(at);
  return rest.slice(0, rest.indexOf(end) + end.length);
};

/** The definitions production ran before this migration. */
async function installOld(): Promise<void> {
  const from: Array<[string, string]> = [
    ['0307_item_code_unify.sql', 'fn_consume_fifo'],
    ['0307_item_code_unify.sql', 'fn_consume_fifo_batch'],
    ['20261204T1200_scm_hard_bound_no_steal.sql', 'fn_consume_fifo_unheld'],
    ['20261201T2100_scm_exact_cancel_reversal.sql', 'fn_consume_reversed_addition'],
  ];
  for (const [file, name] of from) {
    const text = await read(file);
    const head = new RegExp(`CREATE OR REPLACE FUNCTION scm\\.${name}\\(`);
    const rest = text.slice(text.search(head));
    const tag = /\$\w*\$/.exec(rest)![0];
    const close = rest.indexOf(tag, rest.indexOf(tag) + tag.length);
    await sql.unsafe(rest.slice(0, rest.indexOf(';', close) + 1));
  }
  await sql.unsafe('DROP VIEW IF EXISTS scm.v_cogs_entries');
  await sql.unsafe(block(await read('0307_item_code_unify.sql'), /CREATE VIEW scm\.v_cogs_entries/, ';'));
}

async function migrate(): Promise<void> {
  const statements = splitSqlStatements(await read(MIGRATION));
  await sql.begin(async (tx) => { for (const s of statements) await tx.unsafe(s); });
}

async function move(co: Co, row: Record<string, unknown>): Promise<string> {
  const id = nextId();
  const res = await writeMovements(restClient(sql), [{ id, warehouse_id: WH[co], variant_key: '', product_name: 'Test goods', source_doc_id: nextId(), source_doc_no: `DOC-${seq}`, ...row } as never], co);
  if (!res.ok) throw new Error(res.reason);
  return id;
}
const receive = (co: Co, item: string, batch: string | null = null, doc: string = nextId()) =>
  move(co, { movement_type: 'IN', item_code: item, qty: 5, unit_cost_sen: 700, batch_no: batch, source_doc_type: 'PC_RECEIVE', source_doc_id: doc });
const take = (co: Co, item: string, batch: string | null = null, extra: Record<string, unknown> = {}) =>
  move(co, { movement_type: 'OUT', item_code: item, qty: 2, batch_no: batch, source_doc_type: 'STOCK_TRANSFER', ...extra });

const stamped = async (movement: string) =>
  [...await sql`SELECT company_id::int AS co, qty_consumed AS qty, total_cost_sen AS cost
                  FROM scm.inventory_lot_consumptions WHERE movement_id = ${movement}`];

const acl = async () => [...await sql`
  SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'scm' AND p.proname LIKE 'fn_consume%' ORDER BY 1`];

beforeAll(async () => {
  if (!url) return;
  sql = connect(url);
  await installStockSchema(sql);
  await sql.unsafe('ALTER TABLE scm.inventory_lot_consumptions ALTER COLUMN company_id SET DEFAULT 1');
  await sql.unsafe(`CREATE TABLE scm.consignment_supplier_billings
    (company_id bigint, pc_receive_id uuid, purchase_invoice_id uuid, supplier_invoice_no text, qty integer)`);
  await sql.unsafe('CREATE TABLE IF NOT EXISTS scm.purchase_order_item_allocations (purchase_order_item_id uuid, so_item_id uuid, qty integer, company_id bigint)');
  await sql`INSERT INTO scm.staff (id, staff_code, name, role, initials, color)
    VALUES (${USER}, 'T1', 'Tester', (enum_range(NULL::scm.staff_role))[1], 'T', '#000')`;
  for (const co of [1, 2] as const) {
    await sql`INSERT INTO scm.warehouses (id, code, name, type, is_default, company_id) VALUES (${WH[co]}, ${`W-${co}`}, ${'Test'}, 'warehouse', true, ${co})`;
  }
}, 60_000);
afterAll(async () => {
  await sql?.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
  await sql?.end();
});
beforeEach(async () => {
  if (!url) return;
  await sql.unsafe('TRUNCATE scm.inventory_lot_consumptions, scm.inventory_lots, scm.inventory_movements, scm.delivery_orders CASCADE');
  await installOld();
});

describePg('the draw takes the lot company', () => {
  test.each([[1, null], [1, 'B1'], [2, null], [2, 'B1']] as const)('company %i, batch %s', async (co, batch) => {
    await receive(co, 'ITEM', batch);
    const before = await take(co, 'ITEM', batch);
    expect(await stamped(before)).toEqual([{ co: 1, qty: 2, cost: 1400 }]);

    const grants = await acl();
    await migrate();
    expect(await acl()).toEqual(grants);
    const after = await take(co, 'ITEM', batch);
    expect(await stamped(after)).toEqual([{ co, qty: 2, cost: 1400 }]);
    expect((await totals(sql, co)).qty).toBe(1);
  });

  test.each([1, 2] as const)('every replaced function, company %i', async (co) => {
    await migrate();
    await receive(co, 'ITEM', 'B1');
    const run = async (call: (movement: string) => PromiseLike<unknown>) => {
      const movement = nextId();
      await call(movement);
      expect((await stamped(movement)).map((r) => r.co)).toEqual([co]);
    };
    await run((m) => sql`SELECT scm.fn_consume_fifo(${WH[co]}, 'ITEM', '', 1, 'DO', ${nextId()}, 'D1', ${m}, NULL)`);
    await run((m) => sql`SELECT scm.fn_consume_fifo_batch(${WH[co]}, 'ITEM', '', 1, 'B1', 'DO', ${nextId()}, 'D2', ${m}, NULL)`);
    await run((m) => sql`SELECT scm.fn_consume_fifo_unheld(${WH[co]}, 'ITEM', '', 1, 'DO', ${nextId()}, 'D3', ${m}, NULL)`);
    const added = await move(co, { movement_type: 'IN', item_code: 'ADDED', qty: 2, unit_cost_sen: 100, source_doc_type: 'ADJUSTMENT' });
    await run((m) => sql`SELECT scm.fn_consume_reversed_addition(${added}, ${WH[co]}, 'ADDED', '', 1, 'ADJUSTMENT', ${nextId()}, 'A1', ${m}, NULL)`);
    const [view] = await sql`SELECT count(*)::int AS n FROM scm.v_cogs_entries WHERE company_id = ${co}`;
    expect(view!.n).toBe(4);
  });

  test('the cost-of-goods view reads an old draw under the lot company', async () => {
    await receive(2, 'ITEM');
    await take(2, 'ITEM');
    const rows = () => sql`SELECT company_id::int AS co FROM scm.v_cogs_entries`;
    expect([...await rows()]).toEqual([{ co: 1 }]);
    await migrate();
    expect([...await rows()]).toEqual([{ co: 2 }]);
  });

  test('an unexpected live body stops the whole file', async () => {
    const [def] = await sql`SELECT pg_get_functiondef('scm.fn_consume_reversed_addition'::regproc) AS d`;
    await sql.unsafe((def!.d as string).replace('BEGIN', 'BEGIN\n  -- hand edit'));
    await expect(migrate()).rejects.toThrow(/unexpected body/);
    const [first] = await sql`SELECT prosrc FROM pg_proc WHERE oid = 'scm.fn_consume_fifo'::regproc`;
    expect(first!.prosrc).not.toContain('v_lot.company_id');
  });

  test('the file can run twice', async () => {
    await migrate();
    await migrate();
  });
});

describePg('readers and repair of draws booked before it', () => {
  test('a consignment receive whose units were sold is not cancellable', async () => {
    const receipt = nextId();
    const order = nextId();
    await receive(2, 'ITEM', null, receipt);
    await take(2, 'ITEM', null, { source_doc_type: 'DO', source_doc_id: order });
    await sql`INSERT INTO scm.delivery_orders (id, do_number, debtor_name, status, company_id, created_by) VALUES (${order}, 'DO-TEST-1', 'Test', 'DISPATCHED', 2, ${USER})`;
    expect(await pcReceiveCancelBlocker(restClient(sql), receipt, 2)).toMatchObject({ error: 'pc_receive_sold' });
  });

  test('a SKU rename and a company-scoped statement reach the lot company only', async () => {
    for (const co of [1, 2] as const) { await receive(co, 'OLD'); await take(co, 'OLD'); }
    const items = () => sql`SELECT l.company_id::int AS co, c.item_code AS item FROM scm.inventory_lot_consumptions c
      JOIN scm.inventory_lots l ON l.id = c.lot_id ORDER BY 1`;
    expect(await renameCompanyLotConsumptions(restClient(sql), 2, 'OLD', 'NEW')).toEqual({ error: null, count: 1 });
    expect([...await items()]).toEqual([{ co: 1, item: 'OLD' }, { co: 2, item: 'NEW' }]);
    for (const co of [1, 2]) {
      const [r] = await sql.unsafe(`SELECT count(*)::int AS n FROM scm.inventory_lot_consumptions
        WHERE ${companyClause('scm.inventory_lot_consumptions', '$1')}`, [co]);
      expect(r!.n).toBe(1);
    }
  });

  test('the repair moves only agreeing rows, changes one column, and is inert the second time', async () => {
    await receive(2, 'ITEM');
    await receive(2, 'ITEM2', 'B1');
    await receive(1, 'ITEM');
    const wrong = [await take(2, 'ITEM'), await take(2, 'ITEM2', 'B1')];
    const right = await take(1, 'ITEM');
    const disputed = await take(2, 'ITEM');
    await sql`UPDATE scm.inventory_lot_consumptions SET warehouse_id = ${WH[1]} WHERE movement_id = ${disputed}`;
    const lots = [await allLots(sql, 1), await allLots(sql, 2)];

    const plan = await planRepair(sql);
    expect(plan.rows.map((r: { was: number; belongs: number }) => [r.was, r.belongs])).toEqual([[1, 2], [1, 2]]);
    expect(plan.leftAlone).toBe(1);
    expect(plan.hooks).toEqual([]);

    const written = await applyRepair(sql);
    expect(written.ids).toHaveLength(2);
    expect(await verifyRepair(sql, written)).toEqual([]);
    for (const m of wrong) expect((await stamped(m))[0]!.co).toBe(2);
    expect((await stamped(right))[0]!.co).toBe(1);
    expect((await stamped(disputed))[0]!.co).toBe(1);
    expect([await allLots(sql, 1), await allLots(sql, 2)]).toEqual(lots);
    expect((await applyRepair(sql)).ids).toEqual([]);
  });

  test('the repair refuses while a trigger would run on the update', async () => {
    await receive(2, 'ITEM');
    const movement = await take(2, 'ITEM');
    await sql.unsafe(`CREATE OR REPLACE FUNCTION scm.test_hook() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER test_hook BEFORE UPDATE OF company_id ON scm.inventory_lot_consumptions FOR EACH ROW EXECUTE FUNCTION scm.test_hook()`);
    try {
      expect((await planRepair(sql)).hooks).toMatchObject([{ name: 'test_hook', fires: true }]);
      await expect(applyRepair(sql)).rejects.toThrow(/test_hook would run/);
      expect((await stamped(movement))[0]!.co).toBe(1);
    } finally {
      await sql.unsafe('DROP TRIGGER test_hook ON scm.inventory_lot_consumptions');
    }
  });
});
