import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../src/scm/env';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

vi.mock('../src/db/pg', () => ({ resolveDatabaseUrl: () => '', getSql: () => ({ unsafe: () => Promise.reject(new Error('no pool')) }) }));
vi.mock('../src/scm/lib/salesScope', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveSalesScopeIds: async () => scope.ids }));

const { postageReadyHandler } = await import('../src/scm/routes/delivery-order-postage-ready');

type Row = Record<string, unknown>;
const scope: { ids: string[] | null } = { ids: null };
const tables: Record<string, Row[]> = {};
let missing: Record<string, string[]> = {};

const so = (docNo: string, extra: Row = {}): Row => ({
  doc_no: docNo, company_id: 1, status: 'CONFIRMED', on_hold: false, debtor_code: 'C-1', debtor_name: 'Tan Mei Ling', phone: '0123456789',
  address1: '12 Jalan ABC', address2: null, address3: null, address4: null, city: 'Shah Alam', customer_state: 'Selangor', postcode: '40000',
  salesperson_id: 'rep-1', access_staff_ids: ['rep-1'], open_to_all: false, processing_date: '2026-12-20', postage_converted_at: '2026-12-28T02:00:00Z', ...extra,
});
const item = (id: string, docNo: string, extra: Row = {}): Row => ({
  id, doc_no: docNo, company_id: 1, item_code: `PIL-${id}`, item_group: 'accessory', description: `Pillow ${id}`, qty: 3, unit_price_sen: 1000,
  unit_cost_sen: 400, discount_sen: 0, variants: null, stock_status: 'READY', warehouse_id: 'wh-a', cancelled: false, line_no: 1, created_at: '2026-12-01', do_lines: [], ...extra,
});
const deliver = (id: string, soItemId: string, docNo: string, status: string, qty: number): void => {
  tables.delivery_orders!.push({ id, do_number: `DO-${id}`, company_id: 1, so_doc_no: docNo, status, delivery_type: 'LORRY' });
  const line = { id: `l-${id}`, delivery_order_id: id, so_item_id: soItemId, item_code: 'PIL', qty, company_id: 1 };
  tables.delivery_order_items!.push(line);
  const own = tables.mfg_sales_order_items!.find((r) => r.id === soItemId)!;
  own.do_lines = [...((own.do_lines as Row[] | undefined) ?? []), { id: line.id, qty, parent: { status } }];
};

type Ready = { soNumber: string; customer: string; problem: string | null; phone: string | null; address: string | null; lines: Array<{ soItemId: string; qty: number; valueSen: number; warehouseName: string | null }> };
async function ask(company: number | null = 1) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', fakeSb(tables, missing, [], [], null) as unknown as Variables['supabase']);
    if (company !== null) c.set('companyId', company as Variables['companyId']);
    c.set('houzsUser', { id: 7, permissions_set: new Set(['*']) } as unknown as Variables['houzsUser']);
    await next();
  });
  app.get('/postage-ready', postageReadyHandler);
  const res = await app.request('/postage-ready');
  return { status: res.status, json: (await res.json()) as { salesOrders: Ready[]; message?: string } };
}
const numbers = async () => (await ask()).json.salesOrders.map((s) => s.soNumber);

beforeEach(() => {
  scope.ids = null;
  missing = {};
  for (const k of Object.keys(tables)) delete tables[k];
  Object.assign(tables, {
    mfg_sales_orders: [so('SO-1'), so('SO-9', { company_id: 2 })],
    mfg_sales_order_items: [item('a', 'SO-1'), item('z', 'SO-9', { company_id: 2 })],
    warehouses: [{ id: 'wh-a', code: 'PG', name: 'PG Warehouse', is_active: true, company_id: 1, type: null }],
    delivery_orders: [], delivery_order_items: [], delivery_returns: [], delivery_return_items: [], purchase_order_items: [], purchase_orders: [], so_amendments: [],
  });
});

