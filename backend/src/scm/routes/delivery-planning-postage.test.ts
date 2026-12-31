import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, POSTAGE_ON, type Row } from '../lib/fake-postgrest';
import { sosOnlyToPost } from '../lib/postage-planning';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
const sweep = vi.hoisted(() => vi.fn());
vi.mock('../lib/stock-allocation-job', async (orig) => ({ ...(await orig<Record<string, unknown>>()), deferAllocationRecompute: sweep }));
vi.mock('../../db/pg', () => ({ resolveDatabaseUrl: () => '', getSql: () => ({ unsafe: () => Promise.reject(new Error('no pool')) }) }));

const { deliveryPlanningBoardHandler } = await import('./delivery-planning');
const { postagePlanningHandler } = await import('./delivery-planning-postage');
const { postageConvertCheckHandler, postageConvertHandler, postageConvertUndoHandler } = await import('./delivery-order-postage-convert');
const { postageReadyHandler } = await import('./delivery-order-postage-ready');
const { FIXED_NOW, fixtureD1 } = await import('./delivery-planning.bands.fixture');

let tables: Record<string, Row[]>;
const COMPANIES = [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }];

const so = (docNo: string, extra: Row = {}) => tables.mfg_sales_orders!.push({
  doc_no: docNo, company_id: 1, debtor_name: `Customer ${docNo}`, phone: '0123', status: 'CONFIRMED', delivery_state: null, customer_state: 'Selangor', customer_country: 'Malaysia',
  customer_delivery_date: '2026-11-15', processing_date: '2026-11-01', local_total_sen: 5000, balance_sen: 0, postcode: '40000', ...extra,
});
const item = (id: string, docNo: string, group: string, qty = 1, extra: Row = {}) => tables.mfg_sales_order_items!.push({
  id, doc_no: docNo, company_id: 1, item_code: `${group}-${id}`, item_group: group, description: `${group} ${id}`, qty, unit_price_sen: 1000, discount_sen: 0,
  stock_status: 'READY', cancelled: false, line_no: 1, created_at: '2026-01-01T00:00:00.000Z', do_lines: [], ...extra,
});
const ship = (id: string, docNo: string, status: string, type: string, lines: Array<[string, number]>) => {
  tables.delivery_orders!.push({ id, do_number: `DO-${id}`, company_id: 1, so_doc_no: docNo, status, delivery_type: type, created_at: '2026-02-01T00:00:00.000Z', amended_delivery_date: null });
  for (const [soItemId, qty] of lines) {
    const own = tables.mfg_sales_order_items!.find((r) => r.id === soItemId)!;
    const line = { id: `${id}-${soItemId}`, delivery_order_id: id, so_item_id: soItemId, item_code: own.item_code, qty, company_id: 1, parent: { status, delivery_type: type }, item: { doc_no: docNo, cancelled: false } };
    tables.delivery_order_items!.push(line);
    own.do_lines = [...(own.do_lines as Row[]), { id: line.id, qty, parent: { status } }];
  }
};

type Out = { rows: Array<Row & { so_doc_no: string; row_key?: string; items_left: Array<{ qty: number; valueSen: number }> }>; orders: Row[]; postage_by_region: Record<string, number>; counts_by_region: Record<string, Record<string, number>> };
async function call(path: string, user: Row = { id: 9, permissions_set: new Set(['*']) }): Promise<Out> {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({ supabase: fakeSb(tables), companyId: 2, allowedCompanyIds: [1, 2], companies: COMPANIES, user: { id: 'u' }, houzsUser: user })) c.set(k as keyof Variables, v as Variables[keyof Variables]);
    await next();
  });
  app.get('/board', deliveryPlanningBoardHandler);
  app.get('/postage', postagePlanningHandler);
  const res = await app.request(path, undefined, { DB: fixtureD1 } as unknown as Env);
  const body = (await res.json()) as Out;
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(200);
  return body;
}
const onTab = async () => (await call('/postage')).rows.map((r) => r.so_doc_no).sort();
const onBoard = async () => (await call('/board')).orders.filter((o) => o.row_type === 'so').map((o) => String(o.row_key ?? o.so_doc_no)).sort();

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  tables = Object.fromEntries(['mfg_sales_orders', 'mfg_sales_order_items', 'delivery_orders', 'delivery_order_items', 'delivery_returns', 'delivery_return_items', 'delivery_order_crew',
    'warehouses', 'drivers', 'helpers', 'trip_stops', 'trips', 'dp_orders', 'mfg_sales_orders_with_payment_totals', 'purchase_order_items', 'purchase_orders', 'mfg_products'].map((t) => [t, []]));
  tables.app_config = [POSTAGE_ON];
});

