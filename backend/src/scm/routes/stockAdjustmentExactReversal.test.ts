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
vi.mock('../lib/pg-supabase-transaction', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runScmPgCommand: async (c: { get(k: 'supabase'): unknown }, command: (tx: unknown) => Promise<Response>) => {
    const tables = sb.tables as Record<string, Row[]>;
    const snapshot = JSON.parse(JSON.stringify(tables)) as Record<string, Row[]>;
    const restore = () => { for (const k of Object.keys(tables)) tables[k]!.splice(0, tables[k]!.length, ...(snapshot[k] ?? [])); };
    try {
      const res = await command(c.get('supabase'));
      if (!res.ok) restore();
      return res;
    } catch {
      restore();
      return new Response(JSON.stringify({ error: 'command_failed' }), { status: 500 });
    }
  },
}));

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

describe('Houzs pooled write-offs (#6233): edit and cancel group the same way', () => {
  it('a pooled write-off edited to -1 and then cancelled moves exactly its own lots, nothing unnamed', async () => {
    addHouzsPooledDocs();
    const edit = await call('PATCH', '/sa-p', { lines: [line('CH-3', -1)] }, 1);
    expect(edit.status).toBe(200);
    expect(named('sa-p')).toEqual([[3, 'm-b', null], [1, 'm-a', null]]);
    const cancel = await call('POST', '/sa-p/cancel', null, 1);
    expect(cancel.status).toBe(200);
    expect(named('sa-p')).toEqual([[3, 'm-b', null], [1, 'm-a', null], [1, 'm-a', null]]);
  });

  it('a named reversal row is never re-split across the pool; only the fresh write-off is', async () => {
    addHouzsPooledDocs();
    const res = await call('PATCH', '/sa-l', { lines: [line('CH-4', -2)] }, 1);
    expect(res.status).toBe(200);
    expect(named('sa-l')).toEqual([[-5, 'm-l', null], [-1, null, 'HC-SA-2611-001'], [-1, null, null]]);
  });
});

describe('cancel is one transaction and safe to run again', () => {
  it('a failed reversal insert leaves it POSTED with nothing written and no audit', async () => {
    const realFrom = sb.from.bind(sb);
    sb.from = ((t: string) => {
      const q = realFrom(t);
      if (t !== 'inventory_movements') return q;
      return Object.assign(q, { insert: () => Promise.resolve({ data: null, error: { message: 'disk full' } }) });
    }) as typeof sb.from;
    const res = await call('POST', '/sa-w/cancel', null);
    expect(res.status).toBe(500);
    expect(header('sa-w').status).toBe('POSTED');
    expect(docMovements('sa-w')).toHaveLength(1);
    expect((sb.tables.entity_audit_log as Row[]).some((a) => a.action === 'CANCEL')).toBe(false);
  });

  it('a CANCELLED adjustment whose stock was never put back (stuck) is reversed by running cancel again', async () => {
    header('sa-w').status = 'CANCELLED';
    const res = await call('POST', '/sa-w/cancel', null);
    expect(res.status).toBe(200);
    expect(named('sa-w')).toEqual([[3, 'm-w', null]]);
    await call('POST', '/sa-w/cancel', null);
    expect(docMovements('sa-w')).toHaveLength(2);
  });

  it('a partly reversed CANCELLED adjustment gets only what is still left', async () => {
    header('sa-w').status = 'CANCELLED';
    (sb.tables.inventory_movements as Row[]).push(
      { id: 'm-w2', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null, qty: 2,
        reverses_movement_id: 'm-w', source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-w', created_at: '2026-12-02T00:00:00Z', company_id: 2 },
    );
    const res = await call('POST', '/sa-w/cancel', null);
    expect(res.status).toBe(200);
    expect(docMovements('sa-w').slice(2).map((m) => [m.qty, m.reverses_movement_id])).toEqual([[1, 'm-w']]);
  });
});

describe('edit and cancel cannot slip past each other', () => {
  it('an edit whose claim finds the adjustment cancelled meanwhile writes nothing', async () => {
    const realFrom = sb.from.bind(sb);
    let headerCalls = 0;
    sb.from = ((t: string) => {
      if (t === 'stock_adjustments' && ++headerCalls === 2) header('sa-w').status = 'CANCELLED';
      return realFrom(t);
    }) as typeof sb.from;
    const res = await call('PATCH', '/sa-w', { lines: [line('CH-1', -1)] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('adjustment_cancelled');
    expect(docMovements('sa-w')).toHaveLength(1);
    expect((sb.tables.stock_adjustment_lines as Row[]).filter((l) => l.stock_adjustment_id === 'sa-w').map((l) => l.qty)).toEqual([-3]);
  });

  it('cancel reads the movements after its claim, so an edit that landed first is reversed too', async () => {
    const realFrom = sb.from.bind(sb);
    let headerCalls = 0;
    sb.from = ((t: string) => {
      if (t === 'stock_adjustments' && ++headerCalls === 2) {
        (sb.tables.inventory_movements as Row[]).push(
          { id: 'm-w3', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null, qty: -1,
            source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-w', created_at: '2026-12-02T00:00:00Z', company_id: 2 },
        );
      }
      return realFrom(t);
    }) as typeof sb.from;
    const res = await call('POST', '/sa-w/cancel', null);
    expect(res.status).toBe(200);
    const back = docMovements('sa-w').slice(2).map((m) => [m.qty, m.reverses_movement_id]);
    expect(back).toEqual(expect.arrayContaining([[3, 'm-w'], [1, 'm-w3']]));
    expect(back).toHaveLength(2);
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
