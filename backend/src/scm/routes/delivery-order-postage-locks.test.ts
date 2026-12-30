import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, POSTAGE_ON, type Row } from '../lib/fake-postgrest';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
vi.mock('../../db/pg', () => ({ resolveDatabaseUrl: () => '', getSql: () => ({ unsafe: () => Promise.reject(new Error('no pool')) }) }));
const scheduled = vi.hoisted(() => vi.fn());
vi.mock('../lib/stock-allocation-job', async (orig) => ({ ...(await orig<Record<string, unknown>>()), scheduleStockAllocationAfterCommand: scheduled }));
vi.mock('../lib/pg-supabase-transaction', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runScmPgCommand: async (c: { get: (k: string) => unknown }, command: (tx: unknown) => Promise<Response>) => { afterRead(); return command(c.get('supabase')); },
}));
const afterRead = vi.hoisted(() => vi.fn());

const { deliveryOrderPostageLocks } = await import('./delivery-order-postage-locks');
const { recomputeSoStockAllocation } = await import('../lib/so-stock-allocation');
const { FIXED_NOW, fixtureD1 } = await import('./delivery-planning.bands.fixture');

let tables: Record<string, Row[]>;
const COMPANIES = [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }];
const DAY = 86_400_000;
const NOW = new Date(FIXED_NOW).getTime();
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();
const dateIn = (n: number) => new Date(NOW + n * DAY).toISOString().slice(0, 10);

const so = (docNo: string, extra: Row = {}) => tables.mfg_sales_orders!.push({
  doc_no: docNo, company_id: 1, debtor_name: `Customer ${docNo}`, phone: '0123', status: 'CONFIRMED', version: 1, on_hold: false, customer_delivery_date: dateIn(3), amended_delivery_date: null,
  sales_exemption_expiry: null, processing_date: dateIn(-20), created_at: daysAgo(40), delivery_message_status: null, postage_converted_at: null, postage_address: null,
  postage_address_status: null, edit_lease_token: null, edit_lease_expires_at: null, ...extra,
});
const item = (id: string, docNo: string, extra: Row = {}) => tables.mfg_sales_order_items!.push({
  id, doc_no: docNo, company_id: 1, item_code: 'PILLOW', item_group: 'accessory', description: 'Pillow', variants: null, qty: 1, unit_price_sen: 1000, discount_sen: 0, warehouse_id: 'WH',
  stock_status: 'READY', stock_qty_ready: extra.qty ?? 1, allocated_batch_no: null, c2_order_bound: null, cancelled: false, line_no: 1, created_at: daysAgo(40), do_lines: [], do_items: [], ...extra,
});
const ship = (id: string, docNo: string, status: string, type: string, soItemId: string, qty = 1) => {
  const own = tables.mfg_sales_order_items!.find((r) => r.id === soItemId)!;
  tables.delivery_orders!.push({ id, do_number: `DO-${id}`, company_id: 1, so_doc_no: docNo, status, delivery_type: type });
  tables.delivery_order_items!.push({ id: `${id}-1`, delivery_order_id: id, so_item_id: soItemId, item_code: own.item_code, qty, company_id: 1, parent: { status, delivery_type: type }, item: { doc_no: docNo, cancelled: false } });
  own.do_lines = [{ id: `${id}-1`, qty, parent: { status } }];
  own.do_items = [{ id: `${id}-1`, qty, delivery_order_id: id }];
};
const sent = (docNo: string, days: number, extra: Row = {}) => {
  tables.mfg_so_audit_log!.push({ id: `sent-${docNo}-${days}`, company_id: 1, so_doc_no: docNo, source: 'delivery-planning', created_at: daysAgo(days), field_changes: [{ field: 'deliveryMessageStatus', from: 'To Send Postage', to: 'Done Postage' }] });
  if (!tables.mfg_sales_orders!.some((r) => r.doc_no === docNo)) so(docNo, { delivery_message_status: 'Done Postage', ...extra });
};
const stock = (qty: number) => { tables.inventory_balances = [{ warehouse_id: 'WH', item_code: 'PILLOW', variant_key: '', qty, company_id: 1 }]; };
const head = (docNo: string) => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!;
const line = (id: string) => tables.mfg_sales_order_items!.find((r) => r.id === id)!;
const allocate = async () => { expect(await recomputeSoStockAllocation(fakeSb(tables))).toMatchObject({ ok: true }); };

