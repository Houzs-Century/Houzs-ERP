import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const SA = 'HC-SA-2612-010';
const SAC = 'HC-SA-2612-011';
const move = (id: string, doc: string, docNo: string, item: string, qty: number, batch: string | null, extra: Row = {}) => ({
  id, movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: item, variant_key: '', batch_no: batch, qty,
  unit_cost_sen: qty > 0 ? 1000 : 0, source_doc_type: 'ADJUSTMENT', source_doc_id: doc, source_doc_no: docNo,
  created_at: '2026-12-20T00:00:00Z', company_id: 1, reverses_movement_id: null, ...extra,
});
const line = (doc: string, no: number, item: string, qty: number, batch: string | null, cost: number | null) => ({
  id: `${doc}-l${no}`, stock_adjustment_id: doc, company_id: 1, line_no: no, item_code: item, product_name: item,
  item_group: null, variants: null, description2: null, variant_key: '', batch_no: batch, qty, unit_cost_sen: cost,
  reason_code: qty > 0 ? 'FOUND' : 'DAMAGE', notes: null, rack_id: null,
});

function makeSb(over: { fLeft?: number; wOpen?: number; extraLines?: Row[] } = {}) {
  return Object.assign(fakeSb({
    warehouses: [{ id: 'wh-1', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }],
    stock_adjustments: [
      { id: 'sa-1', adjustment_no: SA, warehouse_id: 'wh-1', notes: null, company_id: 1, status: 'POSTED', cancelled_at: null, cancelled_by: null, cancel_reason: null, source_stock_take_id: null, created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z' },
      { id: 'sa-c', adjustment_no: SAC, warehouse_id: 'wh-1', notes: null, company_id: 1, status: 'CANCELLED', cancelled_at: '2026-12-20T05:00:00Z', cancelled_by: null, cancel_reason: 'Wrong warehouse', source_stock_take_id: null, created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T05:00:00Z' },
    ],
    stock_adjustment_lines: [
      line('sa-1', 1, 'SKU-F', 5, SA, 1000),
      line('sa-1', 2, 'SKU-W', -2, null, null),
      line('sa-c', 1, 'SKU-F', 3, SAC, 800),
      line('sa-c', 2, 'SKU-W', -1, null, null),
      ...(over.extraLines ?? []),
    ],
    inventory_movements: [
      move('m-f', 'sa-1', SA, 'SKU-F', 5, SA),
      move('m-w', 'sa-1', SA, 'SKU-W', -2, null),
      move('c-f', 'sa-c', SAC, 'SKU-F', 3, SAC),
      move('c-w', 'sa-c', SAC, 'SKU-W', -1, null),
      move('c-rf', 'sa-c', SAC, 'SKU-F', -3, SAC, { reverses_movement_id: 'c-f' }),
      move('c-rw', 'sa-c', SAC, 'SKU-W', 1, null, { reverses_movement_id: 'c-w' }),
    ],
    inventory_lots: [
      { id: 'lot-f', movement_id: 'm-f', warehouse_id: 'wh-1', item_code: 'SKU-F', variant_key: '', batch_no: SA, qty_remaining: over.fLeft ?? 5, unit_cost_sen: 1000, source_doc_type: 'ADJUSTMENT', received_at: '2026-12-20T00:00:00Z', company_id: 1 },
      { id: 'lot-w', movement_id: 'g-1', warehouse_id: 'wh-1', item_code: 'SKU-W', variant_key: '', batch_no: null, qty_remaining: over.wOpen ?? 10, unit_cost_sen: 500, source_doc_type: 'GRN', received_at: '2026-11-01T00:00:00Z', company_id: 1 },
    ],
    v_inventory_lots_open: [
      { id: 'lot-w', warehouse_id: 'wh-1', item_code: 'SKU-W', variant_key: '', batch_no: null, qty_remaining: over.wOpen ?? 10, unit_cost_sen: 500, received_at: '2026-11-01T00:00:00Z', company_id: 1 },
    ],
    mfg_sales_order_items: [
      { id: 'so-1', doc_no: 'HC-SO-2612-014', item_code: 'SKU-F', qty: 2, warehouse_id: 'wh-1', allocated_batch_no: SA, stock_status: 'READY', cancelled: false, company_id: 1 },
    ],
    entity_audit_log: [], app_config: [], dead_stock_tags: [],
  }), { rpc: async () => ({ data: true, error: null }) });
}

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/stock-allocation-job', () => ({ recomputeAllocationAfterSave: async () => undefined }));
vi.mock('../lib/oversell-retrocost', () => ({ reconcileUncostedAfterIn: async () => ({ reconciled: 0, affectedDoIds: [] }) }));

let sb = makeSb();
beforeEach(() => { sb = makeSb(); });

const CALLER = { id: '7', email: 'store@houzs.test', app_metadata: {}, user_metadata: { name: 'Store' }, aud: 'authenticated', created_at: '' } as unknown as User;
const { inventoryAdjustments } = await import('./inventory-adjustments');

function call(method: string, path: string, body?: Record<string, unknown>) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', 1);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  app.route('/', inventoryAdjustments);
  return app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
const head = (id: string) => (sb.tables.stock_adjustments as Row[]).find((h) => h.id === id)!;
const newMoves = (id: string, before: number) => (sb.tables.inventory_movements as Row[]).filter((m) => m.source_doc_id === id).slice(before);
const audit = (action: string) => (sb.tables.entity_audit_log as Row[]).find((r) => r.action === action);

describe('stock adjustment cancel (HC-0294)', () => {
  it('puts every unit back exactly where it came from and keeps the document as CANCELLED with its reason', async () => {
    const res = await call('POST', '/sa-1/cancel', { reason: 'Keyed into the wrong warehouse' });
    expect(res.status).toBe(200);
    expect(head('sa-1')).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Keyed into the wrong warehouse' });
    expect(head('sa-1').cancelled_at).toBeTruthy();
    expect(newMoves('sa-1', 2).map((m) => [m.item_code, m.qty, m.reverses_movement_id])).toEqual([
      ['SKU-W', 2, 'm-w'],
      ['SKU-F', -5, 'm-f'],
    ]);
    expect(audit('CANCEL')).toMatchObject({ entity_id: 'sa-1', status_snapshot: 'CANCELLED' });
    expect(String(audit('CANCEL')?.note)).toContain('Keyed into the wrong warehouse');
  });

  it('needs a reason and changes nothing without one', async () => {
    const res = await call('POST', '/sa-1/cancel', { reason: '  ' });
    expect(res.status).toBe(400);
    expect(head('sa-1').status).toBe('POSTED');
    expect(newMoves('sa-1', 2)).toEqual([]);
  });

  it('is refused when the stock it added was already used, writing nothing', async () => {
    sb = makeSb({ fLeft: 1 });
    const res = await call('POST', '/sa-1/cancel', { reason: 'Wrong warehouse' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('goods_already_moved');
    expect(head('sa-1').status).toBe('POSTED');
    expect(newMoves('sa-1', 2)).toEqual([]);
  });

  it('refuses a second cancel', async () => {
    const res = await call('POST', '/sa-c/cancel', { reason: 'Again' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('already_cancelled');
  });

  it('locks the lines of a cancelled adjustment', async () => {
    const res = await call('PATCH', '/sa-c', { notes: 'x' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('adjustment_cancelled');
  });

  it('previews the stock coming off and the sales orders holding it', async () => {
    const res = await call('GET', '/sa-1/cancel-preview');
    expect(res.status).toBe(200);
    const body = await res.json() as { warehouse: string; moves: unknown[]; soLosing: unknown[] };
    expect(body.warehouse).toBe('KL WAREHOUSE');
    expect(body.moves).toEqual([{ itemCode: 'SKU-W', batchNo: null, qty: 2 }, { itemCode: 'SKU-F', batchNo: SA, qty: -5 }]);
    expect(body.soLosing).toEqual([{ soDocNo: 'HC-SO-2612-014', itemCode: 'SKU-F', qty: 2 }]);
  });

  it('says up front when the cancel would be refused, before staff type a reason', async () => {
    sb = makeSb({ fLeft: 1 });
    const body = await (await call('GET', '/sa-1/cancel-preview')).json() as { refusal: string | null };
    expect(body.refusal).toContain(SA);
    sb = makeSb();
    expect((await (await call('GET', '/sa-1/cancel-preview')).json() as { refusal: string | null }).refusal).toBeNull();
  });
});

describe('stock adjustment reopen (HC-0294)', () => {
  it('posts the same lines again at their saved cost and goes back to POSTED', async () => {
    const res = await call('POST', '/sa-c/reopen', { reason: 'Cancelled by mistake' });
    expect(res.status).toBe(200);
    expect(head('sa-c')).toMatchObject({ status: 'POSTED', cancelled_at: null, cancelled_by: null, cancel_reason: null });
    expect(newMoves('sa-c', 4).map((m) => [m.item_code, m.batch_no, m.qty, m.unit_cost_sen])).toEqual([
      ['SKU-F', SAC, 3, 800],
      ['SKU-W', null, -1, 0],
    ]);
    expect(String(audit('REOPEN')?.note)).toContain('Cancelled by mistake');
  });

  it('is refused when the write-off stock is no longer there, staying cancelled', async () => {
    sb = makeSb({ wOpen: 0 });
    const res = await call('POST', '/sa-c/reopen', { reason: 'Cancelled by mistake' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('insufficient_stock');
    expect(head('sa-c')).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Wrong warehouse' });
    expect(newMoves('sa-c', 4)).toEqual([]);
  });

  it('needs a reason', async () => {
    expect((await call('POST', '/sa-c/reopen', {})).status).toBe(400);
    expect(head('sa-c').status).toBe('CANCELLED');
  });

  it('only reopens a cancelled adjustment', async () => {
    const res = await call('POST', '/sa-1/reopen', { reason: 'x' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('not_cancelled');
  });

  it('will not reopen an adjustment that gave DS numbers', async () => {
    sb = makeSb({ extraLines: [line('sa-c', 3, 'SOFA-1', 1, 'HC-DS001', 900)] });
    const res = await call('POST', '/sa-c/reopen', { reason: 'x' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('ds_adjustment_locked');
  });

  it('never touches another company\'s adjustment', async () => {
    (sb.tables.stock_adjustments as Row[]).find((h) => h.id === 'sa-c')!.company_id = 2;
    expect((await call('POST', '/sa-c/reopen', { reason: 'x' })).status).toBe(404);
    expect((await call('POST', '/sa-c/cancel', { reason: 'x' })).status).toBe(404);
  });
});