describe('GET /delivery-orders-mfg/postage-ready', () => {
  it("lists the company's own accessory SOs with what is left, its value and its warehouse", async () => {
    tables.mfg_sales_order_items![0]!.discount_sen = 300;
    deliver('1', 'a', 'SO-1', 'DELIVERED', 1);
    const { json } = await ask();
    expect(json.salesOrders).toHaveLength(1);
    expect(json.salesOrders[0]).toMatchObject({ soNumber: 'SO-1', problem: null, phone: '0123456789',
      lines: [{ soItemId: 'a', qty: 2, valueSen: 1800, warehouseName: 'PG Warehouse' }] });
  });
  it('gives SOs of one customer the same customer, by code first and else by name', async () => {
    tables.mfg_sales_orders = [so('SO-1', { debtor_code: 'C-1' }), so('SO-2', { debtor_code: ' c-1 ', debtor_name: 'Other name' }), so('SO-3', { debtor_code: 'C-3' }), so('SO-4', { debtor_code: null }), so('SO-5', { debtor_code: '' })];
    tables.mfg_sales_order_items = ['1', '2', '3', '4', '5'].map((n) => item(n, `SO-${n}`));
    const of = new Map((await ask()).json.salesOrders.map((s) => [s.soNumber, s.customer]));
    expect(of.get('SO-1')).toBe(of.get('SO-2'));
    expect(of.get('SO-4')).toBe(of.get('SO-5'));
    expect(new Set(of.values()).size).toBe(3);
  });
  it('gives the address as one line, and the parcel address when the SO has one', async () => {
    Object.assign(tables.mfg_sales_orders![0]!, { address2: ' Taman Contoh ' });
    expect((await ask()).json.salesOrders[0]!.address).toBe('12 Jalan ABC, Taman Contoh, Shah Alam, Selangor');
    tables.mfg_sales_orders![0]!.postage_address = { address1: '9 Jalan XYZ', address2: null, city: 'Ipoh', postcode: '30000', state: 'Perak', country: 'Malaysia' };
    expect((await ask()).json.salesOrders[0]).toMatchObject({ address: '9 Jalan XYZ, Ipoh, Perak', postcode: '30000' });
  });
  it('leaves out an SO that still has lorry goods, but not one whose lorry goods are delivered or which has a service line', async () => {
    tables.mfg_sales_orders!.push(so('SO-2'), so('SO-3'));
    tables.mfg_sales_order_items!.push(
      item('b', 'SO-2'), item('m', 'SO-2', { item_group: 'mattress', item_code: 'MAT-1' }),
      item('c', 'SO-3'), item('n', 'SO-3', { item_group: 'mattress', item_code: 'MAT-1', qty: 1 }), item('s', 'SO-3', { item_group: 'service', item_code: 'SVC-1' }),
    );
    deliver('2', 'n', 'SO-3', 'DELIVERED', 1);
    expect(await numbers()).toEqual(['SO-3', 'SO-1']);
  });
  it('leaves out an SO nobody converted to postage', async () => {
    tables.mfg_sales_orders![0]!.postage_converted_at = null;
    expect(await numbers()).toEqual([]);
  });
  it.each([['PENDING', /^Pillow b is not ready\. No stock/], ['PARTIAL', /^Pillow b is not ready\. Only part/]])('keeps a converted SO with a %s line and says why it cannot go', async (stock_status, why) => {
    tables.mfg_sales_order_items!.push(item('b', 'SO-1', { stock_status }));
    expect((await ask()).json.salesOrders[0]!.problem).toMatch(why);
  });
  it.each<[string, Row, boolean]>([
    ['a new address waits for approval', { status: 'REQUESTED', header_changes: { address1: '9 Jalan XYZ' } }, true],
    ['the new address is applied', { status: 'SO_APPROVED', header_changes: { address1: '9 Jalan XYZ' } }, false],
    ['only the delivery date waits for approval', { status: 'REQUESTED', header_changes: { customerDeliveryDate: '2027-01-05' } }, false],
  ])('stops the parcel only while a change of who or where waits for approval: %s', async (_name, amendment, stopped) => {
    tables.so_amendments!.push({ id: 'am-1', so_doc_no: 'SO-1', company_id: 1, ...amendment });
    expect((await ask()).json.salesOrders[0]!.problem).toEqual(stopped ? 'A new name, phone or address of SO-1 waits for approval in SO Amendments.' : null);
  });
  it('keeps a converted SO that went on hold', async () => {
    tables.mfg_sales_orders![0]!.on_hold = true;
    expect((await ask()).json.salesOrders[0]!.problem).toBe('SO-1 is on hold.');
  });
  it.each([{ status: 'CANCELLED' }, { status: 'DRAFT' }, { status: 'CLOSED' }])('leaves out an SO that may not be delivered: %o', async (extra) => {
    Object.assign(tables.mfg_sales_orders![0]!, extra);
    expect(await numbers()).toEqual([]);
  });
  it('takes off what a DRAFT DO already has', async () => {
    deliver('3', 'a', 'SO-1', 'DRAFT', 2);
    expect((await ask()).json.salesOrders[0]!.lines[0]).toMatchObject({ qty: 1, valueSen: 1000 });
    deliver('4', 'a', 'SO-1', 'DRAFT', 1);
    expect(await numbers()).toEqual([]);
  });
  it('names what to correct on the SO', async () => {
    Object.assign(tables.mfg_sales_orders![0]!, { phone: '', postcode: null });
    expect((await ask()).json.salesOrders[0]!.problem).toBe('SO-1 has no phone number, postcode. Add it on the SO first.');
    Object.assign(tables.mfg_sales_orders![0]!, { phone: '012', postcode: '40000' });
    tables.mfg_sales_order_items![0]!.warehouse_id = null;
    expect((await ask()).json.salesOrders[0]!.problem).toBe('PIL-a on SO-1 has no warehouse. Pick one on the SO first.');
  });
  it('shows a salesperson their own SOs, those shared with them and those open to all', async () => {
    tables.mfg_sales_orders!.push(
      so('SO-2', { salesperson_id: 'rep-2', access_staff_ids: ['rep-2'] }), so('SO-3', { access_staff_ids: ['rep-1', 'rep-2'] }), so('SO-4', { open_to_all: true }),
    );
    tables.mfg_sales_order_items!.push(item('b', 'SO-2'), item('c', 'SO-3'), item('d', 'SO-4'));
    scope.ids = ['rep-2'];
    expect(await numbers()).toEqual(['SO-4', 'SO-3', 'SO-2']);
  });
  it('refuses without a company, and says so when a read fails', async () => {
    expect((await ask(null)).status).toBe(409);
    missing = { warehouses: ['is_active'] };
    expect(await ask()).toMatchObject({ status: 500, json: { message: 'Could not read the warehouses. Please try again.' } });
  });
});
