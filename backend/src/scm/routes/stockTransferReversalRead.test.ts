import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

function makeSb(unreadable = 'movement_type') {
  return Object.assign(
    fakeSb(
      {
        stock_transfers: [{
          id: 'st-1', transfer_no: 'HC-ST-2609-006', status: 'POSTED', company_id: 1,
          from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-09-01',
          notes: null, posted_at: '2026-09-01T00:00:00Z', cancelled_at: null,
          created_at: '2026-09-01T00:00:00Z', created_by: null,
        }],
        stock_transfer_lines: [
          { id: 'li-1', stock_transfer_id: 'st-1', item_code: 'SKU-1', product_name: 'Sofa', variant_key: '', qty: 2, notes: null, created_at: '2026-09-01T00:00:00Z' },
        ],
        v_inventory_lots_open: [
          { warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', qty_remaining: 6, company_id: 1 },
        ],
        inventory_movements: [],
        entity_audit_log: [],
        app_config: [],
      },
      { inventory_movements: [unreadable] },
    ),
    { rpc: async () => ({ data: true, error: null }) },
  );
}

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));

let sb = makeSb();
const lines = () => sb.tables.stock_transfer_lines.filter((r) => r.stock_transfer_id === 'st-1') as Row[];

const CALLER = {
  id: '7', email: 'buyer@houzs.test', app_metadata: {},
  user_metadata: { name: 'Buyer' }, aud: 'authenticated', created_at: '',
} as unknown as User;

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

describe('stock transfer: a reversal that could not read its movements', () => {
  it('stops an item edit before the lines are replaced or re-applied', async () => {
    sb = makeSb();
    const res = await app().request('/st-1', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ itemCode: 'SKU-1', productName: 'Sofa', variantKey: '', qty: 3 }] }),
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'reversal_incomplete' });
    expect(lines()).toHaveLength(1);
    expect(lines()[0]!.qty).toBe(2);
  });

  it('reports the cancel\'s failed reversal as a list the screen can show', async () => {
    sb = makeSb('product_name');
    const res = await app().request('/st-1/cancel', { method: 'PATCH' });
    const body = await res.json() as { reversalErrors?: unknown };
    expect(Array.isArray(body.reversalErrors)).toBe(true);
    expect((body.reversalErrors as string[])[0]).toMatch(/product_name/);
  });
});

