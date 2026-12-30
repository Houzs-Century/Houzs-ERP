/* The three 4A paths, through the REAL routes, on the REAL stock trigger and
 * functions (lib/stock-world.ts reads their latest definitions from
 * migrations-pg): a delivery order cancel that falls back to
 * fn_return_do_units_at_cost, editing a stock adjustment, and changing the
 * warehouse of a posted goods received note. The in-memory tests of the same
 * paths never run the database side. Invented data. */
import { Hono } from 'hono';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  allLots, connect, expectBooksAgree, installStockSchema, movementCount, onHand, restClient, totals,
} from './lib/stock-world';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const db = vi.hoisted(() => ({ tx: null as unknown }));
/* The route's own command transaction, on the local database (production's goes over Hyperdrive / TLS). */
vi.mock('../src/db/pg', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getSql: () => db.tx }));
vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
/* Sales-order allocation is not part of this and reads half the sales schema. */
vi.mock('../src/scm/lib/stock-allocation-job', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  scheduleStockAllocationAfterCommand: async () => undefined,
  recomputeAllocationAfterSave: async () => undefined,
}));

const { inventoryAdjustments } = await import('../src/scm/routes/inventory-adjustments');
const { grns } = await import('../src/scm/routes/grns');
const { deliveryOrdersMfg, reverseInventoryForDo } = await import('../src/scm/routes/delivery-orders-mfg');
const { retireDoStockCycle } = await import('../src/scm/lib/do-stock-cycle');
const { writeMovements } = await import('../src/scm/lib/inventory-movements');
const { returnDoUnitsAtCost } = await import('../src/scm/lib/do-resync-return');

const USER = '77777777-7777-4777-8777-777777777777';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WORLD = {
  1: { code: 'HOUZS', a: uid(101), b: uid(102), supplier: uid(103) },
  2: { code: '2990', a: uid(201), b: uid(202), supplier: uid(203) },
} as const;
type Co = keyof typeof WORLD;
const NAMES: Record<string, string> = { [uid(101)]: 'A', [uid(102)]: 'B', [uid(201)]: 'A', [uid(202)]: 'B' };

let sql: Sql;
let seq = 1000;
const nextId = () => uid(++seq);

