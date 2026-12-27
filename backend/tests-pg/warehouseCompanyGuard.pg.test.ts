/* A warehouse named on a request must belong to the document's company: every
 * route that takes one, through the REAL router on a real database. Invented data. */
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { connect, installStockSchema, movementCount, onHand, restClient } from './lib/stock-world';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../src/scm/lib/stock-allocation-job', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  scheduleStockAllocationAfterCommand: async () => undefined,
  recomputeAllocationAfterSave: async () => undefined,
}));

const { grns } = await import('../src/scm/routes/grns');
const { mfgPurchaseOrders } = await import('../src/scm/routes/mfg-purchase-orders');
const { purchaseConsignmentOrders } = await import('../src/scm/routes/purchase-consignment-orders');
const { purchaseConsignmentReceives } = await import('../src/scm/routes/purchase-consignment-receives');
const { deliveryOrdersMfg } = await import('../src/scm/routes/delivery-orders-mfg');
const { deliveryReturns } = await import('../src/scm/routes/delivery-returns');
const { consignmentNotes } = await import('../src/scm/routes/consignment-notes');
const { consignmentReturns } = await import('../src/scm/routes/consignment-returns');
const { purchaseReturns } = await import('../src/scm/routes/purchase-returns');
const { stateWarehouseMappings } = await import('../src/scm/routes/state-warehouse-mappings');
const { writeMovements } = await import('../src/scm/lib/inventory-movements');

const USER = '77777777-7777-4777-8777-777777777777';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WORLD = {
  1: { code: 'HOUZS', a: uid(101), b: uid(102), supplier: uid(103), grn: uid(104), po: uid(105), poItem: uid(106), pco: uid(107), pcoItem: uid(108) },
  2: { code: '2990', a: uid(201), b: uid(202), supplier: uid(203), grn: uid(204), po: uid(205), poItem: uid(206), pco: uid(207), pcoItem: uid(208) },
} as const;
type Co = keyof typeof WORLD;
const other = (co: Co): Co => (co === 1 ? 2 : 1);
const NAMES: Record<string, string> = { [uid(101)]: 'A', [uid(102)]: 'B', [uid(201)]: '2990-A', [uid(202)]: '2990-B' };

const STAMP = '2026-01-01T00:00:00.000Z';
let sql: Sql;

async function send(co: Co, route: unknown, method: string, path: string, body: unknown) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('user' as never, { id: USER, user_metadata: { name: 'Tester' } } as never);
    c.set('companyId' as never, co as never);
    c.set('companyCode' as never, WORLD[co].code as never);
    c.set('allowedCompanyIds' as never, [co] as never);
    c.set('supabase' as never, restClient(sql) as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.route('/', route as never);
  const res = await a.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { DATABASE_URL: url });
  const text = await res.text();
  let parsed: Record<string, any> = { text };
  try { parsed = JSON.parse(text); } catch { /* eslint-disable-line no-empty -- a non-JSON answer is reported as text */ }
  return { status: res.status, body: parsed };
}

/** The consignment purchase tables, which the schema export predates. */
async function installConsignmentTables(): Promise<void> {
  const body = await readFile(new URL('../src/db/migrations-pg/0090_scm_purchase_consignment_tables.sql', import.meta.url), 'utf8');
  for (const st of body.match(/^(?:DO \$\$ BEGIN CREATE TYPE.*|CREATE TABLE[\s\S]*?\);)$/gim) ?? []) {
    await sql.unsafe(st.replace(/\s+REFERENCES public\.companies\(id\)/gi, ''));
  }
  const money = await sql<Array<{ t: string; c: string }>>`SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = 'scm' AND table_name LIKE 'purchase_consignment%' AND (column_name LIKE '%\\_centi' OR column_name = 'material_code')`;
  for (const { t, c } of money) await sql.unsafe(`ALTER TABLE scm.${t} RENAME COLUMN ${c} TO ${c.replace(/_centi$/, '_sen').replace(/^material_code$/, 'item_code')}`);
}

const WRITTEN = ['grns', 'grn_items', 'purchase_orders', 'purchase_order_items', 'purchase_consignment_orders', 'purchase_consignment_order_items',
  'purchase_consignment_receives', 'delivery_orders', 'delivery_returns', 'consignment_delivery_orders', 'consignment_delivery_returns',
  'purchase_returns', 'state_warehouse_mappings', 'inventory_movements'];
async function snapshot(): Promise<string> {
  const parts: string[] = [];
  for (const t of WRITTEN) {
    const [exists] = await sql.unsafe(`SELECT to_regclass('scm.${t}') IS NOT NULL AS ok`);
    if (!exists!.ok) continue;
    const [r] = await sql.unsafe(`SELECT coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '-') AS h, count(*)::int AS n FROM scm.${t} x`);
    parts.push(`${t}:${r!.n}:${r!.h}`);
  }
  return parts.join('\n');
}

