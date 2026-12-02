/* Cancel means it goes back exactly the way it came (owner ruling 2026-12-01).
 *
 * Symptom: cancelling a stock document re-opened its units as ONE new lot at the average cost (two batches came
 *   back as one blended lot, rounding lost sen), and cancelling a receipt drained the OLDEST lot of the item
 *   instead of the lot the receipt created. A GRN cancel let itself through when its check could not read
 *   stock, and could be cancelled under a live REPAIR return.
 * Cause: only an IN undoing a non-DO OUT named what it undid, and the FIFO trigger then minted an averaged lot;
 *   every other reversal (GRN, DR, consignment, PC, stock take, POS exchange void) named nothing.
 * Fix: every reversal names the movement it undoes (reversal-pairing.ts); the FIFO trigger (20261201T2100) refills
 *   the exact lots / empties the exact lot. The trigger half runs on real Postgres in
 *   tests-pg/exactCancelReversal.pg.test.ts. */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { pairReversalRows, type DocMove } from '../src/scm/lib/reversal-pairing';
import { reverseMovementsCore } from '../src/scm/lib/inventory-movements';
import { reverseWouldGoNegative, shortOwnLots } from '../src/scm/lib/stock-reverse-guard';
import { grnHasDownstream } from '../src/scm/lib/downstream-lock';
import { voidMovementsFor, type IncomingSale } from '../src/routes/lib/pos-sync';
import { cancelGrnCommand } from '../src/scm/routes/grns';
import { patchConsignmentReturnStatusHandler } from '../src/scm/routes/consignment-returns';
import { reverseStockTakeHandler } from '../src/scm/routes/stock-takes';

const dm = (o: Partial<DocMove> & { id: string }): DocMove => ({
  movement_type: 'IN', warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: null, qty: 1,
  created_at: '2026-11-01T00:00:00Z', reverses_movement_id: null, ...o,
});

describe('pairReversalRows: each reversing row names what it undoes', () => {
  test('an OUT taking back a receipt is split across that receipt\'s INs, newest first', () => {
    const rows = pairReversalRows(
      [{ movement_type: 'OUT', warehouse_id: 'w', item_code: 'SOFA', variant_key: '', qty: 5 }],
      [dm({ id: 'in-old', qty: 2, created_at: '2026-11-01T00:00:00Z' }), dm({ id: 'in-new', qty: 4, created_at: '2026-11-02T00:00:00Z' })],
    );
    expect(rows.map((r) => [r.qty, r.reverses_movement_id])).toEqual([[4, 'in-new'], [1, 'in-old']]);
  });

  test('units already named by an earlier reversal are not named twice; what nothing accounts for stays unnamed', () => {
    const rows = pairReversalRows(
      [{ movement_type: 'OUT', warehouse_id: 'w', item_code: 'SOFA', variant_key: '', qty: 4 }],
      [dm({ id: 'in-1', qty: 3 }), dm({ id: 'cut-1', movement_type: 'OUT', qty: 1, reverses_movement_id: 'in-1', created_at: '2026-11-03T00:00:00Z' })],
    );
    expect(rows.map((r) => [r.qty, r.reverses_movement_id ?? null])).toEqual([[2, 'in-1'], [2, null]]);
  });

  test('a deleted line names the receipt whose units match it exactly, even when another is newer', () => {
    const rows = pairReversalRows(
      [{ movement_type: 'OUT', warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'PO-1', qty: 2 }],
      [dm({ id: 'line-a', qty: 2, batch_no: 'PO-1' }), dm({ id: 'line-b', qty: 5, batch_no: 'PO-1', created_at: '2026-11-04T00:00:00Z' })],
    );
    expect(rows).toEqual([expect.objectContaining({ qty: 2, reverses_movement_id: 'line-a' })]);
  });

  test('another batch, warehouse or variant is never named; an unbatched row may name a batched receipt of its bucket', () => {
    const moves = [dm({ id: 'b2', batch_no: 'B2', qty: 3 }), dm({ id: 'other-wh', warehouse_id: 'w2', qty: 3 })];
    expect(pairReversalRows([{ movement_type: 'OUT', warehouse_id: 'w', item_code: 'SOFA', batch_no: 'B1', qty: 1 }], moves)[0]!.reverses_movement_id).toBeUndefined();
    expect(pairReversalRows([{ movement_type: 'OUT', warehouse_id: 'w', item_code: 'SOFA', batch_no: null, qty: 1 }], moves)[0]!.reverses_movement_id).toBe('b2');
  });

  test('a negative adjustment keeps its sign; a refill IN names the OUT it undoes; a row already named is left alone', () => {
    const moves = [dm({ id: 'adj+', movement_type: 'ADJUSTMENT', qty: 3 }), dm({ id: 'out-1', movement_type: 'OUT', qty: 2 })];
    expect(pairReversalRows([{ movement_type: 'ADJUSTMENT', warehouse_id: 'w', item_code: 'SOFA', qty: -3 }], moves))
      .toEqual([expect.objectContaining({ qty: -3, reverses_movement_id: 'adj+' })]);
    expect(pairReversalRows([{ movement_type: 'IN', warehouse_id: 'w', item_code: 'SOFA', qty: 2 }], moves))
      .toEqual([expect.objectContaining({ qty: 2, reverses_movement_id: 'out-1' })]);
    expect(pairReversalRows([{ movement_type: 'IN', warehouse_id: 'w', item_code: 'SOFA', qty: 2, reverses_movement_id: 'cs-do-out' }], moves))
      .toEqual([expect.objectContaining({ qty: 2, reverses_movement_id: 'cs-do-out' })]);
  });
});

