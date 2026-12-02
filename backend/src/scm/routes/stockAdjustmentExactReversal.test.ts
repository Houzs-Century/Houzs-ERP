/* 4A (owner 2026-12-02): editing a stock adjustment undoes the old lines
   exactly, and a stock adjustment can be cancelled, reversing every movement
   into the same lots (and off the same racks). An undo names the movement it
   undoes (reverses_movement_id) so the FIFO trigger works on that movement's
   own lot instead of the oldest one; a cancel or edit whose found stock was
   already used is refused, as every cancel is (#6185). */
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

async function call(method: string, path: string, body: Record<string, unknown> | null) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', 2);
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

describe('POST /:id/cancel', () => {
  it('a write-off is put back into its exact lots; status CANCELLED; audited', async () => {
    const res = await call('POST', '/sa-w/cancel', null);
    expect(res.status).toBe(200);
    expect(docMovements('sa-w').slice(1).map((m) => [m.movement_type, m.qty, m.reverses_movement_id])).toEqual([['ADJUSTMENT', 3, 'm-w']]);
    expect(header('sa-w').status).toBe('CANCELLED');
    expect(header('sa-w').cancelled_at).toBeTruthy();
    expect((sb.tables.entity_audit_log as Row[]).some((a) => a.action === 'CANCEL' && a.entity_id === 'sa-w')).toBe(true);
  });

  it('found stock leaves the lot it created', async () => {
    const res = await call('POST', '/sa-f/cancel', null);
    expect(res.status).toBe(200);
    expect(docMovements('sa-f').slice(1).map((m) => [m.qty, m.reverses_movement_id])).toEqual([[-5, 'm-f']]);
  });

  it('refused when the found stock was already used (goods already moved); nothing written, still POSTED', async () => {
    sb = makeSb(2);
    const res = await call('POST', '/sa-f/cancel', null);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('goods_already_moved');
    expect(docMovements('sa-f')).toHaveLength(1);
    expect(header('sa-f').status).toBe('POSTED');
  });

  it('a second cancel writes nothing more, and a cancelled adjustment cannot be edited', async () => {
    await call('POST', '/sa-w/cancel', null);
    const again = await call('POST', '/sa-w/cancel', null);
    expect(again.status).toBe(200);
    expect(docMovements('sa-w')).toHaveLength(2);
    const edit = await call('PATCH', '/sa-w', { lines: [line('CH-1', -1)] });
    expect(edit.status).toBe(409);
    expect(((await edit.json()) as { error: string }).error).toBe('adjustment_cancelled');
  });

  it('404s on an adjustment of another company', async () => {
    (sb.tables.stock_adjustments as Row[]).push({ id: 'sa-x', adjustment_no: 'HC-SA-2612-001', warehouse_id: 'wh-1', company_id: 1, status: 'POSTED' });
    const res = await call('POST', '/sa-x/cancel', null);
    expect(res.status).toBe(404);
  });
});
