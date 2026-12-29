import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { bookedOrders } from '../src/scm/lib/department-booked-read';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* What a company's booked sales, purchases and stock were sold for (owner 2026-12-29: 「Actual PNL 也是没有each showroom」): a journal by
 * the order its invoice or credit note names, a supplier's goods and the stock by the order they were bought for, the stock by the
 * database's own rules of what counts (*_acc_stock_value_as_of.sql). Made-up documents. SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const CO = 2;
const TABLES: Record<string, string> = {
  mfg_sales_orders: 'doc_no text PRIMARY KEY, company_id bigint, project_id bigint, venue text, so_date date',
  mfg_sales_order_items: 'id uuid PRIMARY KEY, company_id bigint, doc_no text',
  journal_entries: 'je_no text PRIMARY KEY, company_id bigint, entry_date date, posted boolean, reversed boolean, reversed_by_je uuid, source_type text, source_doc_no text',
  acc_deposit_invoices: 'id uuid PRIMARY KEY, company_id bigint, je_no text, so_doc_no text',
  sales_invoices: 'id uuid PRIMARY KEY, company_id bigint, invoice_number text, so_doc_no text',
  acc_credit_notes: 'id uuid PRIMARY KEY, company_id bigint, je_no text, so_doc_no text, sales_invoice_id uuid',
  purchase_orders: 'id uuid PRIMARY KEY, company_id bigint, po_number text',
  purchase_order_items: 'id uuid PRIMARY KEY, company_id bigint, purchase_order_id uuid, item_code text, qty integer, so_item_id uuid',
  grn_items: 'id uuid PRIMARY KEY, company_id bigint, purchase_order_item_id uuid',
  purchase_invoices: 'id uuid PRIMARY KEY, company_id bigint, invoice_number text',
  purchase_invoice_items: 'id uuid PRIMARY KEY, company_id bigint, purchase_invoice_id uuid, item_group text, grn_item_id uuid, line_total_sen integer',
  acc_item_group_accounts: 'company_id bigint, group_code text, purchase_account text',
  warehouses: 'id uuid PRIMARY KEY, company_id bigint, type text, stock_bucket text',
  delivery_orders: 'id uuid PRIMARY KEY, company_id bigint, so_doc_no text',
  delivery_returns: 'id uuid PRIMARY KEY, company_id bigint, delivery_order_id uuid',
  inventory_movements: `id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, movement_type scm.inventory_movement_type, warehouse_id uuid, item_code text, qty integer,
    total_cost_sen integer, batch_no text, source_doc_type text, source_doc_no text, source_doc_id uuid, movement_date date, created_at timestamptz`,
};
const DROP = `DROP FUNCTION IF EXISTS scm.acc_stock_value_as_of(bigint, date); DROP TABLE IF EXISTS ${Object.keys(TABLES).map((t) => `scm.${t}`).join(', ')} CASCADE;
  DROP TYPE IF EXISTS scm.inventory_movement_type CASCADE;`;

type Row = Record<string, unknown>;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const journal = (je_no: string, source_type: string, source_doc_no: string | null, over: Row = {}): Row =>
  ({ je_no, company_id: CO, entry_date: '2026-09-10', posted: true, reversed: false, reversed_by_je: null, source_type, source_doc_no, ...over });
const move = (movement_type: string, movement_date: string | null, total_cost_sen: number, over: Row = {}): Row => ({
  company_id: CO, movement_type, warehouse_id: id(81), item_code: 'SOFA-1', qty: 1, total_cost_sen, batch_no: 'PO-1', source_doc_type: 'GRN', source_doc_no: 'GRN-1', source_doc_id: null,
  movement_date, created_at: '2026-09-02T02:00:00Z', ...over,
});

