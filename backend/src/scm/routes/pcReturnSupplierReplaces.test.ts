import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const CO = 2;
const POSTED_AT = '2026-12-01T00:00:00Z';

const seed = (): Record<string, Row[]> => ({
  suppliers: [{ id: 'sup-1', company_id: CO }],
  purchase_consignment_orders: [
    { id: 'pco-1', pc_number: '2990-PCO-1', status: 'RECEIVED', received_at: POSTED_AT, company_id: CO, supplier_id: 'sup-1' },
    { id: 'pco-short', pc_number: '2990-PCO-2', status: 'PARTIALLY_RECEIVED', received_at: null, company_id: CO, supplier_id: 'sup-1' },
  ],
  purchase_consignment_order_items: [
    { id: 'poi-1', purchase_consignment_order_id: 'pco-1', company_id: CO, item_code: 'BED-A', qty: 2, received_qty: 2 },
    { id: 'poi-short', purchase_consignment_order_id: 'pco-short', company_id: CO, item_code: 'BED-B', qty: 5, received_qty: 3 },
  ],
  purchase_consignment_receives: [
    { id: 'pcr-1', receive_number: '2990-PCR-1', status: 'POSTED', company_id: CO, supplier_id: 'sup-1', purchase_consignment_order_id: 'pco-1', warehouse_id: 'wh-1' },
    { id: 'pcr-short', receive_number: '2990-PCR-2', status: 'POSTED', company_id: CO, supplier_id: 'sup-1', purchase_consignment_order_id: 'pco-short', warehouse_id: 'wh-1' },
  ],
  purchase_consignment_receive_items: [
    { id: 'ri-1', pc_receive_id: 'pcr-1', company_id: CO, pc_order_item_id: 'poi-1', item_code: 'BED-A', material_name: 'Bed A', material_kind: 'mfg_product', qty_accepted: 2, qty_rejected: 0, returned_qty: 0, returned_closed_qty: 0, unit_price_sen: 0 },
    { id: 'ri-short', pc_receive_id: 'pcr-short', company_id: CO, pc_order_item_id: 'poi-short', item_code: 'BED-B', material_name: 'Bed B', material_kind: 'mfg_product', qty_accepted: 3, qty_rejected: 0, returned_qty: 0, returned_closed_qty: 0, unit_price_sen: 0 },
  ],
  purchase_consignment_returns: [],
  purchase_consignment_return_items: [],
  inventory_movements: [],
  entity_audit_log: [],
  app_config: [],
  mfg_products: [],
  warehouses: [{ id: 'wh-1', company_id: CO, is_default: true }],
});

const sb = Object.assign(fakeSb(seed()), { rpc: async () => ({ data: true, error: null }) });

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/consignment-audit', async (orig) => ({
  ...(await orig<typeof import('../lib/consignment-audit')>()),
  consignmentAudit: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));
vi.mock('../lib/inventory-movements', async (orig) => ({
  ...(await orig<typeof import('../lib/inventory-movements')>()),
  defaultWarehouseId: async () => 'wh-1',
  resolveWarehouseLotBatches: async () => new Map(),
  writeMovements: async () => ({ ok: true }),
}));
vi.mock('../lib/reversal-pairing', () => ({ withReversalRefs: async (_sb: unknown, rows: unknown[]) => ({ ok: true, rows }) }));
vi.mock('../lib/oversell-retrocost', () => ({ reconcileUncostedAfterIn: async () => undefined }));
vi.mock('../lib/stock-allocation-job', () => ({
  recomputeAllocationAfterSave: async () => undefined,
  scheduleStockAllocationAfterCommand: async () => undefined,
}));

const { purchaseConsignmentReturns, adjustPcReceiveReturnedQty } = await import('./purchase-consignment-returns');

const CALLER = { id: '7', email: 'ops@houzs.test', app_metadata: {}, user_metadata: { name: 'Ops' }, aud: 'authenticated', created_at: '' } as unknown as User;

