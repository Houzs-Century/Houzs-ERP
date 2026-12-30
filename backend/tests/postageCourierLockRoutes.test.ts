import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { Env, Variables } from '../src/scm/env';

const tables: Record<string, Row[]> = {};
const race = { beforeDoUpdate: null as (() => void) | null, transactions: 0, inTx: null as (() => void) | null, missing: {} as Record<string, string[]>, failRead: false };

function client() {
  const sb = fakeSb(tables, race.missing);
  const from = sb.from;
  sb.from = (t: string) => {
    const q = from(t);
    if (t !== 'delivery_orders') return q;
    const update = q.update;
    q.update = (patch: Row) => { race.beforeDoUpdate?.(); race.beforeDoUpdate = null; return update(patch); };
    const select = q.select;
    q.select = (cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (race.failRead && (cols ?? '').includes('courier_order_ref')) {
        const failed: unknown = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'connection lost' } }).then(ok) : () => failed) });
        return failed as typeof q;
      }
      return select(cols, opts);
    };
    return q;
  };
  return Object.assign(sb, { rpc: async () => ({ data: true, error: null }) });
}
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => client() }));
vi.mock('../src/scm/lib/stock-post-tx', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  stockTxFor: () => async (work: (tx: unknown) => Promise<{ ok: boolean }>) => {
    race.transactions += 1;
    race.inTx?.();
    return work(client());
  },
}));

const { deliveryOrdersMfg, DO_LIST_HEADER } = await import('../src/scm/routes/delivery-orders-mfg');

async function call(method: string, path: string, body?: Row) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', { id: 'user-7', user_metadata: { name: 'Ops' } } as never);
    c.set('houzsUser' as never, { id: 7, name: 'Ops', permissions_set: new Set(['*']) } as never);
    c.set('companyId', 1);
    c.set('supabase', client() as never);
    await next();
  });
  app.route('/', deliveryOrdersMfg);
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, {} as never);
  return { status: res.status, json: (await res.json()) as Row };
}

const head = (): Row => tables.delivery_orders![0]!;
const line = (id: string): Row | undefined => tables.delivery_order_items!.find((l) => l.id === id);

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  Object.assign(race, { beforeDoUpdate: null, transactions: 0, inTx: null, missing: {}, failRead: false });
  Object.assign(tables, {
    delivery_orders: [{
      id: 'do-1', company_id: 1, do_number: 'HC-DO-1', status: 'DRAFT', delivery_type: 'POSTAGE', so_doc_no: null, warehouse_id: null,
      courier_order_ref: 'HC-DO-1', courier_tracking_no: 'MY123', courier_status: 'CREATED',
      debtor_name: 'Alice', phone: '+60123456789', address1: '1 Jalan Lama', city: 'Petaling Jaya', postcode: '46000', customer_state: 'Selangor', note: 'old',
    }],
    delivery_order_items: [
      { id: 'goods', company_id: 1, delivery_order_id: 'do-1', so_item_id: null, item_code: 'PILLOW', item_group: 'accessory', description: 'Pillow', uom: 'UNIT', qty: 2, unit_price_sen: 100, discount_sen: 0, unit_cost_sen: 50, variants: null, line_no: 1 },
      { id: 'charge', company_id: 1, delivery_order_id: 'do-1', so_item_id: null, item_code: 'SVC-TRANSPORT', item_group: 'service', description: 'Transport', uom: 'UNIT', qty: 1, unit_price_sen: 500, discount_sen: 0, unit_cost_sen: 0, variants: null, line_no: 2 },
    ],
    mfg_products: [{ id: 'p1', code: 'PILLOW', status: 'ACTIVE', company_id: 1, category: 'ACCESSORY' }, { id: 'p2', code: 'SVC-TRANSPORT', status: 'ACTIVE', company_id: 1, category: 'SERVICE' }],
  });
});

const free = () => Object.assign(head(), { courier_order_ref: null, courier_tracking_no: null, courier_status: null });
const claim = () => Object.assign(head(), { courier_order_ref: 'HC-DO-1' });
const LOCKED = { error: 'courier_order_exists', message: expect.stringContaining('Cancel the courier order first') };

