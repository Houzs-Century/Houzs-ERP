/* An order-line change proposed through the AI Connector, run through the REAL sales-order router: every one of
   these routes refuses a writer who does not hold the order's edit lock, and the confirm used to send none
   (drill finding houzs-so-line-lease, 2026-12-25). Harness copied from soPriceAfterDoRoute.test.ts. */
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const pgLease: Array<string | null> = [];
vi.mock('../src/scm/lib/pg-supabase-transaction', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runScmPgCommand: async (c: { get: (k: string) => unknown }, run: (sb: unknown) => Promise<Response>, opts: { leaseToken: string | null }) => {
    pgLease.push(opts.leaseToken);
    return run(c.get('supabase'));
  },
}));

import { mfgSalesOrders } from '../src/scm/routes/mfg-sales-orders';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { innerWriteHeaders } from '../src/services/mcp-inner';
import { OUTCOME_UNKNOWN } from '../src/services/mcp-outcome';
import { matchRoute, WRITE_CATALOG, type CatalogRoute } from '../src/services/mcp-route-catalog';
import { confirmRouteAction, WRITE_MODULES, type RouteWriteDeps } from '../src/services/mcp-route-writes';
import type { ModuleSwitches, PendingAction } from '../src/services/mcp-store';
import { removalCard } from '../src/services/mcp-route-removal';
import { LEASE_HELD, LEASE_MOVED } from '../src/services/mcp-so-lease';
import { soRouterSource } from './lib/so-router-source';

type Row = Record<string, any>;
let seq = 0;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private rows: Row[], private failing: () => boolean) {}
  select() { return this; }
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
  maybeSingle() { const h = this.run(); return Promise.resolve(this.result(h[0] ?? null)); }
  single() { const h = this.run(); return Promise.resolve(this.result(h[0] ?? null)); }
  then(res: (v: any) => any, rej?: (e: any) => any) {
    if (this.op === 'update' && this.failing()) return Promise.resolve({ data: null, error: { message: 'ZZTEST write failed' }, count: null }).then(res, rej);
    return Promise.resolve(this.result(this.run())).then(res, rej);
  }
}


const DOC = 'ZZTEST-SO-0001';
const ORDER = `/api/scm/mfg-sales-orders/${DOC}`;
let tables: Record<string, Row[]>;

beforeEach(() => {
  pgLease.length = 0;
  failUpdateOn = '';
  breakLine = '';
  refuseRelease = false;
  afterRead = () => undefined;
  tables = {
    mfg_sales_orders: [{
      doc_no: DOC, company_id: 1, status: 'CONFIRMED', processing_date: null, salesperson_id: 9, version: 4,
      phone: '+60100000000', debtor_name: 'ZZTEST Customer', email: 'zztest@example.com', address1: '1 Test Road',
      postcode: '62000', city: 'Putrajaya', customer_state: 'Putrajaya', customer_delivery_date: null,
      edit_lease_token: null, edit_lease_expires_at: null, edit_lease_user_id: null,
    }],
    mfg_sales_order_items: [
      { id: 'line-a', doc_no: DOC, company_id: 1, item_code: 'ZZ-PILLOW', item_group: 'accessory', qty: 1, unit_price_sen: 5000, total_sen: 5000, discount_sen: 0, line_cost_sen: 0, unit_cost_sen: 0, cancelled: false, variants: {}, line_no: 1, stock_status: 'PENDING' },
      { id: 'line-b', doc_no: DOC, company_id: 1, item_code: 'ZZ-TABLE', item_group: 'accessory', qty: 1, unit_price_sen: 9000, total_sen: 9000, discount_sen: 0, line_cost_sen: 0, unit_cost_sen: 0, cancelled: false, variants: {}, line_no: 2, stock_status: 'PENDING' },
    ],
    delivery_orders: [], delivery_order_items: [], sales_invoices: [], sales_invoice_items: [], delivery_returns: [],
    mfg_products: [
      { code: 'ZZ-PILLOW', name: 'Pillow', status: 'ACTIVE', pos_active: true, company_id: 1, category: 'ACCESSORY', sell_price_sen: 5000 },
      { code: 'ZZ-TABLE', name: 'Table', status: 'ACTIVE', pos_active: true, company_id: 1, category: 'ACCESSORY', sell_price_sen: 9000 },
      { code: 'ZZ-CHAIR', name: 'Chair', status: 'ACTIVE', pos_active: true, company_id: 1, category: 'ACCESSORY', sell_price_sen: 7000 },
    ],
  };
});

