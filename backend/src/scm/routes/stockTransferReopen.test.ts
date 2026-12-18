import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

type Rpc = (name: string) => Promise<{ data: unknown; error: { message: string } | null }>;
const applied: string[] = [];
const okRpc: Rpc = async (name) => { applied.push(name); return { data: true, error: null }; };

function makeSb(over: { transfer?: Partial<Row>; lots?: Row[]; movements?: Row[]; lines?: Row[]; rpc?: Rpc } = {}) {
  applied.length = 0;
  return Object.assign(fakeSb({
    stock_transfers: [{
      id: 'st-1', transfer_no: 'HC-ST-2612-002', status: 'CANCELLED', company_id: 1,
      from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-12-17',
      notes: null, posted_at: '2026-12-17T00:00:00Z', cancelled_at: '2026-12-17T01:00:00Z', created_at: '2026-12-17T00:00:00Z', created_by: null,
      ds_relabel: false, ack_required: true, acknowledged_at: '2026-12-17T00:30:00Z', acknowledged_by: 'u-9', acknowledged_by_name: 'Logistic',
      ...over.transfer,
    }],
    warehouses: [{ id: 'wh-1', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }, { id: 'wh-2', code: 'PG', name: 'PG WAREHOUSE', company_id: 1 }],
    stock_transfer_lines: over.lines ?? [
      { id: 'li-1', stock_transfer_id: 'st-1', item_code: 'SKU-1', product_name: 'Mattress', variant_key: '', qty: 4, batch_no: null, strict_batch: null, relabel_batch_no: null, rack_id: null, created_at: '2026-12-17T00:00:00Z' },
    ],
    v_inventory_lots_open: over.lots ?? [{ warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', batch_no: null, qty_remaining: 6, company_id: 1 }],
    inventory_movements: over.movements ?? [
      { id: 'm-out', movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', batch_no: null, qty: 4, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', company_id: 1 },
      { id: 'm-in', movement_type: 'IN', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', batch_no: null, qty: 4, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', company_id: 1 },
      { id: 'r-out', movement_type: 'IN', warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', batch_no: null, qty: 4, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', company_id: 1, reverses_movement_id: 'm-out' },
      { id: 'r-in', movement_type: 'OUT', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', batch_no: null, qty: 4, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', company_id: 1, reverses_movement_id: 'm-in' },
    ],
    entity_audit_log: [], app_config: [], rack_movements: [], rack_stock: [], dead_stock_tags: [],
  }), { rpc: over.rpc ?? okRpc });
}

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/stock-allocation-job', () => ({ recomputeAllocationAfterSave: async () => undefined }));

let sb = makeSb();
const CALLER = { id: '7', email: 'buyer@houzs.test', app_metadata: {}, user_metadata: { name: 'Buyer' }, aud: 'authenticated', created_at: '' } as unknown as User;
const { stockTransfers } = await import('./stock-transfers');

function app() {
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', 1);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  a.route('/', stockTransfers);
  return a;
}
const reopen = (reason: unknown = 'Cancelled by mistake') => app().request('/st-1/reopen', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }),
});
const head = () => sb.tables.stock_transfers[0]!;

describe('stock transfer reopen', () => {
  it('moves the goods again, posts the transfer, asks for a new receipt and records the reason', async () => {
    sb = makeSb();
    const res = await reopen();
    expect(res.status).toBe(200);
    expect(applied).toContain('fn_stock_transfer_apply');
    expect(head()).toMatchObject({ status: 'POSTED', cancelled_at: null, acknowledged_at: null, acknowledged_by: null, acknowledged_by_name: null });
    const audit = sb.tables.entity_audit_log.find((r) => r.action === 'REOPEN');
    expect(audit).toMatchObject({ entity_id: 'st-1', status_snapshot: 'POSTED' });
    expect(String(audit?.note)).toContain('Cancelled by mistake');
  });

  it('needs a reason', async () => {
    sb = makeSb();
    const res = await reopen('  ');
    expect(res.status).toBe(400);
    expect(head().status).toBe('CANCELLED');
    expect(applied).toEqual([]);
  });

  it('refuses when the sending warehouse no longer holds the goods, and changes nothing', async () => {
    sb = makeSb({ lots: [{ warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', batch_no: null, qty_remaining: 1, company_id: 1 }] });
    const res = await reopen();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: 'insufficient_stock', warehouse: 'KL WAREHOUSE',
      shortages: [{ itemCode: 'SKU-1', requested: 4, available: 1 }],
    });
    expect(head()).toMatchObject({ status: 'CANCELLED', acknowledged_at: '2026-12-17T00:30:00Z' });
    expect(applied).not.toContain('fn_stock_transfer_apply');
  });

  it('refuses a transfer that is not cancelled', async () => {
    sb = makeSb({ transfer: { status: 'POSTED', cancelled_at: null } });
    expect((await reopen()).status).toBe(409);
    expect(applied).toEqual([]);
  });

  it('refuses while the cancel has not moved all the stock back', async () => {
    sb = makeSb({ movements: [
      { id: 'm-out', movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', batch_no: null, qty: 4, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', company_id: 1 },
      { id: 'm-in', movement_type: 'IN', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', batch_no: null, qty: 4, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', company_id: 1 },
    ] });
    const res = await reopen();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'cancel_unfinished' });
    expect(head().status).toBe('CANCELLED');
  });

  it('refuses a transfer that moved DS numbers', async () => {
    sb = makeSb({ transfer: { ds_relabel: true } });
    expect(await (await reopen()).json()).toMatchObject({ error: 'ds_transfer_locked' });
    expect(head().status).toBe('CANCELLED');
  });

  it('stays cancelled, with its old receipt, when the stock move fails', async () => {
    sb = makeSb({ rpc: async (name) => (name === 'fn_stock_transfer_apply' ? { data: null, error: { message: 'strict_batch: SKU-1 needs 4' } } : { data: true, error: null }) });
    const res = await reopen();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'transfer_movements_failed' });
    expect(head()).toMatchObject({ status: 'CANCELLED', cancelled_at: '2026-12-17T01:00:00Z', acknowledged_at: '2026-12-17T00:30:00Z', acknowledged_by: 'u-9' });
  });

  it('does not reach another company\'s transfer', async () => {
    sb = makeSb({ transfer: { company_id: 2 } });
    expect((await reopen()).status).toBe(404);
    expect(head().status).toBe('CANCELLED');
  });
});