const CHANGES: [string, string, string, Row | undefined][] = [
  ['the address', 'PATCH', '/do-1', { address1: '9 Jalan Baru' }],
  ['the customer name', 'PATCH', '/do-1', { debtorName: 'Bob' }],
  ['the phone', 'PATCH', '/do-1', { phone: '0199998888' }],
  ['the state', 'PATCH', '/do-1', { customerState: 'Johor' }],
  ['a quantity', 'PATCH', '/do-1/items/goods', { qty: 1 }],
  ['an item', 'PATCH', '/do-1/items/goods', { itemCode: 'SVC-TRANSPORT' }],
  ['a line removed', 'DELETE', '/do-1/items/goods', undefined],
  ['a line added', 'POST', '/do-1/items', { itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1 }],
  ['a batch of lines added', 'POST', '/do-1/items', { items: [{ itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1 }] }],
];

describe('a postage DO with a courier order (Houzs-TMS D17)', () => {
  test.each(CHANGES)('refuses %s and writes nothing', async (_what, method, path, body) => {
    const before = structuredClone(tables);
    const r = await call(method, path, body);
    expect(r.json).toMatchObject(LOCKED);
    expect(r.json.message).toContain('HC-DO-1');
    expect(r.status).toBe(409);
    expect(tables.delivery_orders).toEqual(before.delivery_orders);
    expect(tables.delivery_order_items).toEqual(before.delivery_order_items);
  });

  test.each(CHANGES)('lets %s through on a draft without a courier order', async (_what, method, path, body) => {
    free();
    const before = structuredClone(tables);
    const r = await call(method, path, body);
    expect([200, 201]).toContain(r.status);
    expect([tables.delivery_orders, tables.delivery_order_items]).not.toEqual([before.delivery_orders, before.delivery_order_items]);
  });

  test.each(CHANGES)('refuses %s when the courier order arrives while it is being saved', async (_what, method, path, body) => {
    free();
    if (path === '/do-1') race.beforeDoUpdate = claim;
    else race.inTx = claim;
    const lines = structuredClone(tables.delivery_order_items);
    const r = await call(method, path, body);
    expect(r.json).toMatchObject({ error: 'courier_order_exists' });
    expect(r.status).toBe(409);
    expect(tables.delivery_order_items).toEqual(lines);
    expect(head()).toMatchObject({ address1: '1 Jalan Lama', debtor_name: 'Alice', phone: '+60123456789', customer_state: 'Selangor' });
  });

  test('is open again once the courier order is cancelled', async () => {
    head().courier_status = 'CANCELLED';
    expect((await call('PATCH', '/do-1', { address1: '9 Jalan Baru' })).status).toBe(200);
    expect((await call('PATCH', '/do-1/items/goods', { qty: 1 })).status).toBe(200);
    expect(head().address1).toBe('9 Jalan Baru');
    expect(line('goods')!.qty).toBe(1);
  });

  test('says the parcel has left once the courier has it', async () => {
    head().status = 'IN_TRANSIT';
    const r = await call('PATCH', '/do-1', { address1: '9 Jalan Baru' });
    expect(r.json.message).toBe('HC-DO-1 has left with the courier, so its customer, address, goods and warehouse can no longer change.');
  });

  test('keeps notes, prices, line remarks and charge lines editable, in a full re-send of the form', async () => {
    expect((await call('PATCH', '/do-1', { note: 'call first', debtorName: 'Alice', phone: '012-345 6789', address1: '1 Jalan Lama ' })).status).toBe(200);
    expect(head().note).toBe('call first');
    expect((await call('PATCH', '/do-1/items/goods', { itemCode: 'PILLOW', itemGroup: 'accessory', description: 'Pillow', uom: 'UNIT', qty: 2, unitPriceSen: 90, notes: 'gift wrap' })).status).toBe(200);
    expect(line('goods')).toMatchObject({ unit_price_sen: 90, notes: 'gift wrap', qty: 2 });
    expect((await call('PATCH', '/do-1/items/charge', { qty: 2 })).status).toBe(200);
    expect((await call('DELETE', '/do-1/items/charge')).status).toBe(200);
    expect(race.transactions).toBe(0);
  });

  test('a new colour of an accessory is a change to the parcel, though its stock key has no colour', async () => {
    line('goods')!.variants = { fabricCode: 'PC151-01', colourLabel: 'Sand' };
    const same = await call('PATCH', '/do-1/items/goods', { variants: { fabricCode: 'pc151-01 ', colourLabel: 'Sand', fabricSupplierCode: 'KN390-1' }, unitPriceSen: 90 });
    expect(same.status).toBe(200);
    expect(line('goods')).toMatchObject({ unit_price_sen: 90, variants: { fabricCode: 'PC151-01' } });
    const r = await call('PATCH', '/do-1/items/goods', { variants: { fabricCode: 'PC151-02', colourLabel: 'Pearl' } });
    expect(r).toMatchObject({ status: 409, json: LOCKED });
    expect(line('goods')!.variants).toEqual({ fabricCode: 'PC151-01', colourLabel: 'Sand' });
  });

  test('the same colour under its old field name is not a change to the parcel', async () => {
    Object.assign(line('goods')!, { item_group: 'fabric_accessory', variants: { colourCode: 'PC151-01' } });
    tables.mfg_products![0]!.category = 'FABRIC_ACCESSORY';
    expect((await call('PATCH', '/do-1/items/goods', { variants: { fabricCode: 'PC151-01' }, unitPriceSen: 90 })).status).toBe(200);
    expect(line('goods')!.unit_price_sen).toBe(90);
    expect(await call('PATCH', '/do-1/items/goods', { variants: { fabricCode: 'PC151-02' } })).toMatchObject({ status: 409, json: LOCKED });
  });

  test('a free draft stores what it is sent, even when the parcel stays the same', async () => {
    free();
    line('goods')!.variants = { fabricCode: 'PC151-01', colourLabel: 'Sand' };
    expect((await call('PATCH', '/do-1/items/goods', { variants: { fabricCode: 'PC151-01', colourLabel: 'Pearl' } })).status).toBe(200);
    expect(line('goods')!.variants).toEqual({ fabricCode: 'PC151-01', colourLabel: 'Pearl' });
    race.inTx = claim;
    expect(await call('PATCH', '/do-1/items/goods', { variants: { fabricCode: 'PC151-01', colourLabel: 'Sand' } })).toMatchObject({ status: 409, json: { error: 'courier_order_exists' } });
    expect(line('goods')!.variants).toEqual({ fabricCode: 'PC151-01', colourLabel: 'Pearl' });
  });

  test('the text of a charge line is stored, not dropped', async () => {
    expect((await call('PATCH', '/do-1/items/charge', { description: 'Transport to Sabah' })).status).toBe(200);
    expect(line('charge')!.description).toBe('Transport to Sabah');
    expect(await call('PATCH', '/do-1/items/charge', { itemCode: 'PILLOW', itemGroup: 'accessory', unitPriceSen: 100 })).toMatchObject({ status: 409, json: LOCKED });
    expect(line('charge')).toMatchObject({ item_code: 'SVC-TRANSPORT', unit_price_sen: 500 });
  });

  test.each([
    ['a courier order', { status: 'LOADED' }],
    ['a booking on its way', { courier_tracking_no: null }],
    ['a parcel that left', { status: 'IN_TRANSIT' }],
  ])('says why for %s in under 200 characters, the most a screen shows (humanApiError)', async (_what, state) => {
    Object.assign(head(), { do_number: '2990-DO-2612-0001', courier_tracking_no: 'SPXMY01234567890123456', ...state });
    for (const [path, body] of [['/do-1', { address1: '9 Jalan Baru' }], ['/do-1/status', { status: 'CANCELLED', reason: 'x' }]] as const) {
      const r = await call('PATCH', path, body);
      expect(r).toMatchObject({ status: 409, json: { error: 'courier_order_exists', message: expect.stringContaining('2990-DO-2612-0001') } });
      expect(String(r.json.message).length).toBeLessThan(200);
    }
  });

  test('a line cannot be reached through another DO', async () => {
    tables.delivery_orders!.push({ id: 'do-2', company_id: 1, do_number: 'HC-DO-2', status: 'DRAFT', delivery_type: null });
    expect((await call('PATCH', '/do-2/items/goods', { qty: 1 })).status).toBe(404);
    expect((await call('DELETE', '/do-2/items/goods')).status).toBe(404);
    expect(line('goods')!.qty).toBe(2);
  });

  test('a courier state that cannot be read changes nothing', async () => {
    race.failRead = true;
    for (const [, method, path, body] of CHANGES) {
      const r = await call(method, path, body);
      expect(r).toMatchObject({ status: 503, json: { error: 'courier_check_unavailable' } });
    }
    expect(line('goods')!.qty).toBe(2);
    expect(head().address1).toBe('1 Jalan Lama');
  });

  test('before the TMS columns exist nothing is locked', async () => {
    race.missing = { delivery_orders: ['courier_order_ref', 'courier_tracking_no', 'courier_status'] };
    expect((await call('PATCH', '/do-1', { address1: '9 Jalan Baru' })).status).toBe(200);
    expect((await call('PATCH', '/do-1/items/goods', { qty: 1 })).status).toBe(200);
  });

  test('a lorry DO is not touched by it', async () => {
    Object.assign(head(), { delivery_type: null });
    expect((await call('PATCH', '/do-1', { address1: '9 Jalan Baru' })).status).toBe(200);
    expect((await call('PATCH', '/do-1/items/goods', { qty: 1 })).status).toBe(200);
    expect(race.transactions).toBe(0);
  });
});

