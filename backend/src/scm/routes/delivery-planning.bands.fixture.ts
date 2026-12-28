import { Hono, type ExecutionContext } from 'hono';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

export const FIXED_NOW = new Date('2026-11-10T04:00:00Z');

export const so = (docNo: string, status: string, date: string, extra: Row = {}): Row => ({
  doc_no: docNo, company_id: 1, debtor_code: 'C1', debtor_name: `Customer ${docNo}`, status, delivery_state: null,
  customer_state: 'Selangor', customer_country: 'Malaysia', customer_delivery_date: date, processing_date: date,
  local_total_sen: 100_000, balance_sen: 0, ...extra,
});
export const line = (docNo: string): Row => ({
  id: `li-${docNo}`, doc_no: docNo, item_code: 'SOFA-1', item_group: 'SOFA', qty: 1, cancelled: false,
  stock_status: docNo === 'SO-OPEN-1' || docNo === 'SO-OPEN-2' ? 'PENDING' : 'READY', line_no: 1, created_at: '2026-01-01T00:00:00.000Z',
});
export const dO = (id: string, docNo: string, status: string, deliveredAt: string | null, driverId: string | null = null): Row => ({
  id, do_number: `DO-${id}`, so_doc_no: docNo, status, driver_id: driverId, delivered_at: deliveredAt, company_id: 1,
  created_at: '2026-01-01T00:00:00.000Z',
});