const line = (id: string) => tables.mfg_sales_order_items.find((r) => r.id === id)!;
let failUpdateOn = '';
let breakLine: '' | 'no answer' | 'HTTP 500' = '';
let refuseRelease = false;
let afterRead: () => void = () => undefined;
const so = () => tables.mfg_sales_orders[0]!;
const permissions = new Set(['*', 'scm.so.edit_price_after_do', 'scm.so.view_all', 'scm.so.price_override']);

function app() {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, {
      from: (t: string) => new FakeQuery((tables[t] ||= []), () => failUpdateOn === t),
      rpc: async (name: string, args: Row) => {
        if (name !== 'apply_so_header_cas') return { data: null, error: null };
        const live = so().edit_lease_token && Date.parse(so().edit_lease_expires_at) > Date.now() ? so().edit_lease_token : null;
        if (args.p_expected_version !== so().version || (live && live !== args.p_required_lease)) return { data: [{ applied: false, current_version: so().version }], error: null };
        Object.assign(so(), args.p_patch, { version: so().version + 1 });
        return { data: [{ applied: true, current_version: so().version }], error: null };
      },
    } as never);
    c.set('companyId' as never, 1 as never);
    c.set('companyCode' as never, 'HC' as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID, user_metadata: { name: 'ZZTEST' } } as never);
    c.set('houzsUser' as never, { id: 9, name: 'ZZTEST', role: 'super_admin', permissions: ['*'], permissions_set: permissions } as never);
    await next();
  });
  a.route('/api/scm/mfg-sales-orders', mfgSalesOrders as never);
  return a;
}

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;
type Sent = { method: string; path: string; lease: string | null; held: string | null; status: number; body: Row };

async function send(sent: Sent[], method: string, path: string, body: unknown, lease: string | null) {
  const held = so().edit_lease_token as string | null;
  const res = await app().request(path, {
    method,
    headers: innerWriteHeaders({ actionId: 'zz', lease, contentType: 'application/json' }),
    ...(method === 'DELETE' ? {} : { body: JSON.stringify(body ?? {}) }),
  }, {} as never, ctx);
  const out = { status: res.status, body: (await res.json().catch(() => null)) as Row };
  sent.push({ method, path, lease, held, ...out });
  return out;
}

async function confirm(method: string, path: string, body: Row, extra: Row = {}) {
  const sent: Sent[] = [];
  const finished: string[] = [];
  const audits: Row[] = [];
  const deps = {
    user: { id: 9, email: 'zztest@houzs.test', name: 'ZZTEST', status: 'active', permissions: ['*'], permissions_set: permissions, page_access: {}, company: 'HOUZS' },
    read: async (p: string) => {
      if (p !== ORDER) return { ok: false, status: 404, message: 'no', note: '' };
      const value = { salesOrder: { ...so() }, items: tables.mfg_sales_order_items.map((r) => ({ ...r })) };
      afterRead();
      return { ok: true, status: 200, value };
    },
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) as ModuleSwitches }),
    createPending: async () => 'zz',
    finish: async (_id: string, outcome: string, note: string) => { finished.push(`${outcome} ${note}`); },
    write: async (_id: string, m: string, p: string, b: unknown, _company: unknown, _upload: unknown, lease?: string | null) => {
      if (p === L && breakLine === 'no answer') throw new Error('ZZTEST network went away');
      if (p === L && breakLine === 'HTTP 500') return { status: 500, body: null };
      if (refuseRelease && (b as Row)?.completeLineWrites) return { status: 500, body: null };
      return send(sent, m, p, b, lease ?? null);
    },
    audit: async (e: Row) => { audits.push(e); },
    now: () => Date.now(),
    approvalsUrl: () => 'https://zztest.invalid',
  } as unknown as RouteWriteDeps;
  const row = { id: 'mcpx_1', kind: 'route', summary: 'ZZTEST', payload: { method, path, body, company: 'HOUZS', beforePath: ORDER, relayRead: true, tier: 'normal', recipients: [], reviewPin: '', removesRows: true, ...extra } } as unknown as PendingAction;
  const out = await confirmRouteAction(deps, row, 'client', true);
  return { out, sent, finished, audits, line: sent.find((x) => x.path === path) };
}

const deliver = () => {
  so().status = 'DELIVERED';
  tables.delivery_orders.push({ id: 'do-1', do_number: 'ZZTEST-DO-1', so_doc_no: DOC, status: 'DELIVERED', company_id: 1 });
  tables.delivery_order_items.push({ id: 'doi-1', delivery_order_id: 'do-1', so_item_id: 'line-a', qty: 1, unit_price_sen: 5000, discount_sen: 0, line_total_sen: 5000, line_cost_sen: 0, company_id: 1, line_no: 1 });
};

