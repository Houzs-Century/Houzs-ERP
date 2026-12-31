import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const receipt = (over: Row): Row => ({
  id: 'g-1', grn_number: 'GRN-1', company_id: 1, supplier_id: 'sup-1', status: 'POSTED', received_at: '2026-12-01',
  delivery_note_ref: 'DO 7', warehouse_id: 'wh-1', currency: 'MYR', exchange_rate: 1, ...over,
});
const missing: Record<string, string[]> = {};
const sb = Object.assign(fakeSb({
  grns: [], grn_items: [],
  purchase_orders: [{ id: 'po-1', po_number: 'PO-1', company_id: 1, supplier_id: 'sup-1', status: 'SUBMITTED', on_hold: false, currency: 'MYR', purchase_location_id: 'wh-1' }],
  purchase_order_items: [{ id: 'poi-1', company_id: 1, purchase_order_id: 'po-1', material_kind: 'mfg_product', item_code: 'X-1', material_name: 'Widget', qty: 1, received_qty: 0, unit_price_sen: 100, warehouse_id: 'wh-1' }],
  inventory_movements: [], entity_audit_log: [], app_config: [],
  mfg_products: [{ code: 'X-1', company_id: 1, status: 'ACTIVE' }],
  warehouses: [{ id: 'wh-1', company_id: 1, is_default: true, code: 'MAIN' }],
}, missing), { rpc: async () => ({ data: true, error: null }) });
vi.mock('../middleware/auth', async (original) => ({
  ...(await original<object>()),
  supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
const { grns } = await import('./grns');

const CALLER = { id: 'u1', app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '' } satisfies User;
const STAFF = { id: 5, name: 'Store', permissions: ['*'], permissions_set: new Set(['*']) } as unknown as Variables['houzsUser'];
const send = (method: string, path: string, body: Row) => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => { c.set('user', CALLER); c.set('companyId', 1); c.set('houzsUser', STAFF); c.set('supabase', sb as unknown as Variables['supabase']); await next(); });
  app.route('/', grns);
  return app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
};
const create = (over: Row = {}) => send('POST', '/', {
  supplierId: 'sup-1', warehouseId: 'wh-1', deliveryNoteRef: '#do7.', asDraft: true,
  items: [{ materialKind: 'mfg_product', itemCode: 'X-1', materialName: 'Widget', qtyReceived: 1, qtyAccepted: 1, unitPriceSen: 100 }], ...over,
});

beforeEach(() => { sb.tables.grns = [receipt({})]; delete missing.grns; });

describe('a new receipt', () => {
  it('is refused and names the receipt that has the number', async () => {
    const res = await create();
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string; receipts: string[] };
    expect(body).toMatchObject({ error: 'supplier_do_received_twice', receipts: ['GRN-1'] });
    expect(body.message).toContain('GRN-1 (');
    expect(sb.tables.grns).toHaveLength(1);
  });

  it('is saved with receiveAnyway', async () => {
    expect((await create({ receiveAnyway: true })).status).toBe(201);
    expect(sb.tables.grns).toHaveLength(2);
  });

  it.each<[string, Row]>([
    ['a cancelled receipt', { status: 'CANCELLED' }], ['another supplier', { supplier_id: 'sup-2' }], ['another company', { company_id: 2 }], ['another number', { delivery_note_ref: 'DO 8' }],
  ])('does not count %s', async (_name, over) => {
    sb.tables.grns = [receipt(over)];
    expect((await create()).status).toBe(201);
  });

  it('is not saved when the other receipts cannot be read', async () => {
    missing.grns = ['delivery_note_ref'];
    expect((await create()).status).toBe(503);
    expect(sb.tables.grns).toHaveLength(1);
  });
});

it('receiving whole purchase orders is refused the same way', async () => {
  const res = await send('POST', '/from-pos', { purchaseOrderIds: ['po-1'], deliveryNoteRef: 'do7' });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: 'supplier_do_received_twice' });
  expect(sb.tables.grns).toHaveLength(1);
});

describe('an edited receipt', () => {
  beforeEach(() => { sb.tables.grns = [receipt({}), receipt({ id: 'g-2', grn_number: 'GRN-2', delivery_note_ref: 'DO 9' })]; });

  it('is asked about a number it changes to', async () => {
    expect((await send('PATCH', '/g-2', { deliveryNoteRef: 'do 7' })).status).toBe(409);
    expect(sb.tables.grns![1]!.delivery_note_ref).toBe('DO 9');
    expect((await send('PATCH', '/g-2', { deliveryNoteRef: 'DO 7', receiveAnyway: true })).status).toBe(200);
  });

  it('is not asked again about a number it already has', async () => {
    sb.tables.grns![1]!.delivery_note_ref = 'DO 7';
    expect((await send('PATCH', '/g-2', { deliveryNoteRef: 'DO 7', notes: 'x' })).status).toBe(200);
  });
});