describe('goods that cannot go by post, on a postage draft without a courier order', () => {
  const REFUSED = { status: 409, json: { error: 'not_accessory', message: 'SOFA-3S is not an accessory, so it cannot go by post. Put it on a lorry DO.' } };
  beforeEach(() => {
    free();
    tables.mfg_products!.push({ id: 'p3', code: 'SOFA-3S', status: 'ACTIVE', company_id: 1, category: 'SOFA' });
  });

  test.each([
    ['a sofa added as drop-ship', 'POST', '/do-1/items', { itemCode: 'SOFA-3S', itemGroup: 'sofa', qty: 1, dropShip: true }],
    ['a sofa sent under the accessory group', 'POST', '/do-1/items', { itemCode: 'SOFA-3S', itemGroup: 'accessory', qty: 1, dropShip: true }],
    ['a sofa in a batch', 'POST', '/do-1/items', { items: [{ itemCode: 'SOFA-3S', itemGroup: 'sofa', qty: 1, dropShip: true }] }],
    ['a pillow and a sofa together, the pillow too', 'POST', '/do-1/items', { items: [{ itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1 }, { itemCode: 'SOFA-3S', itemGroup: 'sofa', qty: 1 }] }],
    ['a line changed into a sofa', 'PATCH', '/do-1/items/goods', { itemCode: 'SOFA-3S', qty: 3, dropShip: true }],
  ])('refuses %s, so the DO never becomes drop-ship', async (_what, method, path, body) => {
    const before = structuredClone(tables);
    expect(await call(method, path, body)).toMatchObject(REFUSED);
    expect([tables.delivery_orders, tables.delivery_order_items]).toEqual([before.delivery_orders, before.delivery_order_items]);
  });

  test('refuses more of a sofa that is on it already, and still lets it be taken off', async () => {
    Object.assign(line('goods')!, { item_code: 'SOFA-3S', item_group: 'sofa' });
    expect(await call('PATCH', '/do-1/items/goods', { qty: 3, dropShip: true })).toMatchObject(REFUSED);
    expect(head().is_dropship).toBeUndefined();
    expect((await call('PATCH', '/do-1/items/goods', { qty: 1 })).status).toBe(200);
    expect((await call('DELETE', '/do-1/items/goods')).status).toBe(200);
  });

  test('a product that is no longer an accessory keeps its remark, price and a lower quantity editable, as the form sends the whole line', async () => {
    tables.mfg_products![0]!.category = 'OTHERS';
    const form = { itemCode: 'PILLOW', itemGroup: 'accessory', description: 'Pillow', uom: 'UNIT', qty: 2, unitPriceSen: 100 };
    expect((await call('PATCH', '/do-1/items/goods', { ...form, unitPriceSen: 90, notes: 'gift wrap' })).status).toBe(200);
    expect((await call('PATCH', '/do-1/items/goods', { ...form, qty: 1 })).status).toBe(200);
    expect(line('goods')).toMatchObject({ qty: 1, notes: 'gift wrap' });
    expect(await call('PATCH', '/do-1/items/goods', { ...form, qty: 3 })).toMatchObject({ status: 409, json: { error: 'not_accessory' } });
  });

  test('leaves a lorry DO alone', async () => {
    head().delivery_type = 'LORRY';
    expect((await call('PATCH', '/do-1/items/goods', { itemCode: 'SOFA-3S' })).status).toBe(200);
  });
});

