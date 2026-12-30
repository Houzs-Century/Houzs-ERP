import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

function makeSb() {
  return Object.assign(
    fakeSb({
      mfg_products: [1, 2].flatMap((company_id) => ['CH-1', 'CH-2', 'MAT-1'].map((code) => ({ code, company_id, status: 'ACTIVE' }))),
      warehouses: [{ id: 'wh-1', code: 'KL', company_id: 1 }, { id: 'wh-2', code: 'JB', company_id: 2 }],
      stock_adjustments: [
        { id: 'sa-1', adjustment_no: 'HC-SA-2610-001', warehouse_id: 'wh-1', notes: null, company_id: 1,
          created_by: null, created_at: '2026-10-07T00:00:00Z', updated_at: '2026-10-07T00:00:00Z' },
        { id: 'sa-2', adjustment_no: 'HC-SA-2612-009', warehouse_id: 'wh-1', notes: null, company_id: 1,
          created_by: null, created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z' },
        { id: 'sa-9', adjustment_no: '2990-SA-2610-001', warehouse_id: 'wh-1', notes: 'other company', company_id: 2,
          created_by: null, created_at: '2026-10-07T00:00:00Z', updated_at: '2026-10-07T00:00:00Z' },
      ],
      stock_adjustment_lines: [
        { id: 'l-1', stock_adjustment_id: 'sa-1', company_id: 1, line_no: 1, item_code: 'CH-1', product_name: 'Chair',
          item_group: null, variants: null, description2: null, variant_key: '', batch_no: null, qty: -3,
          reason_code: 'DAMAGE', notes: null },
        { id: 'l-2', stock_adjustment_id: 'sa-2', company_id: 1, line_no: 1, item_code: 'MAT-1', product_name: 'Mattress',
          item_group: null, variants: null, description2: null, variant_key: '', batch_no: null, qty: -4,
          reason_code: 'DAMAGE', notes: null },
      ],
      inventory_movements: [
        { id: 'm-1', movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null,
          qty: -3, unit_cost_sen: 1000, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-1',
          source_doc_no: 'HC-SA-2610-001', company_id: 1 },
        ...[['HC-SA-2612-001', -2], ['HC-SA-2612-005', -2]].map(([b, q], i) => ({
          id: `m-p${i}`, movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: 'MAT-1', variant_key: '', batch_no: b,
          qty: q, unit_cost_sen: 900, source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-2',
          source_doc_no: 'HC-SA-2612-009', company_id: 1 })),
      ],
      v_inventory_lots_open: [
        { warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', batch_no: null, qty_remaining: 7, company_id: 1 },
        { warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', batch_no: null, qty_remaining: 4, company_id: 1 },
        { id: 'lot-a', warehouse_id: 'wh-1', item_code: 'MAT-1', variant_key: '', batch_no: 'HC-SA-2612-005', qty_remaining: 3, received_at: '2026-12-05T00:00:00Z', company_id: 1 },
        { id: 'lot-b', warehouse_id: 'wh-1', item_code: 'MAT-1', variant_key: '', batch_no: 'HC-SA-2612-001', qty_remaining: 2, received_at: '2026-12-01T00:00:00Z', company_id: 1 },
        { id: 'lot-c', warehouse_id: 'wh-1', item_code: 'MAT-1', variant_key: '', batch_no: 'HC-PO-2611-004', qty_remaining: 10, received_at: '2026-11-01T00:00:00Z', company_id: 1 },
        { id: 'lot-d', warehouse_id: 'wh-2', item_code: 'MAT-1', variant_key: '', batch_no: '2990-SA-2612-001', qty_remaining: 2, received_at: '2026-12-01T00:00:00Z', company_id: 2 },
        { id: 'lot-e', warehouse_id: 'wh-2', item_code: 'MAT-1', variant_key: '', batch_no: '2990-SA-2612-005', qty_remaining: 3, received_at: '2026-12-05T00:00:00Z', company_id: 2 },
      ],
      inventory_lots: [
        { warehouse_id: 'wh-1', item_code: 'CH-1', variant_key: '', unit_cost_sen: 1200, qty_remaining: 7,
          source_doc_type: 'GRN', received_at: '2026-09-01T00:00:00Z', company_id: 1 },
        { warehouse_id: 'wh-1', item_code: 'CH-2', variant_key: '', unit_cost_sen: 500, qty_remaining: 4,
          source_doc_type: 'GRN', received_at: '2026-09-01T00:00:00Z', company_id: 1 },
        { warehouse_id: 'wh-2', item_code: 'CH-1', variant_key: '', unit_cost_sen: 1200, qty_remaining: 7,
          source_doc_type: 'GRN', received_at: '2026-09-01T00:00:00Z', company_id: 2 },
      ],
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

const movements = () => sb.tables.inventory_movements as Row[];
const docMovements = (id: string) => movements().filter((m) => m.source_doc_id === id);
const docLines = (id: string) => (sb.tables.stock_adjustment_lines as Row[]).filter((l) => l.stock_adjustment_id === id);

const CALLER = {
  id: '7', email: 'store@houzs.test', app_metadata: {},
  user_metadata: { name: 'Store' }, aud: 'authenticated', created_at: '',
} as unknown as User;

const { inventoryAdjustments } = await import('./inventory-adjustments');

async function call(method: string, path: string, body: Record<string, unknown>, companyId = 1) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', companyId);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  app.route('/', inventoryAdjustments);
  return app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

const line = (itemCode: string, qty: number, reasonCode = 'DAMAGE') => ({ itemCode, qty, reasonCode });

describe('POST /inventory/adjustments — one document', () => {
  it('writes one numbered header, its lines, and movements that point back at it', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [line('CH-1', -1), line('CH-2', 2, 'FOUND')] });
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string; adjustmentNo: string };
    expect(body.adjustmentNo).toMatch(/^HC-SA-\d{4}-\d{3}$/);
    expect(docLines(body.id).map((l) => [l.item_code, l.qty])).toEqual([['CH-1', -1], ['CH-2', 2]]);
    const mv = docMovements(body.id);
    expect(mv.map((m) => [m.item_code, m.qty])).toEqual([['CH-2', 2], ['CH-1', -1]]);
    expect(new Set(mv.map((m) => m.source_doc_no))).toEqual(new Set([body.adjustmentNo]));
  });

  it('refuses a write-off larger than the bucket holds, writing nothing', async () => {
    const before = (sb.tables.stock_adjustments as Row[]).length;
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [line('CH-2', -5)] });
    expect(res.status).toBe(422);
    expect((sb.tables.stock_adjustments as Row[]).length).toBe(before);
    expect(movements()).toHaveLength(3);
  });
});

describe('PATCH /inventory/adjustments/:id — edit moves only the difference', () => {
  it('-3 edited to -5 writes ONE -2 movement and replaces the line', async () => {
    const res = await call('PATCH', '/sa-1', { lines: [line('CH-1', -5)] });
    expect(res.status).toBe(200);
    const mv = docMovements('sa-1');
    expect(mv.map((m) => m.qty)).toEqual([-3, -2]);
    expect(docLines('sa-1').map((l) => l.qty)).toEqual([-5]);
    expect((sb.tables.entity_audit_log as Row[]).some((a) => a.action === 'UPDATE' && a.entity_id === 'sa-1')).toBe(true);
  });

  it('-3 edited to -12 needs 9 more but only 7 are open: refused, nothing written', async () => {
    const res = await call('PATCH', '/sa-1', { lines: [line('CH-1', -12)] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toContain('only 7 on hand');
    expect(docMovements('sa-1')).toHaveLength(1);
    expect(docLines('sa-1').map((l) => l.qty)).toEqual([-3]);
  });

  it('-3 edited to -1 puts 2 back at the cost they were written off at', async () => {
    const res = await call('PATCH', '/sa-1', { lines: [line('CH-1', -1)] });
    expect(res.status).toBe(200);
    const back = docMovements('sa-1')[1]!;
    expect(back.qty).toBe(2);
    expect(back.unit_cost_sen).toBe(1000);
  });

  it('a reason / notes-only edit moves no stock', async () => {
    const res = await call('PATCH', '/sa-1', { notes: 'recount', lines: [line('CH-1', -3, 'WRITEOFF')] });
    expect(res.status).toBe(200);
    expect(docMovements('sa-1')).toHaveLength(1);
    expect(docLines('sa-1').map((l) => l.reason_code)).toEqual(['WRITEOFF']);
    expect((sb.tables.stock_adjustments as Row[]).find((h) => h.id === 'sa-1')!.notes).toBe('recount');
  });

  it("404s on another company's document and writes nothing", async () => {
    const res = await call('PATCH', '/sa-9', { notes: 'should not land' }, 1);
    expect(res.status).toBe(404);
    expect((sb.tables.stock_adjustments as Row[]).find((h) => h.id === 'sa-9')!.notes).toBe('other company');
  });
});

describe('company 1: a no-batch write-off draws SA / STK document batches as one pool (owner 2026-12-02)', () => {
  it('+2 from one SA and +3 from another, nothing un-batched: writing off 4 saves, oldest SA first', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [line('MAT-1', -4)] });
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };
    expect(docMovements(id).map((m) => [m.batch_no, m.qty])).toEqual([['HC-SA-2612-001', -2], ['HC-SA-2612-005', -2]]);
    expect(docLines(id).map((l) => [l.batch_no, l.qty])).toEqual([[null, -4]]);
  });

  it('a PO batch stays its own bucket: 6 is more than the 5 in the pool, refused', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [line('MAT-1', -6)] });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { message: string }).message).toContain('only 5 on hand');
  });

  it('re-saving a pooled write-off unchanged moves nothing', async () => {
    const res = await call('PATCH', '/sa-2', { lines: [line('MAT-1', -4)] });
    expect(res.status).toBe(200);
    expect(docMovements('sa-2')).toHaveLength(2);
  });

  it('company 2 (2990) keeps exact buckets: the same write-off is refused', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-2', lines: [line('MAT-1', -4)] }, 2);
    expect(res.status).toBe(422);
  });
});

