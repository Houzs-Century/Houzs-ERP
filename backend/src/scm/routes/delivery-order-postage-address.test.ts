import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
const sweep = vi.hoisted(() => vi.fn());
vi.mock('../lib/stock-allocation-job', async (orig) => ({ ...(await orig<Record<string, unknown>>()), deferAllocationRecompute: sweep }));
vi.mock('../../db/pg', () => ({ resolveDatabaseUrl: () => '', getSql: () => ({ unsafe: () => Promise.reject(new Error('no pool')) }) }));

const { postageAddressCheckHandler, postageAddressConfirmHandler } = await import('./delivery-order-postage-address');
const { postageConvertHandler, postageConvertUndoHandler } = await import('./delivery-order-postage-convert');
const { postageReadyHandler } = await import('./delivery-order-postage-ready');
const { fixtureD1 } = await import('./delivery-planning.bands.fixture');

const AT = '2026-12-29T02:00:00.000Z';
const REPLY = { at: AT, event: 'postage_amend', words: 'send to 88 Jalan Baru please', problem: 'One text.', fields: null };
const NEW = { address1: '88 Jalan Baru', address2: 'Taman Dua', city: 'Shah Alam', postcode: '40150', state: 'Selangor' };
let tables: Record<string, Row[]>;
const row = (docNo = 'SO-1') => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!;
const so = (docNo: string, extra: Row = {}): Row => ({
  doc_no: docNo, company_id: 1, status: 'CONFIRMED', version: 4, on_hold: false, debtor_code: 'C-1', debtor_name: 'Tan', phone: '+60111111111', address1: '12 Jalan ABC', address2: null, address3: null, address4: null,
  city: 'Shah Alam', postcode: '40000', customer_state: 'Selangor', customer_country: 'Malaysia', processing_date: '2099-01-01', customer_delivery_date: '2026-12-31', salesperson_id: 'rep-1', access_staff_ids: ['rep-1'],
  postage_converted_at: null, postage_address: null, postage_address_status: 'TO_UPDATE', postage_customer_reply: REPLY, ...extra,
});
const parcel = (docNo: string, status: string) => {
  tables.delivery_orders!.push({ id: `d-${docNo}`, do_number: `DO-${docNo}`, company_id: 1, so_doc_no: docNo, delivery_type: 'POSTAGE', status });
  tables.delivery_order_items!.push({ id: `l-${docNo}`, so_item_id: `i-${docNo}`, delivery_order_id: `d-${docNo}`, company_id: 1, qty: 2 });
};
async function ask(method: 'GET' | 'POST', path: string, body: unknown, set: Row = {}): Promise<Row & { status: number }> {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    const vars = { supabase: fakeSb(tables), companyId: 1, allowedCompanyIds: [1, 2], companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }], user: { id: 'u', user_metadata: { name: 'Siti' } }, houzsUser: { id: 9, permissions_set: new Set(['*']) }, ...set };
    for (const [k, v] of Object.entries(vars)) c.set(k as keyof Variables, v as Variables[keyof Variables]);
    await next();
  });
  app.get('/address', postageAddressCheckHandler);
  app.post('/address', postageAddressConfirmHandler);
  app.post('/convert', postageConvertHandler);
  app.post('/convert/undo', postageConvertUndoHandler);
  app.get('/ready', postageReadyHandler);
  const res = await app.request(path, method === 'GET' ? undefined : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, { DB: fixtureD1 } as unknown as Env);
  return { ...((await res.json()) as Row), status: res.status };
}
const check = (docNo = 'SO-1', set: Row = {}) => ask('GET', `/address?soNumber=${docNo}`, null, set);
const save = (body: Row = {}, set: Row = {}) => ask('POST', '/address', { soNumber: 'SO-1', replyAt: AT, ...body }, set);

