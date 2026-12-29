import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../src/scm/lib/deliverable-so-lines', async (load) => ({
  ...(await load<object>()),
  deliverableSoLines: async (_sb: unknown, _c: unknown, _sql: unknown, docNos: string[]) => docNos.map((docNo) => ({ docNo, unitPriceSen: 900, unitCostSen: 500 })),
}));
vi.mock('../src/scm/lib/do-line-remaining', async (load) => ({
  ...(await load<object>()),
  doLineRemaining: async (_sb: unknown, ids: string[]) => ({ ok: true, lines: new Map(ids.map((id) => [id, { deliveryOrderId: id, remaining: 1, unitCostSen: 500 }])) }),
}));

vi.mock('../src/services/orgScope', () => ({ subtreeUserIds: async (_e: unknown, id: number) => (id === 7 ? [7, 8] : [id]) }));

import { registerDebtorSearchRoutes } from '../src/scm/routes/mfg-sales-orders/debtor-search';
import { ordersWithMoneyHandler, soConvertSourcesHandler } from '../src/scm/routes/so-money-routes';
import { deliveryOrdersMfg } from '../src/scm/routes/delivery-orders-mfg';
import { salesInvoices } from '../src/scm/routes/sales-invoices';
import { mfgSalesOrders } from '../src/scm/routes/mfg-sales-orders';
import { listScanFilesHandler, scanFileContentHandler } from '../src/scm/routes/scan-files';
import { deliveryOrderPodAttempts } from '../src/scm/routes/delivery-order-pod-attempts';
import { completePhone, doIdsInSight, salesRepDoBlocked, soDocNosInSight } from '../src/scm/lib/so-self-scope';
import { withSoLineCosts } from '../src/scm/lib/do-item-row';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';

type Row = Record<string, any>;

class Query {
  private preds: Array<(r: Row) => boolean> = [];
  private window: [number, number] | null = null;
  constructor(private rows: Row[]) {}
  select() { return this; }
  eq(col: string, v: unknown) { this.preds.push((r) => r[col] === v); return this; }
  neq(col: string, v: unknown) { this.preds.push((r) => r[col] !== v); return this; }
  in(col: string, v: unknown[]) { this.preds.push((r) => v.includes(r[col])); return this; }
  not() { return this; }
  ilike(col: string, v: string) { this.preds.push((r) => String(r[col]).toLowerCase().includes(v.replace(/%/g, '').toLowerCase())); return this; }
  gt() { return this; }
  is() { return this; }
  filter() { return this; }
  or(expr: string) {
    const shared = /^access_staff_ids\.ov\.\{(.*)\},open_to_all\.is\.true$/.exec(expr);
    if (shared) {
      const ids = shared[1]!.split(',');
      this.preds.push((r) => r.open_to_all === true || (r.access_staff_ids ?? []).some((x: string) => ids.includes(x)));
      return this;
    }
    const names = /^debtor_name\.ilike\.%(.*?)%,/.exec(expr);
    if (names) this.preds.push((r) => String(r.debtor_name).toLowerCase().includes(names[1]!.toLowerCase()));
    return this;
  }
  order() { return this; }
  limit() { return this; }
  range(a: number, b: number) { this.window = [a, b]; return this; }
  private run() {
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    return this.window ? hit.slice(this.window[0], this.window[1] + 1) : hit;
  }
  update() { return this; }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  then(ok: (v: any) => any, no?: (e: any) => any) {
    return Promise.resolve({ data: this.run(), error: null, count: null }).then(ok, no);
  }
}

const so = (doc: string, staff: string, company = 1): Row => ({
  doc_no: doc, company_id: company, salesperson_id: staff, access_staff_ids: [staff], open_to_all: false,
  debtor_name: `ZZTEST Customer ${doc}`, debtor_code: doc, phone: doc === 'SO-9' ? '+60120000009' : '+60120000001',
  status: 'CONFIRMED', updated_at: '2026-12-01', created_at: '2026-12-01',
  customer_race: 'R', customer_birthday: '2000-01-01', customer_gender: 'G', emergency_contact_name: 'ZZTEST Kin',
});

const tables = (): Record<string, Row[]> => ({
  staff: [{ id: 'st-7', user_id: 7 }, { id: 'st-8', user_id: 8 }, { id: 'st-9', user_id: 9 }],
  mfg_sales_orders: [so('SO-7', 'st-7'), so('SO-8', 'st-8'), so('SO-9', 'st-9'), so('SO-OTHER', 'st-7', 2), so('SO-OTHER-9', 'st-9', 2)],
  delivery_orders: [
    { id: 'do-7', company_id: 1, salesperson_id: 'st-7' },
    { id: 'do-9', company_id: 1, salesperson_id: 'st-9' },
    { id: 'do-other', company_id: 2, salesperson_id: 'st-7' },
  ],
  delivery_order_pod_attempts: [{ id: 'a1', company_id: 1, delivery_order_id: 'do-9', attempt_no: 1, signature_data: 'data:x' }],
  mfg_sales_order_items: [{ id: 'sl-1', company_id: 1, unit_cost_sen: 500 }],
});