describe('cancelling such a DO from the office', () => {
  const cancel = () => call('PATCH', '/do-1/status', { status: 'CANCELLED', reason: 'Customer changed their mind' });

  test.each(['DRAFT', 'LOADED'])('is refused on a %s DO: the courier order goes first', async (status) => {
    head().status = status;
    const r = await cancel();
    expect(r).toMatchObject({ status: 409, json: LOCKED });
    expect(head().status).toBe(status);
  });

  test('is refused once the parcel has left', async () => {
    head().status = 'IN_TRANSIT';
    expect((await cancel()).json.message).toBe('HC-DO-1 has left with the courier, so it can no longer be cancelled.');
  });

  test('stays open for a draft that was never sent to the courier', async () => {
    free();
    expect((await cancel()).status).toBe(200);
    expect(head().status).toBe('CANCELLED');
  });

  test('does not answer cancelled when the courier order arrives in between', async () => {
    free();
    race.beforeDoUpdate = claim;
    const r = await cancel();
    expect(r).toMatchObject({ status: 409, json: { error: 'courier_order_exists' } });
    expect(head().status).toBe('DRAFT');
  });

  test.each([
    ['LOADED', { courier_status: 'CANCELLED' }, 'cancelled by itself soon'],
    ['DRAFT', { courier_status: 'CANCELLED' }, 'cancelled by itself soon'],
    ['LOADED', { courier_order_ref: null, courier_tracking_no: null, courier_status: null }, 'Cancel the parcel on Courier Shipment'],
    ['IN_TRANSIT', { courier_status: 'CANCELLED' }, 'has left with the courier'],
    ['DELIVERED', { courier_order_ref: null, courier_tracking_no: null, courier_status: null }, 'has left with the courier'],
  ])('is left to the TMS on a %s DO with %o', async (status, courier, says) => {
    Object.assign(head(), { status, ...courier });
    const r = await cancel();
    expect(r).toMatchObject({ status: 409, json: { error: 'courier_order_exists', message: expect.stringContaining(says) } });
    expect(head().status).toBe(status);
  });
});

