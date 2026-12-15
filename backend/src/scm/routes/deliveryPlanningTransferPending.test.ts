import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const mrpCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../lib/list-mrp-source', async (orig) => ({
  ...(await orig<typeof import('../lib/list-mrp-source')>()),
  coverageMrp: async () => {
    mrpCalls.n += 1;
    return {
      skus: [{ warehouseId: 'blk', itemCode: 'SOFA-1', variantKey: 'grey', stock: 1, lines: [{ soItemId: 'li-1', soDocNo: 'HC-SO-0000-001', stockQty: 1 }] }],
      sofaSets: [],
    };
  },
}));

const { deliveryPlanningBoardHandler } = await import('./delivery-planning');

const so = (docNo: string): Row => ({
  doc_no: docNo, company_id: 1, debtor_code: 'C1', debtor_name: 'A Customer', status: 'CONFIRMED',
  delivery_state: null, customer_state: 'Selangor', customer_country: 'Malaysia',
  customer_delivery_date: '2026-09-01', processing_date: '2026-08-20', local_total_sen: 100_000, balance_sen: 0,
});
const soLine = (docNo: string, id: string): Row => ({
  id, doc_no: docNo, item_code: 'SOFA-1', item_group: 'SOFA', qty: 1, cancelled: false,
  stock_status: 'READY', line_no: 1, created_at: '2026-08-01T00:00:00.000Z',
});
const transfer = (over: Row): Row => ({
  id: 'st-1', transfer_no: '2990-ST-0000-001', company_id: 1, status: 'POSTED', to_warehouse_id: 'blk',
  ack_required: true, acknowledged_at: null, created_at: '2026-08-10T00:00:00.000Z', ...over,
});

function board(transfers: Row[]) {
  const sb = fakeSb({
    warehouses: [],
    mfg_sales_orders: [so('HC-SO-0000-001'), so('HC-SO-0000-002')],
    mfg_sales_order_items: [soLine('HC-SO-0000-001', 'li-1'), soLine('HC-SO-0000-002', 'li-2')],
    delivery_order_items: [],
    delivery_orders: [],
    stock_transfers: transfers,
    stock_transfer_lines: [{ id: 'l1', stock_transfer_id: 'st-1', item_code: 'SOFA-1', variant_key: 'grey', qty: 1 }],
  });
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sb as unknown as Variables['supabase']);
    c.set('companyId', 1 as Variables['companyId']);
    c.set('user', { id: 'u1' } as unknown as Variables['user']);
    c.set('houzsUser', { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as unknown as Variables['houzsUser']);
    await next();
  });
  app.get('/delivery-planning', deliveryPlanningBoardHandler);
  return app;
}

const pending = async (transfers: Row[]) => {
  const res = await board(transfers).request('/delivery-planning');
  const body = (await res.json()) as { orders?: Array<{ so_doc_no: string; transfer_pending?: string }> };
  return Object.fromEntries((body.orders ?? []).map((o) => [o.so_doc_no, o.transfer_pending ?? null]));
};

describe('GET /delivery-planning: orders whose stock is on an unacknowledged transfer', () => {
  it('marks only the order that the transfer covers, with the transfer number', async () => {
    expect(await pending([transfer({})])).toEqual({ 'HC-SO-0000-001': '2990-ST-0000-001', 'HC-SO-0000-002': null });
  });

  it('marks nothing once the transfer is acknowledged, and does not read MRP for it', async () => {
    mrpCalls.n = 0;
    expect(await pending([transfer({ acknowledged_at: '2026-08-11T00:00:00.000Z' })])).toEqual({ 'HC-SO-0000-001': null, 'HC-SO-0000-002': null });
    expect(mrpCalls.n).toBe(0);
  });

  it('ignores a cancelled transfer and another company\'s transfer', async () => {
    expect(await pending([transfer({ status: 'CANCELLED' })])).toEqual({ 'HC-SO-0000-001': null, 'HC-SO-0000-002': null });
    expect(await pending([transfer({ company_id: 2 })])).toEqual({ 'HC-SO-0000-001': null, 'HC-SO-0000-002': null });
  });
});
