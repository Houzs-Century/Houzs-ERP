/* 5A (owner 2026-12-02): reopening a cancelled PO is refused when one of its
   Sales Order lines - linked directly, or through an allocation slice - is
   already covered by another live PO. Reopening would have two live POs buying
   the same customer line. A CANCELLED or DRAFT other PO does not count. */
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

type Opts = { otherStatus: string; via: 'direct' | 'slice'; otherCompany?: number };

function harness(o: Opts) {
  const otherCo = o.otherCompany ?? CO;
  const tables: Record<string, Row[]> = {
    purchase_orders: [
      { id: 'po-a', po_number: '2990-PO-2611-001', status: 'CANCELLED', company_id: CO, purchase_location_id: 'wh-1', linked_ac_docno: null },
      { id: 'po-b', po_number: '2990-PO-2611-009', status: o.otherStatus, company_id: otherCo, purchase_location_id: 'wh-1' },
    ],
    purchase_order_items: [
      o.via === 'direct'
        ? { id: 'poi-a', purchase_order_id: 'po-a', so_item_id: 'si-1', item_code: 'MAKOTO', company_id: CO }
        : { id: 'poi-a', purchase_order_id: 'po-a', so_item_id: null, item_code: 'MAKOTO', company_id: CO },
      { id: 'poi-b', purchase_order_id: 'po-b', so_item_id: o.via === 'direct' ? 'si-1' : null, item_code: 'MAKOTO', company_id: otherCo },
    ],
    purchase_order_item_allocations: o.via === 'slice' ? [
      { id: 'al-a', purchase_order_item_id: 'poi-a', so_item_id: 'si-1', qty: 1, company_id: CO },
      { id: 'al-b', purchase_order_item_id: 'poi-b', so_item_id: 'si-1', qty: 1, company_id: otherCo },
    ] : [],
    mfg_sales_order_items: [{ id: 'si-1', doc_no: '2990-SO-2611-036', item_code: 'MAKOTO', cancelled: false, company_id: CO }],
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
  const reopen = () => a.request('/po/po-a/reopen', { method: 'PATCH' });
  const statusOf = (id: string) => tables.purchase_orders!.find((p) => p.id === id)!.status;
  return { reopen, statusOf };
}

describe('reopening a cancelled PO whose Sales Order line is on another live PO', () => {
  for (const via of ['direct', 'slice'] as const) {
    for (const otherStatus of ['SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'ON_HOLD']) {
      test(`refused (${via} link, other PO ${otherStatus}); names the SO line and the other PO`, async () => {
        const h = harness({ otherStatus, via });
        const res = await h.reopen();
        expect(res.status).toBe(409);
        const body = await res.json() as { error: string; message: string; otherPoNumber: string };
        expect(body.error).toBe('so_line_on_other_po');
        expect(body.otherPoNumber).toBe('2990-PO-2611-009');
        expect(body.message).toContain('2990-SO-2611-036');
        expect(body.message).toContain('2990-PO-2611-009');
        expect(h.statusOf('po-a')).toBe('CANCELLED');
      });
    }

    for (const otherStatus of ['CANCELLED', 'DRAFT']) {
      test(`allowed (${via} link) when the other PO is ${otherStatus}`, async () => {
        const h = harness({ otherStatus, via });
        const res = await h.reopen();
        expect(res.status).toBe(200);
        expect(h.statusOf('po-a')).toBe('SUBMITTED');
      });
    }
  }

  test('a live PO of another company does not block the reopen', async () => {
    const h = harness({ otherStatus: 'SUBMITTED', via: 'direct', otherCompany: 1 });
    const res = await h.reopen();
    expect(res.status).toBe(200);
    expect(h.statusOf('po-a')).toBe('SUBMITTED');
  });
});
