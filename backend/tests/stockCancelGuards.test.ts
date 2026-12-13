// A cancel is refused when the goods it would take back have already moved on,
// and a REPAIR return's lines cannot be part-changed.
//
// Symptom: cancelling a delivery return after the returned goods were resold, a
// stock transfer after the destination shipped them, a REPAIR purchase return
// after the goods left the repair warehouse, or a consignment receive after the
// goods were sold, wrote a reversing OUT the FIFO trigger allows to go negative:
// phantom negative stock and an uncosted OUT. Editing a REPAIR return's line
// qty moved the source warehouse only; the repair warehouse kept the old qty.
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { netInBuckets, reverseWouldGoNegative, shortBuckets } from '../src/scm/lib/stock-reverse-guard';
import {
  cancelPurchaseReturnHandler, deletePurchaseReturnItemHandler, patchPurchaseReturnItemHandler, addPurchaseReturnItemHandler,
} from '../src/scm/routes/purchase-returns';
import { cancelPurchaseConsignmentReceiveHandler, pcReceiveCancelCheckHandler } from '../src/scm/routes/purchase-consignment-receives';

const CO = 2;
const OTHER = 1;

const mv = (o: Partial<Row>): Row => ({
  company_id: CO, variant_key: '', batch_no: null, product_name: 'Sofa', created_at: '2026-11-01T00:00:00Z', ...o,
});
const lot = (o: Partial<Row>): Row => ({ company_id: CO, variant_key: '', batch_no: null, received_at: '2026-11-01T00:00:00Z', ...o });

describe('what a cancel would take back, and whether it is still there', () => {
  test('nets the document per bucket: only what it put in and still holds', () => {
    const needs = netInBuckets([
      { movement_type: 'OUT', warehouse_id: 'w-src', item_code: 'SOFA', variant_key: '', qty: 3 },
      { movement_type: 'IN', warehouse_id: 'w-dst', item_code: 'SOFA', variant_key: '', batch_no: 'B1', qty: 3, created_at: '2026-11-02' },
      { movement_type: 'ADJUSTMENT', warehouse_id: 'w-dst', item_code: 'BED', variant_key: '', qty: 2 },
      { movement_type: 'ADJUSTMENT', warehouse_id: 'w-dst', item_code: 'BED', variant_key: '', qty: -2 },
    ]);
    expect(needs).toEqual([{ warehouse_id: 'w-dst', item_code: 'SOFA', variant_key: '', batch_no: 'B1', need: 3, since: '2026-11-02' }]);
  });

  test('a batched need is checked against its own batch, and every bucket in total', () => {
    const need = { warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'B1', need: 2, since: null };
    expect(shortBuckets([need], [{ warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'B1', qty_remaining: 2 }])).toEqual([]);
    expect(shortBuckets([need], [{ warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'B2', qty_remaining: 5 }])[0]).toMatchObject({ batch_no: 'B1', have: 0 });
    const plain = { ...need, batch_no: null };
    expect(shortBuckets([plain], [{ warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: 'B2', qty_remaining: 5 }])).toEqual([]);
    expect(shortBuckets([plain], [{ warehouse_id: 'w', item_code: 'SOFA', variant_key: '', batch_no: null, qty_remaining: 1 }])[0]).toMatchObject({ need: 2, have: 1 });
  });
});

