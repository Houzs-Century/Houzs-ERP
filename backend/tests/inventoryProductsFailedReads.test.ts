import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { productTotalsHandler } from '../src/scm/routes/inventory';
import { fakeScm, type FailWhen, type Tables } from './lib/fake-scm-tables';

/** Symptom: when the open lots could not be read, the Inventory list answered 200 with stock 0 and value 0.
 *  Cause: the read's error was logged and the list was built from nothing.
 *  Fix: a figure that could not be read is a load error, never a zero. */

const tables = (): Tables => ({
  v_inventory_product_totals: [{ item_code: 'MATT-K', product_name: 'King', category: 'MATTRESS', total_qty: 64 }],
  v_inventory_lots_open: [{ item_code: 'MATT-K', warehouse_id: 'wh-1', received_at: '2026-08-01', qty_remaining: 64, remaining_value_sen: 4240000, source_doc_type: 'GRN', source_doc_no: 'GRN-1', batch_no: null }],
  inventory_balances: [{ item_code: 'MATT-K', warehouse_id: 'wh-1', qty: 64 }],
  warehouses: [{ id: 'wh-1', code: 'KL', name: 'KL', type: 'warehouse' }, { id: 'wh-2', code: 'SR', name: 'Showroom', type: 'showroom' }],
});

async function list(failWhen: FailWhen, query = '') {
  const app = new Hono();
  app.use('*', async (c, next) => { c.set('supabase' as never, fakeScm(tables(), failWhen).sb as never); await next(); });
  app.get('/', productTotalsHandler as never);
  const res = await app.request(`/${query}`);
  return { status: res.status, body: (await res.json()) as { error?: string; reason?: string; products?: Array<Record<string, unknown>> } };
}

describe('GET /inventory/products refuses instead of showing zero', () => {
  test('all reads answer: the real figures', async () => {
    const r = await list(() => false);
    expect(r.status).toBe(200);
    expect(r.body.products![0]).toMatchObject({ owned_qty: 64, total_value_sen: 4240000 });
  });

  const cases: Array<[string, FailWhen, string]> = [
    ['the open lots', (t) => t === 'v_inventory_lots_open', ''],
    ['the warehouse balances', (t) => t === 'inventory_balances', '?warehouseIds=wh-1'],
    ['the showroom / display balances', (t) => t === 'inventory_balances', ''],
    ['which warehouses are showrooms', (t, cols) => t === 'warehouses' && cols === 'id, type', ''],
    ['the sales order demand', (t) => t === 'mfg_sales_order_items', ''],
    ['the incoming PO lines', (t) => t === 'purchase_order_items', ''],
  ];
  for (const [what, failWhen, query] of cases) {
    test(`${what} unreadable: a load error the page can show`, async () => {
      const r = await list(failWhen, query);
      expect(r.status).toBe(500);
      expect(r.body.error).toBe('load_failed');
      expect(r.body.reason).toMatch(/^Could not load /);
      expect(r.body.products).toBeUndefined();
    });
  }
});