type Lock = Row & { soNumber: string; version: number };
const OFFICE = { id: 9, permissions_set: new Set(['*']) };
async function call(method: 'GET' | 'POST', body: unknown = null, { user = OFFICE as Row, allowed = [1, 2] } = {}) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({ supabase: fakeSb(tables), companyId: 2, allowedCompanyIds: allowed, companies: COMPANIES, user: { id: 'staff-1', user_metadata: { name: 'Aina' } }, houzsUser: user })) c.set(k as keyof Variables, v as Variables[keyof Variables]);
    await next();
  });
  app.route('/', deliveryOrderPostageLocks);
  const init = method === 'GET' ? undefined : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
  const res = await app.request(method === 'GET' ? '/postage-locks' : '/postage-locks/release', init, { DB: fixtureD1 } as unknown as Env);
  return { status: res.status, body: (await res.json()) as { locks: Lock[]; maxDays: number; done: string[]; refused: Array<{ soNumber: string; message: string }>; error?: string } };
}
const list = async () => (await call('GET')).body.locks;
const release = (docNo: string, version = Number(head(docNo).version)) => call('POST', { salesOrders: [{ soNumber: docNo, version }] });

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  scheduled.mockReset();
  afterRead.mockReset();
  tables = Object.fromEntries(['mfg_sales_orders', 'mfg_sales_order_items', 'mfg_so_audit_log', 'mfg_so_status_changes', 'mfg_products', 'delivery_orders', 'delivery_order_items', 'delivery_returns',
    'delivery_return_items', 'wa_message_log', 'inventory_balances', 'inventory_lots', 'purchase_orders', 'purchase_order_items', 'purchase_order_item_allocations', 'state_warehouse_mappings', 'dead_stock_tags', 'staff'].map((t) => [t, []]));
  tables.warehouses = [{ id: 'WH', code: 'KL', name: 'KL WAREHOUSE', type: 'WAREHOUSE', company_id: 1 }];
  tables.stock_allocation_recompute_lock = [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }];
  tables.app_config = [POSTAGE_ON];
});