function transferTables(remainingAtDst: number): Record<string, Row[]> {
  return {
    warehouses: [{ id: 'w-src', code: 'BLK', name: 'BLK WAREHOUSE', company_id: CO }, { id: 'w-dst', code: 'KL', name: 'KL WAREHOUSE', company_id: CO }],
    inventory_movements: [
      mv({ id: 'm1', movement_type: 'OUT', warehouse_id: 'w-src', item_code: 'SOFA', qty: 3, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: '2990-ST-1' }),
      mv({ id: 'm2', movement_type: 'IN', warehouse_id: 'w-dst', item_code: 'SOFA', qty: 3, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: '2990-ST-1' }),
      mv({ id: 'm3', movement_type: 'OUT', warehouse_id: 'w-dst', item_code: 'SOFA', qty: 3 - remainingAtDst, source_doc_type: 'DO', source_doc_id: 'do-1', source_doc_no: '2990-DO-7', created_at: '2026-11-05T00:00:00Z' }),
      mv({ id: 'm9', company_id: OTHER, movement_type: 'OUT', warehouse_id: 'w-dst', item_code: 'SOFA', qty: 1, source_doc_type: 'DO', source_doc_id: 'do-x', source_doc_no: 'HC-DO-9', created_at: '2026-11-06T00:00:00Z' }),
    ],
    inventory_lots: [
      lot({ id: 'l1', warehouse_id: 'w-dst', item_code: 'SOFA', qty_remaining: remainingAtDst }),
      lot({ id: 'l9', company_id: OTHER, warehouse_id: 'w-dst', item_code: 'SOFA', qty_remaining: 50 }),
    ],
  };
}
const transferArgs = { sourceDocTypes: ['STOCK_TRANSFER'], docId: 'st-1', docNo: '2990-ST-1', companyId: CO };

describe('reverseWouldGoNegative', () => {
  test('destination already shipped: 409 naming the warehouse, the document that took them, and what to do', async () => {
    const r = await reverseWouldGoNegative(fakeSb(transferTables(1)), transferArgs);
    expect(r?.status).toBe(409);
    expect(r?.body.error).toBe('goods_already_moved');
    expect(r?.body.message).toContain('These goods have already left KL WAREHOUSE on 2990-DO-7; cancel or return that first, then cancel 2990-ST-1.');
    expect(r?.body.message).toContain('1 of 3 still there');
    /* another company's lots in the same warehouse id never cover this company's reversal, nor name its documents */
    expect(r?.body.message).not.toContain('HC-DO-9');
  });

  test('all still there: no refusal', async () => {
    expect(await reverseWouldGoNegative(fakeSb(transferTables(3)), transferArgs)).toBeNull();
  });

  test('stock on hand unreadable: refuses (503), never guesses', async () => {
    const r = await reverseWouldGoNegative(fakeSb(transferTables(3), { inventory_lots: ['qty_remaining'] }), transferArgs);
    expect(r?.status).toBe(503);
    expect(r?.body.message).toContain('Nothing was cancelled');
  });
});

function app(sb: ReturnType<typeof fakeSb>) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('companyCode' as never, '2990' as never);
    c.set('companies' as never, [{ id: CO, code: '2990' }] as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.patch('/purchase-returns/:id/cancel', cancelPurchaseReturnHandler as never);
  a.post('/purchase-returns/:id/items', addPurchaseReturnItemHandler as never);
  a.patch('/purchase-returns/:id/items/:itemId', patchPurchaseReturnItemHandler as never);
  a.delete('/purchase-returns/:id/items/:itemId', deletePurchaseReturnItemHandler as never);
  a.patch('/pc-receives/:id/cancel', cancelPurchaseConsignmentReceiveHandler as never);
  a.get('/pc-receives/:id/cancel-check', pcReceiveCancelCheckHandler as never);
  return a;
}
const call = (a: Hono, method: string, path: string, body: object = {}) => a.request(path, {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}, { PURCHASE_RETURN_MODE: 'two-step' });