describe('an order is on the lorry board or in Postage Planning, never both or neither', () => {
  it.each<[string, () => void, string[], string[]]>([
    ['accessories only', () => { item('a', 'SO-1', 'accessory'); }, [], ['SO-1']],
    ['accessories and a service line', () => { item('a', 'SO-1', 'accessory'); item('s', 'SO-1', 'service'); }, [], ['SO-1']],
    ['accessories not in stock yet', () => { item('a', 'SO-1', 'accessory', 1, { stock_status: 'PENDING' }); }, [], ['SO-1']],
    ['a sofa still to deliver', () => { item('a', 'SO-1', 'accessory'); item('b', 'SO-1', 'sofa'); }, ['SO-1'], []],
    ['a service line only', () => { item('s', 'SO-1', 'service'); }, ['SO-1'], []],
    ['a sofa delivered, a pillow left', () => { item('a', 'SO-1', 'accessory'); item('b', 'SO-1', 'sofa'); ship('1', 'SO-1', 'DELIVERED', 'LORRY', [['b', 1]]); }, ['SO-1'], ['SO-1']],
    ['a sofa on its way, a pillow left', () => { item('a', 'SO-1', 'accessory'); item('b', 'SO-1', 'sofa'); ship('1', 'SO-1', 'LOADED', 'LORRY', [['b', 1]]); }, ['SO-1', 'SO-1#BALANCE'], []],
    ['a pillow staff put on a lorry DO', () => { item('a', 'SO-1', 'accessory'); ship('1', 'SO-1', 'DRAFT', 'LORRY', [['a', 1]]); }, ['SO-1'], []],
    ['one of two pillows in a draft parcel', () => { item('a', 'SO-1', 'accessory', 2); ship('1', 'SO-1', 'DRAFT', 'POSTAGE', [['a', 1]]); }, [], ['SO-1']],
    ['every pillow in a draft parcel', () => { item('a', 'SO-1', 'accessory'); ship('1', 'SO-1', 'DRAFT', 'POSTAGE', [['a', 1]]); }, [], []],
  ])('%s', async (_name, build, board, tab) => {
    so('SO-1');
    build();
    expect({ board: await onBoard(), tab: await onTab() }).toEqual({ board, tab });
  });

  it.each<[string, () => void, string[]]>([
    ['accessories only', () => {}, []],
    ['a sofa added after it was converted', () => { item('b', 'SO-1', 'sofa'); }, ['SO-1']],
    ['staff put the pillow on a lorry DO instead', () => { ship('1', 'SO-1', 'DRAFT', 'LORRY', [['a', 1]]); }, ['SO-1']],
  ])('a converted order has left Postage Planning: %s', async (_name, build, board) => {
    so('SO-1', { postage_converted_at: '2026-12-28T02:00:00Z' });
    item('a', 'SO-1', 'accessory');
    build();
    expect({ board: await onBoard(), tab: await onTab() }).toEqual({ board, tab: [] });
    expect((await call('/board?counts_only=1')).postage_by_region.ALL ?? 0).toBe(0);
  });

  it.each<[string, Row]>([['', {}], [' and converted earlier', { postage_converted_at: '2026-12-28T02:00:00Z' }]])('accessories only%s: back on the lorry board while postage by SPX is off', async (_name, extra) => {
    so('SO-1', extra);
    item('a', 'SO-1', 'accessory');
    tables.app_config = [];
    expect(await onBoard()).toEqual(['SO-1']);
    expect(Object.values((await call('/board?counts_only=1')).postage_by_region).filter((n) => n !== 0)).toEqual([]);
  });

  it('another company keeps its accessories on the board', async () => {
    so('SO-2', { company_id: 2 });
    item('z', 'SO-2', 'accessory', 1, { company_id: 2 });
    expect({ board: await onBoard(), tab: await onTab() }).toEqual({ board: ['SO-2'], tab: [] });
  });

  it('a closed order is not offered for postage', async () => {
    so('SO-1', { status: 'CLOSED' });
    item('a', 'SO-1', 'accessory');
    expect(await onTab()).toEqual([]);
  });
});

