/* A PO line may not be linked to a line of a CANCELLED or CLOSED Sales Order.
   A whole-order cancel does not mark the lines cancelled, so the line flag
   alone let 2990-PO-2607-018 stay pointed at the cancelled 2990-SO-2607-024.
   Driven through the allocation POST, one of the four routes that share
   soLinkTargetRefusal. */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { mfgPurchaseOrders } from '../src/scm/routes/mfg-purchase-orders';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';

type Row = Record<string, any>;
const CO = 2;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'insert' | 'delete' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private rows: Row[]) {}
  select() { return this; }
  insert(v: Row | Row[]) { this.op = 'insert'; this.inserted = (Array.isArray(v) ? v : [v]).map((r) => ({ id: `new-${this.rows.length + 1}`, ...r })); return this; }
  update(v: Row) { this.op = 'update'; this.patch = v; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) !== String(val)); return this; }
  in(col: string, vals: unknown[]) { const s = new Set((vals ?? []).map(String)); this.preds.push((r) => s.has(String(r[col]))); return this; }
  is() { return this; } order() { return this; } limit() { return this; } range() { return this; }
  not() { return this; } or() { return this; } filter() { return this; } gte() { return this; } lte() { return this; }
  private run(): Row[] {
    if (this.op === 'insert') { this.rows.push(...this.inserted); return this.inserted; }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  maybeSingle() { const h = this.run(); return Promise.resolve({ data: h[0] ?? null, error: null }); }
  single() { const h = this.run(); return Promise.resolve({ data: h[0] ?? null, error: h.length ? null : { message: 'no rows' } }); }
  then(res: (v: any) => any, rej?: (e: any) => any) { return Promise.resolve({ data: this.run(), error: null }).then(res, rej); }
}

function harness(soStatus: string) {
  const tables: Record<string, Row[]> = {
    purchase_orders: [{ id: 'po-018', po_number: '2990-PO-2607-018', status: 'SUBMITTED', company_id: CO }],
    purchase_order_items: [{
      id: 'poi-1', purchase_order_id: 'po-018', qty: 2, item_code: 'ARM PILLOW', item_group: 'accessory', variants: null, company_id: CO,
    }],
    purchase_order_item_allocations: [],
    mfg_sales_orders: [{ doc_no: '2990-SO-2607-024', status: soStatus, company_id: CO }],
    mfg_sales_order_items: [{
      id: 'si-1', doc_no: '2990-SO-2607-024', item_code: 'ARM PILLOW', item_group: 'accessory', variants: null, cancelled: false, company_id: CO,
    }],
  };
  const sb: any = { from: (t: string) => new FakeQuery((tables[t] ||= [])), schema() { return sb; }, rpc: async () => ({ data: null, error: null }) };
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.route('/po', mfgPurchaseOrders);
  const allocate = () => a.request('/po/po-018/items/poi-1/allocations', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ soItemId: 'si-1', qty: 1 }),
  });
  return { tables, allocate };
}

describe('linking a PO line to a Sales Order whose header is dead', () => {
  for (const status of ['CANCELLED', 'CLOSED']) {
    test(`refused when the Sales Order is ${status}, and nothing is written`, async () => {
      const h = harness(status);
      const res = await h.allocate();
      expect(res.status).toBe(409);
      const body = await res.json() as { error: string; reason: string; soStatus: string };
      expect(body.error).toBe('so_header_closed');
      expect(body.soStatus).toBe(status);
      expect(body.reason).toContain('2990-SO-2607-024');
      expect(h.tables.purchase_order_item_allocations).toHaveLength(0);
    });
  }

  test('allowed when the Sales Order is live', async () => {
    const h = harness('CONFIRMED');
    const res = await h.allocate();
    expect(res.status).toBe(201);
    expect(h.tables.purchase_order_item_allocations).toHaveLength(1);
    expect(h.tables.purchase_order_item_allocations[0]!.so_item_id).toBe('si-1');
  });
});
