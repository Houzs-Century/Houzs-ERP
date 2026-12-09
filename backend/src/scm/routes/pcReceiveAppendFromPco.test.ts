import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const seed = (): Record<string, Row[]> => ({
  suppliers: [{ id: 'sup-1', company_id: 2 }, { id: 'sup-2', company_id: 2 }],
  purchase_consignment_orders: [
    { id: 'pco-1', pc_number: '2990-PCO-2612-001', status: 'SUBMITTED', company_id: 2, supplier_id: 'sup-1' },
    { id: 'pco-2', pc_number: '2990-PCO-2612-002', status: 'SUBMITTED', company_id: 2, supplier_id: 'sup-2' },
    { id: 'pco-x', pc_number: 'PCO-2612-009', status: 'SUBMITTED', company_id: 1, supplier_id: 'sup-1' },
  ],
  purchase_consignment_order_items: [
    { id: 'poi-1', purchase_consignment_order_id: 'pco-1', company_id: 2, material_kind: 'mfg_product', item_code: 'SOFA-A', material_name: 'Sofa A', supplier_sku: null, item_group: 'SOFA', description: 'Sofa A', uom: 'UNIT', qty: 5, received_qty: 2, unit_price_sen: 10000, variants: null },
    { id: 'poi-2', purchase_consignment_order_id: 'pco-2', company_id: 2, material_kind: 'mfg_product', item_code: 'BED-B', material_name: 'Bed B', supplier_sku: null, item_group: 'BEDFRAME', description: 'Bed B', uom: 'UNIT', qty: 3, received_qty: 0, unit_price_sen: 5000, variants: null },
    { id: 'poi-x', purchase_consignment_order_id: 'pco-x', company_id: 1, material_kind: 'mfg_product', item_code: 'SOFA-A', material_name: 'Sofa A', supplier_sku: null, item_group: 'SOFA', description: 'Sofa A', uom: 'UNIT', qty: 9, received_qty: 0, unit_price_sen: 10000, variants: null },
  ],
  purchase_consignment_receives: [
    { id: 'pcr-1', receive_number: '2990-PCR-2612-006', status: 'POSTED', company_id: 2, supplier_id: 'sup-1', received_at: '2026-12-08', warehouse_id: 'wh-1', pc_order_no: '2990-PCO-2612-001', subtotal_sen: 20000, total_sen: 20000 },
    { id: 'pcr-old', receive_number: '2990-PCR-2612-001', status: 'POSTED', company_id: 2, supplier_id: 'sup-1', received_at: '2026-12-01', warehouse_id: 'wh-1' },
    { id: 'pcr-cx', receive_number: '2990-PCR-2612-002', status: 'CANCELLED', company_id: 2, supplier_id: 'sup-1', received_at: '2026-12-02', warehouse_id: 'wh-1' },
  ],
  purchase_consignment_receive_items: [
    { id: 'ri-1', pc_receive_id: 'pcr-1', company_id: 2, pc_order_item_id: 'poi-1', item_code: 'SOFA-A', material_name: 'Sofa A', qty_received: 2, qty_accepted: 2, returned_qty: 0, unit_price_sen: 10000, line_total_sen: 20000, item_group: 'SOFA', variants: null },
    { id: 'ri-cx', pc_receive_id: 'pcr-cx', company_id: 2, pc_order_item_id: 'poi-1', item_code: 'SOFA-A', material_name: 'Sofa A', qty_received: 3, qty_accepted: 3, returned_qty: 0, unit_price_sen: 10000, line_total_sen: 30000, item_group: 'SOFA', variants: null },
  ],
  inventory_movements: [
    { id: 'mv-1', source_doc_id: 'pcr-1', source_doc_type: 'PC_RECEIVE', movement_type: 'IN', warehouse_id: 'wh-1', item_code: 'SOFA-A', variant_key: '', qty: 2, product_name: 'Sofa A' },
  ],
  entity_audit_log: [],
  app_config: [],
});

const sb = Object.assign(fakeSb(seed()), { rpc: async () => ({ data: true, error: null }) });
const reset = () => {
  const fresh = seed();
  for (const k of Object.keys(sb.tables)) delete sb.tables[k];
  Object.assign(sb.tables, fresh);
};

const written: Array<Record<string, unknown>> = [];
const scheduled: string[] = [];
const stockIn = { fail: false };

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/pg-supabase-transaction', () => ({
  deferScmAfterCommit: () => undefined,
  runScmPgCommand: async (_c: unknown, command: (tx: unknown) => Promise<Response>) => {
    const before = structuredClone(sb.tables);
    const res = await command(sb);
    if (!res.ok) {
      for (const k of Object.keys(sb.tables)) delete sb.tables[k];
      Object.assign(sb.tables, before);
    }
    return res;
  },
}));
vi.mock('../lib/stock-allocation-job', () => ({
  scheduleStockAllocationAfterCommand: async (_c: unknown, _sb: unknown, reason: string) => { scheduled.push(reason); },
  recomputeAllocationAfterSave: async () => undefined,
}));
vi.mock('../lib/inventory-movements', async (orig) => ({
  ...(await orig<typeof import('../lib/inventory-movements')>()),
  resolveWarehouseLotCosts: async () => new Map(),
  defaultWarehouseId: async () => 'wh-1',
  writeMovements: async (_sb: unknown, rows: Array<Record<string, unknown>>) => {
    if (stockIn.fail) return { ok: false, reason: 'boom' };
    written.push(...rows);
    return { ok: true };
  },
}));
vi.mock('../lib/reversal-pairing', () => ({ withReversalRefs: async (_sb: unknown, rows: unknown[]) => ({ ok: true, rows }) }));
vi.mock('../lib/oversell-retrocost', () => ({ reconcileUncostedAfterIn: async () => undefined }));
vi.mock('../lib/stock-bucket-key', () => ({ stockBucketKeyResolver: async () => () => '' }));
vi.mock('../lib/zero-cost-receipt-guard', () => ({
  loadKnownPurchaseCostSen: async () => new Map(),
  normalizeMaterialCode: (s: string) => s,
}));

