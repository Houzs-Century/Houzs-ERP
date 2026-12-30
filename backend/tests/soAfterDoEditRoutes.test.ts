/* DEV-32 (Syu 2026-10-01): with `scm.so.edit_after_do`, Logistics changes a
   Sales Order after its Delivery Order, and the DO follows — charge lines
   (SERVICE SKUs) added or edited, and the customer details. A DO with a live
   invoice or return stays locked (shared/so-after-do-edit.ts).

   Same harness as soLineFreezeRoutes.test.ts: the REAL mfgSalesOrders router on
   a permissive fake PostgREST builder, here also minting ids on insert. The
   fixture is HC-SO-013143's shape: a DELIVERED order whose processing date has
   passed and whose every line is on one DO, so every line write is refused. */
import { Hono } from 'hono';
import { beforeEach, describe, expect, test } from 'vitest';
import { mfgSalesOrders } from '../src/scm/routes/mfg-sales-orders';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';

type Row = Record<string, any>;
let seq = 0;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  private cols = '*';
  constructor(private rows: Row[]) {}
  select(cols = '*') { this.cols = cols; return this; }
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
    if (this.op === 'insert' || this.op === 'upsert') {
      for (const r of this.inserted) r.id ??= `new-${++seq}`;
      this.rows.push(...this.inserted);
      return this.inserted;
    }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    if (this.op === 'delete') for (const r of hit) this.rows.splice(this.rows.indexOf(r), 1);
    return hit;
  }
  private result(data: unknown) {
    return { data, error: null, count: Array.isArray(data) ? data.length : null };
  }
  /** Only the columns the select named, as the server answers; an embed or '*' is taken whole. */
  private project(row: Row | undefined): Row | null {
    if (!row || /[*(:]/.test(this.cols)) return row ?? null;
    return Object.fromEntries(this.cols.split(',').map((k) => k.trim()).filter((k) => k in row).map((k) => [k, row[k]]));
  }
  maybeSingle() { const h = this.run(); return Promise.resolve(this.result(this.project(h[0]))); }
  single() { const h = this.run(); return Promise.resolve(this.result(h[0] ?? null)); }
  then(res: (v: any) => any, rej?: (e: any) => any) {
    return Promise.resolve(this.result(this.run())).then(res, rej);
  }
}

const DOC = 'HC-SO-2608-143';
const future = () => new Date(Date.now() + 10 * 60_000).toISOString();

let tables: Record<string, Row[]>;
let perms: Set<string>;

beforeEach(() => {
  perms = new Set(['scm.so.edit_after_do', 'scm.so.view_all']); // view_all: no D1 sales-scope read in this harness
  tables = {
    mfg_sales_orders: [{
      doc_no: DOC, company_id: 1, status: 'DELIVERED', processing_date: '2026-08-06',
      salesperson_id: 9, version: 4, phone: '+60162336952', debtor_name: 'CHEW WEE LAU', email: 'chew@example.com',
      address1: '1 Jalan Satu', postcode: '62000', city: 'Putrajaya', customer_state: 'Putrajaya', customer_delivery_date: '2026-10-02',
      edit_lease_token: 'lease-1', edit_lease_expires_at: future(), edit_lease_user_id: 9,
    }],
    mfg_sales_order_items: [
      { id: 'line-bed', doc_no: DOC, company_id: 1, item_code: 'BF-QUEEN', item_group: 'bedframe', qty: 1, unit_price_sen: 100000, total_sen: 100000, discount_sen: 0, cancelled: false, variants: {}, line_no: 1 },
      { id: 'line-svc', doc_no: DOC, company_id: 1, item_code: 'SVC-TRANSPORT', item_group: 'service', qty: 1, unit_price_sen: 5000, total_sen: 5000, discount_sen: 0, cancelled: false, variants: {}, line_no: 2 },
    ],
    delivery_orders: [{ id: 'do-1', do_number: 'HC-DO-2610-011', so_doc_no: DOC, status: 'LOADED', company_id: 1, phone: '+60162336952' }],
    delivery_order_items: [
      { id: 'doi-1', delivery_order_id: 'do-1', so_item_id: 'line-bed', qty: 1, company_id: 1, line_no: 1 },
      { id: 'doi-2', delivery_order_id: 'do-1', so_item_id: 'line-svc', qty: 1, unit_price_sen: 5000, company_id: 1, line_no: 2 },
    ],
    sales_invoices: [],
    sales_invoice_items: [],
    delivery_returns: [],
    warehouses: [{ id: 'wh-a', company_id: 1 }, { id: 'wh-b', company_id: 1 }],
    mfg_products: [
      { code: 'SVC-STORAGE', status: 'ACTIVE', company_id: 1, category: 'SERVICE' },
      { code: 'SVC-TRANSPORT', status: 'ACTIVE', company_id: 1, category: 'SERVICE' },
      { code: 'MT-QUEEN', status: 'ACTIVE', company_id: 1, category: 'MATTRESS' },
    ],
  };
});