const soChangesBeforeTheSave = (change: () => void) => {
  const sb = fakeSb(tables);
  return { ...sb, from: (table: string) => {
    const query = sb.from(table);
    const update = query.update;
    query.update = (patch: Row) => {
      if (table === 'mfg_sales_orders') change();
      return update(patch);
    };
    return query;
  } };
};

beforeEach(() => {
  sweep.mockReset();
  tables = Object.fromEntries(['delivery_orders', 'delivery_order_items', 'delivery_returns', 'delivery_return_items', 'delivery_order_crew', 'drivers', 'helpers', 'trip_stops', 'trips', 'dp_orders',
    'mfg_sales_orders_with_payment_totals', 'purchase_order_items', 'purchase_orders', 'mfg_products', 'sales_invoices', 'staff', 'so_amendments', 'mfg_so_audit_log'].map((t) => [t, []]));
  tables.mfg_sales_orders = [so('SO-1')];
  tables.mfg_sales_order_items = [{ id: 'i-SO-1', doc_no: 'SO-1', company_id: 1, item_code: 'PIL', item_group: 'accessory', description: 'Pillow', qty: 2, unit_price_sen: 1000, discount_sen: 0, stock_status: 'READY', warehouse_id: 'wh-a', cancelled: false, line_no: 1, created_at: '2026-12-01', do_lines: [] }];
  tables.warehouses = [{ id: 'wh-a', code: 'PG', name: 'PG Warehouse', is_active: true, company_id: 1, type: null }];
  tables.my_localities = [{ postcode: '40150', city: 'Shah Alam', state: 'Selangor', country: 'Malaysia' }];
});

