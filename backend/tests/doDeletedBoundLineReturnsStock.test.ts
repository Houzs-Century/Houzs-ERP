import { describe, expect, test } from 'vitest';
import { resyncInventoryForDo } from '../src/scm/routes/delivery-orders-mfg';
import { computeVariantKey } from '../src/scm/shared';
import { fakeScm, type Row, type Tables } from './lib/fake-scm-tables';

/** Symptom: deleting the PO-bound line of a shipped delivery order answered 200, but its stock never came back.
 *  Cause: batch_no was read only while a REMAINING line was bound. With the last bound line gone the return was asked
 *  for with no batch, which matches nothing the delivery order had shipped.
 *  Fix: the delivery order's own movements always say which batch the units left under. */

const VARIANTS = { fabricCode: 'BF-01', gap: '12"', divanHeight: '8"', legHeight: '4"' };
const VK = computeVariantKey('bedframe', VARIANTS);
const WH = 'wh-1';

const line = (id: string, itemCode: string, group: string, extra: Row = {}): Row => ({
  id, delivery_order_id: 'do-1', so_item_id: `so-${id}`, item_code: itemCode, description: itemCode, qty: 1, item_group: group,
  variants: group === 'bedframe' ? VARIANTS : null, committed_po_batch_no: null, line_total_sen: 0, ship_cost_sen: null, ...extra,
});
const out = (itemCode: string, variantKey: string, batch: string | null, qty = 1, seq: number | null = null): Row => ({
  id: `m-${itemCode}-${batch}-${seq}`, movement_type: 'OUT', warehouse_id: WH, item_code: itemCode, variant_key: variantKey, batch_no: batch,
  qty, unit_cost_sen: 1000, total_cost_sen: 1000 * qty, product_name: itemCode, source_doc_type: 'DO', source_doc_id: 'do-1',
  source_doc_no: 'DO-1', correction_seq: seq,
});

function world(companyId: number, lines: Row[], movements: Row[]) {
  const stamp = (r: Row) => ({ ...r, company_id: companyId });
  const tables: Tables = {
    delivery_orders: [stamp({ id: 'do-1', do_number: 'DO-1', status: 'LOADED', warehouse_id: WH, is_dropship: false, migrated_no_stock: false })],
    delivery_order_items: lines.map(stamp),
    mfg_sales_order_items: lines.map((l) => stamp({ id: l.so_item_id, warehouse_id: WH, allocated_batch_no: null, c2_order_bound: true })),
    inventory_movements: movements.map(stamp),
  };
  const { sb, rpcCalls } = fakeScm(tables, () => false);
  const before = movements.length;
  return {
    resync: () => resyncInventoryForDo(sb, 'do-1', 'u1'),
    returns: () => rpcCalls.filter((r) => r.fn === 'fn_return_do_units_at_cost')
      .map(({ args }) => [args.p_product_code, args.p_variant_key, args.p_batch_no, args.p_qty, args.p_correction_seq]),
    written: () => tables.inventory_movements!.slice(before),
  };
}

describe.each([1, 2])('company %i: a bound line deleted from a shipped delivery order', (company) => {
  test('the last bound line: its units go back under the PO batch they left under', async () => {
    const w = world(company, [line('b', 'MATT-K', 'accessory')], [out('CODY-(K)', VK, 'PO-1'), out('MATT-K', '', null)]);
    await w.resync();
    expect(w.returns()).toEqual([['CODY-(K)', VK, 'PO-1', 1, 1]]);
    expect(w.written()).toEqual([]);
  });

  test('another bound line stays: only the deleted line goes back', async () => {
    const w = world(company, [line('b', 'CODY-(Q)', 'bedframe')], [out('CODY-(K)', VK, 'PO-1'), out('CODY-(Q)', VK, 'PO-2')]);
    await w.resync();
    expect(w.returns()).toEqual([['CODY-(K)', VK, 'PO-1', 1, 1]]);
    expect(w.written()).toEqual([]);
  });

  test('the same item also shipped unbound: the PO unit goes back, the unbound one stays out', async () => {
    const w = world(company, [line('b', 'CHAIR-1', 'chair')], [out('CHAIR-1', '', null), out('CHAIR-1', '', 'PO-1', 1, 1)]);
    await w.resync();
    expect(w.returns()).toEqual([['CHAIR-1', '', 'PO-1', 1, 2]]);
    expect(w.written()).toEqual([]);
  });

  test('every line deleted, two batches of one item: each batch goes back under its own correction number', async () => {
    const w = world(company, [], [out('CHAIR-1', '', 'PO-1', 2), out('CHAIR-1', '', 'PO-2', 1, 1)]);
    await w.resync();
    expect(w.returns()).toEqual([['CHAIR-1', '', 'PO-1', 2, 2], ['CHAIR-1', '', 'PO-2', 1, 3]]);
  });

  test('a line that no longer resolves its batch but did not change moves nothing', async () => {
    const w = world(company, [line('b', 'CHAIR-1', 'chair')], [out('CHAIR-1', '', 'PO-1')]);
    await w.resync();
    expect(w.returns()).toEqual([]);
    expect(w.written()).toEqual([]);
  });
});