const mv = (o: Partial<Row>): Row => ({
  company_id: 1, variant_key: '', batch_no: null, product_name: 'Sofa', unit_cost_sen: 0, source_doc_no: 'ST-1',
  created_at: '2026-11-01T00:00:00Z', reverses_movement_id: null, ...o,
});

describe('reverseMovementsCore (purchase return / stock transfer cancel)', () => {
  test('names the OUT it refills AND the IN it empties; a two-batch destination comes back per batch', async () => {
    const sb = fakeSb({
      inventory_movements: [
        mv({ id: 'out', movement_type: 'OUT', warehouse_id: 'src', item_code: 'SOFA', qty: 5, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1' }),
        mv({ id: 'in-b1', movement_type: 'IN', warehouse_id: 'dst', item_code: 'SOFA', qty: 2, batch_no: 'B1', unit_cost_sen: 1000, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1' }),
        mv({ id: 'in-b2', movement_type: 'IN', warehouse_id: 'dst', item_code: 'SOFA', qty: 3, batch_no: 'B2', unit_cost_sen: 1500, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1' }),
      ],
    });
    const r = await reverseMovementsCore(sb as never, 'STOCK_TRANSFER', 'st-1', null);
    expect(r).toMatchObject({ ok: true, reversed: 3, failed: 0 });
    const written = (sb.tables.inventory_movements as Row[]).slice(3);
    expect(written.map((w) => [w.movement_type, w.warehouse_id, w.batch_no ?? null, w.qty, w.reverses_movement_id]).sort()).toEqual([
      ['IN', 'src', null, 5, 'out'],
      ['OUT', 'dst', 'B1', 2, 'in-b1'],
      ['OUT', 'dst', 'B2', 3, 'in-b2'],
    ]);
    const again = await reverseMovementsCore(sb as never, 'STOCK_TRANSFER', 'st-1', null);
    expect(again).toMatchObject({ ok: true, reversed: 0 });
  });

  test('after an edit (reversed, re-posted) the cancel names the LIVE OUT, never the one already refilled', async () => {
    const sb = fakeSb({
      inventory_movements: [
        mv({ id: 'out-1', movement_type: 'OUT', warehouse_id: 'w', item_code: 'A', qty: 2, source_doc_type: 'PURCHASE_RETURN', source_doc_id: 'pr-1' }),
        mv({ id: 'rev-1', movement_type: 'IN', warehouse_id: 'w', item_code: 'A', qty: 2, reverses_movement_id: 'out-1', source_doc_type: 'PURCHASE_RETURN', source_doc_id: 'pr-1', created_at: '2026-11-02T00:00:00Z' }),
        mv({ id: 'out-2', movement_type: 'OUT', warehouse_id: 'w', item_code: 'A', qty: 3, source_doc_type: 'PURCHASE_RETURN', source_doc_id: 'pr-1', created_at: '2026-11-03T00:00:00Z' }),
      ],
    });
    await reverseMovementsCore(sb as never, 'PURCHASE_RETURN', 'pr-1', null);
    expect((sb.tables.inventory_movements as Row[]).slice(3)).toEqual([expect.objectContaining({ movement_type: 'IN', qty: 3, reverses_movement_id: 'out-2' })]);
  });
});

describe('the "goods already moved on" guard checks the lot this document created', () => {
  const need = { warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'PO-1', need: 2, since: null };
  test('own lot drawn on: short, even though another receipt holds the same batch', () => {
    expect(shortOwnLots([need], [{ movement_id: 'in-1', warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'PO-1', qty_remaining: 1 }]))
      .toEqual([expect.objectContaining({ need: 2, have: 1 })]);
    expect(shortOwnLots([need], [{ movement_id: 'in-1', warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'PO-1', qty_remaining: 2 }])).toEqual([]);
    /* no lot of its own in the bucket (an addition that refilled earlier lots): left to the bucket check */
    expect(shortOwnLots([need], [])).toEqual([]);
  });

  test('reverseWouldGoNegative refuses when the own lot is gone although the bucket total covers it', async () => {
    const sb = fakeSb({
      warehouses: [{ id: 'w', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }],
      inventory_movements: [
        mv({ id: 'in-1', movement_type: 'IN', warehouse_id: 'w', item_code: 'SOFA', qty: 2, batch_no: 'PO-1', source_doc_type: 'GRN', source_doc_id: 'g-1', source_doc_no: 'GRN-1' }),
      ],
      inventory_lots: [
        { id: 'l-own', movement_id: 'in-1', company_id: 1, warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'PO-1', qty_remaining: 0 },
        { id: 'l-other', movement_id: 'in-9', company_id: 1, warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'PO-1', qty_remaining: 5 },
      ],
    });
    const r = await reverseWouldGoNegative(sb, { sourceDocTypes: ['GRN'], docId: 'g-1', docNo: 'GRN-1', companyId: 1 });
    expect(r).toMatchObject({ status: 409, body: { error: 'goods_already_moved' } });
    expect(r?.body.message).toContain('0 of 2 still there');
  });
});

describe('GRN locks under a live REPAIR purchase return', () => {
  const tables = (status: string) => ({
    grn_items: [{ id: 'gi-1', grn_id: 'g1', invoiced_qty: 0, returned_qty: 0 }],
    purchase_return_items: [{ id: 'pri-1', grn_item_id: 'gi-1', qty_returned: 1, purchase_return_id: 'pr-1' }],
    purchase_returns: [{ id: 'pr-1', status, kind: 'REPAIR' }],
  });
  test('repair-held qty > 0 locks the GRN; a cancelled repair return does not', async () => {
    expect((await grnHasDownstream(fakeSb(tables('POSTED')) as never, 'g1'))?.error).toBe('grn_has_downstream');
    expect(await grnHasDownstream(fakeSb(tables('CANCELLED')) as never, 'g1')).toBeNull();
  });
});

describe('a POS void names what it undoes in both directions', () => {
  test('the exchange-return IN is undone by an OUT that names it', () => {
    const sale = { receipt_no: 'T01-1', type: 'RETURN', lines: [{ code: 'A', description: 'A', qty: -1 }, { code: 'B', description: 'B', qty: 1 }] } as unknown as IncomingSale;
    expect(voidMovementsFor(sale).map((m) => [m.movement_type, m.reverses])).toEqual([['OUT', 'POS_RETURN'], ['IN', 'POS_RETURN']]);
  });
});

/* GRN cancel: the per-batch / own-lot guard, failing CLOSED. Harness after grnCancelPoRecount.test.ts. */
type R = Record<string, any>;
class FakeQuery {
  private preds: Array<(r: R) => boolean> = [];
  private op: 'select' | 'update' | 'insert' | 'delete' = 'select';
  private patch: R = {};
  private inserted: R[] = [];
  constructor(private rows: R[], private fail: boolean) {}
  select() { return this; }
  insert(v: R | R[]) { this.op = 'insert'; this.inserted = Array.isArray(v) ? v : [v]; return this; }
  upsert(v: R | R[]) { return this.insert(v); }
  update(v: R) { this.op = 'update'; this.patch = v; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => r[col] === val); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => r[col] !== val); return this; }
  in(col: string, vals: unknown[]) { this.preds.push((r) => vals.includes(r[col])); return this; }
  filter() { return this; }
  is(col: string, val: unknown) { this.preds.push((r) => (val === null ? r[col] == null : r[col] === val)); return this; }
  order() { return this; } limit() { return this; } range() { return this; }
  gt(col: string, val: number) { this.preds.push((r) => Number(r[col]) > val); return this; }
  gte() { return this; } lt() { return this; } lte() { return this; }
  not() { return this; } like() { return this; } or() { return this; }
  private run(): R[] {
    if (this.op === 'insert') { this.rows.push(...this.inserted); return this.inserted; }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  private result() { return this.fail && this.op === 'select' ? { data: null, error: { message: 'connection reset' } } : { data: this.run(), error: null }; }
  maybeSingle() { const r = this.result(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }); }
  single() { return this.maybeSingle(); }
  then(res: (v: any) => any, rej?: (e: any) => any) { return Promise.resolve(this.result()).then(res, rej); }
}

function grnHarness(tables: Record<string, R[]>, failTable: string | null) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => new FakeQuery((tables[t] ||= []), t === failTable), rpc: async () => ({ data: true, error: null }) } as never);
    c.set('companyId' as never, 1 as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.patch('/grns/:id/cancel', async (c) => cancelGrnCommand(c, c.get('supabase' as never)));
  return app;
}
function grnTables(ownLotLeft: number): Record<string, R[]> {
  return {
    grns: [{ id: 'grn-1', company_id: 1, status: 'POSTED', grn_number: 'HC-GRN-1', warehouse_id: 'wh-1', migrated_no_stock: false }],
    grn_items: [{ id: 'gi-1', grn_id: 'grn-1', purchase_order_item_id: null, qty_accepted: 2, item_code: 'BED', material_name: 'Bed', unit_price_sen: 100, item_group: 'BEDFRAME', variants: null, invoiced_qty: 0, returned_qty: 0 }],
    purchase_return_items: [],
    warehouses: [{ id: 'wh-1', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }],
    inventory_balances: [{ warehouse_id: 'wh-1', item_code: 'BED', variant_key: '', qty: 9 }],
    inventory_movements: [{ id: 'in-1', company_id: 1, movement_type: 'IN', warehouse_id: 'wh-1', item_code: 'BED', variant_key: '', batch_no: null, qty: 2, source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-1', created_at: '2026-11-01T00:00:00Z' }],
    inventory_lots: [
      { id: 'l-own', movement_id: 'in-1', company_id: 1, warehouse_id: 'wh-1', item_code: 'BED', variant_key: '', batch_no: null, qty_remaining: ownLotLeft },
      { id: 'l-old', movement_id: 'in-0', company_id: 1, warehouse_id: 'wh-1', item_code: 'BED', variant_key: '', batch_no: null, qty_remaining: 7 },
    ],
  };
}

describe('GRN cancel uses the per-batch, own-lot guard and refuses when it cannot read', () => {
  test('the receipt\'s own lot was sold: 409 and the GRN stays POSTED (the old balance check passed: 9 on hand)', async () => {
    const t = grnTables(0);
    const res = await grnHarness(t, null).request('/grns/grn-1/cancel', { method: 'PATCH' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('goods_already_moved');
    expect(t.grns[0]!.status).toBe('POSTED');
  });

  test('the stock could not be read: refused (503), nothing cancelled', async () => {
    const t = grnTables(2);
    const res = await grnHarness(t, 'inventory_movements').request('/grns/grn-1/cancel', { method: 'PATCH' });
    expect(res.status).toBe(503);
    expect(t.grns[0]!.status).toBe('POSTED');
  });

  test('a live REPAIR return on the GRN locks the cancel', async () => {
    const t = grnTables(2);
    t.purchase_return_items = [{ id: 'pri-1', grn_item_id: 'gi-1', qty_returned: 1, purchase_return_id: 'pr-1' }];
    t.purchase_returns = [{ id: 'pr-1', status: 'POSTED', kind: 'REPAIR' }];
    const res = await grnHarness(t, null).request('/grns/grn-1/cancel', { method: 'PATCH' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('grn_has_downstream');
  });
});

/* Consignment return cancel and stock-take reverse: the same guard, before anything is flipped. */

function guardApp(sb: ReturnType<typeof fakeSb>) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, 1 as never);
    c.set('companyCode' as never, 'HOUZS' as never);
    c.set('companies' as never, [{ id: 1, code: 'HOUZS' }] as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.patch('/consignment-returns/:id/status', patchConsignmentReturnStatusHandler as never);
  a.patch('/stock-takes/:id/reverse', reverseStockTakeHandler as never);
  return a;
}
const patchJson = (a: Hono, path: string, body: object) => a.request(path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function addedThenSold(docType: string, docId: string, mtype: 'IN' | 'ADJUSTMENT'): Record<string, Row[]> {
  return {
    warehouses: [{ id: 'w', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }],
    inventory_movements: [
      mv({ id: 'add-1', movement_type: mtype, warehouse_id: 'w', item_code: 'SOFA', qty: 2, source_doc_type: docType, source_doc_id: docId, source_doc_no: 'DOC-1' }),
      mv({ id: 'sold', movement_type: 'OUT', warehouse_id: 'w', item_code: 'SOFA', qty: 2, source_doc_type: 'DO', source_doc_id: 'do-1', source_doc_no: 'HC-DO-7', created_at: '2026-11-05T00:00:00Z' }),
    ],
    inventory_lots: [{ id: 'l1', movement_id: 'add-1', company_id: 1, warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: null, qty_remaining: 0 }],
  };
}

describe('consignment return cancel and stock-take reverse refuse when the goods moved on', () => {
  test('consignment return: 409, still RECEIVED, nothing written', async () => {
    const t = addedThenSold('CS_DR', 'cr-1', 'IN');
    t.consignment_delivery_returns = [{ id: 'cr-1', company_id: 1, status: 'RECEIVED', return_number: 'HC-CRN-1' }];
    const sb = fakeSb(t);
    const res = await patchJson(guardApp(sb), '/consignment-returns/cr-1/status', { status: 'CANCELLED' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string; message: string }).message).toContain('HC-DO-7');
    expect(sb.tables.consignment_delivery_returns![0]!.status).toBe('RECEIVED');
    expect(sb.tables.inventory_movements).toHaveLength(2);
  });

  test('stock take: a found variance already sold cannot be reversed; the take stays POSTED', async () => {
    const t = addedThenSold('STOCK_TAKE', 'tk-1', 'ADJUSTMENT');
    t.stock_takes = [{ id: 'tk-1', company_id: 1, status: 'POSTED', take_no: 'HC-ST-1', warehouse_id: 'w' }];
    const sb = fakeSb(t);
    const res = await patchJson(guardApp(sb), '/stock-takes/tk-1/reverse', {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('goods_already_moved');
    expect(sb.tables.stock_takes![0]!.status).toBe('POSTED');
    expect(sb.tables.inventory_movements).toHaveLength(2);
  });

  test('stock take with its goods still there: reversed, every reversal row names the variance it undoes', async () => {
    const t = addedThenSold('STOCK_TAKE', 'tk-1', 'ADJUSTMENT');
    t.inventory_movements = t.inventory_movements!.filter((m) => m.id !== 'sold');
    t.inventory_lots![0]!.qty_remaining = 2;
    t.stock_takes = [{ id: 'tk-1', company_id: 1, status: 'POSTED', take_no: 'HC-ST-1', warehouse_id: 'w' }];
    t.stock_adjustments = [];
    const sb = fakeSb(t);
    const res = await patchJson(guardApp(sb), '/stock-takes/tk-1/reverse', {});
    expect(res.status).toBe(200);
    expect((sb.tables.inventory_movements as Row[]).slice(1)).toEqual([expect.objectContaining({ movement_type: 'ADJUSTMENT', qty: -2, reverses_movement_id: 'add-1' })]);
  });
});