type Case = { route: string; method: string; path: string; body: Row; setup?: () => void; refusal?: string; saved?: () => void };
const L = `${ORDER}/items/line-a`;
const CASES: Case[] = [
  { route: 'POST /items', method: 'POST', path: `${ORDER}/items`, body: { itemCode: 'ZZ-CHAIR', itemGroup: 'accessory', qty: 1, unitPriceSen: 7000 }, saved: () => expect(tables.mfg_sales_order_items.map((x) => x.item_code)).toContain('ZZ-CHAIR') },
  { route: 'PATCH /items/:itemId', method: 'PATCH', path: L, body: { remark: 'ZZTEST remark' }, saved: () => expect(line('line-a').remark).toBe('ZZTEST remark') },
  { route: 'DELETE /items/:itemId', method: 'DELETE', path: L, body: {}, saved: () => expect(tables.mfg_sales_order_items.some((x) => x.id === 'line-a' && !x.cancelled)).toBe(false) },
  { route: 'POST /items/:itemId/override', method: 'POST', path: `${L}/override`, body: { overridePriceSen: 4000, reason: 'ZZTEST' }, saved: () => expect(line('line-a').unit_price_sen).toBe(4000) },
  { route: 'POST /items/:itemId/price-after-do', method: 'POST', path: `${L}/price-after-do`, body: { unitPriceSen: 6000, discountSen: 0, reason: 'ZZTEST' }, setup: deliver, saved: () => expect(tables.delivery_order_items[0]!.unit_price_sen).toBe(6000) },
  { route: 'PATCH /items/:itemId/stock-status', method: 'PATCH', path: `${L}/stock-status`, body: { status: 'READY' }, saved: () => expect(line('line-a').stock_status).toBe('READY') },
  { route: 'POST /items/:itemId/tbc-update', method: 'POST', path: `${L}/tbc-update`, body: { variants: { gap: '10' } }, saved: () => expect(line('line-a').variants.gap).toBe('10') },
  { route: 'POST /items/:itemId/tbc-swap', method: 'POST', path: `${L}/tbc-swap`, body: { itemCode: 'ZZ-CHAIR' }, saved: () => expect(line('line-a').item_code).toBe('ZZ-CHAIR') },
  { route: 'POST /items/:itemId/tbc-swap-sofa', method: 'POST', path: `${L}/tbc-swap-sofa`, body: { item: { itemCode: 'ZZ-CHAIR' } }, refusal: 'sofa_swap_only' },
];

const LOCK_ERRORS = ['so_edit_lease_conflict', 'so_edit_lease_invalid'];
const removalPin = async (path: string, items: Row[]) => {
  const hit = matchRoute('DELETE', path)!;
  const read = async () => ({ ok: true, status: 200, value: { salesOrder: { ...so() }, items } });
  const card = await removalCard(read as never, hit.route, hit.params, 'HOUZS', '', '');
  if (!card.ok) throw new Error(card.why);
  return card.pin;
};

describe('every order-line route, through the real router', () => {
  for (const k of CASES) {
    test(`${k.route}: refused without the lock, runs through the confirm, and the lock is given back`, async () => {
      k.setup?.();
      const bare = await send([], k.method, k.path, k.body, null);
      expect(bare).toMatchObject({ status: 409, body: { error: 'so_edit_lease_conflict' } });

      const extra = k.method === 'DELETE' ? { removalPin: await removalPin(k.path, tables.mfg_sales_order_items) } : {};
      const r = await confirm(k.method, k.path, k.body, extra);
      expect(r.sent.map((x) => `${x.method} ${x.path}`)).toEqual([`PATCH ${ORDER}`, `${k.method} ${k.path}`, `PATCH ${ORDER}`]);
      expect(r.line?.lease).toMatch(/^so-lease-ai-mcpx_1-/);
      expect(r.line?.lease).toBe(r.line?.held);
      expect(LOCK_ERRORS).not.toContain(r.line?.body?.error);
      expect(so().edit_lease_token).toBe(null);
      if (k.refusal) {
        expect(r.line).toMatchObject({ status: 400, body: { error: k.refusal } });
        expect(r.out.isError).toBe(true);
      } else {
        expect(r.out.text).toMatch(/^Done: the ERP saved the change/);
        expect(r.finished).toEqual([`done HTTP ${r.line?.status}`]);
      }
      if (k.path.includes('/tbc-')) expect(pgLease.at(-1)).toBe(r.line?.lease);
      k.saved?.();
    });
  }

  test('the cases are every route whose handler asks for the lock, and the catalogue marks exactly those', () => {
    const src = soRouterSource();
    const commands = [...src.matchAll(/export async function (tbc\w+CommandHandler)[\s\S]*?\n}\n/g)].filter((m) => m[0].includes('requireSoLineWriteLease(sb, docNo, c)')).map((m) => m[1]!);
    const asks = src.split(/\n(?=mfgSalesOrders\.)/).flatMap((block) => {
      const m = /^mfgSalesOrders\.(post|patch|put|delete)\('([^']+)'/.exec(block);
      const own = block.split(/\n}\);/)[0]!;
      return m && (own.includes('requireSoLineWriteLease(sb, docNo, c)') || commands.some((h) => own.includes(`${h}(`))) ? [`${m[1]!.toUpperCase()} /api/scm/mfg-sales-orders${m[2]}`] : [];
    });
    const marked = WRITE_CATALOG.filter((r: CatalogRoute) => r.soLease).map((r) => `${r.method} ${r.path}`);
    expect(marked.sort()).toEqual(asks.sort());
    const open = WRITE_CATALOG.filter((r) => r.soLease && r.tier !== 'never').map((r) => `${r.method} ${r.path.replace('/api/scm/mfg-sales-orders/:docNo', '')}`);
    expect(CASES.map((k) => k.route).sort()).toEqual(open.sort());
  });
});