beforeAll(async () => {
  if (!url) return;
  sql = connect(url);
  await installStockSchema(sql);
  await installConsignmentTables();
  for (const t of ['purchase_orders', 'purchase_order_items']) {
    await sql.unsafe(`ALTER TABLE scm.${t} ${[2, 3, 4].map((n) => `ADD COLUMN IF NOT EXISTS supplier_delivery_date_${n} date`).join(', ')}`);
  }
  await sql.unsafe(`INSERT INTO scm.staff (id, staff_code, name, role, initials, color)
    VALUES ('${USER}', 'T1', 'Tester', (enum_range(NULL::scm.staff_role))[1], 'T', '#000')`);
  for (const co of [1, 2] as const) {
    const w = WORLD[co];
    for (const [id, code] of [[w.a, 'A'], [w.b, 'B']]) {
      await sql`INSERT INTO scm.warehouses (id, code, name, type, is_default, company_id) VALUES (${id!}, ${`${co}-${code}`}, ${code!}, 'warehouse', ${code === 'A'}, ${co})`;
    }
    await sql`INSERT INTO scm.mfg_products (id, code, name, category, status, company_id)
              VALUES (${uid(500 + co)}, 'CHAIR', 'Test goods', (enum_range(NULL::scm.mfg_product_category))[1], 'ACTIVE', ${co})`;
    await sql`INSERT INTO scm.suppliers (id, code, name, company_id) VALUES (${w.supplier}, ${`SUP-${co}`}, 'Test supplier', ${co})`;
    await sql`INSERT INTO scm.grns (id, grn_number, supplier_id, status, warehouse_id, company_id, created_by, currency, exchange_rate, posted_at)
              VALUES (${w.grn}, ${`GRN-${co}`}, ${w.supplier}, 'POSTED', ${w.a}, ${co}, ${USER}, 'MYR', 1, now())`;
    await sql`INSERT INTO scm.grn_items (id, grn_id, company_id, material_kind, item_code, material_name, qty_received, qty_accepted, unit_price_sen)
              VALUES (${uid(300 + co)}, ${w.grn}, ${co}, 'mfg_product', 'CHAIR', 'Test goods', 4, 4, 1000)`;
    const res = await writeMovements(restClient(sql), [{ id: uid(400 + co), variant_key: '', product_name: 'Test goods', movement_type: 'IN', warehouse_id: w.a, item_code: 'CHAIR', qty: 4, unit_cost_sen: 1000, source_doc_type: 'GRN', source_doc_id: w.grn, source_doc_no: `GRN-${co}` } as never], co);
    if (!res.ok) throw new Error(res.reason);
    await sql`INSERT INTO scm.purchase_orders (id, po_number, supplier_id, status, company_id, created_by, purchase_location_id, updated_at)
              VALUES (${w.po}, ${`PO-${co}`}, ${w.supplier}, 'SUBMITTED', ${co}, ${USER}, ${w.a}, ${STAMP})`;
    await sql`INSERT INTO scm.purchase_order_items (id, purchase_order_id, company_id, material_kind, item_code, material_name, qty, unit_price_sen, line_total_sen, warehouse_id)
              VALUES (${w.poItem}, ${w.po}, ${co}, 'mfg_product', 'CHAIR', 'Test goods', 2, 1000, 2000, ${w.a})`;
    await sql`INSERT INTO scm.purchase_consignment_orders (id, pc_number, supplier_id, status, company_id, created_by, purchase_location_id)
              VALUES (${w.pco}, ${`PCO-${co}`}, ${w.supplier}, 'SUBMITTED', ${co}, ${USER}, ${w.a})`;
    await sql`INSERT INTO scm.purchase_consignment_order_items (id, purchase_consignment_order_id, company_id, material_kind, item_code, material_name, qty, unit_price_sen, line_total_sen, warehouse_id)
              VALUES (${w.pcoItem}, ${w.pco}, ${co}, 'mfg_product', 'CHAIR', 'Test goods', 2, 1000, 2000, ${w.a})`;
  }
}, 60_000);
afterAll(async () => { await sql?.unsafe('DROP SCHEMA IF EXISTS scm CASCADE'); await sql?.end(); });

