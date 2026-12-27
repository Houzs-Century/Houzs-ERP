/* 4A (owner 2026-12-02): changing a POSTED GRN's warehouse used to write an
 * unnamed OUT (plain FIFO, so it could drain an OLDER lot of the same item in
 * the old warehouse) and an IN at the line's landed cost, and it left the
 * GRN's rack placements on the old warehouse's racks. Now the OUT names the
 * GRN's own receipt (the trigger empties exactly that lot), the IN carries
 * that lot's batch and exact cost, and the placements come off the old racks.
 * The undo after a failed header save names what it undoes too. */
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../src/scm/lib/pg-supabase-transaction', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the Hono context
  runScmPgCommand: async (c: any, command: (sb: unknown) => Promise<Response>) => {
    const tables = c.get('tables') as Record<string, Row[]>;
    const snapshot = JSON.parse(JSON.stringify(tables)) as Record<string, Row[]>;
    const res = await command(c.get('supabase'));
    if (!res.ok) for (const k of Object.keys(tables)) tables[k] = snapshot[k] ?? [];
    return res;
  },
}));
vi.mock('../src/scm/lib/stock-allocation-job', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  scheduleStockAllocationAfterCommand: async () => undefined,
  recomputeAllocationAfterSave: async () => undefined,
}));

const { grns } = await import('../src/scm/routes/grns');
const { relocationOutPieces, relocationRows, relocationUndoRows } = await import('../src/scm/lib/grn-relocation');

const CO = 1;
type Row = Record<string, any>;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'insert' | 'delete' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private tables: Record<string, Row[]>, private table: string, private failInsert: Set<string>) {}
  private get rows(): Row[] { return (this.tables[this.table] ||= []); }
  select() { return this; }
  insert(v: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(v) ? v : [v]; return this; }
  upsert(v: Row | Row[]) { return this.insert(v); }
  update(v: Row) { this.op = 'update'; this.patch = v; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => r[col] === val); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => r[col] !== val); return this; }
  in(col: string, vals: unknown[]) { this.preds.push((r) => vals.includes(r[col])); return this; }
  is(col: string, val: unknown) {
    if (val === null) this.preds.push((r) => r[col] === null || r[col] === undefined);
    else this.preds.push((r) => r[col] === val);
    return this;
  }
  order() { return this; } limit() { return this; } range() { return this; }
  gt() { return this; } gte() { return this; } lt() { return this; } lte() { return this; }
  not() { return this; } like() { return this; } ilike() { return this; } or() { return this; }
  private run(): { data: Row[]; error: { message: string } | null } {
    if (this.op === 'insert') {
      if (this.failInsert.has(this.table)) return { data: [], error: { message: 'movement sink refused' } };
      this.rows.push(...this.inserted);
      return { data: this.inserted, error: null };
    }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    if (this.op === 'delete') for (const r of hit) this.rows.splice(this.rows.indexOf(r), 1);
    return { data: hit, error: null };
  }
  maybeSingle() { const r = this.run(); return Promise.resolve({ data: r.data[0] ?? null, error: r.error }); }
  single() {
    const r = this.run();
    return Promise.resolve({ data: r.data[0] ?? null, error: r.error ?? (r.data.length ? null : { message: 'no rows' }) });
  }
  then(res: (v: any) => any, rej?: (e: any) => any) {
    return Promise.resolve(this.run()).then(res, rej);
  }
}