describe('Update delivery address', () => {
  it("shows the customer's words, and that the correction goes on the SO", async () => {
    expect((await check()).salesOrder).toMatchObject({ soNumber: 'SO-1', address1: '12 Jalan ABC', reply: { words: REPLY.words }, parcelOnly: false, byAmendment: false, addressLocked: null, refusal: null, openDos: [] });
  });

  it('marks it confirmed by hand, on record, and it is in "Address confirmed" without a problem', async () => {
    expect(await save()).toEqual({ status: 200, ok: true });
    expect(row()).toMatchObject({ postage_address_status: 'CONFIRMED', address1: '12 Jalan ABC', postage_address: null, version: 5 });
    expect(row().postage_converted_at).toBeTruthy();
    expect(row().postage_customer_reply).toEqual(REPLY);
    expect(tables.mfg_so_audit_log!.at(-1)).toMatchObject({ actor_name_snapshot: 'Siti', note: 'Postage address checked and confirmed by staff' });
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(await ask('GET', '/ready', null)).toMatchObject({ salesOrders: [{ soNumber: 'SO-1', addressStatus: 'CONFIRMED', problem: null }], addressUpdates: [] });
  });

  it('keeps the correction for the parcel only when the SO has a DO, and names the postage DO that keeps the old address', async () => {
    parcel('SO-1', 'DRAFT');
    expect((await check()).salesOrder).toMatchObject({ parcelOnly: true, byAmendment: false, openDos: ['DO-SO-1'] });
    expect(await save({ address: { ...NEW, name: 'Lim', phone: '0123456789' } })).toEqual({ status: 200, ok: true });
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', debtor_name: 'Tan', postage_address: { ...NEW, name: 'Lim', phone: '+60123456789', country: 'Malaysia' } });
  });

  it.each([['LOADED', true], ['CANCELLED', false]])('counts a %s DO that carries its goods and names another SO', async (status, parcelOnly) => {
    parcel('SO-2', status);
    Object.assign(tables.delivery_order_items!.at(-1)!, { so_item_id: 'i-SO-1' });
    tables.delivery_orders!.at(-1)!.delivery_type = 'LORRY';
    expect((await check()).salesOrder).toMatchObject({ parcelOnly, openDos: [] });
  });

  it('refuses a parcel address for an SO that can be corrected itself', async () => {
    expect(await save({ address: NEW })).toMatchObject({ status: 409, message: expect.stringContaining('corrected on the SO') });
    expect(row().postage_address_status).toBe('TO_UPDATE');
  });

  it.each<[string, () => void, Row, number, RegExp]>([
    ['the customer replied again', () => { row().postage_customer_reply = { ...REPLY, at: '2026-12-29T09:00:00.000Z' }; }, {}, 409, /replied again/],
    ['nothing waits for staff', () => { row().postage_address_status = 'CONFIRMED'; }, {}, 409, /no address to update/],
    ['the SO is cancelled', () => { row().status = 'CANCELLED'; }, {}, 409, /CANCELLED/],
    ['an amendment of the address waits', () => { tables.so_amendments!.push({ id: 'a', so_doc_no: 'SO-1', company_id: 1, status: 'REQUESTED', header_changes: { city: 'Klang' } }); }, {}, 409, /waits for approval/],
    ['the SO has no phone', () => { row().phone = ''; }, {}, 409, /no phone/],
    ['someone edits the SO', () => { Object.assign(row(), { edit_lease_token: 't', edit_lease_expires_at: '2099-01-01T00:00:00Z' }); }, {}, 409, /being edited/],
    ['the address is not complete', () => {}, { address: { ...NEW, city: '' } }, 400, /needs line 1/],
  ])('writes nothing when %s', async (_name, build, body, status, message) => {
    build();
    const before = structuredClone(row());
    expect(await save(body)).toMatchObject({ status, message: expect.stringMatching(message) });
    expect(row()).toEqual(before);
  });

  it('keeps the mark and the words of a reply that comes while staff save', async () => {
    const reply = { postage_address_status: 'TO_UPDATE', postage_customer_reply: { ...REPLY, at: '2026-12-29T09:00:00.000Z', words: 'no, 5 Jalan Lain' } };
    expect(await save({}, { supabase: soChangesBeforeTheSave(() => Object.assign(row(), reply)) })).toMatchObject({ status: 409, message: expect.stringMatching(/changed by someone else just now/) });
    expect(row()).toMatchObject({ ...reply, postage_converted_at: null, version: 4 });
    expect(tables.mfg_so_audit_log).toEqual([]);
  });

  it('does not find an SO of another company, and refuses a caller without Houzs', async () => {
    tables.mfg_sales_orders = [so('SO-1', { company_id: 2 })];
    expect((await check()).status).toBe(404);
    expect((await save()).status).toBe(404);
    expect((await check('SO-1', { allowedCompanyIds: [2] })).status).toBe(409);
    expect(row().postage_address_status).toBe('TO_UPDATE');
  });
});

