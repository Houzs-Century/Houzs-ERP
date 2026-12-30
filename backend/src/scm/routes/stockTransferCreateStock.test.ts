import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const applied: string[] = [];
const lot = (over: Partial<Row> = {}): Row => ({ warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', batch_no: null, qty_remaining: 6, company_id: 1, ...over });

function makeSb(lots: Row[]) {
  applied.length = 0;
  return Object.assign(fakeSb({
    stock_transfers: [], stock_transfer_lines: [], inventory_movements: [],
    warehouses: [{ id: 'wh-1', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }, { id: 'wh-2', code: 'PG', name: 'PG WAREHOUSE', company_id: 1 }],
    v_inventory_lots_open: lots,
    entity_audit_log: [], app_config: [], rack_movements: [], rack_stock: [], dead_stock_tags: [],
  }), { rpc: async (name: string) => { applied.push(name); return { data: true, error: null }; } });
}

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/stock-allocation-job', () => ({ recomputeAllocationAfterSave: async () => undefined }));

let sb = makeSb([]);
const CALLER = { id: '7', email: 'buyer@houzs.test', app_metadata: {}, user_metadata: { name: 'Buyer' }, aud: 'authenticated', created_at: '' } as unknown as User;
const { stockTransfers } = await import('./stock-transfers');

function create(items: Array<Record<string, unknown>>) {
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', 1);
    c.set('companyCode', 'HOUZS');
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  a.route('/', stockTransfers);
  return a.request('/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', needsDelivery: false, items }),
  });
}

describe('a new stock transfer and what the sending warehouse holds', () => {
  it('is posted when the warehouse holds every line, to the last piece', async () => {
    sb = makeSb([lot({ qty_remaining: 2, batch_no: 'PO-1' }), lot({ qty_remaining: 4 })]);
    const res = await create([{ itemCode: 'SKU-1', variantKey: '', qty: 6 }]);
    expect(res.status).toBe(201);
    expect(applied).toContain('fn_stock_transfer_apply');
  });

  it('is refused, with nothing saved and the form free to be posted again, when a line is over', async () => {
    sb = makeSb([lot({ qty_remaining: 1 })]);
    const res = await create([{ itemCode: 'SKU-1', variantKey: '', qty: 4 }]);
    expect(res.status).toBe(409);
    expect(res.headers.get('Idempotency-Outcome')).toBeTruthy();
    expect(await res.json()).toMatchObject({
      error: 'insufficient_stock', warehouse: 'KL', shortages: [{ itemCode: 'SKU-1', requested: 4, available: 1 }],
      message: 'KL does not have enough to send, so nothing was saved. SKU-1: needs 4, 1 there now. Lower the quantity, or receive the goods first.',
    });
    expect(sb.tables.stock_transfers).toEqual([]);
    expect(applied).not.toContain('fn_stock_transfer_apply');
  });

  it('adds up two lines of the same item', async () => {
    sb = makeSb([lot()]);
    const res = await create([{ itemCode: 'SKU-1', variantKey: '', qty: 4 }, { itemCode: 'SKU-1', variantKey: '', qty: 3 }]);
    expect(await res.json()).toMatchObject({ shortages: [{ requested: 7, available: 6 }] });
  });

  it.each([
    ['another warehouse', { warehouse_id: 'wh-2' }], ['another company', { company_id: 2 }], ['another variant', { variant_key: 'fabric=A' }],
  ])('does not count stock of %s', async (_what, over) => {
    sb = makeSb([lot(over)]);
    expect((await create([{ itemCode: 'SKU-1', variantKey: '', qty: 1 }])).status).toBe(409);
  });

  it('holds a line that must take one batch to that batch', async () => {
    sb = makeSb([lot({ qty_remaining: 5 }), lot({ qty_remaining: 1, batch_no: 'PO-1' })]);
    const res = await create([{ itemCode: 'SKU-1', variantKey: '', qty: 2, batchNo: 'PO-1', strictBatch: true }]);
    expect(await res.json()).toMatchObject({ shortages: [{ batchNo: 'PO-1', requested: 2, available: 1 }] });
  });
});
