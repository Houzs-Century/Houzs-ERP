import { describe, expect, test } from 'vitest';
import { resyncInventoryForDo } from '../src/scm/routes/delivery-orders-mfg';
import { fakeScm, type Row, type Tables } from './lib/fake-scm-tables';

/** Symptom: a shipped line went out as DS001, was raised by one plain unit, then lowered again: DS001 came back to
 *  stock although the customer still holds it, and the order kept the plain unit's cost.
 *  Cause: once the sales order line no longer names its batch, batched units were always returned first.
 *  Fix: a remaining line keeps the oldest units that left since it was added; what no line keeps goes back.
 *  Two lines off one batch: the stock-out names the line it was raised for, so a line that was not touched keeps
 *  its own raised unit, and the unit of the line that was lowered or deleted goes back. */

const WH = 'wh-1';
const T = (minute: number) => `2026-12-01T00:${String(minute).padStart(2, '0')}:00+00:00`;
const line = (id: string, qty: number, addedAt: number): Row => ({
  id, delivery_order_id: 'do-1', so_item_id: `so-${id}`, item_code: 'MATT-Q', description: 'MATT-Q', qty, item_group: 'mattress',
  variants: null, committed_po_batch_no: null, line_total_sen: 0, ship_cost_sen: null, created_at: T(addedAt),
});
const move = (type: 'IN' | 'OUT', batch: string | null, qty: number, seq: number | null, at: number): Row => ({
  id: `m-${seq}`, movement_type: type, warehouse_id: WH, item_code: 'MATT-Q', variant_key: '', batch_no: batch, qty,
  unit_cost_sen: 0, total_cost_sen: 0, product_name: 'MATT-Q', source_doc_type: 'DO', source_doc_id: 'do-1',
  source_doc_no: 'DO-1', correction_seq: seq, created_at: T(at),
});

const raisedFor = (id: string, m: Row): Row => ({ ...m, notes: `Resync: line qty increased / line added (shipped DO). [DO line ${id}]` });
const returnedFor = (id: string, m: Row): Row => ({ ...m, notes: `Resync: line qty reduced / line deleted (shipped DO). [DO line ${id}]` });

async function returned(companyId: number, lines: Row[], movements: Row[], editedLineId: string | null = null) {
  const stamp = (r: Row) => ({ ...r, company_id: companyId });
  const tables: Tables = {
    delivery_orders: [stamp({ id: 'do-1', do_number: 'DO-1', status: 'LOADED', warehouse_id: WH, is_dropship: false, migrated_no_stock: false })],
    delivery_order_items: lines.map(stamp),
    mfg_sales_order_items: lines.map((l) => stamp({ id: l.so_item_id, warehouse_id: WH, allocated_batch_no: null })),
    inventory_movements: movements.map(stamp),
  };
  const { sb, rpcCalls } = fakeScm(tables, () => false);
  await resyncInventoryForDo(sb, 'do-1', 'u1', editedLineId);
  expect(tables.inventory_movements).toHaveLength(movements.length);
  return rpcCalls.filter((r) => r.fn === 'fn_return_do_units_at_cost').map(({ args }) => [args.p_batch_no, args.p_qty]);
}

describe.each([1, 2])('company %i: lowering a shipped line whose batch is no longer named', (company) => {
  test('shipped as DS001, raised by a plain unit, lowered: the plain unit goes back', async () => {
    expect(await returned(company, [line('a', 1, 0)], [move('OUT', 'DS001', 1, null, 1), move('OUT', null, 1, 1, 5)]))
      .toEqual([[null, 1]]);
  });

  test('the same again after a first round: the plain unit goes back again', async () => {
    expect(await returned(company, [line('a', 1, 0)], [
      move('OUT', 'DS001', 1, null, 1), move('OUT', null, 1, 1, 5), move('IN', null, 1, 2, 6), move('OUT', null, 1, 3, 7),
    ])).toEqual([[null, 1]]);
  });

  test('lowered past the raise: every plain unit and only then a batched one', async () => {
    expect(await returned(company, [line('a', 1, 0)], [move('OUT', 'DS001', 2, null, 1), move('OUT', null, 2, 1, 5)]))
      .toEqual([['DS001', 1], [null, 2]]);
  });

  test('a plain line was added after the ship, the PO line is deleted: the PO unit goes back', async () => {
    expect(await returned(company, [line('b', 1, 4)], [move('OUT', 'PO-1', 1, null, 1), move('OUT', null, 1, 1, 5)]))
      .toEqual([['PO-1', 1]]);
  });

  test('a plain line was added after the ship, the PO line is lowered: a PO unit goes back', async () => {
    expect(await returned(company, [line('a', 1, 0), line('b', 1, 4)], [move('OUT', 'PO-1', 2, null, 1), move('OUT', null, 1, 1, 5)]))
      .toEqual([['PO-1', 1]]);
  });

  test('a plain line was added after the ship and deleted again: the plain unit goes back', async () => {
    expect(await returned(company, [line('a', 1, 0)], [move('OUT', 'PO-1', 1, null, 1), move('OUT', null, 1, 1, 5)]))
      .toEqual([[null, 1]]);
  });

  test('a PO line was added after the plain one, the plain one is deleted: the plain unit goes back', async () => {
    expect(await returned(company, [line('b', 1, 4)], [move('OUT', null, 1, null, 1), move('OUT', 'PO-1', 1, 1, 5)]))
      .toEqual([[null, 1]]);
  });
});

