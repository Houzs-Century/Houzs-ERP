import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { pgTransactionSupabase } from '../src/scm/lib/pg-supabase-transaction';
import { reverseMovementsCore, writeMovements } from '../src/scm/lib/inventory-movements';
import { withReversalRefs, type PairableRow } from '../src/scm/lib/reversal-pairing';

/* Symptom: cancelling a stock document did not put the units back the way they came. A reversed stock-out
 *   re-opened ONE new lot at the average cost (two batches came back as one blended lot; integer division lost
 *   sen) instead of refilling its lots; a reversed receipt drained the OLDEST lot of the item instead of the lot
 *   the receipt created.
 * Cause: the FIFO trigger (20261123T0100) minted an averaged lot for a named reversing IN and ignored the name
 *   on a reversing OUT; most cancel paths named nothing.
 * Fix (*_scm_exact_cancel_reversal.sql + lib/reversal-pairing.ts): every reversal names what it undoes; the
 *   trigger refills exactly the consumed lots / empties exactly the created lot.
 *
 * Every document type below runs create -> cancel against the live FIFO functions (0307 consumers, the
 * 20261201T1700 transfer, this trigger) and asserts each lot is back to its exact qty, cost and batch, the
 * balance equals the lots, no lot was minted by the cancel, and no older lot was touched. Real postgres:16
 * (`backend-postgres` -> `npm run test:pg`); skipped without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function fileEndingWith(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.length}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

/** The first CREATE OR REPLACE FUNCTION block of that name (a commented REVERSAL copy is skipped). */
function functionBlock(sqlText: string, name: string): string {
  const m = new RegExp(`^CREATE OR REPLACE FUNCTION scm\\.${name}\\(`, 'm').exec(sqlText);
  if (!m) throw new Error(`${name} not found`);
  const open = sqlText.indexOf('$function$', m.index);
  const close = sqlText.indexOf('$function$;', open + 10);
  return sqlText.slice(m.index, close + '$function$;'.length);
}

const WH = '11111111-1111-1111-1111-111111111111';
const WH2 = '22222222-2222-2222-2222-222222222222';
const REPAIR_WH = '33333333-3333-3333-3333-333333333333';
const DOC = '44444444-4444-4444-4444-444444444444';
const OLD = '55555555-5555-5555-5555-555555555555';
const ITEM = 'SOFA-3S';
let admin: Sql;

async function resetFixture(sql: Sql): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG tests refuse a non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG tests require the disposable houzs_test database');
  await sql.unsafe(`
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP TABLE IF EXISTS scm.inventory_lot_consumptions CASCADE;
    DROP TABLE IF EXISTS scm.inventory_lots CASCADE;
    DROP TABLE IF EXISTS scm.inventory_movements CASCADE;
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
      source_doc_type text, source_doc_id uuid, source_doc_no text, movement_id uuid, created_by uuid,
      consumed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
  `);
  const live = await fileEndingWith('0307_item_code_unify.sql');
  await sql.unsafe(functionBlock(live, 'fn_consume_fifo'));
  await sql.unsafe(functionBlock(live, 'fn_consume_fifo_batch'));
  await sql.unsafe(await fileEndingWith('_scm_reversed_short_out_lot_qty.sql'));
  await sql.unsafe(await fileEndingWith('_scm_stock_transfer_per_lot.sql'));
  await sql.unsafe(await fileEndingWith('_scm_exact_cancel_reversal.sql'));
  await sql.unsafe(`CREATE TRIGGER trg_inventory_movement_fifo AFTER INSERT ON scm.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION scm.fn_inventory_movement_fifo()`);
}

type Mov = {
  movement_type: 'IN' | 'OUT' | 'ADJUSTMENT'; qty: number; warehouse?: string; cost?: number; batch?: string | null;
  docType: string; docId?: string; reverses?: string | null;
};
async function move(sql: Sql, m: Mov): Promise<string> {
  const [r] = await sql<{ id: string }[]>`
    INSERT INTO scm.inventory_movements (movement_type, warehouse_id, item_code, qty, unit_cost_sen, batch_no, source_doc_type, source_doc_id, source_doc_no, reverses_movement_id)
    VALUES (${m.movement_type}, ${m.warehouse ?? WH}, ${ITEM}, ${m.qty}, ${m.cost ?? null}, ${m.batch ?? null}, ${m.docType}, ${m.docId ?? DOC}, 'DOC-1', ${m.reverses ?? null})
    RETURNING id`;
  return r!.id;
}
/** An older, unrelated receipt that must never be touched by any cancel. */
const receiveOld = (sql: Sql, qty: number, cost: number, batch: string | null, warehouse = WH) =>
  move(sql, { movement_type: 'IN', qty, cost, batch, docType: 'GRN', docId: OLD, warehouse });