describe('stock transfer: a cancel whose stock did not come back can be finished', () => {
  it('Cancel again re-runs the reversal, and the detail says when it is still owed', async () => {
    const missing: Record<string, string[]> = { inventory_movements: ['product_name'] };
    sb = Object.assign(fakeSb({
      stock_transfers: [{
        id: 'st-1', transfer_no: 'HC-ST-2609-006', status: 'POSTED', company_id: 1,
        from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-09-01',
        notes: null, posted_at: '2026-09-01T00:00:00Z', cancelled_at: null, created_at: '2026-09-01T00:00:00Z', created_by: null,
      }],
      stock_transfer_lines: [],
      inventory_movements: [
        { id: 'm-out', movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', qty: 2, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2609-006', company_id: 1 },
        { id: 'm-in', movement_type: 'IN', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', qty: 2, unit_cost_sen: 100, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2609-006', company_id: 1 },
      ],
      inventory_lots: [{ id: 'l-in', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', batch_no: null, qty_remaining: 2, company_id: 1 }],
      entity_audit_log: [], app_config: [],
    }, missing), { rpc: async () => ({ data: true, error: null }) });

    const first = await app().request('/st-1/cancel', { method: 'PATCH' });
    expect(((await first.json()) as { reversalErrors?: string[] }).reversalErrors?.length).toBe(1);
    expect(sb.tables.stock_transfers[0]!.status).toBe('CANCELLED');

    delete missing.inventory_movements;
    sb.tables.stock_transfers[0]!.cancelled_at = new Date(Date.now() - 2 * 60_000).toISOString();
    const detail = await app().request('/st-1');
    expect(((await detail.json()) as { stockNotBack?: boolean }).stockNotBack).toBe(true);
    const again = await app().request('/st-1/cancel', { method: 'PATCH' });
    expect(again.status).toBe(200);
    const body = await again.json() as { resumed?: boolean; reversal?: { reversed: number }; reversalErrors?: unknown };
    expect(body.resumed).toBe(true);
    expect(body.reversal?.reversed).toBe(2);
    expect(body.reversalErrors).toBeUndefined();
    const after = await app().request('/st-1');
    expect(((await after.json()) as { stockNotBack?: boolean }).stockNotBack).toBe(false);
  });
});

describe('stock transfer: a cancel after the destination sent the goods on', () => {
  it('is refused (409) with the document that took them, and the transfer stays POSTED with nothing reversed', async () => {
    sb = Object.assign(fakeSb({
      stock_transfers: [{
        id: 'st-1', transfer_no: 'HC-ST-2609-006', status: 'POSTED', company_id: 1,
        from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-09-01',
        notes: null, posted_at: '2026-09-01T00:00:00Z', cancelled_at: null, created_at: '2026-09-01T00:00:00Z', created_by: null,
      }],
      stock_transfer_lines: [],
      warehouses: [{ id: 'wh-2', code: 'KL', name: 'KL WAREHOUSE', company_id: 1 }],
      inventory_movements: [
        { id: 'm-out', movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', qty: 2, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2609-006', company_id: 1 },
        { id: 'm-in', movement_type: 'IN', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', qty: 2, unit_cost_sen: 100, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2609-006', company_id: 1 },
        { id: 'm-do', movement_type: 'OUT', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', qty: 2, source_doc_type: 'DO', source_doc_id: 'do-1', source_doc_no: 'HC-DO-2609-001', company_id: 1 },
      ],
      inventory_lots: [],
      entity_audit_log: [], app_config: [],
    }), { rpc: async () => ({ data: true, error: null }) });
    const res = await app().request('/st-1/cancel', { method: 'PATCH' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toContain('These goods have already left KL WAREHOUSE on HC-DO-2609-001');
    expect(sb.tables.stock_transfers[0]!.status).toBe('POSTED');
    expect(sb.tables.inventory_movements).toHaveLength(3);
  });
});

describe('stock transfer: only one Finish cancel runs at a time', () => {
  function cancelledShort(cancelledAt: string) {
    return Object.assign(fakeSb({
      stock_transfers: [{
        id: 'st-1', transfer_no: 'HC-ST-2609-006', status: 'CANCELLED', company_id: 1,
        from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-09-01',
        notes: null, posted_at: '2026-09-01T00:00:00Z', cancelled_at: cancelledAt, created_at: '2026-09-01T00:00:00Z', created_by: null,
      }],
      stock_transfer_lines: [],
      inventory_movements: [
        { id: 'm-out', movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'SKU-1', variant_key: '', qty: 2, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2609-006', company_id: 1 },
        { id: 'm-in', movement_type: 'IN', warehouse_id: 'wh-2', item_code: 'SKU-1', variant_key: '', qty: 2, unit_cost_sen: 100, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2609-006', company_id: 1 },
      ],
      entity_audit_log: [], app_config: [],
    }), { rpc: async () => ({ data: true, error: null }) });
  }
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

  it('two presses at the same instant: one moves the stock back, the other is refused', async () => {
    sb = cancelledShort(minutesAgo(5));
    const [a, b] = await Promise.all([
      app().request('/st-1/cancel', { method: 'PATCH' }),
      app().request('/st-1/cancel', { method: 'PATCH' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const refused = (a.status === 409 ? a : b);
    expect(await refused.json()).toMatchObject({ error: 'cancel_in_progress' });
    expect(sb.tables.inventory_movements).toHaveLength(4);
    const detail = await app().request('/st-1');
    expect(((await detail.json()) as { stockNotBack?: boolean }).stockNotBack).toBe(false);
  });

  it('a press while a cancel stamped under a minute ago may still be running is refused and moves nothing', async () => {
    sb = cancelledShort(new Date().toISOString());
    const res = await app().request('/st-1/cancel', { method: 'PATCH' });
    expect(res.status).toBe(409);
    expect(sb.tables.inventory_movements).toHaveLength(2);
  });

  it('a press after the reversal finished claims again and moves nothing more', async () => {
    sb = cancelledShort(minutesAgo(5));
    expect((await app().request('/st-1/cancel', { method: 'PATCH' })).status).toBe(200);
    sb.tables.stock_transfers[0]!.cancelled_at = minutesAgo(2);
    const again = await app().request('/st-1/cancel', { method: 'PATCH' });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { reversal?: { reversed: number } }).reversal?.reversed).toBe(0);
    expect(sb.tables.inventory_movements).toHaveLength(4);
  });
});