describe('the list of SOs locked for postage', () => {
  it('longest first, overdue after 7 days, with what is held', async () => {
    sent('SO-7', 7); item('a', 'SO-7');
    sent('SO-8', 8); item('b', 'SO-8', { qty: 3, stock_status: 'PARTIAL', stock_qty_ready: 2 });
    so('SO-2', { postage_converted_at: daysAgo(2) }); item('c', 'SO-2');
    so('SO-FREE', { delivery_message_status: 'To Send Postage' }); item('d', 'SO-FREE');
    const { body } = await call('GET');
    expect(body.maxDays).toBe(7);
    expect(body.locks.map((l) => [l.soNumber, l.lockedDays, l.overdue, l.stage])).toEqual([['SO-8', 8, true, 'NO_REPLY'], ['SO-7', 7, false, 'NO_REPLY'], ['SO-2', 2, false, 'CONVERTED']]);
    expect(body.locks[0]).toMatchObject({ customerName: 'Customer SO-8', items: [{ itemCode: 'PILLOW', description: 'Pillow', qty: 3, held: 2 }], firm: true, withLorry: false, draftParcels: [] });
  });

  it('counts from the last Postage Confirm, and from before the conversion when the customer was asked first', async () => {
    sent('SO-1', 20); sent('SO-1', 4); item('a', 'SO-1');
    sent('SO-2', 9, { postage_converted_at: daysAgo(1), postage_address_status: 'CONFIRMED' }); item('b', 'SO-2');
    expect((await list()).map((l) => [l.soNumber, l.lockedDays, l.stage])).toEqual([['SO-2', 9, 'CONFIRMED'], ['SO-1', 4, 'NO_REPLY']]);
  });

  it('a lock whose start is not on record comes first and is not called overdue', async () => {
    sent('SO-8', 8); item('b', 'SO-8');
    so('SO-1', { delivery_message_status: 'Done Postage' }); item('a', 'SO-1');
    expect((await list()).map((l) => [l.soNumber, l.lockedDays, l.overdue])).toEqual([['SO-1', null, false], ['SO-8', 8, true]]);
  });

  it.each<[string, number, boolean]>([['due in 5 days', 5, true], ['due in 6 days', 6, false], ['overdue', -30, true]])('firm only in the last 5 days before the delivery date: %s', async (_name, days, firm) => {
    sent('SO-1', 1, { customer_delivery_date: dateIn(days) }); item('a', 'SO-1');
    expect(await list()).toMatchObject([{ firm }]);
  });

  it.each<[string, Row]>([['on hold', { on_hold: true }], ['without a Processing Date', { processing_date: null }]])('never firm for an SO %s: the allocation gives it no stock', async (_name, extra) => {
    stock(1); sent('SO-1', 1, extra); item('a', 'SO-1');
    await allocate();
    expect(line('a')).toMatchObject({ stock_status: 'PENDING', stock_qty_ready: 0 });
    expect(await list()).toMatchObject([{ firm: false, onHold: !!extra.on_hold, noProcessingDate: extra.processing_date === null, items: [{ held: 0 }] }]);
  });

  it('an SO converted while the list is read is on it once', async () => {
    sent('SO-1', 9); item('a', 'SO-1');
    let reads = 0;
    Object.defineProperty(head('SO-1'), 'postage_converted_at', { enumerable: true, configurable: true, get: () => (reads++ === 0 ? null : daysAgo(0)) });
    expect((await list()).map((l) => l.soNumber)).toEqual(['SO-1']);
  });

  it.each<[string, Row, string[]]>([
    ['Purchasing without the see-all permission: every SO', { position_name: 'Purchaser', department_name: 'Purchasing' }, ['SO-1', 'SO-2']],
    ['a salesperson: their own SOs', { position_name: 'Sales Executive', department_name: 'Sales' }, ['SO-1']],
    ['a salesperson ticked to see every order: every SO', { position_name: 'Sales Executive', department_name: 'Sales', can_view_other_sales: true }, ['SO-1', 'SO-2']],
  ])('seen and released by %s', async (_name, who, seen) => {
    const user = { id: 9, permissions_set: new Set<string>(), ...who };
    tables.staff = [{ id: 'staff-9', user_id: 9 }, { id: 'staff-5', user_id: 5 }];
    sent('SO-1', 9, { access_staff_ids: ['staff-9'] }); item('a', 'SO-1');
    sent('SO-2', 8, { access_staff_ids: ['staff-5'] }); item('b', 'SO-2');
    expect((await call('GET', null, { user })).body.locks.map((l) => l.soNumber)).toEqual(seen);
    const { body } = await call('POST', { salesOrders: [{ soNumber: 'SO-1', version: 1 }, { soNumber: 'SO-2', version: 1 }] }, { user });
    expect(body.done).toEqual(seen);
  });

  it.each<[string, () => void]>([
    ['cancelled', () => { head('SO-1').status = 'CANCELLED'; }],
    ['delivered', () => { head('SO-1').status = 'DELIVERED'; }],
    ['of another company', () => { head('SO-1').company_id = 2; line('a').company_id = 2; }],
    ['with its last accessory deleted', () => { line('a').cancelled = true; }],
    ['with all of it in a parcel', () => { ship('1', 'SO-1', 'DRAFT', 'POSTAGE', 'a'); }],
  ])('an SO %s is not on it', async (_name, change) => {
    sent('SO-1', 9); item('a', 'SO-1');
    expect(await list()).toHaveLength(1);
    change();
    expect(await list()).toEqual([]);
  });

  it('a cancelled parcel puts the SO back on it, still held', async () => {
    sent('SO-1', 9); item('a', 'SO-1'); ship('1', 'SO-1', 'CANCELLED', 'POSTAGE', 'a');
    expect(await list()).toMatchObject([{ soNumber: 'SO-1', items: [{ qty: 1, held: 1 }] }]);
  });

  it('goods in a draft parcel are left out, and the parcel is named', async () => {
    sent('SO-1', 9); item('a', 'SO-1', { qty: 3 }); ship('1', 'SO-1', 'DRAFT', 'POSTAGE', 'a', 2);
    expect(await list()).toMatchObject([{ draftParcels: ['DO-1'], items: [{ qty: 1, held: 1 }] }]);
  });

  it('a salesperson sees only their own SOs, and a caller outside Houzs is refused', async () => {
    sent('SO-1', 9); item('a', 'SO-1');
    expect((await call('GET', null, { allowed: [2] })).status).toBe(409);
    expect((await call('POST', { salesOrders: [{ soNumber: 'SO-1', version: 1 }] }, { allowed: [2] })).status).toBe(409);
    expect(head('SO-1').delivery_message_status).toBe('Done Postage');
  });
});

