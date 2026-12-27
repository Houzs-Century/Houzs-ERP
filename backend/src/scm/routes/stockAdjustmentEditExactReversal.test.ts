/* Owner decision 2026-12-02 (4A): editing a stock adjustment names the movement
   it undoes (reverses_movement_id), so the units leave or return to that
   movement's own lot, and an edit whose found stock was already used is refused.
   Cancel and Reopen are tested in stockAdjustmentCancel.test.ts. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

function makeSb(foundLotLeft = 5) {
  return Object.assign(
    fakeSb({
      warehouses: [{ id: 'wh-1', code: 'KL', name: 'KL', company_id: 2 }],
      stock_adjustments: [
        { id: 'sa-w', adjustment_no: '2990-SA-2612-001', warehouse_id: 'wh-1', notes: null, company_id: 2, status: 'POSTED',
          created_by: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'sa-f', adjustment_no: '2990-SA-2612-002', warehouse_id: 'wh-1', notes: null, company_id: 2, status: 'POSTED',
          created_by: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      stock_adjustment_lines: [
        { id: 'l-w', stock_adjustment_id: 'sa-w', company_id: 2, line_no: 1, item_code: 'CH-1', product_name: 'Chair',
          item_group: null, variants: null, description2: null, variant_key: '', batch_no: null, qty: -3, reason_code: 'DAMAGE', notes: null },
        { id: 'l-f', stock_adjustment_id: 'sa-f', company_id: 2, line_no: 1, item_code: 'CH-2', product_name: 'Stool',
          item_group: null, variants: null, description2: null, variant_key: '', batch_no: null, qty: 5, reason_code: 'FOUND', notes: null, rack_id: null },
      ],
      inventory_movements: [
        { id: 'm-w', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null,
          qty: -3, unit_cost_sen: 1000, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-w', source_doc_no: '2990-SA-2612-001',
          created_at: '2026-12-01T00:00:00Z', company_id: 2 },
        { id: 'm-f', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null,
          qty: 5, unit_cost_sen: 500, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-f', source_doc_no: '2990-SA-2612-002',
          created_at: '2026-12-01T00:00:00Z', company_id: 2 },
      ],
      v_inventory_lots_open: [
        { warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null, qty_remaining: 7, company_id: 2 },
        { warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null, qty_remaining: 4 + foundLotLeft, company_id: 2 },
      ],
      inventory_lots: [
        { id: 'lot-old', movement_id: 'm-grn', warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null, unit_cost_sen: 400,
          qty_received: 4, qty_remaining: 4, source_doc_type: 'GRN', received_at: '2026-09-01T00:00:00Z', company_id: 2 },
        { id: 'lot-f', movement_id: 'm-f', warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null, unit_cost_sen: 500,
          qty_received: 5, qty_remaining: foundLotLeft, source_doc_type: 'ADJUSTMENT', received_at: '2026-12-01T00:00:00Z', company_id: 2 },
        { id: 'lot-c', movement_id: 'm-grn1', warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null, unit_cost_sen: 1000,
          qty_received: 10, qty_remaining: 7, source_doc_type: 'GRN', received_at: '2026-09-01T00:00:00Z', company_id: 2 },
      ],
      warehouse_rack_movements: [],
      warehouse_rack_items: [],
      warehouse_racks: [],
      entity_audit_log: [],
      app_config: [],
    }),
    { rpc: async (name: string) => ({ data: name === 'next_doc_no_n' ? 1 : true, error: null }) },
  );
}

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/so-stock-allocation', () => ({ recomputeSoStockAllocation: async () => undefined }));
vi.mock('../lib/oversell-retrocost', () => ({ reconcileUncostedAfterIn: async () => ({ reconciled: 0, affectedDoIds: [] }) }));
let sb = makeSb();
beforeEach(() => { sb = makeSb(); });

const docMovements = (id: string) => (sb.tables.inventory_movements as Row[]).filter((m) => m.source_doc_id === id);
const header = (id: string) => (sb.tables.stock_adjustments as Row[]).find((h) => h.id === id)!;

const CALLER = {
  id: '7', email: 'store@houzs.test', app_metadata: {},
  user_metadata: { name: 'Store' }, aud: 'authenticated', created_at: '',
} as unknown as User;

const { inventoryAdjustments } = await import('./inventory-adjustments');

async function call(method: string, path: string, body: Record<string, unknown> | null, companyId = 2) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', companyId);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  app.route('/', inventoryAdjustments);
  return app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

const line = (itemCode: string, qty: number, reasonCode = 'DAMAGE') => ({ itemCode, qty, reasonCode });

describe('edit undoes the old lines exactly', () => {
  it('a write-off cut from -3 to -1 puts 2 back into the lots it came from (names m-w)', async () => {
    const res = await call('PATCH', '/sa-w', { lines: [line('CH-1', -1)] });
    expect(res.status).toBe(200);
    expect(docMovements('sa-w').slice(1).map((m) => [m.qty, m.reverses_movement_id])).toEqual([[2, 'm-w']]);
  });

  it('found stock cut from +5 to +2 takes 3 out of the lot it created (names m-f), not the oldest lot', async () => {
    const res = await call('PATCH', '/sa-f', { lines: [line('CH-2', 2, 'FOUND')] });
    expect(res.status).toBe(200);
    expect(docMovements('sa-f').slice(1).map((m) => [m.qty, m.reverses_movement_id])).toEqual([[-3, 'm-f']]);
  });

  it('found stock flipped +5 to -2 reverses all 5 exactly, then writes off 2 fresh', async () => {
    const res = await call('PATCH', '/sa-f', { lines: [line('CH-2', -2)] });
    expect(res.status).toBe(200);
    expect(docMovements('sa-f').slice(1).map((m) => [m.qty, m.reverses_movement_id ?? null])).toEqual([[-5, 'm-f'], [-2, null]]);
  });

  it('refused when the found stock was already used, and nothing is written', async () => {
    sb = makeSb(1);
    const res = await call('PATCH', '/sa-f', { lines: [line('CH-2', 2, 'FOUND')] });
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('goods_already_moved');
    expect(body.message).toContain('only 1 of the 3');
    expect(docMovements('sa-f')).toHaveLength(1);
  });
});

describe('POST /:id/cancel after an edit puts back only what is left, into the same lots', () => {
  it('a write-off cut to -1 then cancelled returns the last unit to the movement it came from', async () => {
    await call('PATCH', '/sa-w', { lines: [line('CH-1', -1)] });
    const res = await call('POST', '/sa-w/cancel', { reason: 'wrong count' });
    expect(res.status).toBe(200);
    expect(docMovements('sa-w').slice(2).map((m) => [m.qty, m.reverses_movement_id])).toEqual([[1, 'm-w']]);
  });
});

function addHouzsPooledDocs() {
  const t = sb.tables as Record<string, Row[]>;
  t.warehouses!.push({ id: 'wh-h', code: 'HQ', name: 'HQ', company_id: 1 });
  t.stock_adjustments!.push(
    { id: 'sa-p', adjustment_no: 'HC-SA-2612-002', warehouse_id: 'wh-h', notes: null, company_id: 1, status: 'POSTED',
      created_by: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
    { id: 'sa-l', adjustment_no: 'HC-SA-2612-004', warehouse_id: 'wh-h', notes: null, company_id: 1, status: 'POSTED',
      created_by: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
  );
  t.stock_adjustment_lines!.push(
    { id: 'l-p', stock_adjustment_id: 'sa-p', company_id: 1, line_no: 1, item_code: 'CH-3', product_name: 'Bench',
      item_group: null, variants: null, description2: null, variant_key: '', batch_no: null, qty: -5, reason_code: 'DAMAGE', notes: null },
    { id: 'l-l', stock_adjustment_id: 'sa-l', company_id: 1, line_no: 1, item_code: 'CH-4', product_name: 'Lamp',
      item_group: null, variants: null, description2: null, variant_key: '', batch_no: null, qty: 5, reason_code: 'FOUND', notes: null },
  );
  t.inventory_movements!.push(
    { id: 'm-a', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-h', item_code: 'CH-3', variant_key: '', batch_no: 'HC-SA-2611-003',
      qty: -2, unit_cost_sen: 900, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-p', source_doc_no: 'HC-SA-2612-002',
      created_at: '2026-12-01T00:00:00Z', company_id: 1 },
    { id: 'm-b', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-h', item_code: 'CH-3', variant_key: '', batch_no: null,
      qty: -3, unit_cost_sen: 900, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-p', source_doc_no: 'HC-SA-2612-002',
      created_at: '2026-12-01T00:00:01Z', company_id: 1 },
    { id: 'm-l', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-h', item_code: 'CH-4', variant_key: '', batch_no: null,
      qty: 5, unit_cost_sen: 700, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-l', source_doc_no: 'HC-SA-2612-004',
      created_at: '2026-12-01T00:00:00Z', company_id: 1 },
  );
  t.v_inventory_lots_open!.push(
    { id: 'o-3', warehouse_id: 'wh-h', item_code: 'CH-3', variant_key: '', batch_no: null, qty_remaining: 20, received_at: '2026-09-01T00:00:00Z', company_id: 1 },
    { id: 'o-4a', warehouse_id: 'wh-h', item_code: 'CH-4', variant_key: '', batch_no: 'HC-SA-2611-001', qty_remaining: 1, received_at: '2026-10-01T00:00:00Z', company_id: 1 },
    { id: 'o-4b', warehouse_id: 'wh-h', item_code: 'CH-4', variant_key: '', batch_no: null, qty_remaining: 10, received_at: '2026-11-01T00:00:00Z', company_id: 1 },
    { id: 'o-4l', warehouse_id: 'wh-h', item_code: 'CH-4', variant_key: '', batch_no: null, qty_remaining: 5, received_at: '2026-12-01T00:00:00Z', company_id: 1 },
  );
  t.inventory_lots!.push(
    { id: 'lot-l', movement_id: 'm-l', warehouse_id: 'wh-h', item_code: 'CH-4', variant_key: '', batch_no: null, unit_cost_sen: 700,
      qty_received: 5, qty_remaining: 5, source_doc_type: 'ADJUSTMENT', received_at: '2026-12-01T00:00:00Z', company_id: 1 },
  );
}

const named = (id: string) => docMovements(id).slice(id === 'sa-p' ? 2 : 1).map((m) => [m.qty, m.reverses_movement_id ?? null, m.batch_no ?? null]);

describe('company 1 pooled write-offs: a put-back is booked under the batch it was drawn from', () => {
  it('edit to -1, re-save, then cancel: each batch nets to zero against its own draw', async () => {
    addHouzsPooledDocs();
    const edit = await call('PATCH', '/sa-p', { lines: [line('CH-3', -1)] }, 1);
    expect(edit.status).toBe(200);
    expect(named('sa-p')).toEqual([[3, 'm-b', null], [1, 'm-a', 'HC-SA-2611-003']]);
    const again = await call('PATCH', '/sa-p', { lines: [line('CH-3', -1)] }, 1);
    expect(again.status).toBe(200);
    expect(named('sa-p')).toHaveLength(2);
    const cancel = await call('POST', '/sa-p/cancel', { reason: 'wrong count' }, 1);
    expect(cancel.status).toBe(200);
    expect(named('sa-p')).toEqual([[3, 'm-b', null], [1, 'm-a', 'HC-SA-2611-003'], [1, 'm-a', 'HC-SA-2611-003']]);
  });

  it('a named reversal row is never re-split across the pool; only the fresh write-off is', async () => {
    addHouzsPooledDocs();
    const res = await call('PATCH', '/sa-l', { lines: [line('CH-4', -2)] }, 1);
    expect(res.status).toBe(200);
    expect(named('sa-l')).toEqual([[-5, 'm-l', null], [-1, null, 'HC-SA-2611-001'], [-1, null, null]]);
  });
});

describe('an edit takes found stock back from whichever of its own lots still holds it', () => {
  it('+3 (used up) then +5 (all there): editing +8 back to +5 names the lot that still holds the units', async () => {
    const t = sb.tables as Record<string, Row[]>;
    t.inventory_movements!.push(
      { id: 'm-f2', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null,
        qty: 5, unit_cost_sen: 500, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-f', created_at: '2026-12-02T00:00:00Z', company_id: 2 },
    );
    t.inventory_movements!.find((m) => m.id === 'm-f')!.qty = 3;
    t.inventory_lots!.find((l) => l.id === 'lot-f')!.qty_remaining = 0;
    t.inventory_lots!.push({ id: 'lot-f2', movement_id: 'm-f2', warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null,
      unit_cost_sen: 500, qty_received: 5, qty_remaining: 5, source_doc_type: 'ADJUSTMENT', received_at: '2026-12-02T00:00:00Z', company_id: 2 });
    t.stock_adjustment_lines!.find((l) => l.id === 'l-f')!.qty = 8;
    const res = await call('PATCH', '/sa-f', { lines: [line('CH-2', 5, 'FOUND')] });
    expect(res.status).toBe(200);
    expect(docMovements('sa-f').slice(2).map((m) => [m.qty, m.reverses_movement_id])).toEqual([[-3, 'm-f2']]);
  });
});