function app(co: Co, route: Hono<never>, sb = restClient(sql)) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('user' as never, { id: USER, user_metadata: { name: 'Tester' } } as never);
    c.set('companyId' as never, co as never);
    c.set('companyCode' as never, WORLD[co].code as never);
    c.set('allowedCompanyIds' as never, [co] as never);
    c.set('supabase' as never, sb as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.route('/', route as never);
  return a;
}
async function send(co: Co, route: unknown, method: string, path: string, body: unknown, env: Record<string, unknown> = {}) {
  const res = await app(co, route as Hono<never>).request(path, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, { DATABASE_URL: url, ...env });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function move(co: Co, row: Record<string, unknown>): Promise<string> {
  const id = nextId();
  const res = await writeMovements(restClient(sql), [{ id, variant_key: '', product_name: 'Test goods', ...row } as never], co);
  if (!res.ok) throw new Error(res.reason);
  return id;
}
/** A receipt that belongs to no document under test: older stock that must not be touched. */
const receive = (co: Co, item: string, qty: number, cost: number, batch: string | null = null, wh: string = WORLD[co].a) =>
  move(co, { movement_type: 'IN', warehouse_id: wh, item_code: item, qty, unit_cost_sen: cost, batch_no: batch, source_doc_type: 'PC_RECEIVE', source_doc_id: nextId(), source_doc_no: `SEED-${seq}` });
const used = (co: Co, item: string, qty: number, batch: string | null = null, wh: string = WORLD[co].a) =>
  move(co, { movement_type: 'OUT', warehouse_id: wh, item_code: item, qty, batch_no: batch, source_doc_type: 'STOCK_TRANSFER', source_doc_id: nextId(), source_doc_no: `USE-${seq}` });

beforeAll(async () => {
  if (!url) return;
  sql = connect(url);
  db.tx = connect(url);
  await installStockSchema(sql);
  await sql.unsafe(`INSERT INTO scm.staff (id, staff_code, name, role, initials, color)
    VALUES ('${USER}', 'T1', 'Tester', (enum_range(NULL::scm.staff_role))[1], 'T', '#000')`);
  for (const co of [1, 2] as const) {
    const w = WORLD[co];
    for (const [id, code] of [[w.a, 'A'], [w.b, 'B']]) {
      await sql`INSERT INTO scm.warehouses (id, code, name, type, is_default, company_id) VALUES (${id!}, ${`${co}-${code}`}, ${code!}, 'warehouse', ${code === 'A'}, ${co})`;
    }
    await sql`INSERT INTO scm.suppliers (id, code, name, company_id) VALUES (${w.supplier}, ${`SUP-${co}`}, ${'Test supplier'}, ${co})`;
    for (const code of ['BENCH', 'CHAIR', 'DESK', 'LAMP', 'RUG', 'STOOL']) {
      await sql`INSERT INTO scm.mfg_products (id, code, name, category, company_id) VALUES (${`${co}-${code}`}, ${code}, ${code}, 'ACCESSORY', ${co})`;
    }
  }
}, 60_000);
afterAll(async () => { await sql?.end(); await (db.tx as Sql | null)?.end(); });
beforeEach(async () => {
  if (!url) return;
  await sql.unsafe(`TRUNCATE scm.inventory_lot_consumptions, scm.inventory_lots, scm.inventory_movements,
    scm.stock_adjustment_lines, scm.stock_adjustments, scm.grn_items, scm.grns, scm.delivery_orders CASCADE`);
});

/* ── Stock adjustment ───────────────────────────────────────────────────── */

async function adjust(co: Co, lines: Array<Record<string, unknown>>): Promise<string> {
  const res = await send(co, inventoryAdjustments, 'POST', '/', { warehouseId: WORLD[co].a, lines });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const line = (itemCode: string, qty: number, extra: Record<string, unknown> = {}) =>
  ({ itemCode, qty, reasonCode: qty > 0 ? 'FOUND' : 'DAMAGE', productName: 'Test goods', ...extra });
async function edit(co: Co, id: string, lines: Array<Record<string, unknown>>) {
  const res = await send(co, inventoryAdjustments, 'PATCH', `/${id}`, { lines });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const cancel = async (co: Co, id: string) => {
  const res = await send(co, inventoryAdjustments, 'POST', `/${id}/cancel`, { reason: 'test' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const reopen = async (co: Co, id: string) => {
  const res = await send(co, inventoryAdjustments, 'POST', `/${id}/reopen`, { reason: 'test' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

describePg.each([1, 2] as const)('stock adjustment edit, company %i', (co) => {
  const books = () => expectBooksAgree(sql, co);
  const stock = () => onHand(sql, co, NAMES);

  test('a write-off over two lots at different cost: part back, same edit twice, cancel, reopen, edit again', async () => {
    await receive(co, 'CHAIR', 3, 100, 'PO-OLD');
    await receive(co, 'CHAIR', 4, 130, 'PO-NEW');
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await adjust(co, [line('CHAIR', -3, { batchNo: 'PO-OLD' }), line('CHAIR', -2, { batchNo: 'PO-NEW' })]);
    expect(await stock()).toEqual({ 'A/CHAIR/PO-NEW @130': 2 });

    await edit(co, id, [line('CHAIR', -1, { batchNo: 'PO-OLD' }), line('CHAIR', -2, { batchNo: 'PO-NEW' })]);
    expect(await stock()).toEqual({ 'A/CHAIR/PO-OLD @100': 2, 'A/CHAIR/PO-NEW @130': 2 });
    expect(await totals(sql, co)).toEqual({ qty: before.qty - 3, value: before.value - 100 - 260 });
    await books();

    const written = await movementCount(sql);
    await edit(co, id, [line('CHAIR', -1, { batchNo: 'PO-OLD' }), line('CHAIR', -2, { batchNo: 'PO-NEW' })]);
    expect(await movementCount(sql), 'the same edit again moves nothing').toBe(written);

    await cancel(co, id);
    expect(await allLots(sql, co), 'every lot back as it was, none minted').toEqual(lots);
    expect(await totals(sql, co)).toEqual(before);
    await books();

    await reopen(co, id);
    expect(await stock()).toEqual({ 'A/CHAIR/PO-OLD @100': 2, 'A/CHAIR/PO-NEW @130': 2 });
    await books();
    await edit(co, id, [line('CHAIR', -3, { batchNo: 'PO-OLD' }), line('CHAIR', -4, { batchNo: 'PO-NEW' })]);
    expect(await stock()).toEqual({});
    await cancel(co, id);
    expect(await allLots(sql, co)).toEqual(lots);
    await books();
  });

  test('found stock cut, raised, flipped to a write-off and cancelled: only its own lots move', async () => {
    await receive(co, 'STOOL', 4, 400, 'PO-OLD');
    const before = await totals(sql, co);
    const old = await allLots(sql, co);
    const batch = { batchNo: 'PO-FOUND' };
    const id = await adjust(co, [line('STOOL', 5, { ...batch, unitCostSen: 500 })]);
    expect(await totals(sql, co)).toEqual({ qty: 9, value: before.value + 2500 });

    await edit(co, id, [line('STOOL', 2, batch)]);
    expect(await stock()).toEqual({ 'A/STOOL/PO-OLD @400': 4, 'A/STOOL/PO-FOUND @500': 2 });
    await books();

    await edit(co, id, [line('STOOL', 6, { ...batch, unitCostSen: 500 })]);
    expect(await totals(sql, co)).toEqual({ qty: 10, value: before.value + 3000 });
    await edit(co, id, [line('STOOL', 1, batch)]);
    expect(await stock()).toEqual({ 'A/STOOL/PO-OLD @400': 4, 'A/STOOL/PO-FOUND @500': 1 });
    await books();

    await cancel(co, id);
    expect(await totals(sql, co)).toEqual(before);
    expect((await allLots(sql, co)).filter((l) => l.left > 0)).toEqual(old);
    await books();
    await reopen(co, id);
    expect(await totals(sql, co)).toEqual({ qty: 5, value: before.value + 500 });
    await books();
  });

  test('found stock partly used: the edit is refused and nothing is written', async () => {
    await receive(co, 'LAMP', 4, 400, 'PO-OLD');
    const id = await adjust(co, [line('LAMP', 5, { batchNo: 'PO-FOUND', unitCostSen: 500 })]);
    await used(co, 'LAMP', 4, 'PO-FOUND');
    const lots = await allLots(sql, co);
    const written = await movementCount(sql);
    const res = await send(co, inventoryAdjustments, 'PATCH', `/${id}`, { lines: [line('LAMP', 2, { batchNo: 'PO-FOUND' })] });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(await movementCount(sql)).toBe(written);
    expect(await allLots(sql, co)).toEqual(lots);
    const [l] = await sql<Array<{ qty: number }>>`SELECT qty FROM scm.stock_adjustment_lines WHERE stock_adjustment_id = ${id}`;
    expect(l!.qty).toBe(5);
    await books();
  });

  test('found stock with no batch typed, two costs: the cut comes off its own lots, not older stock', async () => {
    await receive(co, 'RUG', 4, 400);
    const before = await totals(sql, co);
    const old = await allLots(sql, co);
    const id = await adjust(co, [line('RUG', 3, { unitCostSen: 500 }), line('RUG', 2, { unitCostSen: 700 })]);
    await edit(co, id, [line('RUG', 1, { unitCostSen: 500 }), line('RUG', 2, { unitCostSen: 700 })]);
    expect((await totals(sql, co)).qty).toBe(before.qty + 3);
    expect((await allLots(sql, co))[0], 'the older lot is untouched').toEqual(old[0]);
    await books();
    await cancel(co, id);
    expect(await totals(sql, co)).toEqual(before);
    expect((await allLots(sql, co)).filter((l) => l.left > 0)).toEqual(old);
    await books();
  });

  test('no batch: a write-off cut and cancelled goes back to the lots it drew, at both costs', async () => {
    await receive(co, 'DESK', 2, 700);
    await receive(co, 'DESK', 3, 900);
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await adjust(co, [line('DESK', -4)]);
    expect(await stock()).toEqual({ 'A/DESK/- @900': 1 });
    await edit(co, id, [line('DESK', -1)]);
    expect(await totals(sql, co)).toEqual({ qty: 4, value: before.value - 700 });
    await books();
    await edit(co, id, [line('DESK', -1)]);
    await cancel(co, id);
    expect(await allLots(sql, co)).toEqual(lots);
    await books();
  });
});

describePg('stock adjustment edit, company 1 pooled write-off across document batches', () => {
  test('edit then cancel: each document batch gets back exactly what was drawn from it', async () => {
    await receive(1, 'BENCH', 2, 900, 'HC-SA-2611-003');
    await receive(1, 'BENCH', 5, 950);
    const lots = await allLots(sql, 1);
    const id = await adjust(1, [line('BENCH', -5)]);
    await edit(1, id, [line('BENCH', -1)]);
    expect((await totals(sql, 1)).qty).toBe(6);
    await expectBooksAgree(sql, 1);
    await edit(1, id, [line('BENCH', -1)]);
    await cancel(1, id);
    expect(await allLots(sql, 1)).toEqual(lots);
    await expectBooksAgree(sql, 1);
  });
});

/* ── GRN warehouse change ───────────────────────────────────────────────── */

type Receipt = { item: string; qty: number; cost: number; batch: string | null };
async function postedGrn(co: Co, lines: Receipt[]): Promise<string> {
  const id = nextId();
  const w = WORLD[co];
  await sql`INSERT INTO scm.grns (id, grn_number, supplier_id, status, warehouse_id, company_id, created_by, currency, exchange_rate, posted_at)
            VALUES (${id}, ${`GRN-${seq}`}, ${w.supplier}, 'POSTED', ${w.a}, ${co}, ${USER}, 'MYR', 1, now())`;
  for (const l of lines) {
    await sql`INSERT INTO scm.grn_items (id, grn_id, company_id, material_kind, item_code, material_name, qty_received, qty_accepted, unit_price_sen)
              VALUES (${nextId()}, ${id}, ${co}, 'mfg_product', ${l.item}, 'Test goods', ${l.qty}, ${l.qty}, ${l.cost})`;
    await move(co, { movement_type: 'IN', warehouse_id: w.a, item_code: l.item, qty: l.qty, unit_cost_sen: l.cost, batch_no: l.batch, source_doc_type: 'GRN', source_doc_id: id, source_doc_no: `GRN-${seq}` });
  }
  return id;
}
const moveGrn = (co: Co, id: string, wh: string) => send(co, grns, 'PATCH', `/${id}`, { warehouseId: wh });
const grnWarehouse = async (id: string) => (await sql<Array<{ wh: string }>>`SELECT warehouse_id::text AS wh FROM scm.grns WHERE id = ${id}`)[0]!.wh;

describePg.each([1, 2] as const)('GRN warehouse change, company %i', (co) => {
  const books = () => expectBooksAgree(sql, co);
  const stock = () => onHand(sql, co, NAMES);
  const w = WORLD[co];

  test('two receipt lines at different cost move at their own cost and batch; twice, back, then cancel', async () => {
    await receive(co, 'MATT', 7, 800);
    const older = await totals(sql, co);
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: 'PO-1' }, { item: 'MATT', qty: 2, cost: 1100, batch: 'PO-2' }]);
    const before = await totals(sql, co);

    const res = await moveGrn(co, id, w.b);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await stock()).toEqual({ 'A/MATT/- @800': 7, 'B/MATT/PO-1 @1025': 3, 'B/MATT/PO-2 @1100': 2 });
    expect(await totals(sql, co)).toEqual(before);
    await books();

    const written = await movementCount(sql);
    expect((await moveGrn(co, id, w.b)).status).toBe(200);
    expect(await movementCount(sql), 'the same change again moves nothing').toBe(written);

    expect((await moveGrn(co, id, w.a)).status).toBe(200);
    expect(await stock()).toEqual({ 'A/MATT/- @800': 7, 'A/MATT/PO-1 @1025': 3, 'A/MATT/PO-2 @1100': 2 });
    expect(await totals(sql, co)).toEqual(before);
    expect((await moveGrn(co, id, w.b)).status).toBe(200);
    await books();

    const gone = await send(co, grns, 'PATCH', `/${id}/cancel`, {});
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(await stock()).toEqual({ 'A/MATT/- @800': 7 });
    expect(await totals(sql, co)).toEqual(older);
    await books();
  });

  test('two lines of one item in one batch at different cost keep both costs', async () => {
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: 'PO-1' }, { item: 'MATT', qty: 2, cost: 1100, batch: 'PO-1' }]);
    const before = await totals(sql, co);
    expect((await moveGrn(co, id, w.b)).status).toBe(200);
    expect(await stock()).toEqual({ 'B/MATT/PO-1 @1025': 3, 'B/MATT/PO-1 @1100': 2 });
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test.each([[5], [2]])('a line edited to %i after posting, then moved: the edited quantity moves', async (qty) => {
    await receive(co, 'MATT', 7, 800);
    const older = await totals(sql, co);
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: null }]);
    const [item] = await sql<Array<{ id: string }>>`SELECT id::text FROM scm.grn_items WHERE grn_id = ${id}`;
    const edited = await send(co, grns, 'PATCH', `/${id}/items/${item!.id}`, { qty, qtyReceived: qty, qtyAccepted: qty });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const before = await totals(sql, co);
    expect(before.qty).toBe(older.qty + qty);
    const res = await moveGrn(co, id, w.b);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await totals(sql, co)).toEqual(before);
    const lots = (await allLots(sql, co)).filter((l) => l.left > 0);
    expect(lots.filter((l) => l.wh === w.b).reduce((sum, l) => sum + l.left, 0)).toBe(qty);
    expect(lots.filter((l) => l.wh === w.a).reduce((sum, l) => sum + l.left, 0), 'older stock stays').toBe(7);
    await books();
  });

  test('goods shipped out of the receipt and cancelled back can be moved', async () => {
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: 'PO-1' }]);
    const before = await totals(sql, co);
    const out = await shippedDo(co, [{ item: 'MATT', qty: 2, batch: 'PO-1' }], false);
    expect((await moveGrn(co, id, w.b)).status).toBe(409);
    expect((await cancelDo(co, out)).status).toBe(200);
    const res = await moveGrn(co, id, w.b);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await stock()).toEqual({ 'B/MATT/PO-1 @1025': 3 });
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('part of the receipt used: refused though other stock could cover it, nothing written', async () => {
    await receive(co, 'MATT', 7, 800);
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: 'PO-1' }]);
    await used(co, 'MATT', 1, 'PO-1');
    const lots = await allLots(sql, co);
    const written = await movementCount(sql);
    const res = await moveGrn(co, id, w.b);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('goods_already_moved');
    expect(await movementCount(sql)).toBe(written);
    expect(await allLots(sql, co)).toEqual(lots);
    expect(await grnWarehouse(id)).toBe(w.a);
    await books();
  });

  test('a receipt whose stock cannot be traced to its own lot is refused, nothing written', async () => {
    await receive(co, 'MATT', 7, 800);
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: 'PO-1' }]);
    await sql`UPDATE scm.inventory_lots SET movement_id = NULL WHERE source_doc_id = ${id}`;
    const lots = await allLots(sql, co);
    const written = await movementCount(sql);
    const res = await moveGrn(co, id, w.b);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(await movementCount(sql)).toBe(written);
    expect(await allLots(sql, co)).toEqual(lots);
    expect(await grnWarehouse(id)).toBe(w.a);
  });

  test('a header save that fails puts both lots back exactly, and a later move still works', async () => {
    await receive(co, 'MATT', 7, 800);
    const id = await postedGrn(co, [{ item: 'MATT', qty: 3, cost: 1025, batch: 'PO-1' }, { item: 'MATT', qty: 2, cost: 1100, batch: 'PO-2' }]);
    const before = await totals(sql, co);
    const stockBefore = await stock();
    await sql.unsafe(`CREATE OR REPLACE FUNCTION scm.test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'header refused'; END $$;
      CREATE TRIGGER test_refuse BEFORE UPDATE ON scm.grns FOR EACH ROW EXECUTE FUNCTION scm.test_refuse()`);
    try {
      const res = await moveGrn(co, id, w.b);
      expect(res.status, JSON.stringify(res.body)).toBe(500);
      expect(res.body.error).toBe('update_failed');
    } finally {
      await sql.unsafe('DROP TRIGGER test_refuse ON scm.grns');
    }
    expect(await stock()).toEqual(stockBefore);
    expect(await totals(sql, co)).toEqual(before);
    expect(await grnWarehouse(id)).toBe(w.a);
    await books();
    expect((await moveGrn(co, id, w.b)).status).toBe(200);
    expect(await stock()).toEqual({ 'A/MATT/- @800': 7, 'B/MATT/PO-1 @1025': 3, 'B/MATT/PO-2 @1100': 2 });
    await books();
  });
});