describe('Purchasing releases the stock', () => {
  it('takes the lock off, says who and when in the SO history, and runs the allocation once', async () => {
    sent('SO-1', 9); item('a', 'SO-1');
    sent('SO-2', 8, { postage_converted_at: daysAgo(3), postage_address_status: 'CONFIRMED', postage_address: { address1: '1 Jalan A', address2: null, city: 'Klang', postcode: '41000', state: 'Selangor', country: 'Malaysia', name: null, phone: null } }); item('b', 'SO-2');
    const { body } = await call('POST', { salesOrders: [{ soNumber: 'SO-1', version: 1 }, { soNumber: 'SO-2', version: 1 }] });
    expect(body).toEqual({ done: ['SO-1', 'SO-2'], refused: [] });
    for (const docNo of ['SO-1', 'SO-2']) expect(head(docNo)).toMatchObject({ delivery_message_status: null, postage_converted_at: null, postage_address: null, postage_address_status: null, version: 2 });
    expect(await list()).toEqual([]);
    const log = tables.mfg_so_audit_log!.filter((r) => String(r.note ?? '').startsWith('Postage stock released'));
    expect(log).toMatchObject([
      { so_doc_no: 'SO-1', actor_id: 'staff-1', note: 'Postage stock released after 9 days', field_changes: [{ field: 'deliveryMessageStatus', from: 'Done Postage', to: null }] },
      { so_doc_no: 'SO-2', actor_id: 'staff-1', field_changes: expect.arrayContaining([expect.objectContaining({ field: 'postageConvertedAt', to: null })]) },
    ]);
    expect(scheduled).toHaveBeenCalledTimes(1);
  });

  it('keeps the mark that the customer wants another address', async () => {
    sent('SO-1', 9, { postage_address_status: 'TO_UPDATE' }); item('a', 'SO-1');
    await release('SO-1');
    expect(head('SO-1')).toMatchObject({ delivery_message_status: null, postage_address_status: 'TO_UPDATE' });
  });

  it('keeps that mark when the customer asks while the release runs, and its history does not say it went', async () => {
    so('SO-1', { postage_converted_at: daysAgo(3), postage_address_status: 'CONFIRMED' }); item('a', 'SO-1');
    afterRead.mockImplementation(() => { tables.mfg_sales_orders = [{ ...head('SO-1'), postage_address_status: 'TO_UPDATE' }]; });
    expect((await release('SO-1')).body.done).toEqual(['SO-1']);
    expect(head('SO-1')).toMatchObject({ postage_converted_at: null, postage_address_status: 'TO_UPDATE' });
    expect(tables.mfg_so_audit_log).toMatchObject([{ field_changes: [{ field: 'postageConvertedAt', to: null }] }]);
  });

  it.each<[string, Row, (() => void) | null, string | null]>([
    ['an old status that holds stock goes too', { delivery_message_status: 'Done Delivered' }, null, null],
    ['a status that holds nothing stays', { delivery_message_status: 'Not Sent (D)' }, null, 'Not Sent (D)'],
    ['the status of a lorry delivery under way stays', { delivery_message_status: 'Done Driver Information' }, () => { item('b', 'SO-1'); ship('1', 'SO-1', 'LOADED', 'LORRY', 'b'); }, 'Done Driver Information'],
    ['the same when that lorry DO names another SO', { delivery_message_status: 'Done Driver Information' }, () => { item('b', 'SO-1'); ship('1', 'SO-X', 'LOADED', 'LORRY', 'b'); }, 'Done Driver Information'],
    ['but not once that lorry DO has arrived', { delivery_message_status: 'Done Driver Information' }, () => { item('b', 'SO-1'); ship('1', 'SO-X', 'DELIVERED', 'LORRY', 'b'); }, null],
    ['the status of lorry goods to deliver stays', { delivery_message_status: 'Done Scheduling' }, () => { item('b', 'SO-1', { item_group: 'mattress' }); }, 'Done Scheduling'],
  ])('a converted SO: %s', async (_name, extra, more, status) => {
    so('SO-1', { postage_converted_at: daysAgo(3), ...extra }); item('a', 'SO-1');
    more?.();
    expect((await release('SO-1')).body.done).toEqual(['SO-1']);
    expect(head('SO-1')).toMatchObject({ postage_converted_at: null, delivery_message_status: status });
  });

  it.each<[string, () => void, string]>([
    ['the customer answered after the list was loaded', () => { Object.assign(head('SO-1'), { version: 2, postage_converted_at: daysAgo(0), postage_address_status: 'CONFIRMED' }); }, 'was changed after this list was loaded'],
    ['someone else released it', () => { Object.assign(head('SO-1'), { version: 2, delivery_message_status: null }); }, 'has no stock locked for postage any more'],
    ['someone is editing it', () => { Object.assign(head('SO-1'), { edit_lease_token: 't', edit_lease_expires_at: new Date(NOW + DAY).toISOString() }); }, 'is being edited by someone else'],
  ])('refused, and nothing changes, when %s', async (_name, change, why) => {
    sent('SO-1', 9); item('a', 'SO-1');
    change();
    const before = structuredClone(head('SO-1'));
    const { body } = await release('SO-1', 1);
    expect(body.done).toEqual([]);
    expect(body.refused).toMatchObject([{ soNumber: 'SO-1', message: expect.stringContaining(why) }]);
    expect(head('SO-1')).toEqual(before);
    expect(scheduled).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([['no SO', { salesOrders: [] }], ['no version', { salesOrders: [{ soNumber: 'SO-1' }] }], ['the same SO twice', { salesOrders: [{ soNumber: 'A', version: 1 }, { soNumber: 'A', version: 1 }] }], ['null', null]])('a request with %s is refused', async (_name, body) => {
    expect((await call('POST', body)).status).toBe(400);
  });
});

describe('where the stock goes', () => {
  const rival = async (days: number) => { so('SO-X', { customer_delivery_date: dateIn(days) }); item('x', 'SO-X', { stock_status: 'PENDING', stock_qty_ready: 0 }); await allocate(); };
  const has = (id: string) => [line(id).stock_status, line(id).stock_qty_ready];

  it('locked: an SO due earlier does not get it; released: it does, one due later does not (owner 2026-12-30)', async () => {
    stock(1); sent('SO-1', 9); item('a', 'SO-1');
    await rival(1);
    expect(has('a')).toEqual(['READY', 1]);
    await release('SO-1');
    await allocate();
    expect([has('a'), has('x')]).toEqual([['PENDING', 0], ['READY', 1]]);

    Object.assign(head('SO-X'), { customer_delivery_date: dateIn(4) });
    await allocate();
    expect([has('a'), has('x')]).toEqual([['READY', 1], ['PENDING', 0]]);
  });

  it('a released SO is not locked again by the next allocation', async () => {
    stock(1); sent('SO-1', 9); item('a', 'SO-1');
    await release('SO-1');
    await allocate();
    expect(['Done Postage', 'Converted to postage']).not.toContain(head('SO-1').delivery_message_status);
    expect(await list()).toEqual([]);
  });

  it.each<[string, Row]>([['after Postage Confirm', { delivery_message_status: 'Done Postage' }], ['after Convert to postage', { postage_converted_at: daysAgo(3) }]])('released by itself %s: SO cancelled, line deleted, quantity cut', async (_name, lockedBy) => {
    const change: Array<[() => void, unknown[]]> = [
      [() => { head('SO-1').status = 'CANCELLED'; }, ['READY', 3]],
      [() => { line('a').cancelled = true; }, ['READY', 3]],
      [() => { line('a').qty = 1; }, ['PARTIAL', 2]],
    ];
    for (const [act, gets] of change) {
      tables.mfg_sales_orders = []; tables.mfg_sales_order_items = [];
      stock(3); so('SO-1', lockedBy); item('a', 'SO-1', { qty: 3 });
      so('SO-X', { customer_delivery_date: dateIn(1) }); item('x', 'SO-X', { qty: 3, stock_status: 'PENDING', stock_qty_ready: 0 });
      await allocate();
      expect(has('x')).toEqual(['PENDING', 0]);
      act();
      await allocate();
      expect(has('x')).toEqual(gets);
    }
  });

  it('a larger quantity takes free stock only, and what was locked stays', async () => {
    stock(2); sent('SO-1', 9); item('a', 'SO-1'); line('a').qty = 3;
    await rival(1);
    expect([has('a'), has('x')]).toEqual([['PARTIAL', 1], ['READY', 1]]);
  });

  it('a cancelled parcel releases nothing', async () => {
    stock(1); so('SO-1', { postage_converted_at: daysAgo(3) }); item('a', 'SO-1'); ship('1', 'SO-1', 'CANCELLED', 'POSTAGE', 'a');
    await rival(1);
    expect([has('a'), has('x')]).toEqual([['READY', 1], ['PENDING', 0]]);
  });
});