it('a row carries what is left to post, its value, and that the lorry goods are done', async () => {
  so('SO-1', { delivery_message_status: 'Done Postage' });
  item('a', 'SO-1', 'accessory', 3, { discount_sen: 300 });
  item('b', 'SO-1', 'sofa');
  ship('1', 'SO-1', 'DELIVERED', 'LORRY', [['b', 1], ['a', 1]]);
  so('SO-3');
  item('c', 'SO-3', 'accessory', 2);
  const rows = (await call('/postage')).rows;
  expect(rows.find((r) => r.so_doc_no === 'SO-1')).toMatchObject({ row_key: 'SO-1#BALANCE', items_left: [{ qty: 2, valueSen: 1800 }], items_left_sen: 1800, accessories_left: true, customer_state: 'Selangor', delivery_message_status: 'Done Postage' });
  expect(rows.find((r) => r.so_doc_no === 'SO-3')).toMatchObject({ items_left: [{ qty: 2, valueSen: 2000 }], accessories_left: false });
});

it('the tab counts leave these orders out of All and count them apart', async () => {
  so('SO-1'); item('a', 'SO-1', 'accessory');
  so('SO-3'); item('b', 'SO-3', 'sofa');
  const r = await call('/board?counts_only=1');
  const lorry = (await onBoard()).length;
  expect(lorry).toBe(1);
  expect(r.postage_by_region.ALL).toBe(1);
  expect(r.counts_by_region.ALL).not.toHaveProperty('POSTAGE');
  expect(r.counts_by_region.ALL!.ALL).toBe((await call('/board')).orders.length);
});

it('a driver gets no Postage Planning rows and no number', async () => {
  so('SO-1'); item('a', 'SO-1', 'accessory');
  tables.drivers!.push({ id: 'drv', user_id: 77 });
  const driver = { id: 77, name: 'Ali', position_name: 'Driver', permissions_set: new Set(['scm.transportation.drivers.view']) };
  expect((await call('/postage', driver)).rows).toEqual([]);
  expect(await call('/board?counts_only=1', driver)).not.toHaveProperty('postage_by_region');
});

it('the day map keeps an order a lorry delivers to', async () => {
  so('SO-1'); item('a', 'SO-1', 'accessory');
  so('SO-3'); item('b', 'SO-3', 'sofa'); item('c', 'SO-3', 'accessory'); ship('1', 'SO-3', 'DELIVERED', 'LORRY', [['b', 1]]);
  const vars: Record<string, unknown> = { companies: COMPANIES, allowedCompanyIds: [1] };
  const ask = ['SO-1', 'SO-3'].map((docNo) => ({ docNo, companyId: 1, status: 'CONFIRMED' }));
  expect([...await sosOnlyToPost({ get: (k: string) => vars[k] }, fakeSb(tables), ask)]).toEqual(['SO-1']);
});

