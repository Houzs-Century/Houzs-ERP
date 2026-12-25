/* PATCH /api/scm/mfg-sales-orders/:docNo/items/:itemId is the costliest write we
   make against Supabase: 0.216 GB in the 24h to 2026-12-16 09:31Z over 3,906
   calls (Cloudflare rest-bytes + pooler-bytes logs) — about 58 KB pulled to save
   one line. The response is `{ ok: true }`, so every one of those bytes is a
   READ the handler makes on the way.

   These pin both halves: the response the frontend receives, and the bytes the
   handler pulls to produce it. `reads` is the same model of a PostgREST response
   body the egress counter measures in production (@houzs-it/egress-tracking). */
import { Hono } from 'hono';
import { beforeEach, describe, expect, test } from 'vitest';
import { mfgSalesOrders } from '../src/scm/routes/mfg-sales-orders';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { pgrestBodyBytes, type FakeRead } from '../src/scm/lib/fake-postgrest';

type Row = Record<string, any>;

let reads: FakeRead[];

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  private cols = '';
  constructor(private rows: Row[], private table: string) {}
  select(cols?: string) { this.cols = cols ?? ''; return this; }
  order() { return this; }
  limit() { return this; }
  range() { return this; }
  ilike() { return this; }
  like() { return this; }
  gte() { return this; }
  lte() { return this; }
  gt() { return this; }
  lt() { return this; }
  not() { return this; }
  or() { return this; }
  filter() { return this; }
  contains() { return this; }
  is(col: string, val: unknown) { this.preds.push((r) => (r[col] ?? null) === val); return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  delete() { this.op = 'delete'; return this; }
  insert(p: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(p) ? p : [p]; return this; }
  upsert(p: Row | Row[]) { this.op = 'upsert'; this.inserted = Array.isArray(p) ? p : [p]; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) !== String(val)); return this; }
  in(col: string, vals: unknown[]) {
    const s = new Set((vals ?? []).map(String));
    this.preds.push((r) => s.has(String(r[col])));
    return this;
  }
  private run(): Row[] {
    if (this.op === 'insert' || this.op === 'upsert') { this.rows.push(...this.inserted); return this.inserted; }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    if (this.op === 'delete') for (const r of hit) this.rows.splice(this.rows.indexOf(r), 1);
    if (this.op === 'select') {
      reads.push({ table: this.table, cols: this.cols, rows: hit.length, bytes: pgrestBodyBytes(hit, this.cols) });
      /* A select naming a JSON member is answered with that member, the way
         PostgREST answers it; the fake's rows are otherwise whole. */
      if (this.cols.includes('->')) {
        return hit.map((r) => {
          const out = { ...r };
          for (const spec of this.cols.split(',').map((s) => s.trim())) {
            const m = spec.match(/^(?:(\w+):)?(\w+)->>?(\w+)$/);
            if (m) out[m[1] ?? m[3]!] = (r[m[2]!] as Row | null | undefined)?.[m[3]!];
          }
          return out;
        });
      }
    }
    return hit;
  }
  private result(data: unknown) {
    return { data, error: null, count: Array.isArray(data) ? data.length : null };
  }
  maybeSingle() { const h = this.run(); return Promise.resolve(this.result(h[0] ?? null)); }
  single() { const h = this.run(); return Promise.resolve(this.result(h[0] ?? null)); }
  then(res: (v: any) => any, rej?: (e: any) => any) {
    return Promise.resolve(this.result(this.run())).then(res, rej);
  }
}

const DOC = 'HC-SO-2612-444';
const future = () => new Date(Date.now() + 10 * 60_000).toISOString();

/* A sofa line's stored specification, at the size the live orders carry: fabric,
   tier, modules, compartments and addons. This is the payload the freeze read
   used to pull for every line of the order to look at ONE key. */
const sofaVariants = (buildKey: string, n: number) => ({
  buildKey,
  fabricCode: `FAB-${n}`,
  fabricId: `11111111-2222-3333-4444-00000000000${n % 10}`,
  fabricTier: 'PRICE_3',
  colour: `Ash Grey ${n}`,
  depth: '24',
  seatHeight: '18',
  legType: 'LEG 6"',
  armType: 'TRACK',
  modules: [['1S', 'LHF'], ['2S'], ['RHF', 'CHAISE']],
  compartments: [
    { key: 'A', sku: `9028-1A-${n}`, fabricCode: `FAB-${n}`, colour: `Ash Grey ${n}`, pieces: 1 },
    { key: 'B', sku: `9028-2B-${n}`, fabricCode: `FAB-${n}`, colour: `Ash Grey ${n}`, pieces: 2 },
    { key: 'C', sku: `9028-3C-${n}`, fabricCode: `FAB-${n}`, colour: `Ash Grey ${n}`, pieces: 1 },
  ],
  specialAddons: [{ code: 'SA-PIPING', note: 'contrast piping both arms', amountSen: 18000 }],
  remarkToFactory: 'Confirm colour against the swatch before cutting.',
});