describe.each([1, 2])('company %i: two lines shipped from one batch, one of them raised by a plain unit', (company) => {
  const shipped = (qty: number) => move('OUT', 'DS001', qty, null, 1);

  test('the other line is deleted: its DS001 unit goes back, not the plain one', async () => {
    expect(await returned(company, [line('a', 2, 0)], [shipped(2), raisedFor('a', move('OUT', null, 1, 1, 5))], 'b'))
      .toEqual([['DS001', 1]]);
  });

  test('the other line is lowered: its DS001 unit goes back', async () => {
    expect(await returned(company, [line('a', 2, 0), line('b', 1, 0)], [shipped(3), raisedFor('a', move('OUT', null, 1, 1, 5))], 'b'))
      .toEqual([['DS001', 1]]);
  });

  test('the raised line is lowered again: the plain unit goes back', async () => {
    expect(await returned(company, [line('a', 1, 0), line('b', 1, 0)], [shipped(2), raisedFor('a', move('OUT', null, 1, 1, 5))], 'a'))
      .toEqual([[null, 1]]);
  });

  test('the raised line is deleted: its DS001 unit and its plain unit go back', async () => {
    expect(await returned(company, [line('b', 1, 0)], [shipped(2), raisedFor('a', move('OUT', null, 1, 1, 5))], 'a'))
      .toEqual([['DS001', 1], [null, 1]]);
  });

  test('both raised, one lowered, then that one deleted: DS001 goes back, the other keeps its plain unit', async () => {
    expect(await returned(company, [line('b', 2, 0)], [
      shipped(2), raisedFor('a', move('OUT', null, 1, 1, 5)), raisedFor('b', move('OUT', null, 1, 2, 6)),
      returnedFor('a', move('IN', null, 1, 3, 7)),
    ], 'a')).toEqual([['DS001', 1]]);
  });

  test('a raise is stamped with its line, and so is the return', async () => {
    const stamp = (r: Row) => ({ ...r, company_id: company });
    const tables: Tables = {
      delivery_orders: [stamp({ id: 'do-1', do_number: 'DO-1', status: 'LOADED', warehouse_id: WH, is_dropship: false, migrated_no_stock: false })],
      delivery_order_items: [line('a', 2, 0), line('b', 1, 0)].map(stamp),
      mfg_sales_order_items: ['so-a', 'so-b'].map((id) => stamp({ id, warehouse_id: WH, allocated_batch_no: null })),
      inventory_movements: [stamp(shipped(2))],
    };
    const { sb, rpcCalls } = fakeScm(tables, () => false);
    await resyncInventoryForDo(sb, 'do-1', 'u1', 'a');
    expect(tables.inventory_movements!.slice(1).map((m) => [m.qty, m.batch_no ?? null, m.notes]))
      .toEqual([[1, null, 'Resync: line qty increased / line added (shipped DO). [DO line a]']]);
    tables.delivery_order_items = tables.delivery_order_items!.filter((l) => l.id !== 'b');
    await resyncInventoryForDo(sb, 'do-1', 'u1', 'b');
    expect(rpcCalls.filter((r) => r.fn === 'fn_return_do_units_at_cost').map(({ args }) => [args.p_batch_no, args.p_qty, args.p_notes]))
      .toEqual([['DS001', 1, 'Resync: line qty reduced / line deleted (shipped DO). [DO line b]']]);
  });
});