const own = (rows: Row[]): Row[] => rows.map((r) => ({ company_id: CO, ...r }));
/* Company 1 has a line on this company's PO-1, one on its PI-1, and a goods receipt line a supplier's invoice line names. */
const DOCUMENTS: Record<string, Row[]> = {
  mfg_sales_orders: [
    { doc_no: 'SO-EAST', company_id: CO, project_id: 10, venue: 'Store East', so_date: '2026-08-30' }, { doc_no: 'SO-WEST', company_id: CO, project_id: null, venue: 'Store West', so_date: '2026-09-04' },
    { doc_no: 'SO-OTHER', company_id: 1, project_id: 10, venue: 'Store East', so_date: '2026-09-04' },
  ],
  mfg_sales_order_items: own([{ id: id(1), doc_no: 'SO-EAST' }, { id: id(2), doc_no: 'SO-WEST' }, { id: id(3), company_id: 1, doc_no: 'SO-OTHER' }]),
  journal_entries: [
    journal('JE-DI', 'DI', 'DI-1'), journal('JE-CN', 'CN', 'CN-1'), journal('JE-CN-SI', 'CN', 'CN-2'), journal('JE-SI', 'SI', 'SI-1'), journal('JE-NONE', 'MANUAL', null), journal('JE-SI-OTHER', 'SI', 'SI-OTHER'),
    journal('JE-DRAFT', 'SI', 'SI-1', { posted: false }), journal('JE-BACK', 'SI', 'SI-1', { reversed: true }), journal('JE-BACKED', 'SI', 'SI-1', { reversed_by_je: id(9) }),
    journal('JE-AUG', 'SI', 'SI-1', { entry_date: '2026-08-31' }), journal('JE-NOV', 'SI', 'SI-1', { entry_date: '2026-11-01' }), journal('JE-CO1', 'SI', 'SI-1', { company_id: 1 }),
    journal('JE-PI', 'PI', 'PI-1', { entry_date: '2026-10-31' }), journal('JE-PI-NOV', 'PI', 'PI-2', { entry_date: '2026-11-01' }), journal('JE-PI-CO1', 'PI', 'PI-3', { company_id: 1 }),
  ],
  acc_deposit_invoices: [{ id: id(11), company_id: CO, je_no: 'JE-DI', so_doc_no: 'SO-EAST' }, { id: id(12), company_id: CO, je_no: null, so_doc_no: 'SO-WEST' }],
  sales_invoices: [{ id: id(21), company_id: CO, invoice_number: 'SI-1', so_doc_no: 'SO-WEST' }, { id: id(22), company_id: CO, invoice_number: 'SI-OTHER', so_doc_no: 'SO-OTHER' }],
  acc_credit_notes: [{ id: id(13), company_id: CO, je_no: 'JE-CN', so_doc_no: 'SO-EAST', sales_invoice_id: id(21) }, { id: id(14), company_id: CO, je_no: 'JE-CN-SI', so_doc_no: null, sales_invoice_id: id(21) }],
  purchase_orders: [{ id: id(31), company_id: CO, po_number: 'PO-1' }, { id: id(32), company_id: CO, po_number: 'PO-2' }, { id: id(33), company_id: 1, po_number: 'PO-1' }],
  purchase_order_items: own([
    { id: id(41), purchase_order_id: id(31), item_code: 'SOFA-1', qty: 1, so_item_id: id(1) }, { id: id(42), purchase_order_id: id(31), item_code: 'SOFA-1', qty: 2, so_item_id: id(2) },
    { id: id(43), purchase_order_id: id(31), item_code: 'SOFA-1', qty: 1, so_item_id: null }, { id: id(44), purchase_order_id: id(32), item_code: 'BED-1', qty: 1, so_item_id: id(1) },
    { id: id(45), company_id: 1, purchase_order_id: id(33), item_code: 'SOFA-1', qty: 9, so_item_id: id(3) }, { id: id(46), company_id: 1, purchase_order_id: id(31), item_code: 'SOFA-1', qty: 5, so_item_id: id(1) },
  ]),
  grn_items: own([
    { id: id(51), purchase_order_item_id: id(41) }, { id: id(52), purchase_order_item_id: id(42) }, { id: id(53), purchase_order_item_id: id(43) }, { id: id(54), company_id: 1, purchase_order_item_id: id(41) },
  ]),
  purchase_invoices: [{ id: id(61), company_id: CO, invoice_number: 'PI-1' }, { id: id(62), company_id: CO, invoice_number: 'PI-2' }, { id: id(63), company_id: CO, invoice_number: 'PI-3' }],
  purchase_invoice_items: own([
    { id: id(71), purchase_invoice_id: id(61), item_group: 'SOFA', grn_item_id: id(51), line_total_sen: 30_000 }, { id: id(72), purchase_invoice_id: id(61), item_group: ' sofa ', grn_item_id: id(51), line_total_sen: 500 },
    { id: id(73), purchase_invoice_id: id(61), item_group: 'sofa', grn_item_id: id(52), line_total_sen: 60_000 }, { id: id(74), purchase_invoice_id: id(61), item_group: 'SOFA', grn_item_id: id(53), line_total_sen: 30_000 },
    { id: id(75), purchase_invoice_id: id(61), item_group: 'LORRY', grn_item_id: null, line_total_sen: 700 }, { id: id(76), purchase_invoice_id: id(62), item_group: 'SOFA', grn_item_id: id(51), line_total_sen: 1 },
    { id: id(77), purchase_invoice_id: id(63), item_group: 'SOFA', grn_item_id: id(51), line_total_sen: 2 }, { id: id(78), company_id: 1, purchase_invoice_id: id(61), item_group: 'SOFA', grn_item_id: id(51), line_total_sen: 9_999 },
    { id: id(79), purchase_invoice_id: id(61), item_group: 'SOFA', grn_item_id: id(54), line_total_sen: 11 },
  ]),
  acc_item_group_accounts: [{ company_id: CO, group_code: 'SOFA', purchase_account: '601-0003' }, { company_id: 1, group_code: 'LORRY', purchase_account: '603-0000' }],
  warehouses: [{ id: id(81), company_id: CO, type: 'warehouse', stock_bucket: null }, { id: id(82), company_id: CO, type: 'showroom', stock_bucket: null }],
  delivery_orders: [{ id: id(91), company_id: CO, so_doc_no: 'SO-WEST' }],
  delivery_returns: [{ id: id(92), company_id: CO, delivery_order_id: id(91) }],
};
/* PO-1's sofas: one for Store East, two for Store West, one for no order. */
const BOUGHT_AND_DELIVERED: Row[] = [
  move('IN', '2026-08-20', 400), move('OUT', '2026-09-15', 100, { source_doc_type: 'DO', source_doc_no: 'DO-1', source_doc_id: id(91) }),
  move('IN', '2026-10-02', 100, { source_doc_type: 'DR', source_doc_no: 'DR-1', source_doc_id: id(92) }), move('IN', null, 80, { warehouse_id: id(82) }),
  move('IN', '2026-09-03', 9, { item_code: 'BED-1' }), move('IN', '2026-09-03', 9, { batch_no: null }), move('IN', '2026-11-01', 400), move('IN', '2026-09-03', 400, { company_id: 1 }),
];
/* PO-2's beds, all for Store East, so every movement that counts has a place. */
const bed = (type: string, day: string | null, sen: number, over: Row = {}): Row => move(type, day, sen, { batch_no: 'PO-2', item_code: 'BED-1', ...over });
const EVERY_KIND: Row[] = [
  bed('IN', '2026-08-10', 1_000), bed('IN', '2026-08-10', -70, { qty: -1 }), bed('OUT', '2026-09-10', 300), bed('OUT', '2026-09-11', -50), bed('ADJUSTMENT', '2026-09-12', 11, { qty: -2 }),
  bed('ADJUSTMENT', '2026-09-12', -13, { qty: 2 }), bed('ADJUSTMENT', '2026-10-12', -17, { qty: 0 }), bed('TRANSFER', '2026-10-12', 19, { qty: -1 }), bed('IN', null, 29, { created_at: '2026-08-31T23:59:58Z' }),
  bed('IN', null, 31, { created_at: '2026-09-01T00:00:00Z' }), bed('IN', '2026-09-10', 7_001, { source_doc_type: 'pc_receive' }), bed('IN', '2026-09-10', 7_002, { source_doc_type: 'PC_RETURN' }),
  bed('IN', '2026-09-10', 7_003, { source_doc_type: 'PURCHASE_CONSIGNMENT_NOTE', source_doc_no: null }), bed('IN', '2026-09-10', 7_004, { source_doc_type: 'STOCK_TRANSFER', source_doc_no: '2990-pcr-2606-002' }),
  bed('IN', '2026-09-10', 23, { source_doc_type: 'STOCK_TRANSFER', source_doc_no: 'XPCR-1' }), bed('IN', '2026-10-10', 5_000, { source_doc_type: null, source_doc_no: null }),
];