/* A REPAIR return of 2 sofas: OUT of KL, IN to KL SERVICE; then 2 moved back out of KL SERVICE by a transfer. */
function repairTables(movedOut: number): Record<string, Row[]> {
  return {
    purchase_returns: [{ id: 'pr-1', return_number: '2990-PRT-1', company_id: CO, status: 'POSTED', kind: 'REPAIR', repair_warehouse_id: 'w-svc', supplier_replaces: true, grn_id: 'g-1' }],
    purchase_return_items: [{ id: 'pri-1', purchase_return_id: 'pr-1', company_id: CO, grn_item_id: 'gi-1', item_code: 'SOFA', material_name: 'Sofa', qty_returned: 2, unit_price_sen: 100, item_group: 'sofa', variants: null }],
    grns: [{ id: 'g-1', status: 'POSTED', warehouse_id: 'w1', company_id: CO }],
    grn_items: [{ id: 'gi-1', grn_id: 'g-1', purchase_order_item_id: 'poi-1', qty_accepted: 3, returned_qty: 0, returned_closed_qty: 0, company_id: CO }],
    warehouses: [{ id: 'w1', code: 'KL', name: 'KL WAREHOUSE', company_id: CO, is_default: true }, { id: 'w-svc', code: 'KL SERVICE', name: 'KL SERVICE', company_id: CO }],
    inventory_movements: [
      mv({ id: 'p1', movement_type: 'OUT', warehouse_id: 'w1', item_code: 'SOFA', qty: 2, source_doc_type: 'PURCHASE_RETURN', source_doc_id: 'pr-1', source_doc_no: '2990-PRT-1' }),
      mv({ id: 'p2', movement_type: 'IN', warehouse_id: 'w-svc', item_code: 'SOFA', qty: 2, unit_cost_sen: 98750, source_doc_type: 'PURCHASE_RETURN', source_doc_id: 'pr-1', source_doc_no: '2990-PRT-1' }),
      ...(movedOut > 0 ? [mv({ id: 't1', movement_type: 'OUT', warehouse_id: 'w-svc', item_code: 'SOFA', qty: movedOut, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-9', source_doc_no: '2990-ST-9', created_at: '2026-11-03T00:00:00Z' })] : []),
    ],
    inventory_lots: [lot({ id: 'ls', warehouse_id: 'w-svc', item_code: 'SOFA', qty_remaining: 2 - movedOut, unit_cost_sen: 98750 })],
    inventory_lot_consumptions: [],
  };
}

describe('REPAIR purchase return', () => {
  test('cancel after the goods left the repair warehouse: 409, the return stays POSTED, nothing reversed', async () => {
    const sb = fakeSb(repairTables(2));
    const res = await call(app(sb), 'PATCH', '/purchase-returns/pr-1/cancel');
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('goods_already_moved');
    expect(body.message).toContain('left KL SERVICE on 2990-ST-9');
    expect(sb.tables.purchase_returns![0]!.status).toBe('POSTED');
    expect(sb.tables.inventory_movements).toHaveLength(3);
  });

  test('cancel with the goods still at repair is not refused by the guard', async () => {
    const sb = fakeSb(repairTables(0));
    const res = await call(app(sb), 'PATCH', '/purchase-returns/pr-1/cancel');
    expect(((await res.json()) as { error?: string }).error).not.toBe('goods_already_moved');
    expect(sb.tables.purchase_returns![0]!.status).toBe('CANCELLED');
  });

  test('changing a line qty, adding or deleting a line is refused with the plain reason, and nothing moves', async () => {
    const sb = fakeSb(repairTables(0));
    const a = app(sb);
    for (const [method, path, body] of [
      ['PATCH', '/purchase-returns/pr-1/items/pri-1', { qty: 1 }],
      ['PATCH', '/purchase-returns/pr-1/items/pri-1', { itemCode: 'BED' }],
      ['DELETE', '/purchase-returns/pr-1/items/pri-1', {}],
      ['POST', '/purchase-returns/pr-1/items', { itemCode: 'SOFA', materialName: 'Sofa', qty: 1 }],
    ] as const) {
      const res = await call(a, method, path, body);
      expect(res.status, `${method} ${JSON.stringify(body)}`).toBe(409);
      const out = (await res.json()) as { error: string; message: string };
      expect(out.error).toBe('repair_lines_locked');
      expect(out.message).toContain('Cancel this return and raise a new one');
    }
    expect(sb.tables.purchase_return_items).toHaveLength(1);
    expect(sb.tables.purchase_return_items![0]!.qty_returned).toBe(2);
    expect(sb.tables.inventory_movements).toHaveLength(2);
  });

  test('a price or note edit (identity resent unchanged) still goes through', async () => {
    const sb = fakeSb(repairTables(0));
    const res = await call(app(sb), 'PATCH', '/purchase-returns/pr-1/items/pri-1', { qty: 2, unitPriceSen: 150, itemGroup: 'sofa', variants: {}, notes: 'scratch' });
    expect(res.status).toBe(200);
    expect(sb.tables.purchase_return_items![0]!.unit_price_sen).toBe(150);
    expect(sb.tables.inventory_movements).toHaveLength(2);
  });
});

describe('consignment receive cancel', () => {
  test('goods already sold out of the receiving warehouse: 409, the receive stays POSTED', async () => {
    const sb = fakeSb({
      purchase_consignment_receives: [{ id: 'pcr-1', receive_number: '2990-PCR-1', status: 'POSTED', company_id: CO, warehouse_id: 'w1', pc_order_no: '2990-PCO-1' }],
      purchase_consignment_receive_items: [{ id: 'pcri-1', pc_receive_id: 'pcr-1', pc_order_item_id: null, item_code: 'SOFA', qty_accepted: 2, returned_qty: 0, company_id: CO }],
      warehouses: [{ id: 'w1', code: 'KL', name: 'KL WAREHOUSE', company_id: CO }],
      inventory_movements: [
        mv({ id: 'c1', movement_type: 'IN', warehouse_id: 'w1', item_code: 'SOFA', qty: 2, batch_no: '2990-PCO-1', source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr-1', source_doc_no: '2990-PCR-1' }),
        mv({ id: 'c2', movement_type: 'OUT', warehouse_id: 'w1', item_code: 'SOFA', qty: 2, batch_no: '2990-PCO-1', source_doc_type: 'DO', source_doc_id: 'do-1', source_doc_no: '2990-DO-3', created_at: '2026-11-04T00:00:00Z' }),
      ],
      inventory_lots: [],
    });
    const res = await call(app(sb), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: 'wrong supplier' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toContain('left KL WAREHOUSE on 2990-DO-3');
    expect(sb.tables.purchase_consignment_receives![0]!.status).toBe('POSTED');
  });

  const pcrTables = (extra: Record<string, Row[]> = {}): Record<string, Row[]> => ({
    purchase_consignment_receives: [{ id: 'pcr-1', receive_number: '2990-PCR-1', status: 'POSTED', company_id: CO, warehouse_id: 'w1', pc_order_no: '2990-PCO-1' }],
    purchase_consignment_receive_items: [{ id: 'pcri-1', pc_receive_id: 'pcr-1', pc_order_item_id: null, item_code: 'SOFA', qty_accepted: 2, returned_qty: 0, company_id: CO }],
    warehouses: [{ id: 'w1', code: 'KL', name: 'KL WAREHOUSE', company_id: CO }],
    inventory_movements: [
      mv({ id: 'c1', movement_type: 'IN', warehouse_id: 'w1', item_code: 'SOFA', qty: 2, batch_no: '2990-PCO-1', source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr-1', source_doc_no: '2990-PCR-1' }),
    ],
    inventory_lots: [lot({ id: 'l-pcr', warehouse_id: 'w1', item_code: 'SOFA', batch_no: '2990-PCO-1', qty_remaining: 2, source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr-1' })],
    ...extra,
  });

  test('pcReceiveCancelNeedsReason: no reason, 400, the receive stays POSTED', async () => {
    const sb = fakeSb(pcrTables());
    const res = await call(app(sb), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: '  ' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('reason_required');
    expect(sb.tables.purchase_consignment_receives![0]!.status).toBe('POSTED');
  });

  test('pcReceiveCancelRefusedWhenBilled: units on a live PI, 409 naming it; a cancelled PI does not block', async () => {
    const billed = (piStatus: string) => fakeSb(pcrTables({
      consignment_supplier_billings: [{ id: 'b1', company_id: CO, pc_receive_id: 'pcr-1', purchase_invoice_id: 'pi-1', supplier_invoice_no: 'SUP-77', qty: 1 }],
      purchase_invoices: [{ id: 'pi-1', invoice_number: '2990-PI-12', status: piStatus, company_id: CO }],
    }));
    const live = billed('POSTED');
    const res = await call(app(live), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: 'wrong supplier' });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('pc_receive_billed');
    expect(body.message).toContain('2990-PI-12');
    expect(live.tables.purchase_consignment_receives![0]!.status).toBe('POSTED');
    const gone = billed('CANCELLED');
    expect((await call(app(gone), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: 'wrong supplier' })).status).toBe(200);
  });

  test('pcReceiveCancelRefusedWhenSold: a live DO consumed its lot, 409 naming the DO', async () => {
    const sb = fakeSb(pcrTables({
      inventory_lot_consumptions: [{ id: 'k1', company_id: CO, lot_id: 'l-pcr', qty_consumed: 1, source_doc_type: 'DO', source_doc_id: 'do-1' }],
      delivery_orders: [{ id: 'do-1', do_number: '2990-DO-3', status: 'DELIVERED', company_id: CO }],
    }));
    const res = await call(app(sb), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: 'wrong supplier' });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('pc_receive_sold');
    expect(body.message).toContain('2990-DO-3');
    expect(sb.tables.purchase_consignment_receives![0]!.status).toBe('POSTED');
  });

  test('pcReceiveCancelReversesStock: cancelled, one reversing OUT written', async () => {
    const sb = fakeSb(pcrTables());
    const res = await call(app(sb), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: 'wrong supplier' });
    expect(res.status).toBe(200);
    expect(sb.tables.purchase_consignment_receives![0]!.status).toBe('CANCELLED');
    const outs = sb.tables.inventory_movements!.filter((m) => m.movement_type === 'OUT' && m.source_doc_id === 'pcr-1');
    expect(outs.map((m) => m.qty)).toEqual([2]);
  });

  test('pcReceiveCancelFailsWhenReversalFails: stock write refused, 500, the receive stays POSTED', async () => {
    const sb = fakeSb(pcrTables());
    const failing = {
      ...sb,
      from: (t: string) => {
        const q = sb.from(t);
        if (t !== 'inventory_movements') return q;
        return Object.assign(q, { insert: () => ({ then: (f: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'insert refused' } }).then(f) }) });
      },
    };
    const res = await call(app(failing as never), 'PATCH', '/pc-receives/pcr-1/cancel', { cancel_reason: 'wrong supplier' });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('cancel_reversal_failed');
    expect(body.message).toContain('insert refused');
    expect(sb.tables.purchase_consignment_receives![0]!.status).toBe('POSTED');
  });

  test('pcReceiveCancelCheck: the button learns the refusal before asking for a reason, and nothing is written', async () => {
    const sold = fakeSb(pcrTables({
      inventory_lot_consumptions: [{ id: 'k1', company_id: CO, lot_id: 'l-pcr', qty_consumed: 1, source_doc_type: 'DO', source_doc_id: 'do-1' }],
      delivery_orders: [{ id: 'do-1', do_number: '2990-DO-3', status: 'DELIVERED', company_id: CO }],
    }));
    const res = await app(sold).request('/pc-receives/pcr-1/cancel-check');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; error: string; message: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe('pc_receive_sold');
    expect(body.message).toContain('2990-DO-3');
    expect(sold.tables.purchase_consignment_receives![0]!.status).toBe('POSTED');
    expect(sold.tables.inventory_movements!.length).toBe(1);
    const clean = await app(fakeSb(pcrTables())).request('/pc-receives/pcr-1/cancel-check');
    expect((await clean.json()) as { ok: boolean }).toEqual({ ok: true });
  });
});