function harness(tables: Record<string, Row[]>, failInsert: string[]) {
  const fail = new Set(failInsert);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('tables' as never, tables as never);
    c.set('supabase' as never, {
      from: (t: string) => new FakeQuery(tables, t, fail),
      rpc: async () => ({ data: true, error: null }),
    } as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.route('/grns', grns);
  return app;
}

function fixture(): Record<string, Row[]> {
  return {
    grns: [{
      id: 'grn-1', company_id: CO, status: 'POSTED', grn_number: 'GRN-2612-001',
      warehouse_id: 'wh-a', migrated_no_stock: false, currency: 'MYR', exchange_rate: 1,
      supplier_id: 'sup-1',
    }],
    grn_items: [{
      id: 'gi-1', grn_id: 'grn-1', company_id: CO, purchase_order_item_id: null, qty_accepted: 3,
      qty_received: 3, item_code: 'MATT-A', material_name: 'Mattress A', unit_price_sen: 10_000,
      item_group: 'MATTRESS', variants: null, invoiced_qty: 0, returned_qty: 0, rack_id: 'r-a',
    }],
    grn_item_racks: [],
    warehouses: [
      { id: 'wh-a', company_id: CO, code: 'A', is_default: true },
      { id: 'wh-b', company_id: CO, code: 'B', is_default: false },
    ],
    warehouse_racks: [
      { id: 'r-a', company_id: CO, rack: 'A-01', warehouse_id: 'wh-a', reserved: false },
      { id: 'r-b', company_id: CO, rack: 'B-01', warehouse_id: 'wh-b', reserved: false },
    ],
    warehouse_rack_items: [
      { id: 'ri-1', company_id: CO, rack_id: 'r-a', item_code: 'MATT-A', variant_key: '', product_name: 'Mattress A', qty: 3, source_grn_id: 'grn-1', source_doc_no: 'GRN-2612-001' },
    ],
    warehouse_rack_movements: [],
    inventory_balances: [{ warehouse_id: 'wh-a', item_code: 'MATT-A', variant_key: '', qty: 10 }],
    inventory_movements: [{
      id: 'm-in', company_id: CO, movement_type: 'IN', warehouse_id: 'wh-a', item_code: 'MATT-A', variant_key: '', batch_no: null,
      qty: 3, unit_cost_sen: 10_000, source_doc_type: 'GRN', source_doc_id: 'grn-1', created_at: '2026-12-01T00:00:00Z', reverses_movement_id: null,
    }],
    inventory_lots: [
      { id: 'lot-old', company_id: CO, movement_id: 'm-old', warehouse_id: 'wh-a', item_code: 'MATT-A', variant_key: '', batch_no: null, qty_received: 7, qty_remaining: 7, unit_cost_sen: 8_000 },
      { id: 'lot-grn', company_id: CO, movement_id: 'm-in', warehouse_id: 'wh-a', item_code: 'MATT-A', variant_key: '', batch_no: 'PO-2611-007', qty_received: 3, qty_remaining: 3, unit_cost_sen: 10_250 },
    ],
  };
}

const patch = (tables: Record<string, Row[]>, fail: string[]) => harness(tables, fail).request('/grns/grn-1', {
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ warehouseId: 'wh-b' }),
});