let admin: Sql;
const insert = async (rows: Record<string, Row[]>) => {
  for (const [table, list] of Object.entries(rows)) for (const row of list) await admin`INSERT INTO ${admin(`scm.${table}`)} ${admin(row)}`;
};
const read = (from: string, to: string) => bookedOrders(drizzle(admin), { companyId: CO, from, to, stock: true });
const at = (o: { venue: unknown } | null) => (o ? o.venue : null);

describePg("the orders behind a company's booked sales, purchases and stock", () => {
  beforeAll(() => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
  });
  afterAll(async () => {
    await admin.unsafe(DROP);
    await admin.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await admin.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP}
      DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;
      CREATE TYPE scm.inventory_movement_type AS ENUM ('IN', 'OUT', 'ADJUSTMENT', 'TRANSFER'); ${Object.entries(TABLES).map(([t, cols]) => `CREATE TABLE scm.${t} (${cols});`).join('\n')}`);
    await insert(DOCUMENTS);
  });

  test('a sale is the order its deposit invoice, credit note or sales invoice names; one in the books, of the company, in the months asked', async () => {
    const { journals } = await read('2026-09-01', '2026-10-31');
    expect(journals.map((j) => [j.jeNo, at(j.order)]).sort()).toEqual([['JE-CN', 'Store East'], ['JE-CN-SI', 'Store West'], ['JE-DI', 'Store East'], ['JE-SI', 'Store West']]);
    const east = journals.find((j) => j.jeNo === 'JE-DI')!.order;
    expect([Number(east.project_id), east.so_date, east.company_id]).toEqual([10, '2026-08-30', CO]);
  });

  test("a supplier's goods by purchase account and by the order they were bought for, whole invoices booked in the months asked, by the company's own lines alone", async () => {
    const { goods } = await read('2026-09-01', '2026-10-31');
    expect(goods.map((g) => [g.invoiceNo, g.account, at(g.order), g.sen]).sort((a, b) => Number(b[3]) - Number(a[3]))).toEqual([
      ['PI-1', '601-0003', 'Store West', 60_000], ['PI-1', '601-0003', 'Store East', 30_500], ['PI-1', '601-0003', null, 30_011], ['PI-1', null, null, 700],
    ]);
  });

  test('stock is what it was bought for until delivered, then leaves the order it went to, and comes back to it', async () => {
    await insert({ inventory_movements: BOUGHT_AND_DELIVERED });
    const { stock } = await read('2026-09-01', '2026-10-31');
    expect(stock.map((s) => [s.month, s.bucket, at(s.order), s.sen]).sort()).toEqual([
      ['', 'customer', 'Store East', 100], ['', 'customer', 'Store West', 200], ['2026-09', 'customer', 'Store West', -100],
      ['2026-09', 'showroom', 'Store East', 20], ['2026-09', 'showroom', 'Store West', 40], ['2026-10', 'customer', 'Store West', 100],
    ]);
  });

  test('what counts as stock, its sign and its day are the P&L stock engine\'s', async () => {
    const [file] = (await readdir(migrationsDir)).filter((f) => f.endsWith('_acc_stock_value_as_of.sql'));
    await admin.unsafe(await readFile(join(migrationsDir, file!), 'utf8'));
    await insert({ inventory_movements: EVERY_KIND });
    const { stock } = await read('2026-09-01', '2026-10-31');
    const upTo = (month: string) => stock.filter((s) => s.month <= month).reduce((a, s) => a + s.sen, 0);
    const engine = async (day: string) => {
      const [row] = await admin.unsafe(`SELECT scm.acc_stock_value_as_of(${CO}, DATE '${day}') AS v`);
      return (row!.v as Array<{ value_sen: number }>).reduce((a, w) => a + Number(w.value_sen), 0);
    };
    expect([upTo(''), upTo('2026-09'), upTo('2026-10')]).toEqual([await engine('2026-08-31'), await engine('2026-09-30'), await engine('2026-10-31')]);
    expect(upTo('')).toBe(1_099);
  });
});
