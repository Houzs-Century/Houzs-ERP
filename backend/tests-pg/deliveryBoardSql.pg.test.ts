/* EXECUTES the Delivery Planning board's SQL path (scm/lib/delivery-board-sql.ts,
   DP_BOARD_SOURCE=sql) on real Postgres and holds it to the board as it was.

   1. The bands fixture (routes/delivery-planning.bands.fixture.ts) is written into
      Postgres; the handler, switched to sql, must answer every recorded case in
      routes/__fixtures__/dp-board-before.json (whole board, OPEN, a region, the
      driver's board, counts_only, the five bands together).
   2. A richer world (regions, a warehouse, the catalog, linked DO lines and a
      return, a trip stop with a DP number, a PO, an AutoCount expiry) is given to
      BOTH paths: the PostgREST path through the fake PostgREST, the SQL path through
      Postgres. Their SO rows must be identical.
   3. Shadow mode serves the old board and records zero differences.

   Timestamps: the fixture writes '...Z' literals that the fake PostgREST hands
   back verbatim; Postgres (and so real PostgREST) answers '+00:00'. Both sides are
   compared as instants, nothing else is normalised. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../src/db/pg', async (orig) => ({ ...(await orig<typeof import('../src/db/pg')>()), getSql: () => h.client }));
let client: Sql;

import before from '../src/scm/routes/__fixtures__/dp-board-before.json';
import { BOARD_DATA_SQL, BOARD_HEAD_SQL, DELIVERED_KEEP, SO_LIST, openItems } from '../src/scm/lib/delivery-board-sql';
import { fromArrays } from '../src/scm/lib/list-sql';
import { deliveryPlanningBoardHandler } from '../src/scm/routes/delivery-planning';
import { FIXED_NOW, fixtureTables, runBoard, type Caller } from '../src/scm/routes/delivery-planning.bands.fixture';
import type { Row } from '../src/scm/lib/fake-postgrest';
import { countPoolerBytes } from '@houzs-it/egress-tracking';
import { d1Compat } from '../src/db/d1-compat';
import { WORLD_DB_DDL, WORLD_DB_TABLES, deliveryBoardWorld, insertWorld } from './lib/delivery-board-world';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

type Order = { so_doc_no: string; row_type: string } & Record<string, unknown>;
type Body = { orders: Order[]; counts: Record<string, number>; band?: { page_count: number }; counts_by_region?: Record<string, Record<string, number>> } & Record<string, unknown>;
const old = before as unknown as Record<string, Body>;

const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
function instants(v: unknown): unknown {
  if (typeof v === 'string' && ISO_TS.test(v)) return new Date(v).toISOString();
  if (Array.isArray(v)) return v.map(instants);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, instants(x)]));
  return v;
}

const DDL = `
  DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF; END $$;
  CREATE SCHEMA IF NOT EXISTS scm;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'scm' AND viewname = 'mfg_sales_orders_with_payment_totals') THEN DROP VIEW scm.mfg_sales_orders_with_payment_totals CASCADE; END IF;
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'scm' AND tablename = 'mfg_sales_orders_with_payment_totals') THEN DROP TABLE scm.mfg_sales_orders_with_payment_totals CASCADE; END IF;
  END $$;
  DROP TABLE IF EXISTS scm.delivery_planning_regions, scm.state_delivery_regions, scm.warehouses, scm.mfg_sales_orders,
    scm.mfg_sales_order_items, scm.mfg_products, scm.delivery_orders, scm.delivery_order_items, scm.delivery_returns,
    scm.delivery_return_items, scm.trip_stops, scm.trips, scm.delivery_order_crew, scm.purchase_order_items,
    scm.purchase_orders, scm.lorries, scm.dp_orders, scm.dp_test_balances, scm.delivery_board_shadow_runs, public.sales_orders CASCADE;
  CREATE TABLE scm.delivery_planning_regions (id text PRIMARY KEY, code text, name text, sort_order integer, active boolean, company_id bigint);
  CREATE TABLE scm.state_delivery_regions (id serial PRIMARY KEY, state_key text, country text, region_id text);
  CREATE TABLE scm.warehouses (id text PRIMARY KEY, code text, name text);
  CREATE TABLE scm.mfg_sales_orders (
    doc_no text PRIMARY KEY, company_id bigint NOT NULL, debtor_code text, debtor_name text, phone text, branding text,
    status text NOT NULL, delivery_state text, agent text, salesperson_id text, venue text, customer_state text, customer_country text,
    customer_delivery_date date, customer_deliver_by_date date, sales_exemption_expiry date, amend_date_from_customer date, amended_delivery_date date,
    amend_reason text, amend_reason_from_customer text, processing_date date, so_date date, address1 text, address2 text, city text,
    postcode text, building_type text, local_total_sen integer, balance_sen integer, possession_date date, house_type text,
    replacement_disposal text, referral text, ref text, customer_so_no text, delivery_message_status text,
    disposal_request text, dp_remark text, note text, linked_ac_docno text
  );
  CREATE TABLE scm.mfg_sales_order_items (
    id text PRIMARY KEY, doc_no text NOT NULL, company_id bigint, item_group text, item_code text, stock_status text,
    cancelled boolean DEFAULT false, warehouse_id text, branding text, created_at timestamptz, line_no integer, qty integer
  );
  CREATE TABLE scm.mfg_products (code text, category text, branding text, company_id bigint);
  CREATE TABLE scm.delivery_orders (
    id text PRIMARY KEY, do_number text, so_doc_no text, company_id bigint, status text NOT NULL, driver_id text, driver_name text,
    vehicle text, delivery_state text, customer_delivery_date date, amended_delivery_date date, do_date date, delivered_at timestamptz, pod_r2_key text,
    pod_lat double precision, time_range text, time_confirmed boolean, arrival_at timestamptz, departure_at timestamptz,
    shipout_date date, customer_delivered_date date, eta_arriving_port date, delivery_substatus text,
    arrives_em_warehouse_date date, em_delivery_status text, consignment_no text, vessel_voyage text, etd_port_klang date,
    bs_delivery_date date, esb_remarks text, bs_remarks text, ctn text, em_delivered_date date, created_at timestamptz
  );
  CREATE TABLE scm.delivery_order_items (id text PRIMARY KEY, delivery_order_id text, so_item_id text, item_code text, qty integer);
  CREATE TABLE scm.delivery_returns (id text PRIMARY KEY, status text);
  CREATE TABLE scm.delivery_return_items (id text PRIMARY KEY, delivery_return_id text, do_item_id text, qty_returned integer);
  CREATE TABLE scm.trip_stops (id serial PRIMARY KEY, dp_no text, do_id text, trip_id text, stop_no integer, eta_offset_s integer, assr_case_id bigint, stop_type text);
  CREATE TABLE scm.trips (id text PRIMARY KEY, trip_no text, trip_date date, status text, driver_id text, helper_1_id text, helper_2_id text, lorry_id text);
  CREATE TABLE scm.lorries (id text PRIMARY KEY, plate text);
  CREATE TABLE scm.dp_orders (id bigint PRIMARY KEY, trip_id text);
  CREATE TABLE scm.delivery_order_crew (
    do_id text PRIMARY KEY, driver_1_id text, driver_2_id text, helper_1_id text, helper_2_id text, driver_1_name text,
    driver_1_ic text, driver_1_contact text, driver_2_name text, helper_1_name text, helper_2_name text, lorry_plate text
  );
  CREATE TABLE scm.purchase_order_items (id serial PRIMARY KEY, so_item_id text, purchase_order_id text, company_id bigint);
  CREATE TABLE scm.purchase_orders (id text PRIMARY KEY, po_number text, status text, company_id bigint);
  CREATE TABLE scm.dp_test_balances (doc_no text, balance_sen_live integer);
  CREATE VIEW scm.mfg_sales_orders_with_payment_totals AS SELECT doc_no, balance_sen_live FROM scm.dp_test_balances;
  CREATE TABLE public.sales_orders (doc_no text PRIMARY KEY, company_id bigint NOT NULL, expiry_date date, transfer_to text);
`;

/* fake-PostgREST table -> Postgres table; an object-valued key (an embed the fake
   needs, e.g. `parent`) is not a column. */