const CALLER = {
  id: '7', email: 'ops@houzs.test', app_metadata: {},
  user_metadata: { name: 'Ops' }, aud: 'authenticated', created_at: '',
} as unknown as User;

const { purchaseConsignmentReceives, parsePcoAppendLines } = await import('./purchase-consignment-receives');

function post(path: string, body: unknown) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => { c.set('user', CALLER); c.set('companyId', 2); await next(); });
  app.route('/', purchaseConsignmentReceives as never);
  return app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

const linesOf = (receiveId: string) => sb.tables.purchase_consignment_receive_items.filter((r: Row) => r.pc_receive_id === receiveId);
const pcoLine = (id: string) => sb.tables.purchase_consignment_order_items.find((r: Row) => r.id === id)!;

beforeEach(() => { reset(); written.length = 0; scheduled.length = 0; });

describe('POST /:id/items/from-pco', () => {
  it('appends the PC Order line from server data, recounts the PC Order and books the stock IN', async () => {
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-1', qty: 3, itemCode: 'FORGED', unitPriceSen: 1 }] });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ added: 1 });
    const added = linesOf('pcr-1').find((r: Row) => r.id !== 'ri-1')!;
    expect(added).toMatchObject({ pc_order_item_id: 'poi-1', item_code: 'SOFA-A', qty_accepted: 3, unit_price_sen: 10000, line_total_sen: 30000, company_id: 2 });
    expect(pcoLine('poi-1').received_qty).toBe(5);
    expect(sb.tables.purchase_consignment_orders.find((r: Row) => r.id === 'pco-1')!.status).toBe('RECEIVED');
    expect(sb.tables.purchase_consignment_receives.find((r: Row) => r.id === 'pcr-1')!.total_sen).toBe(50000);
    expect(written).toEqual([expect.objectContaining({ movement_type: 'IN', item_code: 'SOFA-A', qty: 3, warehouse_id: 'wh-1', source_doc_id: 'pcr-1' })]);
    expect(scheduled).toEqual(['pc-receive-append:pcr-1']);
  });

  it('refuses a qty above what is left on the PC Order line and writes nothing', async () => {
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-1', qty: 4 }] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'qty_exceeds_remaining', pcoItemId: 'poi-1', remaining: 3 });
    expect(linesOf('pcr-1')).toHaveLength(1);
    expect(pcoLine('poi-1').received_qty).toBe(2);
    expect(written).toEqual([]);
  });

  it('refuses a line of another supplier', async () => {
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-2', qty: 1 }] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'pco_supplier_mismatch', pcoItemId: 'poi-2' });
    expect(linesOf('pcr-1')).toHaveLength(1);
    expect(written).toEqual([]);
  });

  it('refuses a line of another company', async () => {
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-x', qty: 1 }] });
    expect(res.status).toBe(409);
    expect(linesOf('pcr-1')).toHaveLength(1);
    expect(pcoLine('poi-x').received_qty).toBe(0);
    expect(written).toEqual([]);
  });

  it('refuses a receive of another company', async () => {
    sb.tables.purchase_consignment_receives.find((r: Row) => r.id === 'pcr-1')!.company_id = 1;
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-1', qty: 1 }] });
    expect(res.status).toBe(404);
    expect(linesOf('pcr-1')).toHaveLength(1);
  });

  it('refuses a cancelled receive', async () => {
    const res = await post('/pcr-cx/items/from-pco', { lines: [{ pcOrderItemId: 'poi-1', qty: 1 }] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'pc_receive_locked' });
  });

  it('refuses the whole batch when one line is bad, keeping the good line out too', async () => {
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-1', qty: 1 }, { pcOrderItemId: 'poi-2', qty: 1 }] });
    expect(res.status).toBe(409);
    expect(linesOf('pcr-1')).toHaveLength(1);
  });

  it('rolls everything back when the stock IN fails', async () => {
    stockIn.fail = true;
    const res = await post('/pcr-1/items/from-pco', { lines: [{ pcOrderItemId: 'poi-1', qty: 1 }] });
    stockIn.fail = false;
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'stock_in_failed' });
    expect(linesOf('pcr-1')).toHaveLength(1);
    expect(pcoLine('poi-1').received_qty).toBe(2);
  });
});

describe('parsePcoAppendLines', () => {
  it('keeps only the line id and qty', () => {
    expect(parsePcoAppendLines({ lines: [{ pcOrderItemId: ' a ', qty: '2', unitPriceSen: 1 }] })).toEqual({ ok: true, lines: [{ pcOrderItemId: 'a', qty: 2 }] });
  });
  it('refuses empty, zero qty and duplicates', () => {
    expect(parsePcoAppendLines({ lines: [] })).toMatchObject({ ok: false, error: 'lines_required' });
    expect(parsePcoAppendLines({ lines: [{ pcOrderItemId: 'a', qty: 0 }] })).toMatchObject({ ok: false, error: 'invalid_qty' });
    expect(parsePcoAppendLines({ lines: [{ pcOrderItemId: 'a', qty: 1 }, { pcOrderItemId: 'a', qty: 1 }] })).toMatchObject({ ok: false, error: 'duplicate_line' });
  });
});