describe('Convert to postage', () => {
  type Check = { soNumber: string; address2: string | null; refusal: string | null; problem: string | null; addressLocked: string | null; parcelOnly: boolean; byAmendment: boolean; foldedLines: boolean; items: Row[]; version: number };
  type Answer = { status: number; done?: string[]; refused?: Array<{ soNumber: string; message: string }>; salesOrders?: Check[]; message?: string };
  const ADDRESS = { debtor_code: 'C-1', address1: '12 Jalan ABC', address2: 'Taman Satu', address3: 'Shah Alam', address4: '40000 Selangor', city: 'Shah Alam', version: 4, salesperson_id: 'rep-1', access_staff_ids: ['rep-1'] };
  const ready = (docNo: string, extra: Row = {}) => { so(docNo, { ...ADDRESS, ...extra }); item(`i-${docNo}`, docNo, 'accessory', 2, { warehouse_id: 'wh-a' }); };
  async function ask(method: 'GET' | 'POST', path: string, soNumbers: unknown, set: Row = {}, addresses?: unknown): Promise<Answer> {
    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use('*', async (c, next) => {
      const vars = { supabase: fakeSb(tables), companyId: 1, allowedCompanyIds: [1, 2], companies: COMPANIES, user: { id: 'u', user_metadata: { name: 'Siti' } }, houzsUser: { id: 9, permissions_set: new Set(['*']) }, ...set };
      for (const [k, v] of Object.entries(vars)) c.set(k as keyof Variables, v as Variables[keyof Variables]);
      await next();
    });
    app.get('/convert', postageConvertCheckHandler);
    app.post('/convert', postageConvertHandler);
    app.post('/convert/undo', postageConvertUndoHandler);
    app.get('/ready', postageReadyHandler);
    const init = method === 'GET' ? undefined : { method, body: JSON.stringify({ soNumbers, addresses }), headers: { 'content-type': 'application/json' } };
    const res = await app.request(method === 'GET' && soNumbers ? `${path}?soNumbers=${(soNumbers as string[]).join(',')}` : path, init, { DB: fixtureD1 } as unknown as Env);
    return { status: res.status, ...((await res.json()) as Omit<Answer, 'status'>) };
  }
  const convert = (...n: string[]) => ask('POST', '/convert', n);
  const confirmed = async () => (await ask('GET', '/ready', null)).salesOrders!.map((s) => s.soNumber);
  const row = (docNo: string) => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!;

  beforeEach(() => {
    sweep.mockReset();
    tables.warehouses!.push({ id: 'wh-a', code: 'PG', name: 'PG Warehouse', is_active: true, company_id: 1, type: null });
    Object.assign(tables, { mfg_so_audit_log: [], sales_invoices: [], staff: [], so_amendments: [], my_localities: [{ state: 'Johor', country: 'Malaysia' }] });
  });

  it('moves the SO from Postage Planning to Address confirmed and back, on record both times', async () => {
    ready('SO-1');
    expect({ tab: await onTab(), confirmed: await confirmed() }).toEqual({ tab: ['SO-1'], confirmed: [] });
    expect(await convert('SO-1')).toEqual({ status: 200, done: ['SO-1'], refused: [] });
    expect({ tab: await onTab(), confirmed: await confirmed(), version: row('SO-1').version }).toEqual({ tab: [], confirmed: ['SO-1'], version: 5 });
    expect(await ask('POST', '/convert/undo', ['SO-1'])).toEqual({ status: 200, done: ['SO-1'], refused: [] });
    expect({ tab: await onTab(), confirmed: await confirmed() }).toEqual({ tab: ['SO-1'], confirmed: [] });
    expect(tables.mfg_so_audit_log!.map((a) => [a.actor_name_snapshot, a.note])).toEqual([
      ['Siti', 'Converted to postage, address not confirmed by the customer'], ['Siti', 'Moved back to Postage Planning'],
    ]);
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it('converts the SOs it can and names why the others stay', async () => {
    ready('SO-1');
    ready('SO-2', { on_hold: true });
    ready('SO-3', { phone: '' });
    ready('SO-4'); tables.mfg_sales_order_items!.at(-1)!.stock_status = 'PENDING';
    ready('SO-5'); item('sofa', 'SO-5', 'sofa');
    ready('SO-6', { edit_lease_token: 't', edit_lease_expires_at: '2099-01-01T00:00:00Z' });
    ready('SO-7', { postage_converted_at: '2026-12-27T02:00:00Z' });
    const r = await convert('SO-1', 'SO-2', 'SO-3', 'SO-4', 'SO-5', 'SO-6', 'SO-7', 'SO-8');
    expect(r.done).toEqual(['SO-1']);
    expect(Object.fromEntries(r.refused!.map((x) => [x.soNumber, x.message]))).toEqual({
      'SO-2': 'SO-2 is on hold.', 'SO-3': 'SO-3 has no phone number. Add it on the SO first.', 'SO-4': expect.stringMatching(/is not ready\. No stock/),
      'SO-5': expect.stringMatching(/not in Postage Planning any more/), 'SO-6': expect.stringMatching(/being edited by someone else/),
      'SO-7': expect.stringMatching(/not in Postage Planning any more/), 'SO-8': expect.stringMatching(/not in Postage Planning any more/),
    });
    expect(row('SO-7').postage_converted_at).toBe('2026-12-27T02:00:00Z');
  });

  it('does not convert an SO with its old address while the new one waits for approval', async () => {
    ready('SO-1');
    tables.so_amendments!.push({ id: 'am-1', so_doc_no: 'SO-1', company_id: 1, lane: 'DELIVERY', status: 'REQUESTED', header_changes: { postcode: '81300' } });
    expect((await ask('GET', '/convert', ['SO-1'])).salesOrders![0]!.refusal).toMatch(/waits for approval in SO Amendments/);
    expect(await convert('SO-1')).toMatchObject({ done: [], refused: [{ soNumber: 'SO-1', message: expect.stringMatching(/waits for approval/) }] });
    tables.so_amendments![0]!.status = 'SO_APPROVED';
    expect((await convert('SO-1')).done).toEqual(['SO-1']);
  });

  it('reads the DOs, invoices and POs once for all the SOs of the panel, and not at all to convert them', async () => {
    const numbers = Array.from({ length: 20 }, (_, i) => `SO-${i + 1}`);
    numbers.forEach((n) => ready(n));
    const reads: string[] = [];
    const counting = () => { const sb = fakeSb(tables); return { ...sb, from: (t: string) => { reads.push(t); return sb.from(t); } }; };
    expect((await ask('GET', '/convert', numbers, { supabase: counting() })).salesOrders).toHaveLength(20);
    expect({ invoices: reads.filter((t) => t === 'sales_invoices').length, all: reads.length < 60 }).toEqual({ invoices: 1, all: true });
    reads.length = 0;
    expect((await ask('POST', '/convert', numbers, { supabase: counting() })).done).toHaveLength(20);
    expect(reads.filter((t) => t === 'sales_invoices')).toEqual([]);
  });

  it('shows the address the parcel would use, and when it cannot be changed here', async () => {
    ready('SO-1');
    ready('SO-2'); item('b', 'SO-2', 'sofa'); ship('1', 'SO-2', 'DELIVERED', 'LORRY', [['b', 1]]);
    const list = (await ask('GET', '/convert', ['SO-1', 'SO-2'])).salesOrders!;
    expect(list.find((s) => s.soNumber === 'SO-1')).toMatchObject({ address2: 'Taman Satu', version: 4, refusal: null, problem: null, addressLocked: null, parcelOnly: false, items: [{ qty: 2 }] });
    expect(list.find((s) => s.soNumber === 'SO-2')).toMatchObject({ refusal: null, addressLocked: null, parcelOnly: true, byAmendment: false });
    expect((await ask('GET', '/convert', ['SO-1'], { companyId: 2 })).salesOrders![0]!.addressLocked).toMatch(/Switch to Houzs Century/);
  });

  describe('an SO that already has a DO', () => {
    const NEW = { address1: ' 9 Jalan XYZ ', address2: '', city: 'Kulai', postcode: '81000', state: 'Johor' };
    const withDo = (extra: Row = {}) => { ready('SO-1', extra); item('b', 'SO-1', 'sofa'); ship('1', 'SO-1', 'DELIVERED', 'LORRY', [['b', 1]]); };

    it('keeps a corrected address for the parcel only: the SO and the old DO do not change, and the undo drops it', async () => {
      withDo();
      const before = { so: structuredClone(row('SO-1')), dos: structuredClone(tables.delivery_orders) };
      expect(await ask('POST', '/convert', ['SO-1'], {}, { 'SO-1': NEW })).toMatchObject({ done: ['SO-1'], refused: [] });
      expect(row('SO-1')).toMatchObject({ address1: before.so.address1, address3: before.so.address3, city: before.so.city, postcode: before.so.postcode, customer_state: 'Selangor',
        postage_address: { address1: '9 Jalan XYZ', address2: null, city: 'Kulai', postcode: '81000', state: 'Johor', country: 'Malaysia' } });
      expect(tables.delivery_orders).toEqual(before.dos);
      expect((await ask('GET', '/ready', null)).salesOrders![0]).toMatchObject({ soNumber: 'SO-1', state: 'Johor', postcode: '81000', problem: null });
      expect(tables.mfg_so_audit_log![0]!.field_changes).toContainEqual({ field: 'postageAddress', from: null, to: '9 Jalan XYZ, 81000, Kulai, Johor' });
      await ask('POST', '/convert/undo', ['SO-1']);
      expect(row('SO-1').postage_address).toBeNull();
    });

    it('does not write a typed address over the reply of the customer that comes at the same moment', async () => {
      withDo();
      const sb = fakeSb(tables);
      const reply = { postage_address: { address1: '1 Jalan Reply' }, postage_address_status: 'CONFIRMED', postage_customer_reply: { at: '2026-12-28T03:00:00.000Z', words: '1 Jalan Reply' }, version: 5 };
      const supabase = { ...sb, from: (table: string) => {
        const query = sb.from(table);
        const update = query.update;
        query.update = (patch: Row) => { if (table === 'mfg_sales_orders') Object.assign(row('SO-1'), reply); return update(patch); };
        return query;
      } };
      expect(await ask('POST', '/convert', ['SO-1'], { supabase }, { 'SO-1': NEW })).toMatchObject({ done: [], refused: [{ soNumber: 'SO-1', message: expect.stringMatching(/changed by someone else just now/) }] });
      expect(row('SO-1')).toMatchObject(reply);
    });

    it('converts one whose SO has no postcode once the parcel address has it', async () => {
      withDo({ postcode: null });
      expect((await convert('SO-1')).done).toEqual([]);
      expect((await ask('POST', '/convert', ['SO-1'], {}, { 'SO-1': NEW })).done).toEqual(['SO-1']);
    });

    it('refuses only the SO whose parcel address is too long, by its number', async () => {
      withDo();
      ready('SO-2');
      const r = await ask('POST', '/convert', ['SO-1', 'SO-2'], {}, { 'SO-1': { ...NEW, address2: 'x'.repeat(151) } });
      expect(r).toMatchObject({ status: 200, done: ['SO-2'], refused: [{ soNumber: 'SO-1', message: 'Address line 2 of SO-1 is over 150 characters. Shorten it first.' }] });
      expect(row('SO-1').postage_address).toBeUndefined();
    });

    it('refuses a parcel address for an SO without a DO, or one that is not complete', async () => {
      ready('SO-1');
      expect((await ask('POST', '/convert', ['SO-1'], {}, { 'SO-1': NEW })).refused![0]!.message).toMatch(/corrected on the SO/);
      for (const bad of [{ 'SO-1': { ...NEW, city: ' ' } }, { 'SO-2': NEW }, { 'SO-1': null }, []]) {
        expect((await ask('POST', '/convert', ['SO-1'], {}, bad)).status).toBe(400);
      }
      expect(row('SO-1').postage_converted_at).toBeUndefined();
    });
  });

  it('says when an address change needs an amendment: the processing date has passed', async () => {
    ready('SO-1', { processing_date: '2026-01-05' });
    ready('SO-2', { address3: null, address4: null, processing_date: null });
    const list = (await ask('GET', '/convert', ['SO-1', 'SO-2'])).salesOrders!;
    expect(list.map((s) => [s.soNumber, s.byAmendment, s.foldedLines]).sort()).toEqual([['SO-1', true, true], ['SO-2', false, false]]);
  });

  it('refuses a driver, another company, an empty list, and an undo of an SO that is not converted', async () => {
    ready('SO-1');
    tables.drivers!.push({ id: 'drv', user_id: 77 });
    const driver = { houzsUser: { id: 77, name: 'Ali', position_name: 'Driver', permissions_set: new Set(['scm.sales.delivery.view']) } };
    expect((await ask('POST', '/convert', ['SO-1'], driver)).done).toEqual([]);
    expect((await ask('POST', '/convert', ['SO-1'], { allowedCompanyIds: [2] })).status).toBe(409);
    expect((await ask('POST', '/convert', [])).status).toBe(400);
    expect((await ask('POST', '/convert', undefined)).status).toBe(400);
    expect((await ask('POST', '/convert/undo', ['SO-1'])).refused).toHaveLength(1);
    expect(row('SO-1').postage_converted_at).toBeUndefined();
    expect(sweep).not.toHaveBeenCalled();
  });
});