function call(method: string, path: string, body?: unknown) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('companyId', CO);
    c.set('user', CALLER);
    c.set('houzsUser' as never, { id: 7, name: 'Ops', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.route('/', purchaseConsignmentReturns);
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const row = (table: string, id: string): Row => {
  const hit = sb.tables[table]!.find((r) => r.id === id);
  if (!hit) throw new Error(`${table} ${id} is not in the fake`);
  return hit;
};

const returnAll = async (extra: Record<string, unknown> = {}, line = 'ri-1', qty = 2): Promise<string> => {
  const res = await call('POST', '/', {
    supplierId: 'sup-1',
    items: [{ pcReceiveItemId: line, materialKind: 'mfg_product', itemCode: String(row('purchase_consignment_receive_items', line).item_code), materialName: 'Bed', qtyReturned: qty, unitPriceSen: 0 }],
    ...extra,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
};

beforeEach(() => {
  const fresh = seed();
  for (const k of Object.keys(sb.tables)) delete sb.tables[k];
  Object.assign(sb.tables, fresh);
});

describe('a PC Return re-opens its PC Order only when the supplier sends a replacement', () => {
  it('no answer given: the order stays received and leaves nothing outstanding', async () => {
    await returnAll();
    expect(row('purchase_consignment_receive_items', 'ri-1')).toMatchObject({ returned_qty: 2, returned_closed_qty: 2 });
    expect(row('purchase_consignment_order_items', 'poi-1').received_qty).toBe(2);
    expect(row('purchase_consignment_orders', 'pco-1')).toMatchObject({ status: 'RECEIVED', received_at: POSTED_AT });
  });

  it('replacement coming: the returned units are outstanding again', async () => {
    await returnAll({ supplierReplaces: true });
    expect(row('purchase_consignment_receive_items', 'ri-1')).toMatchObject({ returned_qty: 2, returned_closed_qty: 0 });
    expect(row('purchase_consignment_order_items', 'poi-1').received_qty).toBe(0);
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('SUBMITTED');
  });

  it('two returns on one line: only the replaced unit re-opens', async () => {
    await returnAll({}, 'ri-1', 1);
    await returnAll({ supplierReplaces: true }, 'ri-1', 1);
    expect(row('purchase_consignment_receive_items', 'ri-1')).toMatchObject({ returned_qty: 2, returned_closed_qty: 1 });
    expect(row('purchase_consignment_order_items', 'poi-1').received_qty).toBe(1);
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('PARTIALLY_RECEIVED');
  });

  it('an order never received in full stays open after a no-replacement return', async () => {
    await returnAll({}, 'ri-short', 3);
    expect(row('purchase_consignment_order_items', 'poi-short').received_qty).toBe(3);
    expect(row('purchase_consignment_orders', 'pco-short').status).toBe('PARTIALLY_RECEIVED');
  });

  it('a unit returned with no replacement cannot be returned twice', async () => {
    await returnAll();
    const res = await call('POST', '/', {
      supplierId: 'sup-1',
      items: [{ pcReceiveItemId: 'ri-1', materialKind: 'mfg_product', itemCode: 'BED-A', materialName: 'Bed', qtyReturned: 1, unitPriceSen: 0 }],
    });
    expect(res.status).toBe(409);
  });
});

describe('cancelling the return, or changing the answer, recounts the order', () => {
  it('cancelling a no-replacement return clears both returned counts', async () => {
    const id = await returnAll();
    expect((await call('PATCH', `/${id}/cancel`)).status).toBe(200);
    expect(row('purchase_consignment_receive_items', 'ri-1')).toMatchObject({ returned_qty: 0, returned_closed_qty: 0 });
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('RECEIVED');
  });

  it('cancelling a replacement return puts the order back to received', async () => {
    const id = await returnAll({ supplierReplaces: true });
    expect((await call('PATCH', `/${id}/cancel`)).status).toBe(200);
    expect(row('purchase_consignment_order_items', 'poi-1').received_qty).toBe(2);
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('RECEIVED');
  });

  it('a cancelled receive takes its units off the order whatever the return said', async () => {
    await returnAll();
    row('purchase_consignment_receives', 'pcr-1').status = 'CANCELLED';
    await adjustPcReceiveReturnedQty(sb, 'ri-1');
    expect(row('purchase_consignment_order_items', 'poi-1').received_qty).toBe(0);
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('SUBMITTED');
  });

  it('Yes re-opens it, No closes it again', async () => {
    const id = await returnAll();
    expect((await call('PATCH', `/${id}`, { supplierReplaces: true })).status).toBe(200);
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('SUBMITTED');
    expect((await call('PATCH', `/${id}`, { supplierReplaces: false })).status).toBe(200);
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('RECEIVED');
  });

  it('refuses an answer that is not Yes or No', async () => {
    const id = await returnAll();
    const res = await call('PATCH', `/${id}`, { supplierReplaces: 'yes' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('supplier_replaces_invalid');
    expect(row('purchase_consignment_orders', 'pco-1').status).toBe('RECEIVED');
  });
});