describe('moving a postage DO by hand (Houzs-TMS D17)', () => {
  const MOVES = ['DRAFT', 'LOADED', 'DISPATCHED', 'IN_TRANSIT', 'DELIVERED'].flatMap((from) =>
    ['DRAFT', 'LOADED', 'DISPATCHED', 'IN_TRANSIT', 'SIGNED', 'DELIVERED', 'INVOICED'].filter((to) => to !== from).map((to) => [from, to] as const));

  test.each(MOVES)('refuses %s to %s and writes nothing', async (from, to) => {
    for (const courier of [{}, { courier_order_ref: null, courier_tracking_no: null, courier_status: null }, { courier_status: 'CANCELLED' }]) {
      Object.assign(head(), { status: from, ...courier });
      const before = structuredClone(tables.delivery_orders);
      const r = await call('PATCH', '/do-1/status', { status: to, podKey: 'x.jpg' });
      expect(r.status).toBe(409);
      expect(['postage_waits_for_courier', 'already_completed']).toContain(r.json.error);
      expect(tables.delivery_orders).toEqual(before);
    }
  });

  test('a lorry DO still moves', async () => {
    Object.assign(head(), { status: 'LOADED', delivery_type: null });
    expect((await call('PATCH', '/do-1/status', { status: 'DISPATCHED' })).status).toBe(200);
    expect(head().status).toBe('DISPATCHED');
  });

  test('the screens can tell a postage DO', () => {
    expect(DO_LIST_HEADER.split(', ')).toContain('delivery_type');
  });
});