/* ── Delivery order cancel, fallback ────────────────────────────────────── */

async function shippedDo(co: Co, outs: Array<{ item: string; qty: number; batch?: string | null; seq?: number; wh?: string }>, dropship: boolean): Promise<string> {
  const id = nextId();
  const no = `DO-${seq}`;
  await sql`INSERT INTO scm.delivery_orders (id, do_number, debtor_name, status, warehouse_id, company_id, created_by, is_dropship)
            VALUES (${id}, ${no}, 'Test customer', 'DISPATCHED', ${WORLD[co].a}, ${co}, ${USER}, ${dropship})`;
  for (const o of outs) {
    await move(co, { movement_type: 'OUT', warehouse_id: o.wh ?? WORLD[co].a, item_code: o.item, qty: o.qty, batch_no: o.batch ?? null, correction_seq: o.seq ?? null, source_doc_type: 'DO', source_doc_id: id, source_doc_no: no });
  }
  return id;
}
const cancelDo = (co: Co, id: string, env?: Record<string, unknown>) =>
  send(co, deliveryOrdersMfg, 'PATCH', `/${id}/status`, { status: 'CANCELLED' }, env);
const doStatus = async (id: string) => (await sql<Array<{ s: string }>>`SELECT status::text AS s FROM scm.delivery_orders WHERE id = ${id}`)[0]!.s;
/** Make the per-document SQL reversal unavailable, so the route must take the fallback. */
async function withoutReverseFn<T>(run: () => Promise<T>): Promise<T> {
  await sql`ALTER FUNCTION scm.fn_reverse_do_out(uuid, uuid, boolean) RENAME TO fn_reverse_do_out_off`;
  try { return await run(); }
  finally { await sql`ALTER FUNCTION scm.fn_reverse_do_out_off(uuid, uuid, boolean) RENAME TO fn_reverse_do_out`; }
}
async function seedDoStock(co: Co) {
  await receive(co, 'SOFA', 2, 1000, 'DYE-1');
  await receive(co, 'SOFA', 3, 1300, 'DYE-2');
  await receive(co, 'CHAIR', 3, 100);
  await receive(co, 'CHAIR', 4, 130);
}