export function fixtureTables(): Record<string, Row[]> {
  return {
    warehouses: [],
    drivers: [{ id: 'drv-1', user_id: 77 }],
    helpers: [],
    mfg_sales_orders: [
      so('SO-OPEN-1', 'CONFIRMED', '2026-11-20'),
      so('SO-OPEN-2', 'CONFIRMED', '2026-11-12'),
      so('SO-OPEN-OLD', 'CONFIRMED', '2025-02-01'),
      so('SO-DEL-RECENT', 'DELIVERED', '2026-11-05'),
      so('SO-DEL-15', 'DELIVERED', '2026-10-20'),
      so('SO-DEL-16', 'DELIVERED', '2026-10-20'),
      so('SO-DEL-45', 'DELIVERED', '2026-09-26'),
      so('SO-DEL-75', 'DELIVERED', '2026-08-27'),
      so('SO-DEL-OLD', 'DELIVERED', '2025-06-01'),
      so('SO-DEL-LATE', 'DELIVERED', '2025-01-10'),
      so('SO-DEL-NODO', 'DELIVERED', '2025-03-01'),
      so('SO-DEL-AMENDED', 'DELIVERED', '2025-03-01', { amended_delivery_date: '2026-09-20' }),
      so('SO-EDGE-15', 'CONFIRMED', '2026-10-26'),
      so('SO-EDGE-16F', 'CONFIRMED', '2026-11-26'),
      so('SO-FAR', 'CONFIRMED', '2027-03-01'),
      so('SO-NODATE', 'CONFIRMED', '2026-11-01', { customer_delivery_date: null }),
      so('SO-AMEND-NEAR', 'CONFIRMED', '2025-01-01', { amended_delivery_date: '2026-11-11' }),
      so('SO-CO2-DEL', 'DELIVERED', '2025-05-05', { company_id: 2 }),
      so('SO-CO2-OPEN', 'CONFIRMED', '2026-11-15', { company_id: 2 }),
    ],
    mfg_sales_order_items: ['SO-EDGE-15', 'SO-EDGE-16F', 'SO-FAR', 'SO-NODATE', 'SO-AMEND-NEAR', 'SO-OPEN-1', 'SO-OPEN-2', 'SO-OPEN-OLD', 'SO-DEL-RECENT', 'SO-DEL-15', 'SO-DEL-16', 'SO-DEL-45', 'SO-DEL-75', 'SO-DEL-OLD', 'SO-DEL-LATE', 'SO-DEL-NODO', 'SO-DEL-AMENDED', 'SO-CO2-DEL', 'SO-CO2-OPEN'].map(line),
    delivery_order_items: [],
    mfg_sales_orders_with_payment_totals: [{ doc_no: 'SO-DEL-45', balance_sen_live: 777 }, { doc_no: 'SO-OPEN-1', balance_sen_live: 5000 }],
    delivery_orders: [
      dO('d-open2', 'SO-OPEN-2', 'ISSUED', null),
      dO('d-recent', 'SO-DEL-RECENT', 'DELIVERED', '2026-11-05T03:00:00Z'),
      dO('d-15', 'SO-DEL-15', 'DELIVERED', '2026-10-25T17:30:00Z'),
      dO('d-16', 'SO-DEL-16', 'DELIVERED', '2026-10-25T03:00:00Z'),
      dO('d-45', 'SO-DEL-45', 'DELIVERED', '2026-09-26T03:00:00Z'),
      dO('d-75', 'SO-DEL-75', 'DELIVERED', '2026-08-27T03:00:00Z'),
      dO('d-old', 'SO-DEL-OLD', 'DELIVERED', '2025-06-02T03:00:00Z', 'drv-1'),
      dO('d-late-1', 'SO-DEL-LATE', 'DELIVERED', '2025-01-10T03:00:00Z'),
      dO('d-late-2', 'SO-DEL-LATE', 'DELIVERED', '2026-11-08T03:00:00Z'),
      dO('d-co2', 'SO-CO2-DEL', 'DELIVERED', '2025-05-06T03:00:00Z'),
    ],
    delivery_order_crew: [
      { do_id: 'd-open2', driver_1_id: 'drv-1', driver_2_id: null, helper_1_id: null, helper_2_id: null, driver_1_name: 'Ali', driver_1_ic: null, driver_1_contact: null, driver_2_name: null, helper_1_name: null, helper_2_name: null, lorry_plate: 'VAA1' },
      { do_id: 'd-45', driver_1_id: 'drv-2', driver_2_id: null, helper_1_id: null, helper_2_id: null, driver_1_name: 'Bob', driver_1_ic: null, driver_1_contact: null, driver_2_name: null, helper_1_name: null, helper_2_name: null, lorry_plate: 'VBB2' },
    ],
    trip_stops: [],
    trips: [],
    dp_orders: [{
      id: 5, company_id: 1, dp_no: 'DP-1', job_type: 'SETUP', party_name: 'Setup Co', contact_phone: '012',
      address1: 'Jln Setup', address2: null, address3: null, address4: null, city: 'KL', postcode: '50000',
      state: 'Selangor', requested_date: '2026-11-12', status: 'PENDING', trip_id: null,
      so_doc_no: null, assr_case_id: null, do_id: null, delivery_message_status: null,
    }],
  };
}

/** c.env.DB for the ASSR and project unions (branched on the SQL, as in delivery-planning.board.test.ts). */
export const fixtureD1 = {
  prepare: (sql: string) => ({
    bind: () => fixtureD1.prepare(sql),
    first: async () => null,
    all: async () => ({
      results: /\bprojects\b/i.test(sql)
        ? [{ id: 10, code: 'PRJ-1', name: 'Expo', brand: 'AKEMI', venue: 'Hall 3', venue_address: 'Hall 3, KLCC', state: 'Selangor', company_id: 1, setup_start_at: '2026-11-14', dismantle_start_at: '2026-08-01', setup_crew: null, dismantle_crew: null, setup_driver_name: null, setup_lorry_plate: null, dismantle_driver_name: null, dismantle_lorry_plate: null }]
        : [{ id: 1, assr_no: 'ASSR-001', company_id: 1, status: 'OPEN', customer_name: 'A Customer', phone: '011', location: 'KL', customer_pickup_at: null, inspection_visit_at: null, inspection_by: null, do_date: '2026-11-15', addr1: '1 Jln', addr2: null, addr3: null, addr4: null, so_state: 'Selangor', so_postcode: '40000', so_country: 'Malaysia' }],
    }),
  }),
};