const REP = { id: 7, position_name: 'Sales Executive', permissions_set: new Set<string>() };
const REP_WITH_TICK = { ...REP, can_view_other_sales: true };
const OFFICE = { id: 30, position_name: 'Logistics Admin', department_name: 'Operations', permissions_set: new Set<string>() };

function context(houzsUser: Row, db = tables(), company = 1) {
  const vars: Row = {
    supabase: { from: (t: string) => new Query(db[t] ?? []) },
    companyId: company, allowedCompanyIds: [company], houzsUser, user: { id: SCM_SYSTEM_STAFF_ID },
  };
  return { env: {}, get: (k: string) => vars[k] };
}

function app(houzsUser: Row, company = 1) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    const ctx = context(houzsUser, tables(), company);
    for (const k of ['supabase', 'companyId', 'allowedCompanyIds', 'houzsUser', 'user']) c.set(k as never, ctx.get(k) as never);
    await next();
  });
  registerDebtorSearchRoutes(a as never);
  a.get('/with-money', ordersWithMoneyHandler);
  a.route('/do', deliveryOrderPodAttempts);
  a.route('/dos', deliveryOrdersMfg);
  a.route('/sis', salesInvoices);
  a.route('/sos', mfgSalesOrders);
  return a;
}

const debtors = async (who: Row, q: string) =>
  ((await (await app(who).request(`/debtors/search?q=${encodeURIComponent(q)}`, {}, {})).json()) as { debtors: Row[] })
    .debtors.map((d) => d.debtor_code);

describe('pickers name only what the order list shows', () => {
  const asked = ['SO-7', 'SO-8', 'SO-9', 'SO-OTHER'];

  test('a salesperson keeps own and downline, not another salesperson or company', async () => {
    expect(await soDocNosInSight(context(REP), asked)).toEqual({ ok: true, ids: ['SO-7', 'SO-8'] });
  });
  test('office staff keep every order of their company', async () => {
    expect(await soDocNosInSight(context(OFFICE), asked)).toEqual({ ok: true, ids: ['SO-7', 'SO-8', 'SO-9'] });
  });
  test('delivery ids follow the same rule', async () => {
    const ids = ['do-7', 'do-9', 'do-other'];
    expect(await doIdsInSight(context(REP), ids)).toEqual({ ok: true, ids: ['do-7'] });
    expect(await doIdsInSight(context(OFFICE), ids)).toEqual({ ok: true, ids: ['do-7', 'do-9'] });
  });
});

const get = (who: Row, path: string, company = 1) => app(who, company).request(path, {}, {});
const json = async (who: Row, path: string, company = 1) => (await (await get(who, path, company)).json()) as Row;

describe('the routes themselves', () => {
  test('delivery picker: another salesperson order is refused; nobody without the finance right gets cost', async () => {
    expect((await get(REP, '/dos/deliverable-so-lines?docNos=SO-9')).status).toBe(404);
    expect((await get(OFFICE, '/dos/deliverable-so-lines?docNos=SO-OTHER')).status).toBe(404);
    const mine = await json(REP, '/dos/deliverable-so-lines?docNos=SO-7,SO-9');
    expect(mine.lines).toEqual([{ docNo: 'SO-7', unitPriceSen: 900 }]);
    expect((await json(OFFICE, '/dos/deliverable-so-lines?docNos=SO-9')).lines).toEqual([{ docNo: 'SO-9', unitPriceSen: 900 }]);
  });
  test('invoice picker: the same', async () => {
    expect((await get(REP, '/sis/invoiceable-do-lines?doIds=do-9')).status).toBe(404);
    const mine = (await json(REP, '/sis/invoiceable-do-lines?doIds=do-7,do-9')).lines as Row[];
    expect(mine.map((l) => l.deliveryOrderId)).toEqual(['do-7']);
    expect(mine[0]).not.toHaveProperty('unitCostSen');
    const [office] = (await json(OFFICE, '/sis/invoiceable-do-lines?doIds=do-9')).lines as Row[];
    expect(office!.deliveryOrderId).toBe('do-9');
    expect(office).not.toHaveProperty('unitCostSen');
  });
  test('conversion header: 404 for another salesperson, served to office and to the owner of it', async () => {
    expect((await get(REP, '/dos/so-source/SO-9')).status).toBe(404);
    expect((await get(REP, '/dos/so-source/SO-7')).status).toBe(200);
    expect((await get(OFFICE, '/dos/so-source/SO-9')).status).toBe(200);
  });
  test('order line photo link: 404 for another salesperson and another company', async () => {
    const link = (doc: string) => `/sos/${doc}/items/x/photos/k/signed`;
    expect(await json(REP, link('SO-9'))).toEqual({ error: 'not_found' });
    expect(await json(OFFICE, link('SO-OTHER'))).toEqual({ error: 'not_found' });
    expect(await json(REP, link('SO-7'))).toEqual({ error: 'item_not_found' });
    expect(await json(OFFICE, link('SO-9'))).toEqual({ error: 'item_not_found' });
  });
  test('delivery photo: 404 for another salesperson', async () => {
    expect((await get(REP, '/dos/do-9/pod-photo/0')).status).toBe(404);
  });
});

