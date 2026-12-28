import { describe, expect, test } from 'vitest';
import { loadCommittedShipments } from '../src/scm/lib/committed-shipments';

/** Symptom: when one read behind "what shipped DOs are still owed" failed, MRP planned as if nothing was owed and
 *  offered the same incoming PO units again, with nothing on screen.
 *  Cause: every failed read answered an empty map, which also means "nothing is owed".
 *  Fix: a failed read is a load error. */

type Row = Record<string, unknown>;
const DATA: Record<string, Row[]> = {
  inventory_movements: [
    { id: 'out-1', movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'CHAIR-1', variant_key: '', batch_no: 'PO-1', qty: 3, source_doc_id: 'do-1' },
    { id: 'in-1', movement_type: 'IN', warehouse_id: 'wh-1', item_code: 'CHAIR-1', variant_key: '', batch_no: 'PO-1', qty: 1, source_doc_id: 'do-1' },
  ],
  delivery_orders: [{ id: 'do-1', status: 'LOADED', is_dropship: true }],
  delivery_order_items: [],
  inventory_lots: [{ id: 'lot-1', movement_id: 'in-1', qty_remaining: 0 }],
  inventory_lot_consumptions: [],
};

function client(failing: string | null) {
  return {
    from(table: string) {
      let key = '';
      let window: [number, number] = [0, 0];
      const q = {
        select: () => q, eq: () => q, not: () => q, order: () => q,
        in: (col: string) => { key = `${table}.${col}`; return q; },
        range: (from: number, to: number) => { window = [from, to]; return q; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(failing !== null && key === failing
          ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
          : { data: DATA[table]!.slice(window[0], window[1] + 1), error: null }).then(ok),
      };
      return q;
    },
  };
}
const load = (failing: string | null) => loadCommittedShipments(client(failing), (q) => q, ['PO-1']);

describe('units still owed to shipped DOs', () => {
  test('every read answers: 3 shipped, 1 given back, 2 owed', async () => {
    expect([...(await load(null)).values()].map((c) => c.qty)).toEqual([2]);
  });

  test.each([
    'inventory_movements.batch_no',
    'delivery_orders.id',
    'delivery_order_items.delivery_order_id',
    'inventory_lot_consumptions.movement_id',
    'inventory_lots.movement_id',
    'inventory_lot_consumptions.lot_id',
  ])('%s unreadable: a load error, never "nothing owed"', async (failing) => {
    await expect(load(failing)).rejects.toThrow(/^Could not load what shipped delivery orders are still owed/);
  });
});