type Lot = { id: string; warehouse_id: string; batch_no: string | null; unit_cost_sen: number; qty_received: number; qty_remaining: number; received_at: string };
const lots = (sql: Sql) => sql<Lot[]>`
  SELECT id, warehouse_id, batch_no, unit_cost_sen, qty_received, qty_remaining, received_at::text AS received_at
    FROM scm.inventory_lots ORDER BY received_at, id`;

async function balanceVsLots(sql: Sql): Promise<Array<{ wh: string; balance: number; lots: number }>> {
  return sql<Array<{ wh: string; balance: number; lots: number }>>`
    SELECT w.wh::text AS wh,
           (SELECT coalesce(sum(CASE WHEN movement_type = 'OUT' THEN -qty ELSE qty END), 0)::int FROM scm.inventory_movements WHERE warehouse_id = w.wh) AS balance,
           (SELECT coalesce(sum(qty_remaining), 0)::int FROM scm.inventory_lots WHERE warehouse_id = w.wh) AS lots
      FROM (SELECT DISTINCT warehouse_id AS wh FROM scm.inventory_movements) w ORDER BY 1`;
}

/** The cancel as the routes write it: the reversing rows, named by withReversalRefs, through writeMovements. */
async function cancelWith(sql: Sql, rows: Array<PairableRow & { unit_cost_sen?: number }>, docTypes: string[], docId = DOC): Promise<void> {
  await sql.begin(async (tx) => {
    const sb = pgTransactionSupabase(tx);
    const paired = await withReversalRefs(sb, rows, { sourceDocTypes: docTypes, docId, companyId: 1 });
    if (!paired.ok) throw new Error(paired.reason);
    for (const r of paired.rows) {
      const res = await writeMovements(sb, [{ ...r, item_code: ITEM, source_doc_type: 'ADJUSTMENT', source_doc_id: docId, source_doc_no: 'DOC-1' }] as never, 1);
      if (!res.ok) throw new Error(res.reason);
    }
  });
}
const reverseCore = (sql: Sql, docType: string) =>
  sql.begin((tx) => reverseMovementsCore(pgTransactionSupabase(tx), docType, DOC, null));