/** Adds open orders whose goods go by courier: wholly (SO-POST, and SO-POST-2 in the same parcel), beside a lorry DO
 *  (SO-MIX, with one more pillow in a draft parcel), not yet all (SO-LEFT), and come back (SO-BACK). SO-NULL has a DO with an empty delivery type. SO-BOTH has a sofa posted
 *  and a pillow on a draft parcel and on a draft lorry DO too. */
export function withPostageOrders(tables: Record<string, Row[]>): Record<string, Row[]> {
  const order = (doc: string) => ({ ...so(doc, 'CONFIRMED', '2026-11-15'), delivery_state: 'PENDING_SCHEDULE' });
  const item = (doc: string, n: number, code: string, qty: number): Row => ({ ...line(doc), id: `li-${doc}-${n}`, item_code: code, item_group: code === 'SOFA-1' ? 'SOFA' : 'ACCESSORY', qty, line_no: n, company_id: 1 });
  const ship = (id: string, doc: string, status: string, type: string | null, at: string): Row => ({ ...dO(id, doc, status, null), delivery_type: type, created_at: at });
  const goods = (dId: string, status: string, type: string | null, itemId: string, code: string, qty: number): Row => ({
    id: `dl-${dId}-${itemId}`, delivery_order_id: dId, so_item_id: itemId, item_code: code, qty, company_id: 1, parent: { status, delivery_type: type },
  });
  const [early, late] = ['2026-02-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z'];
  const added: Record<string, Row[]> = {
    mfg_sales_orders: ['SO-POST', 'SO-POST-2', 'SO-MIX', 'SO-LEFT', 'SO-BACK', 'SO-NULL', 'SO-BOTH'].map(order),
    mfg_sales_order_items: [
      item('SO-POST', 1, 'PILLOW', 2), item('SO-POST-2', 1, 'PILLOW', 1), item('SO-MIX', 1, 'SOFA-1', 1), item('SO-MIX', 2, 'PILLOW', 3),
      item('SO-LEFT', 1, 'SOFA-1', 1), item('SO-LEFT', 2, 'PILLOW', 1), item('SO-BACK', 1, 'PILLOW', 1), item('SO-NULL', 1, 'SOFA-1', 1),
      item('SO-BOTH', 1, 'SOFA-1', 1), item('SO-BOTH', 2, 'PILLOW', 1),
    ],
    delivery_orders: [
      ship('p-post', 'SO-POST', 'LOADED', 'POSTAGE', early), ship('l-mix', 'SO-MIX', 'LOADED', 'LORRY', early), ship('p-mix', 'SO-MIX', 'DRAFT', 'POSTAGE', late),
      ship('p-left', 'SO-LEFT', 'LOADED', 'POSTAGE', early), ship('p-back', 'SO-BACK', 'LOADED', 'POSTAGE', early), ship('l-null', 'SO-NULL', 'LOADED', null, early),
      ship('p-both', 'SO-BOTH', 'LOADED', 'POSTAGE', early), ship('p-both-2', 'SO-BOTH', 'DRAFT', 'POSTAGE', early), ship('l-both', 'SO-BOTH', 'DRAFT', 'LORRY', late),
    ],
    delivery_order_items: [
      goods('p-post', 'LOADED', 'POSTAGE', 'li-SO-POST-1', 'PILLOW', 2), goods('p-post', 'LOADED', 'POSTAGE', 'li-SO-POST-2-1', 'PILLOW', 1),
      goods('l-mix', 'LOADED', 'LORRY', 'li-SO-MIX-1', 'SOFA-1', 1), goods('p-mix', 'DRAFT', 'POSTAGE', 'li-SO-MIX-2', 'PILLOW', 1),
      goods('p-left', 'LOADED', 'POSTAGE', 'li-SO-LEFT-2', 'PILLOW', 1), goods('p-back', 'LOADED', 'POSTAGE', 'li-SO-BACK-1', 'PILLOW', 1),
      goods('l-null', 'LOADED', null, 'li-SO-NULL-1', 'SOFA-1', 1),
      goods('p-both', 'LOADED', 'POSTAGE', 'li-SO-BOTH-1', 'SOFA-1', 1), goods('p-both-2', 'DRAFT', 'POSTAGE', 'li-SO-BOTH-2', 'PILLOW', 1), goods('l-both', 'DRAFT', 'LORRY', 'li-SO-BOTH-2', 'PILLOW', 1),
    ],
    delivery_returns: [{ id: 'ret-back', status: 'RECEIVED' }],
    delivery_return_items: [{ id: 'ri-back', delivery_return_id: 'ret-back', do_item_id: 'dl-p-back-li-SO-BACK-1', qty_returned: 1, company_id: 1, parent: { status: 'RECEIVED' } }],
  };
  const out = { ...tables };
  for (const [name, more] of Object.entries(added)) out[name] = [...(out[name] ?? []), ...more];
  return out;
}