describe('what hangs off an order follows the order list too', () => {
  test.each(['payments', 'slip-url', 'audit-log', 'related-audit-log', 'status-changes', 'revisions', 'price-overrides'])(
    '%s: refused for another salesperson order, open on own and downline, and to office', async (child) => {
      expect(await json(REP, `/sos/SO-9/${child}`)).toEqual({ error: 'not_found' });
      for (const [who, doc] of [[REP, 'SO-7'], [REP, 'SO-8'], [REP_WITH_TICK, 'SO-9'], [OFFICE, 'SO-9']] as const) {
        expect((await json(who, `/sos/${doc}/${child}`)).error).not.toBe('not_found');
      }
    });

  const hold = async (who: Row, path: string) => (await app(who).request(path, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ onHold: true, reason: 'x' }),
  }, {})).status;
  test('hold: refused on another salesperson order or delivery, kept for own, downline and office', async () => {
    expect(await hold(REP, '/sos/SO-9/hold')).toBe(404);
    expect(await hold(REP, '/sos/SO-7/hold')).toBe(200);
    expect(await hold(REP, '/sos/SO-8/hold')).toBe(200);
    expect(await hold(OFFICE, '/sos/SO-9/hold')).toBe(200);
    expect(await hold(REP, '/dos/do-9/hold')).toBe(404);
    expect(await hold(OFFICE, '/dos/do-9/hold')).toBe(200);
  });

  const scans = (over: Row) => ({
    ...tables(),
    mfg_sales_order_payments: [{ id: 'pay-7', so_doc_no: 'SO-7', company_id: 1 }, { id: 'pay-9', so_doc_no: 'SO-9', company_id: 1 }],
    scan_files: [{ id: 'F', company_id: 1, storage_key: 'k', mime: 'image/jpeg', ...over }],
  });
  const opened = async (who: Row, kind: 'so' | 'payment', documentId: string | null) => {
    const ctx = {
      ...context(who, scans({ kind, document_id: documentId })),
      env: { SO_ITEM_PHOTOS: { get: async () => null } },
      req: { param: (k: string) => (k === 'id' ? 'F' : documentId) },
      json: (b: Row) => b,
    } as never;
    const [list, bytes] = [await listScanFilesHandler(kind, ctx), await scanFileContentHandler(kind, ctx)] as unknown as Row[];
    return [list!.files?.length ?? list!.error, bytes!.error];
  };
  test('kept original scans: of an order, of a payment, and one not on a document yet', async () => {
    for (const [kind, mine, theirs] of [['so', 'SO-7', 'SO-9'], ['payment', 'pay-7', 'pay-9']] as const) {
      expect(await opened(REP, kind, mine)).toEqual([1, 'object_missing']);
      expect(await opened(REP, kind, theirs)).toEqual(['not_found', 'not_found']);
      expect(await opened(OFFICE, kind, theirs)).toEqual([1, 'object_missing']);
    }
    expect((await opened(REP, 'so', null))[1]).toBe('not_found');
    expect((await opened(OFFICE, 'so', null))[1]).toBe('object_missing');
  });
});

describe('a delivery order read by id', () => {
  test('is refused for another salesperson only', async () => {
    expect(await salesRepDoBlocked(context(REP), 'do-9')).toBe(true);
    expect(await salesRepDoBlocked(context(REP), 'do-7')).toBe(false);
    expect(await salesRepDoBlocked(context(OFFICE), 'do-9')).toBe(false);
  });
  test('earlier delivery proof: 404 to another salesperson, served to office', async () => {
    expect((await app(REP).request('/do/do-9/pod-attempts', {}, {})).status).toBe(404);
    const res = await app(OFFICE).request('/do/do-9/pod-attempts', {}, {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { attempts: Row[] }).attempts).toHaveLength(1);
  });
});

