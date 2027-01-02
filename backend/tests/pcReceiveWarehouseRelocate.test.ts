import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../src/scm/lib/consignment-audit', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  consignmentAudit: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock('../src/scm/lib/oversell-retrocost', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reconcileUncostedAfterIn: async () => undefined,
}));
vi.mock('../src/scm/lib/stock-allocation-job', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  scheduleStockAllocationAfterCommand: async () => undefined,
  recomputeAllocationAfterSave: async () => undefined,
}));

const { purchaseConsignmentReceives } = await import('../src/scm/routes/purchase-consignment-receives');

const CO = 2;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped fixture rows, as PostgREST returns them
type Row = Record<string, any>;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'insert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private tables: Record<string, Row[]>, private table: string, private failInsert: Set<string>) {}
  private get rows(): Row[] { return (this.tables[this.table] ||= []); }
  select() { return this; }
  insert(v: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(v) ? v : [v]; return this; }
  update(v: Row) { this.op = 'update'; this.patch = v; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => r[col] === val); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => r[col] !== val); return this; }
  in(col: string, vals: unknown[]) { this.preds.push((r) => vals.includes(r[col])); return this; }
  gt(col: string, val: number) { this.preds.push((r) => Number(r[col]) > val); return this; }
  gte() { return this; }
  order() { return this; }
  range() { return this; }
  limit() { return this; }
  private run(): { data: Row[]; error: { message: string } | null } {
    if (this.op === 'insert') {
      if (this.failInsert.has(this.table)) return { data: [], error: { message: 'movement sink refused' } };
      this.rows.push(...this.inserted);
      return { data: this.inserted, error: null };
    }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    return { data: hit, error: null };
  }
  maybeSingle() { const r = this.run(); return Promise.resolve({ data: r.data[0] ?? null, error: r.error }); }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable test double
  then(res: (v: any) => any, rej?: (e: any) => any) { return Promise.resolve(this.run()).then(res, rej); }
}

function harness(tables: Record<string, Row[]>, failInsert: string[]) {
  const fail = new Set(failInsert);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => new FakeQuery(tables, t, fail) } as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.route('/purchase-consignment-receives', purchaseConsignmentReceives);
  return app;
}

function fixture(): Record<string, Row[]> {
  return {
    purchase_consignment_receives: [{
      id: 'rcv-1', company_id: CO, status: 'POSTED', receive_number: 'PCR-2611-001',
      warehouse_id: 'wh-a', supplier_id: 'sup-1', currency: 'MYR', notes: null,
    }],
    purchase_consignment_receive_items: [{ id: 'ri-1', pc_receive_id: 'rcv-1', company_id: CO, returned_qty: 0 }],
    warehouses: [
      { id: 'wh-a', company_id: CO, code: 'A' },
      { id: 'wh-b', company_id: CO, code: 'B' },
      { id: 'wh-other', company_id: 1, code: 'OTHER' },
    ],
    inventory_movements: [{
      id: 'm1', company_id: CO, movement_type: 'IN', source_doc_type: 'PC_RECEIVE', source_doc_id: 'rcv-1',
      source_doc_no: 'PCR-2611-001', warehouse_id: 'wh-a', item_code: 'SOFA-A', variant_key: '',
      batch_no: 'PCO-2610-004', qty: 2, unit_cost_sen: 122400, product_name: 'Sofa A',
      created_at: '2026-11-10T08:00:00Z', reverses_movement_id: null,
    }],
    inventory_lots: [{
      movement_id: 'm1', company_id: CO, warehouse_id: 'wh-a', item_code: 'SOFA-A', variant_key: '',
      batch_no: 'PCO-2610-004', qty_remaining: 2,
    }],
  };
}

const patch = (tables: Record<string, Row[]>, body: Row, fail: string[] = []) =>
  harness(tables, fail).request('/purchase-consignment-receives/rcv-1', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
const written = (tables: Record<string, Row[]>) => tables.inventory_movements!.slice(1);

describe('PATCH /purchase-consignment-receives/:id Receive Into on a POSTED receive', () => {
  test('the header takes the new warehouse and the stock moves with it', async () => {
    const tables = fixture();
    const res = await patch(tables, { warehouseId: 'wh-b', notes: 'moved' });

    expect(res.status).toBe(200);
    expect(tables.purchase_consignment_receives![0]).toMatchObject({ warehouse_id: 'wh-b', notes: 'moved' });
    expect(written(tables)).toEqual([
      expect.objectContaining({ movement_type: 'OUT', warehouse_id: 'wh-a', item_code: 'SOFA-A', qty: 2, reverses_movement_id: 'm1', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'rcv-1', batch_no: 'PCO-2610-004', company_id: CO }),
      expect.objectContaining({ movement_type: 'IN', warehouse_id: 'wh-b', item_code: 'SOFA-A', qty: 2, unit_cost_sen: 122400, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'rcv-1', source_doc_no: 'PCR-2611-001', batch_no: 'PCO-2610-004', company_id: CO }),
    ]);
  });

  test('goods that already left the old warehouse refuse the change and nothing is written', async () => {
    const tables = fixture();
    tables.inventory_lots![0]!.qty_remaining = 1;
    const res = await patch(tables, { warehouseId: 'wh-b' });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'goods_already_moved' });
    expect(tables.purchase_consignment_receives![0]!.warehouse_id).toBe('wh-a');
    expect(written(tables)).toEqual([]);
  });

  test('a refused stock move puts the old warehouse back on the header', async () => {
    const tables = fixture();
    const res = await patch(tables, { warehouseId: 'wh-b' }, ['inventory_movements']);

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'relocate_failed' });
    expect(tables.purchase_consignment_receives![0]!.warehouse_id).toBe('wh-a');
    expect(written(tables)).toEqual([]);
  });

  test("another company's warehouse is refused", async () => {
    const tables = fixture();
    const res = await patch(tables, { warehouseId: 'wh-other' });

    expect(res.status).toBe(404);
    expect(tables.purchase_consignment_receives![0]!.warehouse_id).toBe('wh-a');
    expect(written(tables)).toEqual([]);
  });

  test('clearing the warehouse of a posted receive is refused', async () => {
    const tables = fixture();
    const res = await patch(tables, { warehouseId: '' });

    expect(res.status).toBe(400);
    expect(tables.purchase_consignment_receives![0]!.warehouse_id).toBe('wh-a');
  });

  test('a cancelled receive keeps its warehouse', async () => {
    const tables = fixture();
    tables.purchase_consignment_receives![0]!.status = 'CANCELLED';
    const res = await patch(tables, { warehouseId: 'wh-b' });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'pc_receive_locked' });
    expect(written(tables)).toEqual([]);
  });

  test('saving the same warehouse with other fields moves no stock', async () => {
    const tables = fixture();
    const res = await patch(tables, { warehouseId: 'wh-a', notes: 'checked' });

    expect(res.status).toBe(200);
    expect(tables.purchase_consignment_receives![0]).toMatchObject({ warehouse_id: 'wh-a', notes: 'checked' });
    expect(written(tables)).toEqual([]);
  });
});