const lines = () => Array.from({ length: 14 }, (_, i) => ({
  id: `line-${i + 1}`,
  doc_no: DOC,
  company_id: 1,
  item_code: `9028-${i + 1}`,
  item_group: 'sofa',
  qty: 1,
  unit_price_sen: 500000,
  total_sen: 500000,
  discount_sen: 0,
  unit_cost_sen: 300000,
  line_cost_sen: 300000,
  cancelled: false,
  variants: sofaVariants(`build-${Math.ceil((i + 1) / 3)}`, i + 1),
  line_no: i + 1,
  description: `SOFA SET ${i + 1}`,
  description2: null,
  uom: 'SET',
  remark: null,
  warehouse_id: null,
  line_delivery_date: null,
  line_delivery_date_overridden: false,
}));

let tables: Record<string, Row[]>;

beforeEach(() => {
  reads = [];
  tables = {
    mfg_sales_orders: [{
      doc_no: DOC, company_id: 1, status: 'CONFIRMED', processing_date: null,
      salesperson_id: 9, version: 7, so_date: '2026-12-01', linked_ac_docno: null,
      edit_lease_token: 'lease-1', edit_lease_expires_at: future(), edit_lease_user_id: 9,
    }],
    mfg_sales_order_items: lines(),
    delivery_orders: [],
    delivery_order_items: [],
    sales_invoices: [],
    sales_invoice_items: [],
    mfg_products: [{ code: '9028-1', status: 'ACTIVE', company_id: 1, category: 'SOFA' }],
  };
});

function app() {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, {
      from: (t: string) => new FakeQuery((tables[t] ||= []), t),
      rpc: async () => ({ data: null, error: null }),
    } as never);
    c.set('companyId' as never, 1 as never);
    c.set('companyCode' as never, 'HC' as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID, user_metadata: { name: 'Tester' } } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.route('/mfg-sales-orders', mfgSalesOrders as never);
  return a;
}

const env = {} as never;
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;
const patchLine = (body: Row) =>
  app().request(`/mfg-sales-orders/${DOC}/items/line-4`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'X-SO-Edit-Lease': 'lease-1' },
    body: JSON.stringify(body),
  }, env, ctx);

const totalBytes = () => reads.reduce((n, r) => n + r.bytes, 0);
const bytesOf = (table: string) => reads.filter((r) => r.table === table).reduce((n, r) => n + r.bytes, 0);

describe('PATCH one Sales Order line — what the handler pulls to save a remark', () => {
  test('the response the frontend receives is unchanged', async () => {
    const res = await patchLine({ remark: 'call the customer before delivery' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(tables.mfg_sales_order_items.find((l) => l.id === 'line-4')!.remark)
      .toBe('call the customer before delivery');
  });

  test('no read pulls every line\'s stored specification to look at one key', async () => {
    await patchLine({ remark: 'call the customer before delivery' });
    const wholeSpec = reads.filter((r) => r.table === 'mfg_sales_order_items'
      && r.rows > 1
      && r.cols.split(',').map((s) => s.trim()).includes('variants'));
    expect(wholeSpec.map((r) => r.cols)).toEqual([]);
  });

  /* MEASURED on this order (14 sofa lines), by the ledger above: the line table
     cost 58,583 bytes before the selects were narrowed and 11,824 after. The
     ceilings sit about a third above the measured figures — tight enough that
     putting `variants` back into any of these four selects fails them, loose
     enough to survive a fixture or column that moves for another reason. What
     is LEFT is four passes over the same 14 lines (freeze verdict, free-gift
     reconcile, delivery-fee rebuild, header totals); collapsing those is a
     bigger change than narrowing, and is not in this PR. */
  test('the order\'s line table costs well under 16 KB on a one-line remark edit', async () => {
    await patchLine({ remark: 'call the customer before delivery' });
    expect(bytesOf('mfg_sales_order_items')).toBeLessThan(16_384);
    expect(totalBytes()).toBeLessThan(20_480);
  });
});