type Case = [name: string, route: unknown, method: string, path: (co: Co) => string, body: (co: Co, wh: string) => unknown];
const goods = { itemCode: 'CHAIR', materialName: 'Test goods', materialKind: 'mfg_product', qty: 1, unitPriceSen: 100 };
const CASES: Case[] = [
  ['GRN warehouse change', grns, 'PATCH', (co) => `/${WORLD[co].grn}`, (_co, wh) => ({ warehouseId: wh })],
  ['GRN create', grns, 'POST', () => '/', (co, wh) => ({ supplierId: WORLD[co].supplier, warehouseId: wh, items: [{ ...goods, qtyReceived: 1, qtyAccepted: 1 }] })],
  ['purchase order create', mfgPurchaseOrders, 'POST', () => '/', (co, wh) => ({ supplierId: WORLD[co].supplier, purchaseLocationId: wh, items: [goods] })],
  ['purchase order create, line warehouse', mfgPurchaseOrders, 'POST', () => '/', (co, wh) => ({ supplierId: WORLD[co].supplier, purchaseLocationId: WORLD[co].a, items: [{ ...goods, warehouseId: wh }] })],
  ['purchase order header', mfgPurchaseOrders, 'PATCH', (co) => `/${WORLD[co].po}`, (_co, wh) => ({ purchaseLocationId: wh, expectedUpdatedAt: STAMP })],
  ['purchase order add line', mfgPurchaseOrders, 'POST', (co) => `/${WORLD[co].po}/items`, (_co, wh) => ({ ...goods, warehouseId: wh })],
  ['purchase order edit line', mfgPurchaseOrders, 'PATCH', (co) => `/${WORLD[co].po}/items/${WORLD[co].poItem}`, (_co, wh) => ({ warehouseId: wh })],
  ['consignment purchase order create', purchaseConsignmentOrders, 'POST', () => '/', (co, wh) => ({ supplierId: WORLD[co].supplier, purchaseLocationId: wh, items: [goods] })],
  ['consignment purchase order header', purchaseConsignmentOrders, 'PATCH', (co) => `/${WORLD[co].pco}`, (_co, wh) => ({ purchaseLocationId: wh })],
  ['consignment purchase order add line', purchaseConsignmentOrders, 'POST', (co) => `/${WORLD[co].pco}/items`, (_co, wh) => ({ ...goods, warehouseId: wh })],
  ['consignment purchase order edit line', purchaseConsignmentOrders, 'PATCH', (co) => `/${WORLD[co].pco}/items/${WORLD[co].pcoItem}`, (_co, wh) => ({ warehouseId: wh })],
  ['consignment receive create', purchaseConsignmentReceives, 'POST', () => '/', (co, wh) => ({ supplierId: WORLD[co].supplier, warehouseId: wh, items: [{ ...goods, qtyReceived: 1 }] })],
  ['consignment receive from orders', purchaseConsignmentReceives, 'POST', () => '/from-pcos', (co, wh) => ({ purchaseConsignmentOrderIds: [WORLD[co].pco], warehouseId: wh })],
  ['delivery order create', deliveryOrdersMfg, 'POST', () => '/', (_co, wh) => ({ debtorName: 'Test customer', warehouseId: wh, items: [goods] })],
  ['delivery return create', deliveryReturns, 'POST', () => '/', (_co, wh) => ({ debtorName: 'Test customer', warehouseId: wh, items: [{ ...goods, qtyReturned: 1 }] })],
  ['consignment note create', consignmentNotes, 'POST', () => '/', (_co, wh) => ({ debtorName: 'Test customer', warehouseId: wh, items: [goods] })],
  ['consignment return create', consignmentReturns, 'POST', () => '/', (_co, wh) => ({ debtorName: 'Test customer', warehouseId: wh, items: [{ ...goods, qtyReturned: 1, doItemId: uid(999) }] })],
  ['repair return create', purchaseReturns, 'POST', () => '/', (co, wh) => ({ supplierId: WORLD[co].supplier, kind: 'REPAIR', reason: 'REPAIR', repairWarehouseId: wh, items: [{ ...goods, qtyReturned: 1 }] })],
  ['state routing', stateWarehouseMappings, 'PUT', () => '/Selangor', (_co, wh) => ({ warehouseId: wh })],
];

describePg.each([1, 2] as const)('a warehouse of the other company, working in company %i', (co) => {
  test.each(CASES)('%s is refused and nothing is written', async (_name, route, method, path, body) => {
    const before = await snapshot();
    const movements = await movementCount(sql);
    const res = await send(co, route, method, path(co), body(co, WORLD[other(co)].a));
    expect(res.body, `${res.status}`).toMatchObject({ error: 'warehouse_not_in_company' });
    expect(res.status).toBe(404);
    expect(await snapshot()).toBe(before);
    expect(await movementCount(sql)).toBe(movements);
  });

  test('its own other warehouse still takes the receipt and its stock', async () => {
    const res = await send(co, grns, 'PATCH', `/${WORLD[co].grn}`, { warehouseId: WORLD[co].b });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await onHand(sql, co, NAMES)).toEqual({ [`${NAMES[WORLD[co].b]}/CHAIR/- @1000`]: 4 });
  });
});