/** Every lot that existed before the document is back exactly; the document's own lots are empty; nothing new. */
async function expectExactlyBack(sql: Sql, before: Lot[], docLotIds: Set<string>): Promise<void> {
  const after = await lots(sql);
  const known = new Set([...before.map((l) => l.id), ...docLotIds]);
  expect(after.filter((l) => !known.has(l.id)), 'the cancel minted a lot').toEqual([]);
  expect(after.filter((l) => !docLotIds.has(l.id))).toEqual(before);
  expect(after.filter((l) => docLotIds.has(l.id)).map((l) => l.qty_remaining)).toEqual([...docLotIds].map(() => 0));
  for (const b of await balanceVsLots(sql)) expect(b.balance, `balance = lots at ${b.wh}`).toBe(b.lots);
  /* the document's own stock-outs no longer claim any lot: their units went back */
  const [c] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM scm.inventory_lot_consumptions c JOIN scm.inventory_movements m ON m.id = c.movement_id
     WHERE m.source_doc_id = ${DOC} AND m.reverses_movement_id IS NULL`;
  expect(c!.n, 'the document still claims consumptions').toBe(0);
}
const lotIdsOf = async (sql: Sql, ids: string[]) =>
  new Set((await sql<{ id: string }[]>`SELECT id FROM scm.inventory_lots WHERE movement_id IN ${sql(ids)}`).map((r) => r.id));

describePg('cancel puts every unit back exactly the way it came', () => {
  beforeAll(() => { admin = postgres(url, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end(); });
  beforeEach(async () => { await resetFixture(admin); });

  test('GRN cancel empties the receipt\'s own lot, never the older lot of the same PO batch', async () => {
    await receiveOld(admin, 4, 900, 'PO-1');
    const before = await lots(admin);
    const inId = await move(admin, { movement_type: 'IN', qty: 3, cost: 1000, batch: 'PO-1', docType: 'GRN' });
    await cancelWith(admin, [{ movement_type: 'OUT', warehouse_id: WH, item_code: ITEM, variant_key: '', batch_no: 'PO-1', qty: 3 }], ['GRN']);
    await expectExactlyBack(admin, before, await lotIdsOf(admin, [inId]));
  });

  test('GRN qty cut then cancel: each step takes from the receipt\'s lot', async () => {
    await receiveOld(admin, 4, 900, null);
    const before = await lots(admin);
    const inId = await move(admin, { movement_type: 'IN', qty: 5, cost: 1000, docType: 'GRN' });
    await cancelWith(admin, [{ movement_type: 'OUT', warehouse_id: WH, item_code: ITEM, qty: 2 }], ['GRN', 'ADJUSTMENT']);
    expect((await lots(admin)).map((l) => l.qty_remaining)).toEqual([4, 3]);
    await cancelWith(admin, [{ movement_type: 'OUT', warehouse_id: WH, item_code: ITEM, qty: 3 }], ['GRN', 'ADJUSTMENT']);
    await expectExactlyBack(admin, before, await lotIdsOf(admin, [inId]));
  });

  test('delivery return cancel: batched IN and unbatched +ADJUSTMENT both come back out of their own lots', async () => {
    await receiveOld(admin, 2, 700, 'B1');
    await receiveOld(admin, 2, 700, null);
    const before = await lots(admin);
    const a = await move(admin, { movement_type: 'IN', qty: 1, cost: 650, batch: 'B1', docType: 'DR' });
    const b = await move(admin, { movement_type: 'ADJUSTMENT', qty: 2, cost: 640, docType: 'DR' });
    await cancelWith(admin, [
      { movement_type: 'OUT', warehouse_id: WH, item_code: ITEM, batch_no: 'B1', qty: 1 },
      { movement_type: 'ADJUSTMENT', warehouse_id: WH, item_code: ITEM, qty: -2 },
    ], ['DR', 'ADJUSTMENT']);
    await expectExactlyBack(admin, before, await lotIdsOf(admin, [a, b]));
  });

  test('purchase return (credit) cancel refills both lots at their own cost and batch; no averaged lot, no lost sen', async () => {
    await receiveOld(admin, 1, 1000, 'B1');
    await receiveOld(admin, 2, 1001, 'B2');
    const before = await lots(admin);
    await move(admin, { movement_type: 'OUT', qty: 3, docType: 'PURCHASE_RETURN' });
    expect((await lots(admin)).every((l) => l.qty_remaining === 0)).toBe(true);
    const rev = await reverseCore(admin, 'PURCHASE_RETURN');
    expect(rev).toMatchObject({ ok: true, failed: 0, reversed: 1 });
    await expectExactlyBack(admin, before, new Set());
    const [inRow] = await admin<{ total: number }[]>`SELECT total_cost_sen AS total FROM scm.inventory_movements WHERE reverses_movement_id IS NOT NULL`;
    expect(inRow!.total).toBe(1000 + 2 * 1001);
  });

  test('REPAIR purchase return cancel: both legs back, the repair lots emptied, the source lots refilled', async () => {
    await receiveOld(admin, 2, 1000, 'PO-1');
    await receiveOld(admin, 1, 1500, 'PO-2');
    const before = await lots(admin);
    const out = await move(admin, { movement_type: 'OUT', qty: 3, docType: 'PURCHASE_RETURN' });
    /* the repair leg as repairInsAtConsumedCost writes it: one IN per consumed cost into the repair warehouse */
    const cons = await admin<{ unit_cost_sen: number; qty: number }[]>`
      SELECT unit_cost_sen, sum(qty_consumed)::int AS qty FROM scm.inventory_lot_consumptions WHERE movement_id = ${out} GROUP BY 1 ORDER BY 1`;
    const repairIns: string[] = [];
    for (const c of cons) repairIns.push(await move(admin, { movement_type: 'IN', qty: c.qty, cost: c.unit_cost_sen, warehouse: REPAIR_WH, docType: 'PURCHASE_RETURN' }));
    const rev = await reverseCore(admin, 'PURCHASE_RETURN');
    expect(rev).toMatchObject({ ok: true, failed: 0 });
    await expectExactlyBack(admin, before, await lotIdsOf(admin, repairIns));
  });

  test('two-batch stock transfer cancel: source lots refilled per batch and cost, destination lots emptied', async () => {
    await receiveOld(admin, 2, 1000, 'B1');
    await receiveOld(admin, 3, 1500, 'B2');
    await receiveOld(admin, 4, 800, 'B1', WH2);
    const before = await lots(admin);
    const lines = [{ item_code: ITEM, product_name: 'Sofa', variant_key: '', qty: 5 }];
    await admin`SELECT scm.fn_stock_transfer_apply(${WH}::uuid, ${WH2}::uuid, ${DOC}::uuid, 'ST-1', 1::bigint, NULL::uuid, ${admin.json(lines)}::jsonb)`;
    const dstIns = (await admin<{ id: string }[]>`SELECT id FROM scm.inventory_movements WHERE source_doc_id = ${DOC} AND movement_type = 'IN'`).map((r) => r.id);
    expect(dstIns).toHaveLength(2);
    const rev = await reverseCore(admin, 'STOCK_TRANSFER');
    expect(rev).toMatchObject({ ok: true, failed: 0, reversed: 3 });
    await expectExactlyBack(admin, before, await lotIdsOf(admin, dstIns));
  });

  test('consignment note cancel refills the lots the ship-out drew; consignment return cancel empties the return\'s lot', async () => {
    await receiveOld(admin, 2, 1000, 'B1');
    await receiveOld(admin, 2, 1200, 'B2');
    const before = await lots(admin);
    await move(admin, { movement_type: 'OUT', qty: 3, docType: 'CS_DO' });
    await cancelWith(admin, [{ movement_type: 'IN', warehouse_id: WH, item_code: ITEM, qty: 3, unit_cost_sen: 1067 }], ['CS_DO', 'STOCK_TRANSFER']);
    await expectExactlyBack(admin, before, new Set());

    await resetFixture(admin);
    await receiveOld(admin, 2, 1000, null);
    const before2 = await lots(admin);
    const ret = await move(admin, { movement_type: 'IN', qty: 1, cost: 1100, docType: 'CS_DR' });
    await cancelWith(admin, [{ movement_type: 'OUT', warehouse_id: WH, item_code: ITEM, qty: 1 }], ['CS_DR', 'STOCK_TRANSFER']);
    await expectExactlyBack(admin, before2, await lotIdsOf(admin, [ret]));
  });

  test('purchase consignment receive cancel and purchase consignment return cancel', async () => {
    await receiveOld(admin, 3, 500, 'PCO-1');
    const before = await lots(admin);
    const rcv = await move(admin, { movement_type: 'IN', qty: 2, cost: 520, batch: 'PCO-1', docType: 'PC_RECEIVE' });
    await cancelWith(admin, [{ movement_type: 'OUT', warehouse_id: WH, item_code: ITEM, batch_no: 'PCO-1', qty: 2 }], ['PC_RECEIVE', 'STOCK_TRANSFER']);
    await expectExactlyBack(admin, before, await lotIdsOf(admin, [rcv]));

    await resetFixture(admin);
    await receiveOld(admin, 1, 500, 'PCO-1');
    await receiveOld(admin, 1, 530, 'PCO-1');
    const before2 = await lots(admin);
    await move(admin, { movement_type: 'OUT', qty: 2, batch: 'PCO-1', docType: 'PC_RETURN' });
    await cancelWith(admin, [{ movement_type: 'IN', warehouse_id: WH, item_code: ITEM, batch_no: 'PCO-1', qty: 2, unit_cost_sen: 515 }], ['PC_RETURN', 'STOCK_TRANSFER']);
    await expectExactlyBack(admin, before2, new Set());
  });

  test('stock take reverse: a found variance leaves its own lot, a write-off goes back into the lots it drew', async () => {
    await receiveOld(admin, 2, 1000, null);
    await receiveOld(admin, 2, 1300, null);
    const before = await lots(admin);
    const found = await move(admin, { movement_type: 'ADJUSTMENT', qty: 1, cost: 1100, docType: 'STOCK_TAKE' });
    const lost = await move(admin, { movement_type: 'ADJUSTMENT', qty: -3, docType: 'STOCK_TAKE' });
    /* reverseStockTakeHandler: one -m.qty ADJUSTMENT per take movement, naming it */
    await move(admin, { movement_type: 'ADJUSTMENT', qty: 3, docType: 'STOCK_TAKE', reverses: lost });
    await move(admin, { movement_type: 'ADJUSTMENT', qty: -1, docType: 'STOCK_TAKE', reverses: found });
    await expectExactlyBack(admin, before, await lotIdsOf(admin, [found]));
  });

  test('POS void: the sale comes back into its lots, the exchange-return leaves its own lot', async () => {
    await receiveOld(admin, 2, 1000, null);
    await receiveOld(admin, 1, 1400, null);
    const before = await lots(admin);
    const sale = await move(admin, { movement_type: 'OUT', qty: 3, docType: 'POS_SALE' });
    const exch = await move(admin, { movement_type: 'IN', qty: 1, cost: 1400, docType: 'POS_RETURN' });
    await move(admin, { movement_type: 'IN', qty: 3, cost: 1400, docType: 'POS_VOID', reverses: sale });
    await move(admin, { movement_type: 'OUT', qty: 1, docType: 'POS_VOID', reverses: exch });
    await expectExactlyBack(admin, before, await lotIdsOf(admin, [exch]));
  });

  test('a part reversal gives back to the newest lot it drew first, and only once', async () => {
    await receiveOld(admin, 2, 1000, null);
    await receiveOld(admin, 2, 1200, null);
    const out = await move(admin, { movement_type: 'OUT', qty: 4, docType: 'PURCHASE_RETURN' });
    await move(admin, { movement_type: 'IN', qty: 1, docType: 'PURCHASE_RETURN', reverses: out });
    expect((await lots(admin)).map((l) => [l.unit_cost_sen, l.qty_remaining])).toEqual([[1000, 0], [1200, 1]]);
    const rev = await reverseCore(admin, 'PURCHASE_RETURN');
    expect(rev).toMatchObject({ ok: true, reversed: 1 });
    expect((await lots(admin)).map((l) => [l.unit_cost_sen, l.qty_remaining])).toEqual([[1000, 2], [1200, 2]]);
    for (const b of await balanceVsLots(admin)) expect(b.balance).toBe(b.lots);
  });

  test('a reversal named across warehouses keeps the old behaviour (one lot at the consumed average)', async () => {
    await receiveOld(admin, 1, 1000, null);
    await receiveOld(admin, 1, 1200, null);
    const out = await move(admin, { movement_type: 'OUT', qty: 2, docType: 'CS_DO' });
    await move(admin, { movement_type: 'IN', qty: 2, warehouse: WH2, docType: 'CS_DR', reverses: out });
    expect((await lots(admin)).filter((l) => l.warehouse_id === WH2).map((l) => [l.qty_remaining, l.unit_cost_sen])).toEqual([[2, 1100]]);
  });

  test('a named OUT whose own lot was already drawn on falls back to FIFO for the residual (the guard refuses this first)', async () => {
    await receiveOld(admin, 5, 900, null);
    const inId = await move(admin, { movement_type: 'IN', qty: 2, cost: 1000, docType: 'GRN' });
    await move(admin, { movement_type: 'OUT', qty: 6, docType: 'DO', docId: OLD });
    const rev = await move(admin, { movement_type: 'OUT', qty: 2, docType: 'GRN', reverses: inId });
    expect((await lots(admin)).map((l) => l.qty_remaining)).toEqual([0, 0]);
    const took = await admin<{ qty: number }[]>`
      SELECT c.qty_consumed AS qty FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE c.movement_id = ${rev} AND l.movement_id = ${inId}`;
    expect(took.map((t) => t.qty)).toEqual([1]);
  });
});
