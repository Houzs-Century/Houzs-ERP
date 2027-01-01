import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { MrpResult } from '../src/scm/routes/mrp';
import { makeFakePostgrest } from './fakePostgrest';

const KL = 'wh-kl';
const claim = (soItemId: string) => ({ soItemId, soDocNo: 'SAMPLE-1', stockQty: 1, source: 'stock', poNumber: null, poEta: null });
const sku = (itemCode: string, soItemId: string) => ({ warehouseId: KL, warehouseCode: 'KL', warehouseName: 'KL', itemCode, variantKey: '', lines: [claim(soItemId)] });
const mrp = { skus: [sku('BED-1', 'line-1'), sku('MATT-1', 'line-2')], sofaSets: [] } as unknown as MrpResult;

vi.mock('../src/scm/lib/list-mrp-source', async (original) => ({
  ...(await original<typeof import('../src/scm/lib/list-mrp-source')>()),
  resolveListMrp: async () => ({ result: mrp, meta: { asOf: '2027-01-01T04:00:00Z', source: 'snapshot', fallback: null, failed: false } }),
}));
vi.mock('../src/scm/lib/so-deliverable-remaining', async (original) => ({
  ...(await original<typeof import('../src/scm/lib/so-deliverable-remaining')>()),
  soDeliveredCounts: async () => new Map(),
}));

import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { mfgSalesOrdersListEnrichment } from '../src/scm/routes/mfg-sales-orders-list-enrichment';

const line = (id: string, item_group: string, item_code: string) => ({
  id, doc_no: 'SAMPLE-1', company_id: 1, item_group, item_code, stock_status: 'READY', cancelled: false, qty: 1, allocated_batch_no: null, warehouse_id: KL,
});
const lot = (id: string, item_code: string, source: Record<string, unknown>) => ({
  id, company_id: 1, warehouse_id: KL, item_code, variant_key: '', qty_remaining: 1, batch_no: null, received_at: '2026-12-01T00:00:00Z', ...source,
});

const READ_MS = 15;

/** The stock figures of one order, with the order in which the database reads started and ended. */
async function stockFigures() {
  const db = makeFakePostgrest({
    warehouses: [],
    mfg_sales_orders: [{ doc_no: 'SAMPLE-1', company_id: 1, status: 'CONFIRMED', processing_date: '2026-12-02', customer_delivery_date: '2027-01-20' }],
    mfg_sales_order_items: [line('line-1', 'BEDFRAME', 'BED-1'), line('line-2', 'MATTRESS', 'MATT-1')],
    mfg_products: [{ code: 'BED-1', category: 'BEDFRAME', company_id: 1 }, { code: 'MATT-1', category: 'MATTRESS', company_id: 1 }],
    inventory_lots: [
      lot('lot-1', 'BED-1', { source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'SAMPLE-GRN-1' }),
      lot('lot-2', 'MATT-1', { source_doc_type: 'ADJUSTMENT', source_doc_id: 'adj-1', source_doc_no: 'SAMPLE-SA-1' }),
    ],
    grns: [{ id: 'grn-1', purchase_order_id: 'po-1' }],
    purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-2612-001', company_id: 1 }],
    stock_adjustments: [{ id: 'adj-1', adjustment_no: 'SAMPLE-SA-1', company_id: 1 }],
    stock_adjustment_lines: [{ id: 'adj-line-1', stock_adjustment_id: 'adj-1', line_no: 1, item_code: 'MATT-1', variant_key: '', batch_no: null, qty: 1, company_id: 1 }],
  }, []);
  const events: string[] = [];
  const timed = (table: string, builder: object): object => new Proxy(builder, {
    get(target, prop) {
      const value = (target as Record<PropertyKey, (...args: unknown[]) => unknown>)[prop]!;
      if (prop !== 'then') return (...args: unknown[]) => timed(table, value(...args) as object);
      return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
        events.push(`ask ${table}`);
        return new Promise((done) => setTimeout(done, READ_MS))
          .then(() => { events.push(`got ${table}`); return builder; })
          .then(ok, no);
      };
    },
  });
  const sb = { from: (table: string) => timed(table, db.from(table) as object) };
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use('*', async (c, next) => {
    c.set('user', { id: SCM_SYSTEM_STAFF_ID });
    c.set('houzsUser', { id: 1, permissions: ['*'], permissions_set: new Set(['*']) });
    c.set('companyId', 1);
    c.set('allowedCompanyIds', [1]);
    c.set('supabase', sb);
    await next();
  });
  app.route('/', mfgSalesOrdersListEnrichment as unknown as Hono<{ Variables: Record<string, unknown> }>);
  const since = performance.now();
  const res = await app.request('/list-mrp-enrichment?docNos=SAMPLE-1', {}, {});
  const body = await res.json() as { enrichment: Record<string, Record<string, unknown>> };
  return { status: res.status, body, events, ms: performance.now() - since };
}

describe('the stock figures of the Sales Orders list', () => {
  it('does not hold the stock lots back until the product categories have answered', async () => {
    const { events } = await stockFigures();
    expect(events).toContain('ask mfg_products');
    expect(events.indexOf('ask inventory_lots')).toBeLessThan(events.indexOf('got mfg_products'));
  });

  it('looks up the receipts and the origins of the lots at the same time', async () => {
    const { events } = await stockFigures();
    expect(events).toContain('ask stock_adjustments');
    expect(events.indexOf('ask stock_adjustments')).toBeLessThan(events.indexOf('got grns'));
  });

  it('answers what it answered when the reads stood in line', async () => {
    const { status, body } = await stockFigures();
    expect(status).toBe(200);
    expect(body).toMatchInlineSnapshot(`
      {
        "enrichment": {
          "SAMPLE-1": {
            "isMainReady": true,
            "planningState": "PENDING_SCHEDULE",
            "sourcePoAdj": true,
            "sourcePoReady": [
              "HC-PO-2612-001",
            ],
            "stockRemark": "READY",
          },
        },
        "mrp": {
          "asOf": "2027-01-01T04:00:00Z",
          "failed": false,
          "fallback": null,
          "source": "snapshot",
        },
      }
    `);
  });
});