describe('when the lock is not free', () => {
  test('a colleague is saving the order: nothing is written and their lock stays', async () => {
    Object.assign(so(), { edit_lease_token: 'colleague-lock-0001', edit_lease_expires_at: new Date(Date.now() + 60_000).toISOString(), edit_lease_user_id: 77 });
    const r = await confirm('PATCH', L, { remark: 'ZZTEST remark' });
    expect(r.out).toMatchObject({ isError: true, text: LEASE_HELD });
    expect(r.line).toBeUndefined();
    expect(so().edit_lease_token).toBe('colleague-lock-0001');
    expect(tables.mfg_sales_order_items[0]!.remark).toBeUndefined();
  });

  test('the order moved after the card was checked: the version just read is the one the lock is asked on', async () => {
    afterRead = () => { afterRead = () => undefined; so().version += 1; };
    const r = await confirm('PATCH', L, { remark: 'ZZTEST remark' });
    expect(r.out).toMatchObject({ isError: true, text: LEASE_MOVED });
    expect(r.line).toBeUndefined();
  });
});

describe('what the lock step says when it is refused', () => {
  test("the ERP's own reason is passed on, not a try-again that can never work", async () => {
    Object.assign(so(), { processing_date: '2099-01-01', customer_delivery_date: '2099-01-10', address1: null });
    const r = await confirm('PATCH', L, { remark: 'ZZTEST remark' });
    expect(r.out.isError).toBe(true);
    expect(r.out.text).toMatch(/would not open this sales order for changes: .*address/i);
    expect(r.out.text).not.toMatch(/minute|someone/);
    expect(r.line).toBeUndefined();
  });

  test('a refused line change whose lock would not come back says the order stays locked', async () => {
    refuseRelease = true;
    const r = await confirm('PATCH', `${L}/stock-status`, { status: 'ZZ' });
    expect(r.out.text).toMatch(/^Not done: .*PENDING or READY.*The order stays locked for up to a minute/);
  });
});

describe('a price that did not reach the delivery order', () => {
  test('is said to be partly done, names the delivery order, and stays recorded as executed', async () => {
    deliver();
    failUpdateOn = 'delivery_order_items';
    const r = await confirm('POST', `${L}/price-after-do`, { unitPriceSen: 6000, discountSen: 0, reason: 'ZZTEST' });
    expect(r.line).toMatchObject({ status: 200, body: { ok: true, doCopyFailed: ['ZZTEST-DO-1'] } });
    expect(tables.mfg_sales_order_items[0]!.unit_price_sen).toBe(6000);
    expect(r.out.isError).toBe(false);
    expect(r.out.text).toMatch(/^Partly done: .*not copied to delivery order ZZTEST-DO-1/);
    expect(r.finished[0]).toMatch(/^done Partly done: /);
    expect(r.audits.map((a) => a.action)).toEqual(['ai_connector.write']);
  });
});

describe('the ERP breaks after the change was sent', () => {
  for (const how of ['no answer', 'HTTP 500'] as const) {
    test(`${how}: the person is told it is not known, it is logged as such, and the lock is still given back`, async () => {
      breakLine = how;
      const r = await confirm('PATCH', L, { remark: 'ZZTEST remark' });
      expect(r.out).toMatchObject({ isError: true, text: OUTCOME_UNKNOWN });
      expect(r.finished).toEqual(['failed HTTP 500']);
      expect(r.audits.map((a) => a.action)).toEqual(['ai_connector.write_unknown']);
      expect(so().edit_lease_token).toBe(null);
    });
  }
});