describe('PATCH /grns/:id warehouse change moves the exact received lot', () => {
  test('the OUT names the GRN receipt; the IN carries the exact cost of that lot and is the new receipt', async () => {
    const tables = fixture();
    const res = await patch(tables, []);
    expect(res.status).toBe(200);
    const written = tables.inventory_movements!.slice(1);
    expect(written.map((m) => [m.movement_type, m.warehouse_id, m.qty, m.reverses_movement_id ?? null])).toEqual([
      ['OUT', 'wh-a', 3, 'm-in'],
      ['IN', 'wh-b', 3, null],
    ]);
    expect(written[1]!.unit_cost_sen).toBe(10_250);
    expect(typeof written[0]!.id).toBe('string');
  });

  test('both rows carry the batch of the receipt lot, not the line or PO batch', async () => {
    const tables = fixture();
    tables.inventory_movements![0]!.batch_no = 'PO-2611-007';
    tables.grn_items![0]!.purchase_order_item_id = 'poi-1';
    tables.purchase_order_items = [{ id: 'poi-1', company_id: CO, batch_no: 'PO-2612-099', purchase_order_id: 'po-1' }];
    const res = await patch(tables, []);
    expect(res.status).toBe(200);
    expect(tables.inventory_movements!.slice(1).map((m) => [m.movement_type, m.batch_no, m.reverses_movement_id ?? null])).toEqual([
      ['OUT', 'PO-2611-007', 'm-in'],
      ['IN', 'PO-2611-007', null],
    ]);
  });

  test('refused loudly, writing nothing, when no receipt lot accounts for the units', async () => {
    const tables = fixture();
    tables.inventory_lots = tables.inventory_lots!.filter((l) => l.id !== 'lot-grn');
    const res = await patch(tables, []);
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('goods_already_moved');
    expect(body.message).toContain('NOT changed');
    expect(tables.inventory_movements).toHaveLength(1);
    expect(tables.grns![0]!.warehouse_id).toBe('wh-a');
    expect(tables.warehouse_rack_items).toHaveLength(1);
  });

  test('refused with a plain message when part of the receipt was already used, though other stock of the item is there', async () => {
    const tables = fixture();
    tables.inventory_lots!.find((l) => l.id === 'lot-grn')!.qty_remaining = 1;
    const res = await patch(tables, []);
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('goods_already_moved');
    expect(body.message).toContain('2 unit(s) received on GRN-2612-001');
    expect(tables.inventory_movements).toHaveLength(1);
    expect(tables.grns![0]!.warehouse_id).toBe('wh-a');
    expect(tables.warehouse_rack_items).toHaveLength(1);
  });

  test('a relocation that was put back does not stop a later move of the same receipt', async () => {
    const tables = fixture();
    const base = { company_id: CO, item_code: 'MATT-A', variant_key: '', batch_no: null, qty: 3, source_doc_type: 'GRN', source_doc_id: 'grn-1' };
    tables.inventory_movements!.push(
      { ...base, id: 'o1', movement_type: 'OUT', warehouse_id: 'wh-a', reverses_movement_id: 'm-in', created_at: '2026-12-02T00:00:00Z' },
      { ...base, id: 'i1', movement_type: 'IN', warehouse_id: 'wh-b', reverses_movement_id: null, created_at: '2026-12-02T00:00:00Z' },
      { ...base, id: 'u1', movement_type: 'IN', warehouse_id: 'wh-a', reverses_movement_id: 'o1', created_at: '2026-12-02T00:00:01Z' },
      { ...base, id: 'u2', movement_type: 'OUT', warehouse_id: 'wh-b', reverses_movement_id: 'i1', created_at: '2026-12-02T00:00:01Z' },
    );
    const res = await patch(tables, []);
    expect(res.status).toBe(200);
    expect(tables.inventory_movements!.slice(5).map((m) => [m.movement_type, m.warehouse_id, m.qty, m.reverses_movement_id ?? null])).toEqual([
      ['OUT', 'wh-a', 3, 'm-in'],
      ['IN', 'wh-b', 3, null],
    ]);
  });

  test('refused when the GRN has no receipt movement in the old warehouse (nothing to name)', async () => {
    const tables = fixture();
    tables.inventory_movements = [];
    const res = await patch(tables, []);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('goods_already_moved');
    expect(tables.inventory_movements).toHaveLength(0);
  });

  test("the GRN's placements come off the old warehouse's racks and the line no longer names an old rack", async () => {
    const tables = fixture();
    await patch(tables, []);
    expect(tables.warehouse_rack_items).toEqual([]);
    expect(tables.warehouse_rack_movements).toEqual([
      expect.objectContaining({ movement_type: 'STOCK_OUT', rack_id: 'r-a', quantity: 3, reason: 'GRN warehouse changed', source_doc_no: 'GRN-2612-001' }),
    ]);
    expect(tables.grn_items![0]!.rack_id).toBeNull();
  });

  test('a refused relocation writes nothing and leaves the racks alone', async () => {
    const tables = fixture();
    const res = await patch(tables, ['inventory_movements']);
    expect(res.status).toBe(500);
    expect(tables.inventory_movements).toHaveLength(1);
    expect(tables.warehouse_rack_items).toHaveLength(1);
    expect(tables.grns![0]!.warehouse_id).toBe('wh-a');
  });
});

describe('relocation undo after a failed header save', () => {
  test('each undo row names the relocation row it undoes, in the same warehouse', () => {
    const plan = relocationRows(
      relocationOutPieces([{ item_code: 'X', variant_key: '', product_name: null, qty: 2 }],
        { oldWh: 'wh-a', newWh: 'wh-b', grnId: 'g', grnNo: 'G', performedBy: null },
        [{ id: 'm-in', movement_type: 'IN', warehouse_id: 'wh-a', item_code: 'X', variant_key: '', batch_no: 'B1', qty: 2 }],
        new Map([['m-in', { costSen: 150, batchNo: 'B1', left: 2 }]])),
      new Map([['m-in', { costSen: 150, batchNo: 'B1', left: 2 }]]), { oldWh: 'wh-a', newWh: 'wh-b', grnId: 'g', grnNo: 'G', performedBy: null }, (() => { let n = 0; return () => `id-${++n}`; })(),
    );
    if (!plan.ok) throw new Error('expected a plan');
    const rows = plan.rows;
    expect(rows.map((r) => [r.id, r.movement_type, r.warehouse_id, r.reverses_movement_id ?? null, r.unit_cost_sen ?? null, r.batch_no])).toEqual([
      ['id-1', 'OUT', 'wh-a', 'm-in', null, 'B1'],
      ['id-2', 'IN', 'wh-b', null, 150, 'B1'],
    ]);
    const undo = relocationUndoRows(rows, (() => { let n = 10; return () => `id-${++n}`; })());
    expect(undo.map((r) => [r.movement_type, r.warehouse_id, r.reverses_movement_id])).toEqual([
      ['IN', 'wh-a', 'id-1'],
      ['OUT', 'wh-b', 'id-2'],
    ]);
  });
});