describePg.each([1, 2] as const)('delivery order cancel fallback, company %i', (co) => {
  const books = () => expectBooksAgree(sql, co);

  test.each([['atomic'], ['two-step']])('without the per-document function (%s): whole and part lots go back exactly', async (mode) => {
    await seedDoStock(co);
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await shippedDo(co, [{ item: 'SOFA', qty: 1, batch: 'DYE-2' }, { item: 'CHAIR', qty: 5 }], false);
    expect(await totals(sql, co)).toEqual({ qty: before.qty - 6, value: before.value - 1300 - 300 - 260 });

    await withoutReverseFn(async () => {
      const res = await cancelDo(co, id, { DO_SHIP_MODE: mode });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.movementErrors).toBeUndefined();
    });
    expect(await doStatus(id)).toBe('CANCELLED');
    expect((await allLots(sql, co)).filter((l) => l.received > 0 && l.left > 0)).toEqual(lots);
    expect(await totals(sql, co)).toEqual(before);
    await books();

    const written = await movementCount(sql);
    await withoutReverseFn(() => cancelDo(co, id));
    expect((await cancelDo(co, id)).status, 'cancel again').toBe(200);
    const back = await send(co, deliveryOrdersMfg, 'PATCH', `/${id}/status`, { status: 'LOADED' });
    expect(back.status, 'a cancelled delivery order cannot be reopened').toBe(409);
    expect(await movementCount(sql), 'neither writes stock').toBe(written);
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('one item from two batches and two warehouses: each goes back where it came from', async () => {
    await seedDoStock(co);
    await receive(co, 'CHAIR', 2, 170, null, WORLD[co].b);
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await shippedDo(co, [{ item: 'SOFA', qty: 2, batch: 'DYE-1' }, { item: 'SOFA', qty: 1, batch: 'DYE-2', seq: 1 },
      { item: 'CHAIR', qty: 7 }, { item: 'CHAIR', qty: 1, wh: WORLD[co].b, seq: 1 }], false);
    await withoutReverseFn(async () => {
      const res = await cancelDo(co, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect((await allLots(sql, co)).filter((l) => l.left > 0)).toEqual(lots);
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('shipped beyond stock: the cancel brings quantity and value back to where they were', async () => {
    await seedDoStock(co);
    const before = await totals(sql, co);
    const id = await shippedDo(co, [{ item: 'CHAIR', qty: 9 }], false);
    await withoutReverseFn(async () => {
      const res = await cancelDo(co, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('drop-ship: the plain lines take the fallback beside the batched SQL reversal', async () => {
    await seedDoStock(co);
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await shippedDo(co, [{ item: 'SOFA', qty: 2, batch: 'DYE-1' }, { item: 'CHAIR', qty: 4 }], true);
    const res = await cancelDo(co, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await allLots(sql, co)).filter((l) => l.left > 0)).toEqual(lots);
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('drop-ship whose SQL reversal fails: every line goes back through the fallback in the same transaction', async () => {
    await seedDoStock(co);
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await shippedDo(co, [{ item: 'SOFA', qty: 2, batch: 'DYE-1' }, { item: 'CHAIR', qty: 4 }], true);
    await withoutReverseFn(async () => {
      const res = await cancelDo(co, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect((await allLots(sql, co)).filter((l) => l.left > 0)).toEqual(lots);
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('a line already part-returned by an edit: cancel returns only the rest', async () => {
    await seedDoStock(co);
    const before = await totals(sql, co);
    const lots = await allLots(sql, co);
    const id = await shippedDo(co, [{ item: 'CHAIR', qty: 5 }], false);
    const part = await returnDoUnitsAtCost(restClient(sql), id, [{ warehouse_id: WORLD[co].a, item_code: 'CHAIR', variant_key: '', batch_no: null, qty: 2, correction_seq: 1 }], USER, 'edit');
    expect(part.failed).toEqual([]);
    await withoutReverseFn(async () => {
      const res = await cancelDo(co, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect((await allLots(sql, co)).filter((l) => l.left > 0)).toEqual(lots);
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });

  test('one bucket that cannot be returned rolls the whole cancel back: nothing written', async () => {
    await seedDoStock(co);
    const id = await shippedDo(co, [{ item: 'CHAIR', qty: 5 }, { item: 'SOFA', qty: 1, batch: 'DYE-1' }], false);
    const lots = await allLots(sql, co);
    const written = await movementCount(sql);
    await sql.unsafe(`CREATE OR REPLACE FUNCTION scm.test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.item_code = 'SOFA' THEN RAISE EXCEPTION 'lot locked'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_refuse BEFORE INSERT ON scm.inventory_movements FOR EACH ROW EXECUTE FUNCTION scm.test_refuse()`);
    try {
      const res = await withoutReverseFn(() => cancelDo(co, id));
      expect(res.status, JSON.stringify(res.body)).toBe(503);
    } finally {
      await sql.unsafe('DROP TRIGGER test_refuse ON scm.inventory_movements');
    }
    expect(await doStatus(id)).toBe('DISPATCHED');
    expect(await movementCount(sql)).toBe(written);
    expect(await allLots(sql, co)).toEqual(lots);
    await books();
  });

  test('returned by the fallback, reopened to draft, shipped and returned again', async () => {
    await seedDoStock(co);
    const before = await totals(sql, co);
    const id = await shippedDo(co, [{ item: 'CHAIR', qty: 5 }], false);
    await withoutReverseFn(async () => {
      expect(await reverseInventoryForDo(restClient(sql), id, USER)).toEqual([]);
    });
    expect(await retireDoStockCycle(restClient(sql), id)).toBeNull();
    expect(await totals(sql, co)).toEqual(before);
    await move(co, { movement_type: 'OUT', warehouse_id: WORLD[co].a, item_code: 'CHAIR', qty: 5, source_doc_type: 'DO', source_doc_id: id, source_doc_no: 'AGAIN' });
    expect(await totals(sql, co)).toEqual({ qty: before.qty - 5, value: before.value - 560 });
    await withoutReverseFn(async () => {
      expect(await reverseInventoryForDo(restClient(sql), id, USER)).toEqual([]);
    });
    expect(await totals(sql, co)).toEqual(before);
    await books();
  });
});