const PG_TABLE: Record<string, string> = {
  delivery_planning_regions: 'scm.delivery_planning_regions', state_delivery_regions: 'scm.state_delivery_regions',
  warehouses: 'scm.warehouses', mfg_sales_orders: 'scm.mfg_sales_orders', mfg_sales_order_items: 'scm.mfg_sales_order_items',
  mfg_products: 'scm.mfg_products', delivery_orders: 'scm.delivery_orders', delivery_order_items: 'scm.delivery_order_items',
  delivery_returns: 'scm.delivery_returns', delivery_return_items: 'scm.delivery_return_items', trip_stops: 'scm.trip_stops',
  trips: 'scm.trips', delivery_order_crew: 'scm.delivery_order_crew', purchase_order_items: 'scm.purchase_order_items',
  purchase_orders: 'scm.purchase_orders', mfg_sales_orders_with_payment_totals: 'scm.dp_test_balances', sales_orders: 'public.sales_orders',
};

async function seed(s: Sql, tables: Record<string, Row[]>): Promise<void> {
  await s.unsafe(`TRUNCATE ${[...new Set(Object.values(PG_TABLE))].join(', ')}, scm.dp_orders`);
  for (const [name, rows] of Object.entries(tables)) {
    const target = PG_TABLE[name];
    if (!target) continue; // read by the fake only (drivers, helpers, dp_orders)
    for (const r of rows) {
      const cols = Object.keys(r).filter((k) => r[k] === null || typeof r[k] !== 'object');
      await s.unsafe(`INSERT INTO ${target} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => r[k]) as never[]);
    }
  }
}

/* The fixture plus every dataset the fixture leaves empty. */
function richTables(): Record<string, Row[]> {
  const t = fixtureTables();
  const companyOf = new Map(t.mfg_sales_orders!.map((s) => [s.doc_no, s.company_id]));
  t.mfg_sales_order_items = t.mfg_sales_order_items!.map((i) => ({ ...i, company_id: companyOf.get(i.doc_no), warehouse_id: i.doc_no === 'SO-OPEN-1' ? 'wh-1' : null }));
  t.mfg_sales_order_items.push({ id: 'li-SO-OPEN-1-b', doc_no: 'SO-OPEN-1', company_id: 1, item_code: 'BED-9', item_group: 'BEDFRAME', qty: 2, cancelled: false, stock_status: 'READY', line_no: 2, created_at: '2026-01-01T00:00:00.000Z', warehouse_id: null, branding: null });
  t.delivery_planning_regions = [
    { id: 'r-kl', code: 'KL', name: 'KL/SEL', sort_order: 1, active: true, company_id: 1 },
    { id: 'r-n', code: 'NORTHERN', name: 'Northern', sort_order: 2, active: true, company_id: 1 },
  ];
  t.state_delivery_regions = [{ state_key: 'Selangor', country: 'Malaysia', region_id: 'r-kl' }, { state_key: 'Pulau Pinang', country: 'Malaysia', region_id: 'r-n' }];
  t.warehouses = [{ id: 'wh-1', code: ' KL1 ', name: 'KL Warehouse' }];
  t.mfg_products = [{ code: 'SOFA-1', category: 'sofa', branding: 'AKEMI', company_id: 1 }, { code: 'BED-9', category: 'BEDFRAME', branding: null, company_id: 1 }];
  /* Ready open orders already carry the Pending Schedule stamp the board writes on
     first sight (lib/pending-schedule-stays.ts): the served board stamps the fake
     PostgREST, not Postgres, so an unstamped world would differ only by that write. */
  const ready = (doc: string) => doc !== 'SO-OPEN-1' && doc !== 'SO-OPEN-2';
  t.mfg_sales_orders = t.mfg_sales_orders!.map((s) => ({
    ...s,
    ...(s.status === 'CONFIRMED' && ready(String(s.doc_no)) ? { delivery_state: 'PENDING_SCHEDULE' } : {}),
    ...(s.doc_no === 'SO-OPEN-1' ? { note: 'Call the guard house first', city: 'Ampang' } : {}),
    ...(s.doc_no === 'SO-OPEN-2' ? { linked_ac_docno: ' AC-7 ', customer_state: 'Pulau Pinang' } : {}),
  }));
  t.sales_orders = [{ doc_no: 'AC-7', company_id: 1, expiry_date: '2026-12-31' }];
  /* Timestamps in the form Postgres (and real PostgREST) answers, so the fake-served
     board and the SQL rebuild can be compared byte for byte in shadow mode. */
  const pgTs = (v: unknown) => (typeof v === 'string' ? new Date(v).toISOString().replace('.000Z', '+00:00') : v);
  t.delivery_orders = t.delivery_orders!.map((d) => ({ ...d, delivered_at: pgTs(d.delivered_at) }));
  // SO-OPEN-1: one bedframe delivered on a DO, one of those returned; a DRAFT DO that must not count.
  t.delivery_orders = [...t.delivery_orders!,
    { id: 'd-open1', do_number: 'DO-d-open1', so_doc_no: 'SO-OPEN-1', status: 'DELIVERED', driver_id: null, delivered_at: '2026-11-09T05:00:00+00:00', company_id: 1, created_at: '2026-02-01T00:00:00.000Z', pod_lat: 3.1415, time_confirmed: true },
    { id: 'd-open1-second', do_number: 'DO-d-open1-2', so_doc_no: 'SO-OPEN-1', status: 'CONFIRMED', driver_id: null, delivered_at: null, amended_delivery_date: '2026-11-20', company_id: 1, created_at: '2026-02-05T00:00:00.000Z' },
    { id: 'd-open1-draft', do_number: 'DO-draft', so_doc_no: 'SO-OPEN-1', status: 'DRAFT', driver_id: null, delivered_at: null, company_id: 1, created_at: '2026-03-01T00:00:00.000Z' },
  ];
  t.delivery_order_items = [
    { id: 'dl-1', delivery_order_id: 'd-open1', so_item_id: 'li-SO-OPEN-1-b', item_code: 'BED-9', qty: 2, parent: { status: 'DELIVERED' } },
    { id: 'dl-2', delivery_order_id: 'd-open1-draft', so_item_id: 'li-SO-OPEN-1', item_code: 'SOFA-1', qty: 1, parent: { status: 'DRAFT' } },
  ];
  t.delivery_returns = [{ id: 'ret-1', status: 'RECEIVED' }];
  t.delivery_return_items = [{ id: 'ri-1', delivery_return_id: 'ret-1', do_item_id: 'dl-1', qty_returned: 1, parent: { status: 'RECEIVED' } }];
  t.trip_stops = [{ dp_no: 'DP-77', do_id: 'd-open2', trip_id: 't-1', stop_no: 2, eta_offset_s: 600 }];
  t.trips = [{ id: 't-1', trip_no: 'TR-1', trip_date: '2026-11-12', status: 'PLANNED' }];
  t.purchase_order_items = [
    { so_item_id: 'li-SO-OPEN-1', purchase_order_id: 'po-10', company_id: 1 }, { so_item_id: 'li-SO-OPEN-1-b', purchase_order_id: 'po-9', company_id: 1 },
    { so_item_id: 'li-SO-OPEN-1', purchase_order_id: 'po-x', company_id: 1 },
  ];
  t.purchase_orders = [
    { id: 'po-10', po_number: 'PO-10', status: 'ISSUED', company_id: 1 }, { id: 'po-9', po_number: 'PO-9', status: 'DRAFT', company_id: 1 },
    { id: 'po-x', po_number: 'PO-1', status: 'CANCELLED', company_id: 1 },
  ];
  return t;
}

/* The band hashes predate so_note (null on every row of that world) and city (PR #6982). */
const withoutLaterFields = (b: Body) => ({ ...b, orders: b.orders.map((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'so_note' && k !== 'city'))) });

const warnings: string[] = [];
async function board(qs: string, source: string | null, caller: Caller = 'office', tables: Record<string, Row[]> = fixtureTables()): Promise<Body> {
  const r = await runBoard(deliveryPlanningBoardHandler, caller, qs, source, tables);
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
  return r.body as Body;
}

describePg('Delivery Planning board, SQL path on real Postgres', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
    client = postgres(url, { max: 1, onnotice: () => undefined, types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number) => String(x) } } });
    h.client = client;
    await client.unsafe(DDL);
    await client.unsafe(readFileSync(new URL('../src/db/migrations-pg/20261111T0200_scm_delivery_board_shadow_runs.sql', import.meta.url), 'utf8'));
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(FIXED_NOW);
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warnings.push(a.map(String).join(' ')); });
  });
  afterAll(async () => {
    vi.useRealTimers(); vi.restoreAllMocks();
    await client?.unsafe(`DROP TABLE IF EXISTS ${Object.values(WORLD_DB_TABLES).join(', ')} CASCADE`);
    await client?.end();
  });

  test('every recorded fixture case is identical (whole board, OPEN, region, driver, counts, bands)', async () => {
    await seed(client, fixtureTables());
    warnings.length = 0;
    expect(instants(await board('', 'sql'))).toEqual(instants(old.office_all));
    expect(instants(await board('?state=OPEN', 'sql'))).toEqual(instants(old.office_open));
    expect(instants(await board('?region=KL', 'sql'))).toEqual(instants(old.office_kl));
    expect(instants(await board('?region=ALL&state=ALL', 'sql', 'driver'))).toEqual(instants(old.driver_all));
    expect(instants(await board('?state=OPEN', 'sql', 'driver'))).toEqual(instants(old.driver_open));
    const counts = await board('?counts_only=1', 'sql');
    expect(counts.counts_by_region?.ALL).toEqual(old.office_all!.counts);
    expect(counts.counts_by_region?.KL).toEqual(old.office_kl!.counts);
    const union: Order[] = [];
    for (let band = 1; band <= 5; band += 1) {
      for (let page = 0, pages = 1; page < pages; page += 1) {
        const r = await board(`?band=${band}&page=${page}`, 'sql');
        union.push(...r.orders);
        pages = r.band?.page_count ?? 0;
      }
    }
    const byKey = (rows: Order[]) => Object.fromEntries(rows.map((o) => [`${o.row_type}:${o.row_key ?? o.so_doc_no}`, instants(o)]));
    expect(byKey(union)).toEqual(byKey(old.office_all!.orders));
    // The SQL statements ran: no request fell back to PostgREST.
    expect(warnings.filter((w) => w.includes('SQL'))).toEqual([]);
  });

  test('rich world: the SQL path builds the same SO rows as the PostgREST path', async () => {
    const tables = richTables();
    await seed(client, tables);
    warnings.length = 0;
    for (const [qs, caller] of [['', 'office'], ['?state=OPEN', 'office'], ['?band=1&page=0', 'office'], ['?region=NORTHERN', 'office'], ['?region=ALL&state=ALL', 'driver'],
      ['?counts_only=1', 'office'], ['?state=OPEN&region=NORTHERN', 'office'], ['?state=OPEN&band=1&page=0', 'office'], ['?state=OPEN', 'driver']] as Array<[string, Caller]>) {
      const rest = await board(qs, null, caller, richTables());
      const sql = await board(qs, 'sql', caller, richTables());
      expect(instants(sql), `${caller} ${qs}`).toEqual(instants(rest));
    }
    expect(warnings.filter((w) => w.includes('SQL'))).toEqual([]);
    // The rich data really reached the rows (a parity of empties would prove nothing).
    const open1 = (await board('', 'sql', 'office', tables)).orders.find((o) => o.so_doc_no === 'SO-OPEN-1')!;
    expect(open1).toMatchObject({ so_note: 'Call the guard house first', city: 'Ampang', delivered_qty: 2, remaining_qty: 2, po_locked: true, po_nos: ['PO-9', 'PO-10'], warehouse_code: 'KL1', branding: expect.any(String) });
    const open1Rows = (await board('', 'sql', 'office', tables)).orders.filter((o) => o.so_doc_no === 'SO-OPEN-1');
    expect(open1Rows.map((o) => [o.row_key, o.amended_delivery_date])).toEqual([['SO-OPEN-1', open1.amended_delivery_date], ['SO-OPEN-1#d-open1-second', '2026-11-20'], ['SO-OPEN-1#d-open1-draft', open1.amended_delivery_date], ['SO-OPEN-1#BALANCE', null]]);
    const open2 = (await board('', 'sql', 'office', tables)).orders.find((o) => o.so_doc_no === 'SO-OPEN-2')!;
    expect(open2).toMatchObject({ dp_no: 'DP-77', trip_no: 'TR-1', trip_stop_no: 2, ac_sales_exemption_expiry: '2026-12-31', region: 'NORTHERN' });
  });

  test('a driver and a lorry account: the own-jobs statement picks the same rows as the PostgREST path', async () => {
    const own = () => {
      const t = richTables();
      const dp = t.dp_orders![0]!;
      const trip = (id: string, over: Row): Row => ({ id, trip_no: id, trip_date: '2026-11-12', status: 'PLANNED', driver_id: null, helper_1_id: null, helper_2_id: null, lorry_id: null, ...over });
      t.drivers = [{ id: 'drv-1', user_id: 77, name: 'Ali' }, { id: 'drv-lorry', user_id: 88, name: 'VXX9' }];
      t.lorries = [{ id: 'l-9', plate: 'vxx-9' }];
      t.trips = [...t.trips!, trip('t-ali', { driver_id: 'drv-1' }), trip('t-plate', { driver_id: 'drv-x', lorry_id: 'l-9' })];
      t.trip_stops = [...t.trip_stops!, { do_id: null, trip_id: 't-ali', assr_case_id: 1, stop_type: 'DELIVERY' }];
      t.dp_orders = [{ ...dp, id: 5, trip_id: 't-ali' }, { ...dp, id: 6, trip_id: 't-plate' }, { ...dp, id: 7, trip_id: null }];
      t.delivery_order_crew = t.delivery_order_crew!.map((r) => (r.do_id === 'd-45' ? { ...r, lorry_plate: 'VXX 9' } : r));
      return t;
    };
    const tables = own();
    await seed(client, tables);
    await client.unsafe('INSERT INTO scm.lorries (id, plate) VALUES ($1, $2)', ['l-9', 'vxx-9'] as never[]);
    for (const d of tables.dp_orders!) await client.unsafe('INSERT INTO scm.dp_orders (id, trip_id) VALUES ($1, $2)', [d.id, d.trip_id] as never[]);
    warnings.length = 0;
    const seen: Record<string, string[]> = {};
    for (const caller of ['driver', 'lorry'] as const) {
      for (const qs of ['', '?band=1&page=0', '?band=3&page=0', '?band=5&page=0']) {
        const sql = await board(qs, 'sql', caller, own());
        expect(instants(sql), `${caller} ${qs}`).toEqual(instants(await board(qs, null, caller, own())));
        if (!qs) seen[caller] = sql.orders.map((o) => o.so_doc_no).sort();
      }
    }
    expect(seen).toEqual({ driver: ['ASSR-001#delivery', 'DP:5', 'SO-DEL-OLD', 'SO-OPEN-2'], lorry: ['DP:6', 'SO-DEL-45'] });
    expect(warnings.filter((w) => w.includes('SQL'))).toEqual([]);
  });

  test('countDeliveredOnly ($6): DELIVERED head rows carry only what the counts read; other rows and the flag-off read stay whole', async () => {
    await seed(client, fixtureTables());
    const head = async (flag: boolean) => {
      const wire = ((await client.unsafe(BOARD_HEAD_SQL, [null, null, null, null, null, flag, false] as never[]))[0] as { so: unknown[][] }).so;
      for (const r of wire) expect(r).toHaveLength(SO_LIST.length);
      return fromArrays<Record<string, unknown>>(SO_LIST, wire);
    };
    const narrow = await head(true);
    const whole = await head(false);
    expect(narrow.map((r) => r.doc_no)).toEqual(whole.map((r) => r.doc_no));
    const delivered = narrow.filter((r) => r.status === 'DELIVERED');
    expect(delivered.length).toBeGreaterThan(3);
    for (const r of delivered) {
      const w = whole.find((x) => x.doc_no === r.doc_no)!;
      for (const k of SO_LIST) expect([k, r[k]]).toEqual([k, DELIVERED_KEEP.has(k) ? w[k] : null]);
    }
    expect(whole.some((r) => r.debtor_name != null)).toBe(true);
    for (const r of narrow.filter((x) => x.status !== 'DELIVERED')) expect(r).toEqual(whole.find((w) => w.doc_no === r.doc_no));
  });

  test('shadow serves the old board and records a comparison with no differences', async () => {
    const tables = richTables();
    await seed(client, tables);
    const pending: Array<Promise<unknown>> = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => undefined, props: {} };
    const r = await runBoard(deliveryPlanningBoardHandler, 'office', '', 'shadow', richTables(), ctx);
    expect(r.status).toBe(200);
    expect(instants(r.body)).toEqual(instants(await board('', null, 'office', richTables())));
    await Promise.all(pending);
    const runs = await client<Array<{ compared: number; differing: number; error: string | null; diffs: unknown }>>`SELECT compared, differing, error, diffs FROM scm.delivery_board_shadow_runs ORDER BY id DESC LIMIT 1`;
    expect(runs[0]).toMatchObject({ differing: 0, error: null, diffs: [] });
    expect(runs[0]!.compared).toBeGreaterThan(10);
  });

  test('shadow records a real difference by doc number and field name only', async () => {
    const tables = richTables();
    await seed(client, tables);
    await client`UPDATE scm.mfg_sales_orders SET phone = '0199999999' WHERE doc_no = 'SO-OPEN-1'`; // Postgres now disagrees with the fake
    const pending: Array<Promise<unknown>> = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => undefined, props: {} };
    await runBoard(deliveryPlanningBoardHandler, 'office', '', 'shadow', richTables(), ctx);
    await Promise.all(pending);
    const [run] = await client<Array<{ differing: number; diffs: Array<{ doc_no: string; fields: string[] }> }>>`SELECT differing, diffs FROM scm.delivery_board_shadow_runs ORDER BY id DESC LIMIT 1`;
    expect(run).toMatchObject({ differing: 4, diffs: ['SO-OPEN-1', 'SO-OPEN-1#d-open1-second', 'SO-OPEN-1#d-open1-draft', 'SO-OPEN-1#BALANCE'].map((doc_no) => ({ doc_no, fields: ['phone'] })) });
    expect(JSON.stringify(run!.diffs)).not.toContain('0199999999');
  });
  /* The five band reads the desktop board fires on every reload, on a production-size
     world, with every Postgres result counted (@houzs-it/egress-tracking). The ceiling is the
     whole point: BAND_BYTES is what the five reads together are allowed to pull. BAND_BODY
     is the sha256 of each band's answer as it stood before the cut, so a byte saved that
     changes one field of the board fails here instead of reaching the board. */
  const BAND_BYTES = 3_950_000;
  const BAND_BODY: Record<number, string> = {
    1: '6546ad1b8a44a58193f85242630653c5b3c670a9d7678f719a16045d80bff6e6', // owner 2026-12-22: one row per delivery order, plus Balance, undated until its own date is set
    2: 'ddc2de9a0e799ea8544f34aca17c57c32c273464fe4b3f35f968aa9f9ac08b7a', // owner 2026-12-22: one row per delivery order, plus Balance, undated until its own date is set
    3: '5060f0b8720bc929874794f658aa377d4ad49dbac58f9d9a98a4d67c3eec52cd', // owner 2026-12-22: one row per delivery order, plus Balance, undated until its own date is set
    4: '818f989ebd023406c1fd29472db50229d066ba313c2e4976980b176322bae8d8', // owner 2026-12-22: one row per delivery order, plus Balance, undated until its own date is set
    5: '643f61410cd76a3d62a1e30acd956880b75d575874b135cfe99f8a9ce56dc471', // owner 2026-12-22: one row per delivery order, plus Balance, undated until its own date is set
  };

  test.each([
    ['no statistics yet', ''],
    ['fresh statistics', 'ANALYZE'],
  ])('the five band reads on a production-size board: one budget for all five, each answer unchanged (%s)', async (_plan, statistics) => {
    await seed(client, {});
    await client.unsafe(WORLD_DB_DDL);
    await insertWorld(client, { ...PG_TABLE, ...WORLD_DB_TABLES }, deliveryBoardWorld());
    if (statistics) await client.unsafe(statistics);
    const counted = countPoolerBytes(client);
    const db = d1Compat(() => counted);
    const byTable = new Map<string, number>();
    const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      const line = m as { msg?: string; table?: string; bytes?: number };
      if (line?.msg === 'pooler-bytes') byTable.set(line.table!, (byTable.get(line.table!) ?? 0) + line.bytes!);
    });
    warnings.length = 0;
    h.client = counted;
    const bodies: Record<number, Body> = {};
    try {
      for (let band = 1; band <= 5; band += 1) {
        const r = await runBoard(deliveryPlanningBoardHandler, 'office', `?band=${band}&page=0`, 'sql', deliveryBoardWorld(), undefined, db);
        expect([band, r.status]).toEqual([band, 200]);
        bodies[band] = r.body as Body;
      }
    } finally {
      log.mockRestore();
      h.client = client;
    }
    const total = [...byTable.values()].reduce((a, b) => a + b, 0);
    const perTable = [...byTable.entries()].sort((a, b) => b[1] - a[1]).map(([t, b]) => `${t} ${Math.round(b / 1000)} kB`);
    expect(warnings.filter((w) => w.includes('SQL'))).toEqual([]);
    const got = Object.fromEntries(Object.entries(bodies).map(([band, body]) =>
      [band, createHash('sha256').update(JSON.stringify(instants(withoutLaterFields(body)))).digest('hex')]));
    const fairRefs = Object.values(bodies).flatMap((body) => body.orders.filter((o) => o.row_type === 'project').map((o) => String(o.ref)));
    expect(fairRefs.length).toBeGreaterThan(0);
    expect(fairRefs.filter((ref) => ref.endsWith('0'))).toEqual([]);
    expect(got).toEqual(BAND_BODY);
    expect(total, `${Math.round(total / 1000)} kB: ${perTable.join(', ')}`).toBeLessThanOrEqual(BAND_BYTES);
  }, 300_000);

  test('packed reads: a production-size board is unchanged, from under half the query bytes', async () => {
    await client.unsafe('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions');
    await seed(client, {});
    await client.unsafe(WORLD_DB_DDL);
    await insertWorld(client, { ...PG_TABLE, ...WORLD_DB_TABLES }, deliveryBoardWorld());
    const counted = countPoolerBytes(client);
    const db = d1Compat(() => counted);
    let bytes = 0;
    const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      const line = m as { msg?: string; table?: string; bytes?: number };
      if (line?.msg === 'pooler-bytes') bytes += line.bytes!;
    });
    const read = async (qs: string, packed: 'on' | 'off') => {
      bytes = 0;
      const r = await runBoard(deliveryPlanningBoardHandler, 'office', qs, 'sql', deliveryBoardWorld(), undefined, db, { DB_PACKED: packed });
      expect([qs, packed, r.status]).toEqual([qs, packed, 200]);
      return { body: instants(r.body), bytes };
    };
    warnings.length = 0;
    h.client = counted;
    const sizes: Array<[string, number, number]> = [];
    try {
      for (const qs of ['?band=1&page=0', '?band=3&page=0', '?counts_only=1', '?state=OPEN']) {
        const plain = await read(qs, 'off');
        const packed = await read(qs, 'on');
        expect(packed.body, qs).toEqual(plain.body);
        sizes.push([qs, plain.bytes, packed.bytes]);
      }
    } finally {
      log.mockRestore();
      h.client = client;
    }
    expect(warnings).toEqual([]);
    for (const [qs, plain, packed] of sizes) expect(packed, qs).toBeLessThan(plain / 2);
  }, 300_000);

  describe('the DO lines linked to an SO line, on a production-size board', () => {
    const world = deliveryBoardWorld();
    const soLines = new Map(world.mfg_sales_order_items!.filter((i) => !i.cancelled).map((i) => [i.id, i]));
    const statusOf = new Map(world.delivery_orders!.map((d) => [d.id, d.status]));
    const returned = new Set(world.delivery_return_items!.map((r) => r.do_item_id));
    const wanted = world.delivery_order_items!.filter((l) => soLines.has(l.so_item_id))
      .map((l) => [returned.has(l.id) ? l.id : null, l.so_item_id, l.qty, statusOf.get(l.delivery_order_id) ?? null, statusOf.has(l.delivery_order_id)]);
    const args = (display: boolean) => [JSON.stringify(world.mfg_sales_orders!.map((o) => o.doc_no)), display, 'open', null, '[]', '[]', null] as never[];
    const sorted = (rows: unknown[][]) => rows.map((r) => JSON.stringify(r)).sort();

    beforeAll(async () => {
      await seed(client, {});
      await client.unsafe(WORLD_DB_DDL);
      await insertWorld(client, { ...PG_TABLE, ...WORLD_DB_TABLES }, world);
      await client.unsafe('ANALYZE');
    }, 120_000);

    test('the whole board and the counts name the same SO line for every DO line', async () => {
      type Wire = { items: unknown[][]; linked: unknown[][]; item_codes: string[]; warehouse_ids: string[] };
      const ids = (await client<Array<{ id: string }>>`SELECT id FROM scm.mfg_sales_order_items WHERE cancelled = false ORDER BY doc_no, line_no ASC NULLS LAST, created_at, id`).map((r) => r.id);
      const docs = JSON.parse(args(true)[0]!) as string[];
      expect(wanted.length).toBeGreaterThan(1000);
      for (const display of [true, false]) {
        const wire = (await client.unsafe(BOARD_DATA_SQL, args(display)))[0] as Wire;
        expect(wire.items).toHaveLength(ids.length);
        const idOf = new Map(wire.items.map((row, i) => [String(row[0]), ids[i]!]));
        expect(idOf.size).toBe(ids.length);
        expect(sorted(wire.linked.map(([id, line, ...rest]) => [id, idOf.get(String(line)), ...rest])), `display ${display}`).toEqual(sorted(wanted));
        const lines = openItems(fromArrays(['n', 'doc_at', 'item_group', 'code_at', 'stock_status', 'qty', 'warehouse_at', 'branding'], wire.items), docs, wire.item_codes, wire.warehouse_ids);
        expect(lines).toHaveLength(soLines.size);
        for (const l of lines) {
          const w = soLines.get(idOf.get(l.id)!)!;
          const shown = display ? { warehouse_id: w.warehouse_id ?? null, branding: w.branding ?? null } : { warehouse_id: null, branding: null };
          expect(l).toEqual({ id: l.id, doc_no: w.doc_no, item_group: w.item_group ?? null, item_code: w.item_code ?? null, stock_status: w.stock_status ?? null, qty: w.qty, ...shown });
        }
      }
    });

    test('neither reads the SO lines again for each DO line', async () => {
      type Plan = { 'Node Type': string; 'CTE Name'?: string; 'Actual Loops': number; Plans?: Plan[] };
      const scans = (n: Plan): number[] => [...(n['CTE Name'] === 'items' ? [n['Actual Loops']] : []), ...(n.Plans ?? []).flatMap(scans)];
      for (const display of [true, false]) {
        const [row] = await client.unsafe(`EXPLAIN (ANALYZE, FORMAT JSON) ${BOARD_DATA_SQL}`, args(display)) as unknown as Array<{ 'QUERY PLAN': Array<{ Plan: Plan }> }>;
        const loops = scans(row!['QUERY PLAN'][0]!.Plan);
        expect(loops.length).toBeGreaterThan(0);
        expect(Math.max(...loops), `display ${display}`).toBe(1);
      }
    });
  });

  test('counts_only on a production-size board: the same counts as the board, from at most 680 kB of query results', async () => {
    await seed(client, {});
    await client.unsafe(WORLD_DB_DDL);
    await insertWorld(client, { ...PG_TABLE, ...WORLD_DB_TABLES }, deliveryBoardWorld());
    const counted = countPoolerBytes(client);
    const db = d1Compat(() => counted);
    const bytes: number[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((m: unknown) => { if ((m as { msg?: string })?.msg === 'pooler-bytes') bytes.push((m as { bytes: number }).bytes); });
    warnings.length = 0;
    h.client = counted;
    let r: Awaited<ReturnType<typeof runBoard>>;
    try {
      r = await runBoard(deliveryPlanningBoardHandler, 'office', '?counts_only=1', 'sql', deliveryBoardWorld(), undefined, db);
    } finally {
      log.mockRestore();
      h.client = client;
    }
    expect(r.status).toBe(200);
    expect(warnings).toEqual([]);
    const byRegion = (r.body as Body).counts_by_region!;
    /* The service-case leg rule needs sub_status to count a pickup (PR #6941). */
    expect(byRegion.ALL).toEqual({ ALL: 4062, PENDING_DELIVERY: 360, PENDING_SCHEDULE: 1069, OVERDUE: 161, DELIVERED: 2472 }); // #6649: a Service Case leg is never Overdue; #6655: confirmed fairs only, from the week before; 301 more rows from one row per delivery order, 133 undated Balance rows in Pending Schedule (owner 2026-12-22)
    for (const region of Object.keys(byRegion)) {
      const full = await runBoard(deliveryPlanningBoardHandler, 'office', region === 'ALL' ? '' : `?region=${region}`, 'sql', deliveryBoardWorld(), undefined, db);
      expect([region, byRegion[region]]).toEqual([region, (full.body as Body).counts]);
    }
    expect(bytes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(680_000);
  }, 120_000);
});