describe('found stock is batched by its own SA number for company 1 only (owner 2026-12-02)', () => {
  it('company 1: the line and its movement carry the new adjustment number', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [line('CH-1', 2, 'FOUND')] });
    expect(res.status).toBe(201);
    const { id, adjustmentNo } = await res.json() as { id: string; adjustmentNo: string };
    expect(docMovements(id).map((m) => m.batch_no)).toEqual([adjustmentNo]);
    expect(docLines(id).map((l) => l.batch_no)).toEqual([adjustmentNo]);
  });

  it('company 2: no batch is stamped, exactly as before', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-2', lines: [line('CH-1', 2, 'FOUND')] }, 2);
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };
    expect(docMovements(id).map((m) => m.batch_no)).toEqual([null]);
    expect(docLines(id).map((l) => l.batch_no)).toEqual([null]);
  });
});

describe('two saves of one version (Conts c5c68f97c)', () => {
  const version = () => String((sb.tables.stock_adjustments as Row[]).find((r) => r.id === 'sa-1')!.updated_at);

  it('two at the same moment: one posts the difference, the other is told to reload', async () => {
    const save = () => call('PATCH', '/sa-1', { expectedUpdatedAt: version(), lines: [line('CH-1', -5)] });
    const answers = await Promise.all([save(), save()]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(((await answers.find((r) => r.status === 409)!.json()) as { error: string }).error).toBe('stale_document');
    expect(docMovements('sa-1').map((m) => m.qty)).toEqual([-3, -2]);
    expect(docLines('sa-1').map((l) => l.qty)).toEqual([-5]);
  });

  it('a page opened before the last save cannot overwrite it', async () => {
    const opened = version();
    expect((await call('PATCH', '/sa-1', { expectedUpdatedAt: opened, lines: [line('CH-1', -5)] })).status).toBe(200);
    const late = await call('PATCH', '/sa-1', { expectedUpdatedAt: opened, lines: [line('CH-1', -1)] });
    expect(late.status).toBe(409);
    expect(docLines('sa-1').map((l) => l.qty)).toEqual([-5]);
  });
});

describe('only a SKU takes stock (Conts d5cd27632)', () => {
  it('create: an unknown code is refused in one sentence, nothing is written and the save can be sent again', async () => {
    const before = (sb.tables.stock_adjustments as Row[]).length;
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [{ ...line('CH-1X', 1, 'FOUND'), unitCostSen: 1000 }, { ...line('NOPE', 1, 'FOUND'), unitCostSen: 1000 }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe('CH-1X and NOPE are not SKUs. Pick them from the list.');
    expect(res.headers.get('Idempotency-Outcome')).toBe('no-write');
    expect((sb.tables.stock_adjustments as Row[]).length).toBe(before);
    expect(movements()).toHaveLength(3);
  });

  it('a saved document keeps its repeat-click protection', async () => {
    const res = await call('POST', '/', { warehouseId: 'wh-1', lines: [line('CH-1', -1)] });
    expect(res.status).toBe(201);
    expect(res.headers.get('Idempotency-Outcome')).toBeNull();
  });

  it('edit: a code the document already holds stays editable, a new unknown one is refused', async () => {
    sb.tables.mfg_products = [];
    expect((await call('PATCH', '/sa-1', { lines: [line('CH-1', -4)] })).status).toBe(200);
    const res = await call('PATCH', '/sa-1', { lines: [line('CH-1', -4), line('CH-1X', 1, 'FOUND')] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe('CH-1X is not a SKU. Pick one from the list.');
    expect(docLines('sa-1').map((l) => l.qty)).toEqual([-4]);
  });
});