describe('customer search', () => {
  test("a salesperson's name search stays with their own customers", async () => {
    expect(await debtors(REP, 'ZZTEST')).toEqual(['SO-7', 'SO-8']);
    expect(await debtors(OFFICE, 'ZZTEST')).toEqual(['SO-7', 'SO-8', 'SO-9']);
  });
  test("a complete phone number finds own and downline customers, never a colleague's", async () => {
    expect(await debtors(REP, '012-000 0009')).toEqual([]);
    expect(await debtors(REP, '012-000 0001')).toEqual(['SO-7', 'SO-8']);
  });
  test('the POS returning-customer search follows the order list, in both companies', async () => {
    const found = async (who: Row, company: number) =>
      ((await json(who, '/sos/customer-search?name=ZZTEST', company)).customers as Row[]).map((x) => x.lastDocNo);
    expect(await found(REP, 1)).toEqual(['SO-7', 'SO-8']);
    expect(await found(REP, 2)).toEqual(['SO-OTHER']);
    expect(await found(REP_WITH_TICK, 1)).toEqual(['SO-7', 'SO-8', 'SO-9']);
    expect(await found(OFFICE, 1)).toEqual(['SO-7', 'SO-8', 'SO-9']);
    const [mine] = (await json(REP, '/sos/customer-search?name=SO-7', 1)).customers as Row[];
    expect(mine).toMatchObject({ phone: '+60120000001', emergencyContactName: 'ZZTEST Kin' });
  });
  test('the linked-order check names the customer only to a caller who gave that customer\'s phone', async () => {
    const check = (phone: string) => json(REP, `/sos/cross-category-eligibility?docNo=SO-9&phone=${encodeURIComponent(phone)}`);
    expect(await check('')).toMatchObject({ eligible: true, debtorName: null });
    expect(await check('012-000 0001')).toMatchObject({ eligible: false, debtorName: null });
    expect(await check('012-000 0009')).toMatchObject({ eligible: true, debtorName: 'ZZTEST Customer SO-9' });
  });
  test('only a whole number counts', () => {
    expect(completePhone('012-000 0009')).toBe('+60120000009');
    expect(completePhone('0120000')).toBeNull();
    expect(completePhone('ZZTEST 0120000009')).toBeNull();
  });
});

describe('orders named for a conversion', () => {
  const asked = async (who: Row) => {
    const db = tables();
    const paid: string[] = [];
    const ctx = context(who, db);
    const sb = ctx.get('supabase') as { from: (t: string) => Query };
    const from = sb.from;
    sb.from = (t: string) => {
      const q = from(t);
      const inn = q.in.bind(q);
      q.in = (col: string, v: unknown[]) => { if (t === 'mfg_sales_order_payments') paid.push(...(v as string[])); return inn(col, v); };
      return q;
    };
    await soConvertSourcesHandler({
      ...ctx, json: (b: unknown) => b,
      req: { param: () => 'SO-7', query: () => 'SO-8,SO-9' },
    });
    return paid;
  };

  test('a salesperson may name own and downline orders only; office any order of the company', async () => {
    const mine = await asked(REP);
    expect(mine).toContain('SO-8');
    expect(mine).not.toContain('SO-9');
    expect(await asked(OFFICE)).toEqual(expect.arrayContaining(['SO-8', 'SO-9']));
  });
});

describe('orders holding money', () => {
  const read = vi.fn();
  const listed = async (who: Row, query = '') => {
    const db = tables();
    read.mockClear();
    const ctx = context(who, db);
    const sb = ctx.get('supabase') as { from: (t: string) => Query };
    const from = sb.from;
    sb.from = (t: string) => {
      const q = from(t);
      if (t === 'mfg_sales_orders') {
        const then = q.then.bind(q);
        q.then = (ok, no) => then((v: any) => { read(v.data.map((r: Row) => r.doc_no)); return ok({ data: [], error: null }); }, no);
      }
      return q;
    };
    await ordersWithMoneyHandler({ ...ctx, req: { query: () => (query || undefined) }, json: (b: unknown) => b });
    return read.mock.calls[0]?.[0];
  };

  test('a salesperson reads own and downline; office reads the company', async () => {
    expect(await listed(REP)).toEqual(['SO-7', 'SO-8']);
    expect(await listed(OFFICE)).toEqual(['SO-7', 'SO-8', 'SO-9']);
  });
  test('a complete phone number reads that customer whoever sold to them', async () => {
    expect(await listed(REP, '+60120000009')).toEqual(['SO-9']);
  });
});

describe('cost of a delivery line', () => {
  test('comes from the order line for a caller who was never shown it', async () => {
    const sb = context(OFFICE).get('supabase');
    const r = await withSoLineCosts(sb, [{ soItemId: 'sl-1', unitCostSen: 0 }, { unitCostSen: 7 }], (q) => q.eq('company_id', 1));
    expect(r).toEqual({ ok: true, items: [{ soItemId: 'sl-1', unitCostSen: 500 }, { unitCostSen: 7 }] });
  });
});