describe('an SO whose customer sent another address', () => {
  it('cannot go by Convert to postage', async () => {
    expect((await ask('POST', '/convert', { soNumbers: ['SO-1'] })).refused).toEqual([{ soNumber: 'SO-1', message: 'The customer of SO-1 replied with another address. Press Update address on it first.' }]);
    expect(row().postage_converted_at).toBeNull();
  });

  it('cannot be ticked in "Address confirmed", and stays marked when it is moved back', async () => {
    row().postage_converted_at = AT;
    expect((await ask('GET', '/ready', null)).salesOrders).toMatchObject([{ addressStatus: 'TO_UPDATE', problem: expect.stringContaining('Update address') }]);
    await ask('POST', '/convert/undo', { soNumbers: ['SO-1'] });
    expect(row()).toMatchObject({ postage_converted_at: null, postage_address_status: 'TO_UPDATE' });
  });

  it.each<[string, Row | null, Row]>([
    ['its first reply', null, { postage_address_status: 'TO_UPDATE' }],
    ['another reply that could not be used', { ...REPLY, at: '2026-12-28T01:00:00.000Z' }, { postage_address_status: 'TO_UPDATE' }],
    ['a new address for the parcel', { ...REPLY, at: '2026-12-28T01:00:00.000Z' }, { postage_address_status: 'CONFIRMED', postage_address: { ...NEW, name: null, phone: null, country: 'Malaysia' }, version: 5 }],
  ])('is not moved back over %s that comes at the same moment', async (_name, had, reply) => {
    Object.assign(row(), { postage_converted_at: AT, postage_address_status: 'CONFIRMED', postage_customer_reply: had });
    const written = { ...reply, postage_customer_reply: { ...REPLY, words: 'the new one' } };
    const answer = await ask('POST', '/convert/undo', { soNumbers: ['SO-1'] }, { supabase: soChangesBeforeTheSave(() => Object.assign(row(), written)) });
    expect(answer).toMatchObject({ done: [], refused: [{ soNumber: 'SO-1', message: expect.stringMatching(/changed by someone else just now/) }] });
    expect(row()).toMatchObject({ ...written, postage_converted_at: AT });
    expect(tables.mfg_so_audit_log).toEqual([]);
  });

  it.each([['CONFIRMED', 'TO_UPDATE'], ['TO_UPDATE', 'CONFIRMED']])('is not moved back when its mark goes from %s to %s for the same reply', async (from, to) => {
    Object.assign(row(), { postage_converted_at: AT, postage_address_status: from });
    const answer = await ask('POST', '/convert/undo', { soNumbers: ['SO-1'] }, { supabase: soChangesBeforeTheSave(() => { row().postage_address_status = to; }) });
    expect(answer).toMatchObject({ done: [], refused: [{ soNumber: 'SO-1', message: expect.stringMatching(/changed by someone else just now/) }] });
    expect(row()).toMatchObject({ postage_converted_at: AT, postage_address_status: to });
  });

  it('is moved back when only something else on the SO changed at the same moment', async () => {
    Object.assign(row(), { postage_converted_at: AT, postage_address_status: 'CONFIRMED' });
    expect(await ask('POST', '/convert/undo', { soNumbers: ['SO-1'] }, { supabase: soChangesBeforeTheSave(() => { if (row().version === 4) row().version = 9; }) })).toMatchObject({ done: ['SO-1'], refused: [] });
    expect(row()).toMatchObject({ postage_converted_at: null, postage_address_status: null, version: 10 });
  });

  it('loses "Confirmed" when it is moved back', async () => {
    Object.assign(row(), { postage_converted_at: AT, postage_address_status: 'CONFIRMED' });
    await ask('POST', '/convert/undo', { soNumbers: ['SO-1'] });
    expect(row()).toMatchObject({ postage_converted_at: null, postage_address_status: null });
  });

  it.each<[string, () => void, number]>([
    ['has goods for the lorry now', () => { tables.mfg_sales_order_items!.push({ ...tables.mfg_sales_order_items![0]!, id: 'i-bed', item_code: 'BED', item_group: 'bedframe', line_no: 2 }); }, 1],
    ['has goods for the lorry and was converted', () => { row().postage_converted_at = AT; tables.mfg_sales_order_items!.push({ ...tables.mfg_sales_order_items![0]!, id: 'i-bed', item_code: 'BED', item_group: 'bedframe', line_no: 2 }); }, 1],
    ['is in Postage Planning', () => {}, 0],
    ['is delivered', () => { row().status = 'DELIVERED'; }, 0],
  ])('is reported apart when it is on no list: the SO %s', async (_name, build, count) => {
    build();
    const { addressUpdates } = await ask('GET', '/ready', null);
    expect(addressUpdates).toEqual(count ? [{ soNumber: 'SO-1', customerName: 'Tan', doNumbers: [], words: REPLY.words }] : []);
  });

  it.each([['IN_TRANSIT', 1], ['DELIVERED', 0], ['CANCELLED', 0]])('is reported apart when its postage DO is %s', async (status, count) => {
    row().postage_converted_at = AT;
    parcel('SO-1', status);
    const { addressUpdates } = await ask('GET', '/ready', null);
    expect(addressUpdates).toEqual(count ? [{ soNumber: 'SO-1', customerName: 'Tan', doNumbers: ['DO-SO-1'], words: REPLY.words }] : []);
  });
});