function app() {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, {
      from: (t: string) => new FakeQuery((tables[t] ||= [])),
      rpc: async (name: string, args: Row) => {
        if (name !== 'apply_so_header_cas') return { data: null, error: null };
        const so = tables.mfg_sales_orders[0];
        Object.assign(so, args.p_patch, { version: so.version + 1 });
        return { data: [{ applied: true, current_version: so.version }], error: null };
      },
    } as never);
    c.set('companyId' as never, 1 as never);
    c.set('companyCode' as never, 'HC' as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID, user_metadata: { name: 'Tester' } } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: perms } as never);
    await next();
  });
  a.route('/mfg-sales-orders', mfgSalesOrders as never);
  return a;
}

const env = {} as never;
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;
const call = (method: string, path: string, body?: Row) =>
  app().request(`/mfg-sales-orders/${DOC}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'X-SO-Edit-Lease': 'lease-1' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, env, ctx);

describe('adding a charge line after the DO', () => {
  test('without the after-DO road the delivered order still refuses a new line', async () => {
    const res = await call('POST', '/items', { itemCode: 'SVC-STORAGE', qty: 1, unitPriceSen: 8000 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('so_has_downstream');
  });

  test('a caller without the permission is refused', async () => {
    perms = new Set(['scm.so.view_all']);
    const res = await call('POST', '/items', { itemCode: 'SVC-STORAGE', qty: 1, unitPriceSen: 8000, afterDo: true });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('forbidden_edit_after_do');
  });

  test('a product (not a charge) is refused, whatever item_group the client claims', async () => {
    const res = await call('POST', '/items', { itemCode: 'MT-QUEEN', itemGroup: 'service', qty: 1, afterDo: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('after_do_service_only');
  });

  test('the charge lands on the SO and on its one DO, linked to the new SO line', async () => {
    const res = await call('POST', '/items', { itemCode: 'SVC-STORAGE', itemGroup: 'service', qty: 1, unitPriceSen: 8000, afterDo: true });
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.doNumber).toBe('HC-DO-2610-011');
    expect(body.doCopyFailed).toBeUndefined();
    const soLine = tables.mfg_sales_order_items.find((l) => l.item_code === 'SVC-STORAGE');
    expect(soLine).toBeDefined();
    const doLine = tables.delivery_order_items.find((l) => l.item_code === 'SVC-STORAGE');
    expect(doLine).toMatchObject({ delivery_order_id: 'do-1', so_item_id: soLine!.id, qty: 1, unit_price_sen: 8000, line_total_sen: 8000 });
  });

  test.each([
    ['the desktop Add Line shape', { remark: ' 7011DC-LS ', variants: {} }],
    ['an older phone, remark in variants only', { variants: { remark: '7011DC-LS' } }],
  ])('the new line keeps its remark, on the SO and on the DO: %s', async (_shape, sent) => {
    const res = await call('POST', '/items', { itemCode: 'SVC-STORAGE', itemGroup: 'service', qty: 1, unitPriceSen: 8000, afterDo: true, ...sent });
    expect(res.status).toBe(201);
    expect(tables.mfg_sales_order_items.find((l) => l.item_code === 'SVC-STORAGE')?.remark).toBe('7011DC-LS');
    expect(tables.delivery_order_items.find((l) => l.item_code === 'SVC-STORAGE')?.notes).toBe('7011DC-LS');
  });

  test('with two open DOs the caller must pick one, and the pick is honoured', async () => {
    tables.delivery_orders.push({ id: 'do-2', do_number: 'HC-DO-2610-020', so_doc_no: DOC, status: 'LOADED', company_id: 1 });
    const unpicked = await call('POST', '/items', { itemCode: 'SVC-STORAGE', qty: 1, afterDo: true });
    expect(unpicked.status).toBe(409);
    expect((await unpicked.json()).error).toBe('after_do_pick_do');
    expect(tables.mfg_sales_order_items.some((l) => l.item_code === 'SVC-STORAGE')).toBe(false);

    const picked = await call('POST', '/items', { itemCode: 'SVC-STORAGE', qty: 1, afterDo: true, targetDoId: 'do-2' });
    expect(picked.status).toBe(201);
    expect(tables.delivery_order_items.find((l) => l.item_code === 'SVC-STORAGE')?.delivery_order_id).toBe('do-2');
  });

  test('a DO with a live invoice stays locked, and nothing is written', async () => {
    tables.sales_invoices = [{ id: 'si-1', so_doc_no: DOC, delivery_order_id: 'do-1', status: 'SENT' }];
    const res = await call('POST', '/items', { itemCode: 'SVC-STORAGE', qty: 1, afterDo: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('after_do_target_locked');
    expect(tables.mfg_sales_order_items).toHaveLength(2);
  });

  test('a DO with a live delivery return stays locked too', async () => {
    tables.delivery_returns = [{ id: 'dr-1', delivery_order_id: 'do-1', status: 'RECEIVED' }];
    const res = await call('POST', '/items', { itemCode: 'SVC-STORAGE', qty: 1, afterDo: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('after_do_target_locked');
  });
});

describe('editing a charge line the DO already carries', () => {
  test('the SO line and its DO line both take the new amount', async () => {
    const res = await call('PATCH', '/items/line-svc', { itemCode: 'SVC-TRANSPORT', qty: 1, unitPriceSen: 12000, afterDo: true });
    expect(res.status).toBe(200);
    expect(tables.mfg_sales_order_items.find((l) => l.id === 'line-svc')?.unit_price_sen).toBe(12000);
    expect(tables.delivery_order_items.find((l) => l.id === 'doi-2')).toMatchObject({ unit_price_sen: 12000, line_total_sen: 12000 });
  });

  test('a product line the DO carries stays frozen', async () => {
    const res = await call('PATCH', '/items/line-bed', { remark: 'x', afterDo: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('after_do_service_only');
  });

  test('swapping the charge for another code is refused', async () => {
    const res = await call('PATCH', '/items/line-svc', { itemCode: 'SVC-STORAGE', afterDo: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('after_do_service_only');
  });

  test('without the after-DO road the frozen charge line is still refused', async () => {
    const res = await call('PATCH', '/items/line-svc', { unitPriceSen: 12000 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('so_line_frozen');
  });
});

describe('changing the customer details after the DO', () => {
  test('a new address line 2 reaches the DO with line 3, without the line that only repeats the State', async () => {
    Object.assign(tables.mfg_sales_orders[0], { address3: 'JLN 2/149', address4: 'Selangor', city: 'Puchong', postcode: '47100', customer_state: 'Selangor' });
    expect((await call('PATCH', '', { address2: 'Taman Setia', version: 4, afterDo: true })).status).toBe(200);
    expect(tables.delivery_orders[0].address2).toBe('Taman Setia, JLN 2/149');
  });

  const seed = (so: Row, doLine2: string) => {
    Object.assign(tables.mfg_sales_orders[0], { address1: '1 Jalan A', address2: 'Taman B', address3: null, address4: null, customer_state: 'Selangor', ...so });
    tables.delivery_orders[0].address2 = doLine2;
  };
  const save = async (patch: Row) => {
    const res = await call('PATCH', '', { ...patch, version: 4, afterDo: true });
    return { status: res.status, body: await res.json() as Row };
  };
  const SHAH_ALAM = { postcode: '40170', city: 'Shah Alam' };

  test('an old postcode in the address asks first and writes nothing; confirmed, the DO takes the whole address', async () => {
    seed({ address3: 'Sungai Long', address4: 'Batu 9 43000 Kajang', postcode: '43000', city: 'Kajang' }, 'Taman B, Sungai Long');
    const asked = await save(SHAH_ALAM);
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ error: 'address_needs_check', postcodes: ['43000'], oldCity: 'Kajang' });
    expect(tables.mfg_sales_orders[0]).toMatchObject({ postcode: '43000', version: 4 });
    expect((await save({ ...SHAH_ALAM, confirmAddress: true })).status).toBe(200);
    expect(tables.delivery_orders[0]).toMatchObject({ address2: 'Taman B, Sungai Long, Batu 9 43000 Kajang', ...SHAH_ALAM });
  });

  test('a confirmed address replaces the lines typed on the DO', async () => {
    seed({ address1: '8 Jalan Kem', address2: 'Taman A, Semenyih', postcode: '43500', city: 'Semenyih' }, 'Block C, call guard house');
    tables.delivery_orders[0].address1 = 'Typed on the DO';
    const to = { postcode: '43000', city: 'Kajang' };
    expect((await save(to)).status).toBe(409);
    expect((await save({ ...to, confirmAddress: true })).status).toBe(200);
    expect(tables.delivery_orders[0]).toMatchObject({ address1: '8 Jalan Kem', address2: 'Taman A, Semenyih', ...to });
  });

  test('a save with line changes asks at the reservation, before any line is written', async () => {
    seed({ address3: 'Sungai Long 43000 Kajang', postcode: '43000', city: 'Kajang' }, 'Taman B');
    const reserve = { reserveLineWrites: true, lineWriteLeaseToken: 'lease-token-0123456789', version: 4 };
    const post = async (extra: Row) => { const r = await call('PATCH', '', { ...reserve, ...extra }); return { status: r.status, body: await r.json() as Row }; };
    const asked = await post({ addressDraft: SHAH_ALAM });
    expect(asked).toMatchObject({ status: 409, body: { error: 'address_needs_check', postcodes: ['43000'] } });
    expect(tables.mfg_sales_orders[0]).toMatchObject({ postcode: '43000', version: 4 });
    const ok = await post({ addressDraft: SHAH_ALAM, confirmAddress: true });
    expect(ok).toMatchObject({ status: 200, body: { reserved: true, addressConfirmed: true } });
    expect(tables.mfg_sales_orders[0].postcode).toBe('43000');
  });

  test('a reservation is not asked about an old town line that the save clears', async () => {
    seed({ address3: '43000 Kajang', postcode: '43000', city: 'Kajang' }, 'Taman B');
    const r = await call('PATCH', '', { reserveLineWrites: true, lineWriteLeaseToken: 'lease-token-0123456789', version: 4, addressDraft: SHAH_ALAM });
    expect(r.status).toBe(200);
  });

  test.each([
    ['follows the SO while it is still a copy', 'Taman B, 72200 Batu Kikir', 'Taman B'],
    ['stays once staff changed it', 'Taman B, call guard house', 'Taman B, call guard house'],
  ])('the city was corrected in an earlier save: DO line 2 %s', async (_name, onDo, after) => {
    seed({ address3: '72200 Batu Kikir', customer_state: 'Melaka', postcode: '72200', city: 'Bemban' }, onDo);
    tables.my_localities = [{ postcode: '72200', city: 'Batu Kikir', state: 'Negeri Sembilan' }];
    expect((await save(SHAH_ALAM)).status).toBe(200);
    expect(tables.mfg_sales_orders[0].address3).toBeNull();
    expect(tables.delivery_orders[0]).toMatchObject({ address2: after, ...SHAH_ALAM });
  });

  test('a reservation whose address did not change is not asked', async () => {
    seed({ address3: '43500 Semenyih', postcode: '43000', city: 'Kajang' }, 'Taman B');
    const r = await call('PATCH', '', { reserveLineWrites: true, lineWriteLeaseToken: 'lease-token-0123456789', version: 4, addressDraft: { postcode: '43000' } });
    expect(r.status).toBe(200);
  });

  test('an old city in the address asks, also when line 2 was nearly full', async () => {
    seed({ address2: 'Pusat Dagangan Damansara Utama, Blok C', address3: 'Petaling Jaya', address4: 'Selangor', postcode: '47400', city: 'Petaling Jaya' }, 'Pusat Dagangan Damansara Utama, Blok C Petaling Jaya');
    expect((await save(SHAH_ALAM)).body).toMatchObject({ error: 'address_needs_check', postcodes: [], oldCity: 'Petaling Jaya' });
    expect((await save({ ...SHAH_ALAM, address2: 'Pusat Dagangan Damansara Utama, Blok C', address3: '', address4: '' })).status).toBe(200);
    expect(tables.delivery_orders[0].address2).toBe('Pusat Dagangan Damansara Utama, Blok C');
  });

  test('a retyped street keeps the last word the 40-character save split off, and is not asked about', async () => {
    seed({ address1: 'No 8', address2: 'Blok C', address3: 'Semenyih', postcode: '43500', city: 'Semenyih' }, 'Blok C');
    expect((await save({ address1: 'No 8, Jalan Tasik Perdana Utama 12/3 AB', address2: 'Blok C-12, Pangsapuri Seri, Taman Tasik Semenyih', address3: '', address4: '' })).status).toBe(200);
    expect(tables.delivery_orders[0].address2).toBe('Blok C-12, Pangsapuri Seri, Taman Tasik Semenyih');
  });

  test('a new phone alone is never asked about the address', async () => {
    seed({ address3: '51200 Kuala Lumpur', ...SHAH_ALAM }, 'Taman B');
    expect((await save({ phone: '+60123456789' })).status).toBe(200);
  });

  const foldLineThree = async (doLine2: string) => {
    Object.assign(tables.mfg_sales_orders[0], { address1: '1 Jalan A', address2: 'Taman Setia', address3: 'JLN 2/149', address4: null, customer_state: 'Selangor', postcode: '47100', city: 'Puchong' });
    tables.delivery_orders[0].address2 = doLine2;
    expect((await call('PATCH', '', { address2: 'Taman Setia, JLN 2/149', address3: '', address4: '', version: 4, afterDo: true })).status).toBe(200);
    return tables.delivery_orders[0].address2;
  };

  test('saving line 2 again gives an older DO the street it lost', async () => {
    expect(await foldLineThree('Taman Setia')).toBe('Taman Setia, JLN 2/149');
  });

  test('saving line 2 again leaves a line 2 typed on the DO alone', async () => {
    expect(await foldLineThree('Taman Setia, call guard house')).toBe('Taman Setia, call guard house');
  });

  test('correcting a mistyped postcode gives an older DO the street it lost', async () => {
    seed({ address3: 'JLN 9, 51200 KL', customer_state: 'Kuala Lumpur', postcode: '81200', city: 'Kuala Lumpur' }, 'Taman B');
    expect((await save({ postcode: '51200' })).status).toBe(200);
    expect(tables.delivery_orders[0]).toMatchObject({ address2: 'Taman B, JLN 9, 51200 KL', postcode: '51200' });
  });

  test('a new town leaves a line 2 typed on the DO alone when the SO line does not change', async () => {
    seed({ postcode: '46000', city: 'Petaling Jaya' }, 'Taman B, call guard house');
    expect((await save(SHAH_ALAM)).status).toBe(200);
    expect(tables.delivery_orders[0]).toMatchObject({ address2: 'Taman B, call guard house', ...SHAH_ALAM });
  });

  test('clearing an SO line that only repeats the town keeps a line 2 typed on the DO', async () => {
    Object.assign(tables.mfg_sales_orders[0], { address1: '1 Jalan A', address2: 'Taman B', address3: '51200 Kuala Lumpur', address4: null, customer_state: 'Kuala Lumpur', postcode: '51200', city: 'Kuala Lumpur' });
    tables.delivery_orders[0].address2 = 'Taman B, call guard house';
    expect((await call('PATCH', '', { address3: null, version: 4, afterDo: true })).status).toBe(200);
    expect(tables.delivery_orders[0]).toMatchObject({ address2: 'Taman B, call guard house' });
  });

  test('the new phone is saved on the SO and copied onto the DO', async () => {
    const res = await call('PATCH', '', { phone: '+60123456789', version: 4, afterDo: true });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.doCopied).toEqual(['HC-DO-2610-011']);
    expect(body.doCopyFailed).toEqual([]);
    expect(tables.mfg_sales_orders[0].phone).toBe('+60123456789');
    expect(tables.delivery_orders[0].phone).toBe('+60123456789');
  });

  test('a new postcode that clears the old town on the SO keeps a line 2 typed on the DO', async () => {
    Object.assign(tables.mfg_sales_orders[0], { address1: '1 Jalan A', address2: 'Taman B', address3: '51200 Kuala Lumpur', address4: null, customer_state: 'Kuala Lumpur', postcode: '51200', city: 'Kuala Lumpur' });
    tables.delivery_orders[0].address2 = 'Taman B, call guard house';
    expect((await call('PATCH', '', { postcode: '81200', city: 'Johor Bahru', version: 4, afterDo: true })).status).toBe(200);
    expect(tables.delivery_orders[0]).toMatchObject({ postcode: '81200', address2: 'Taman B, call guard house' });
  });

  test.each([
    ['takes the old town off a DO line 2 that came from SO lines 3 and 4', '11900 Bayan Lepas, Pulau Pinang', null],
    ['keeps that DO line 2 once staff changed it', '11900 Bayan Lepas, call first', '11900 Bayan Lepas, call first'],
  ])('a new postcode %s', async (_name, onDo, after) => {
    Object.assign(tables.mfg_sales_orders[0], { address1: 'TREED SUNGAI ARA', address2: null, address3: '11900 Bayan Lepas', address4: 'Pulau Pinang', customer_state: 'Pulau Pinang', postcode: '11900', city: 'Bayan Lepas' });
    tables.delivery_orders[0].address2 = onDo;
    expect((await call('PATCH', '', { postcode: '14000', city: 'Bukit Mertajam', version: 4, afterDo: true })).status).toBe(200);
    expect(tables.mfg_sales_orders[0]).toMatchObject({ address3: null, address4: null });
    expect(tables.delivery_orders[0]).toMatchObject({ postcode: '14000', address2: after });
  });

  test('without the after-DO road the phone stays locked (processing lock, then identity lock)', async () => {
    const res = await call('PATCH', '', { phone: '+60123456789', version: 4 });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(409);
    expect(['so_locked_processing', 'so_identity_locked']).toContain(body.error);
    expect(tables.delivery_orders[0].phone).toBe('+60162336952');
  });

  test('a column the permission does not unlock is still refused, by name', async () => {
    const res = await call('PATCH', '', { ref: 'NEW-REF', version: 4, afterDo: true });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(409);
    expect(body.error).toBe('so_identity_locked');
    expect(body.lockedFields).toEqual(['ref']);
  });

  test('an invoiced DO keeps the customer details locked on the SO and the DO', async () => {
    tables.sales_invoices = [{ id: 'si-1', so_doc_no: DOC, delivery_order_id: 'do-1', status: 'SENT' }];
    const res = await call('PATCH', '', { phone: '+60123456789', version: 4, afterDo: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('after_do_target_locked');
    expect(tables.mfg_sales_orders[0].phone).toBe('+60162336952');
  });
});

describe('an order whose parcel has its own address (owner 2026-12-28)', () => {
  const PARCEL = { address1: '9 Jalan Baru', address2: null, city: 'Kulai', postcode: '81000' };
  const draftParcel = () => tables.delivery_orders.push({ id: 'do-post', do_number: 'HC-DO-2612-100', so_doc_no: DOC, status: 'DRAFT', company_id: 1, delivery_type: 'POSTAGE', phone: '+60162336952', ...PARCEL });
  const change = { postcode: '62050', phone: '+60123456789', version: 4, afterDo: true };

  test('a later address change reaches the lorry DO, and only the phone reaches the postage DO', async () => {
    draftParcel();
    tables.mfg_sales_orders[0].postage_address = { ...PARCEL, state: 'Johor', country: 'Malaysia' };
    expect(await (await call('PATCH', '', change)).json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(tables.delivery_orders).toMatchObject([{ id: 'do-1', postcode: '62050', phone: '+60123456789' }, { id: 'do-post', ...PARCEL, phone: '+60123456789' }]);
  });

  test('a new address line 2 replaces the copy on the lorry DO, and never the parcel\'s own line 2', async () => {
    draftParcel();
    tables.mfg_sales_orders[0].address2 = 'Taman Lama';
    for (const d of tables.delivery_orders) d.address2 = 'Taman Lama';
    tables.mfg_sales_orders[0].postage_address = { ...PARCEL, address2: 'Taman Lama', state: 'Johor', country: 'Malaysia' };
    expect(await (await call('PATCH', '', { address2: 'Taman Baru', afterDo: true, version: 4, confirmAddress: true })).json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(tables.delivery_orders).toMatchObject([{ id: 'do-1', address2: 'Taman Baru' }, { id: 'do-post', address1: PARCEL.address1, address2: 'Taman Lama' }]);
  });

  test('without a parcel address the postage DO follows the SO', async () => {
    draftParcel();
    expect(await (await call('PATCH', '', change)).json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(tables.delivery_orders[1]).toMatchObject({ postcode: '62050', phone: '+60123456789' });
  });
});

describe('an order whose parcel also carries another order\'s goods (owner 2026-12-30)', () => {
  const A = { debtor_name: 'TAN MEI LING', phone: '+60123456789', email: 'tan@example.com', address1: '12 Jalan SS2/24', address2: null, city: 'Petaling Jaya', postcode: '47300', state: 'Selangor', customer_state: 'Selangor' };
  const parcel = () => tables.delivery_orders.find((d) => d.id === 'do-post')!;
  const history = () => (tables.entity_audit_log ?? []).filter((h) => h.entity_id === 'do-post');
  const share = (extra: Row = {}) => {
    tables.delivery_orders.push({ id: 'do-post', do_number: 'HC-DO-2612-358', so_doc_no: 'HC-SO-OTHER', status: 'DRAFT', company_id: 1, delivery_type: 'POSTAGE', ...A, ...extra });
    tables.mfg_sales_order_items.push({ id: 'line-other', doc_no: 'HC-SO-OTHER', company_id: 1, item_code: 'PILLOW', item_group: 'accessory', qty: 1, variants: {} });
    tables.delivery_order_items.push(
      { id: 'doi-8', delivery_order_id: 'do-post', so_item_id: 'line-bed', qty: 1, company_id: 1 },
      { id: 'doi-9', delivery_order_id: 'do-post', so_item_id: 'line-other', qty: 1, company_id: 1 },
    );
  };
  const move = { address1: '8 Jalan Kenari 5', postcode: '62050', afterDo: true, version: 4 };

  test('the save asks first, names both addresses and changes nothing', async () => {
    share();
    const res = await call('PATCH', '', move);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: 'parcel_address_choice', docNo: DOC,
      parcels: [{ doId: 'do-post', doNumber: 'HC-DO-2612-358', otherSos: ['HC-SO-OTHER'],
        keep: { name: 'TAN MEI LING', address1: '12 Jalan SS2/24', postcode: '47300' },
        move: { name: 'CHEW WEE LAU', phone: '+60162336952', address1: '8 Jalan Kenari 5', postcode: '62050', city: 'Putrajaya' } }],
    });
    expect(tables.mfg_sales_orders[0]).toMatchObject({ address1: '1 Jalan Satu', version: 4 });
    expect(parcel()).toMatchObject(A);
  });

  test('keep leaves the whole recipient of the parcel, and the lorry DO still follows', async () => {
    share();
    const res = await call('PATCH', '', { ...move, email: 'new@example.com', parcelAddress: { 'do-post': 'keep' } });
    expect(await res.json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(parcel()).toMatchObject(A);
    expect(tables.delivery_orders[0]).toMatchObject({ address1: '8 Jalan Kenari 5', postcode: '62050' });
    expect(tables.mfg_sales_orders[0].address1).toBe('8 Jalan Kenari 5');
    expect(history()).toMatchObject([{ note: expect.stringContaining('kept') }]);
  });

  test('move writes the whole recipient of this order, never a mix of two', async () => {
    share();
    const res = await call('PATCH', '', { ...move, parcelAddress: { 'do-post': 'move' } });
    expect(await res.json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(parcel()).toMatchObject({
      debtor_name: 'CHEW WEE LAU', phone: '+60162336952', email: 'chew@example.com', address1: '8 Jalan Kenari 5', address2: null,
      city: 'Putrajaya', postcode: '62050', state: 'Putrajaya', customer_state: 'Putrajaya',
    });
    expect(history()[0].field_changes).toContainEqual(expect.objectContaining({ field: 'addressSoDocNo', to: DOC }));
  });

  test('a parcel that uses this order\'s own address is asked about too: the other goods would move', async () => {
    share({ debtor_name: 'CHEW WEE LAU', phone: '+60162336952', address1: '1 Jalan Satu', city: 'Putrajaya', postcode: '62000' });
    expect((await (await call('PATCH', '', move)).json()).error).toBe('parcel_address_choice');
  });

  describe('and no DO names this order: the parcel names the other one', () => {
    beforeEach(() => {
      share();
      tables.delivery_orders = tables.delivery_orders.filter((d) => d.id === 'do-post');
      tables.delivery_order_items = tables.delivery_order_items.filter((l) => l.delivery_order_id === 'do-post');
      Object.assign(tables.mfg_sales_orders[0], { status: 'READY_TO_SHIP', processing_date: null });
    });

    test('the save asks too', async () => {
      expect((await (await call('PATCH', '', move)).json()).error).toBe('parcel_address_choice');
      expect(tables.mfg_sales_orders[0].address1).toBe('1 Jalan Satu');
    });

    test('without the after-DO road the address is locked', async () => {
      const res = await call('PATCH', '', { ...move, afterDo: undefined });
      expect((await res.json()).error).toBe('so_identity_locked');
      expect(tables.mfg_sales_orders[0].address1).toBe('1 Jalan Satu');
    });

    test('the screen is told about the DO', async () => {
      const { salesOrder } = await (await call('GET', '')).json();
      expect(salesOrder).toMatchObject({ has_children: true, downstream_fully_frozen: false, after_do_targets: [{ do_number: 'HC-DO-2612-358' }] });
    });
  });

  test.each([
    ['this order\'s address follows', { debtor_name: 'CHEW WEE LAU', phone: '+60162336952', address1: '1 Jalan Satu', city: 'Putrajaya', postcode: '62000' }, [], { address1: '1 Jalan Satu', postcode: '62050' }],
    ['another address is left alone and reported', {}, ['HC-DO-2612-358'], A],
  ])('a lorry DO that names the other order and has %s', async (_name, recipient, doCopyFailed, after) => {
    share({ delivery_type: 'LORRY', status: 'LOADED', ...recipient });
    expect(await (await call('PATCH', '', { postcode: '62050', afterDo: true, version: 4 })).json()).toMatchObject({ ok: true, doCopyFailed });
    expect(parcel()).toMatchObject(after);
    expect(tables.delivery_orders[0].postcode).toBe('62050');
  });

  const CONTACT = { phone: '+60199998888', email: 'new@example.com' };
  test('a new phone or email alone asks nothing, and never lands on another customer\'s parcel', async () => {
    share();
    expect(await (await call('PATCH', '', { ...CONTACT, afterDo: true, version: 4 })).json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(parcel()).toMatchObject(A);
    expect(tables.delivery_orders[0]).toMatchObject(CONTACT);
  });

  test.each([[null], ['Lot 5, typed on the DO']])('a new phone or email follows onto a shared parcel that already has this order\'s recipient (line 2: %s)', async (address2) => {
    share({ debtor_name: 'CHEW WEE LAU', phone: '+60162336952', address1: '1 Jalan Satu', address2, city: 'Putrajaya', postcode: '62000' });
    expect(await (await call('PATCH', '', { ...CONTACT, afterDo: true, version: 4 })).json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(parcel()).toMatchObject({ ...CONTACT, address1: '1 Jalan Satu', address2 });
  });

  test('a save with line changes asks at the reservation and hands the answer back', async () => {
    share();
    const lineWriteLeaseToken = '11111111-2222-4333-8444-555555555555';
    tables.mfg_sales_orders[0].edit_lease_token = lineWriteLeaseToken;
    const reserve = { reserveLineWrites: true, lineWriteLeaseToken, version: 4, addressDraft: { address1: '8 Jalan Kenari 5' } };
    expect((await (await call('PATCH', '', reserve)).json()).error).toBe('parcel_address_choice');
    expect(await (await call('PATCH', '', { ...reserve, parcelAddress: { 'do-post': 'keep' } })).json())
      .toMatchObject({ ok: true, reserved: true, parcelAddress: { 'do-post': 'keep' } });
  });

  test('once the courier has the parcel the save is refused and nobody is asked', async () => {
    share({ courier_order_ref: 'R-1' });
    expect((await (await call('PATCH', '', move)).json()).error).toBe('courier_order_exists');
  });

  test('a parcel with only this order\'s goods follows without a question', async () => {
    share({ so_doc_no: DOC, debtor_name: 'CHEW WEE LAU', phone: '+60162336952' });
    tables.delivery_order_items = tables.delivery_order_items.filter((l) => l.id !== 'doi-9');
    expect(await (await call('PATCH', '', move)).json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(parcel()).toMatchObject({ address1: '8 Jalan Kenari 5', postcode: '62050' });
  });
});

describe('a product line after the DO, and goods set aside for a postage DO (owner 2026-12-24)', () => {
  const waitingInA = () => {
    perms.add('scm.so.edit_lines_after_do');
    tables.mfg_sales_order_items[0].warehouse_id = 'wh-b';
    tables.delivery_orders.push({ id: 'do-post', do_number: 'HC-DO-2612-100', so_doc_no: 'OTHER', status: 'DRAFT', company_id: 1, delivery_type: 'POSTAGE', courier_order_ref: 'R-1', warehouse_id: 'wh-a' });
    tables.delivery_order_items.push({ id: 'doi-9', delivery_order_id: 'do-post', so_item_id: null, item_code: 'BF-QUEEN', item_group: 'bedframe', qty: 1, company_id: 1 });
    tables.inventory_balances = [{ company_id: 1, warehouse_id: 'wh-a', item_code: 'BF-QUEEN', variant_key: '', qty: 1 }];
  };
  const moveToA = () => call('PATCH', '/items/line-bed', { warehouseId: 'wh-a', afterDo: true });

  test('a shipped line cannot move to the warehouse whose last unit is set aside', async () => {
    waitingInA();
    const res = await moveToA();
    expect(await res.json()).toMatchObject({ error: 'held_for_postage', waitingDos: [{ id: 'do-post', doNumber: 'HC-DO-2612-100' }] });
    expect(res.status).toBe(409);
    expect(tables.mfg_sales_order_items[0].warehouse_id).toBe('wh-b');
  });

  test('on a draft DO the lock is not asked: no stock moves', async () => {
    waitingInA();
    tables.delivery_orders[0].status = 'DRAFT';
    expect(await (await moveToA()).json()).toMatchObject({ ok: true });
    expect(tables.mfg_sales_order_items[0].warehouse_id).toBe('wh-a');
  });
});

describe('an order whose postage DO has a courier order (Houzs-TMS D17)', () => {
  const booked = (extra: Row = {}) => Object.assign(tables.delivery_orders[0], { delivery_type: 'POSTAGE', courier_order_ref: 'R-1', courier_tracking_no: 'MY123', debtor_name: 'CHEW WEE LAU', address1: '1 Jalan Satu', ...extra });
  const LOCK = { error: 'courier_order_exists', message: expect.stringContaining('HC-DO-2610-011') };

  test('a new address or phone saves nothing, on the SO or the DO', async () => {
    booked();
    for (const body of [{ phone: '+60191112222' }, { address1: '9 Jalan Baru' }]) {
      const res = await call('PATCH', '', { ...body, afterDo: true, version: 4 });
      expect(await res.json()).toMatchObject(LOCK);
      expect(res.status).toBe(409);
    }
    expect(tables.mfg_sales_orders[0]).toMatchObject({ phone: '+60162336952', address1: '1 Jalan Satu', version: 4 });
    expect(tables.delivery_orders[0]).toMatchObject({ phone: '+60162336952', address1: '1 Jalan Satu' });
  });

  test('an email, which the courier never gets, still saves on both', async () => {
    booked();
    const res = await call('PATCH', '', { email: 'new@example.com', afterDo: true, version: 4 });
    expect(await res.json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(tables.delivery_orders[0].email).toBe('new@example.com');
  });

  test('once the courier order is cancelled the address follows again', async () => {
    booked({ courier_status: 'CANCELLED' });
    const res = await call('PATCH', '', { address1: '9 Jalan Baru', afterDo: true, version: 4 });
    expect(await res.json()).toMatchObject({ ok: true, doCopyFailed: [] });
    expect(tables.delivery_orders[0].address1).toBe('9 Jalan Baru');
  });

  test.each([
    ['quantity', { qty: 2 }],
    ['warehouse', { warehouseId: 'wh-a' }],
  ])('the %s of a line in the parcel cannot change', async (_what, change) => {
    perms.add('scm.so.edit_lines_after_do');
    booked();
    const before = { ...tables.mfg_sales_order_items[0] };
    const res = await call('PATCH', '/items/line-bed', { ...change, afterDo: true });
    expect(await res.json()).toMatchObject(LOCK);
    expect(res.status).toBe(409);
    expect(tables.mfg_sales_order_items[0]).toEqual(before);
  });

  test('a line in the parcel cannot be removed', async () => {
    perms.add('scm.so.edit_lines_after_do');
    booked();
    const res = await call('DELETE', '/items/line-bed');
    expect(await res.json()).toMatchObject(LOCK);
    expect(tables.mfg_sales_order_items.map((l) => l.id)).toContain('line-bed');
    expect(tables.delivery_order_items.map((l) => l.id)).toContain('doi-1');
  });

  test('a charge line still changes on the SO and the DO', async () => {
    booked();
    const res = await call('PATCH', '/items/line-svc', { unitPriceSen: 7000, afterDo: true });
    expect(await res.json()).toMatchObject({ ok: true });
    expect(tables.delivery_order_items[1].unit_price_sen).toBe(7000);
  });
});