/** The delivery orders the board shows for the orders `withPostageOrders` adds: order, delivery orders on its rows, goods left for a lorry. */
export const POSTAGE_BOARD = { 'SO-BACK': [[null, 1]], 'SO-LEFT': [[null, 1]], 'SO-MIX': [['DO-l-mix', 2], [null, 2]], 'SO-NULL': [['DO-l-null', 0]], 'SO-BOTH': [['DO-l-both', 1]] };
export function postageBoardOf(orders: ReadonlyArray<Record<string, unknown>>): Record<string, unknown[][]> {
  const out: Record<string, unknown[][]> = {};
  for (const o of orders) if (/^SO-(POST|MIX|LEFT|BACK|NULL|BOTH)/.test(String(o.so_doc_no))) (out[String(o.so_doc_no)] ??= []).push([(o.delivery_orders as Array<{ do_number: string }>).map((d) => d.do_number).join() || null, o.remaining_qty]);
  return out;
}

export type Caller = 'office' | 'driver' | 'lorry';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the handler under test, old or new
export async function runBoard(handler: any, caller: Caller, qs: string, source: string | null = null, tables: Record<string, Row[]> = fixtureTables(), executionCtx?: ExecutionContext, db: unknown = fixtureD1): Promise<{ status: number; body: Record<string, unknown> }> {
  const sb = fakeSb(tables);
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sb as unknown as Variables['supabase']);
    c.set('companyId', 1 as Variables['companyId']);
    c.set('allowedCompanyIds', [1] as Variables['allowedCompanyIds']);
    c.set('user', { id: 'u1' } as unknown as Variables['user']);
    const callers: Record<Caller, Record<string, unknown>> = {
      office: { id: 9, name: 'Dispatcher', permissions_set: new Set(['*']) },
      driver: { id: 77, name: 'Ali', position_name: 'Driver', permissions_set: new Set(['scm.transportation.drivers.view']) },
      // A lorry account: Outsource Transporter position, login NAME is the plate, so
      // resolveDeliveryScope carries that plate; its own driver id is drv-lorry (owner 2026-11-28).
      lorry: { id: 88, name: 'VXX9', position_name: 'Outsource Transporter', permissions_set: new Set(['scm.transportation.last_mile.view']) },
    };
    c.set('houzsUser', callers[caller] as unknown as Variables['houzsUser']);
    await next();
  });
  app.get('/delivery-planning', handler); // company-scope: test harness mounting the real board handler, which scopes itself
  app.onError((e, c) => c.json({ thrown: String((e as Error).stack ?? e).slice(0, 600) }, 500));
  const res = await app.request(`/delivery-planning${qs}`, undefined, { DB: db, ...(source ? { DP_BOARD_SOURCE: source } : {}) } as unknown as Env, executionCtx);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
