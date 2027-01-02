/* The list of deliveries nobody pressed Delivered on is one SQL read
   (lib/unpressed-deliveries.ts). This runs it on real Postgres through the same
   D1 shim production uses: which deliveries may be on the list, the dates coming
   back as plain text, and the fleet names found through shared tables. The
   due-day rule on top of it is tested in unpressed-deliveries.test.ts. */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { d1Compat } from '../src/db/d1-compat';
import { overdue, UNPRESSED_DELIVERIES_SQL, type UnpressedDb, type UnpressedRow } from '../src/scm/lib/unpressed-deliveries';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
type Row = Record<string, unknown>;

const DDL = `
  CREATE SCHEMA IF NOT EXISTS scm;
  DROP TABLE IF EXISTS scm.delivery_issues, scm.delivery_order_crew, scm.delivery_orders, scm.mfg_sales_orders,
    scm.drivers, scm.lorries, scm.threepl_companies CASCADE;
  CREATE TABLE scm.threepl_companies (id uuid PRIMARY KEY, name text NOT NULL);
  CREATE TABLE scm.lorries (id uuid PRIMARY KEY, plate text NOT NULL, threepl_company_id uuid, is_internal boolean NOT NULL DEFAULT false);
  CREATE TABLE scm.drivers (id uuid PRIMARY KEY, name text NOT NULL, threepl_company_id uuid);
  CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint NOT NULL, amended_delivery_date date);
  CREATE TABLE scm.delivery_orders (
    id uuid PRIMARY KEY, do_number text NOT NULL, so_doc_no text, debtor_name text, status text NOT NULL, local_total_sen integer,
    do_date date, customer_delivery_date date, amended_delivery_date date, customer_state text, customer_country text,
    salesperson_id uuid, driver_id uuid, driver_name text, company_id bigint NOT NULL
  );
  CREATE TABLE scm.delivery_order_crew (do_id uuid PRIMARY KEY, driver_1_id uuid, driver_1_name text, lorry_id uuid, lorry_plate text);
  CREATE TABLE scm.delivery_issues (id uuid PRIMARY KEY, delivery_order_id uuid, holds_invoice boolean NOT NULL, resolution text);
`;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REP = uuid(900);
const [CARRIER, HAULIER] = [uuid(801), uuid(802)];
const [THEIR_LORRY, OWN_LORRY] = [uuid(701), uuid(702)];
const [DRIVER, HAULIER_DRIVER] = [uuid(601), uuid(602)];

const order = (n: number, over: Row = {}): Row => ({
  id: uuid(n), do_number: `DO-${n}`, so_doc_no: `SO-${n}`, debtor_name: 'Buyer', status: 'LOADED', local_total_sen: 120000,
  do_date: '2026-12-27', customer_delivery_date: '2026-12-29', amended_delivery_date: null, customer_state: 'Selangor', customer_country: 'Malaysia',
  salesperson_id: REP, driver_id: null, driver_name: null, company_id: 1, ...over,
});

const WORLD: Array<[string, Row[]]> = [
  ['threepl_companies', [{ id: CARRIER, name: 'Carrier One' }, { id: HAULIER, name: 'Haulier Two' }]],
  ['lorries', [
    { id: THEIR_LORRY, plate: 'AAA1', threepl_company_id: CARRIER, is_internal: false },
    { id: OWN_LORRY, plate: 'BBB2', threepl_company_id: null, is_internal: true },
  ]],
  ['drivers', [{ id: DRIVER, name: 'Driver One', threepl_company_id: null }, { id: HAULIER_DRIVER, name: 'Driver Two', threepl_company_id: HAULIER }]],
  ['mfg_sales_orders', [
    { doc_no: 'SO-5', company_id: 1, amended_delivery_date: '2026-12-30' },
    { doc_no: 'SO-6', company_id: 2, amended_delivery_date: '2026-12-30' },
  ]],
  ['delivery_orders', [
    order(1), order(2, { status: 'DISPATCHED' }), order(3, { status: 'IN_TRANSIT' }),
    order(4, { do_date: '2026-12-20', customer_delivery_date: '2026-12-21' }),
    order(5, { do_date: '2026-11-20', customer_delivery_date: '2026-11-25' }),
    order(6, { do_date: '2026-11-20', customer_delivery_date: '2026-11-25' }),
    order(7, { do_date: '2026-11-20', customer_delivery_date: '2026-11-25', amended_delivery_date: '2026-12-28' }),
    ...['DRAFT', 'SIGNED', 'DELIVERED', 'INVOICED', 'CANCELLED'].map((status, i) => order(20 + i, { status })),
    order(30, { company_id: 2 }),
    order(40), order(41), order(42),
    order(50, { driver_id: HAULIER_DRIVER }), order(51, { driver_name: ' Casual Driver ' }), order(52),
  ]],
  ['delivery_issues', [
    { id: uuid(401), delivery_order_id: uuid(40), holds_invoice: true, resolution: null },
    { id: uuid(402), delivery_order_id: uuid(41), holds_invoice: true, resolution: 'rescheduled' },
    { id: uuid(403), delivery_order_id: uuid(42), holds_invoice: false, resolution: null },
  ]],
  ['delivery_order_crew', [
    { do_id: uuid(1), driver_1_id: DRIVER, driver_1_name: 'Driver One', lorry_id: THEIR_LORRY, lorry_plate: 'aaa 1' },
    { do_id: uuid(2), driver_1_id: DRIVER, driver_1_name: ' ', lorry_id: OWN_LORRY, lorry_plate: null },
    { do_id: uuid(52), driver_1_id: null, driver_1_name: null, lorry_id: null, lorry_plate: ' CCC3 ' },
  ]],
];

describePg('deliveries nobody pressed Delivered on (real Postgres, through the D1 shim)', () => {
  let client: Sql;
  let rows: UnpressedRow[];
  const read = async (company: number, from = '2026-12-26') => {
    const db = d1Compat(() => client) as unknown as UnpressedDb;
    return (await db.prepare(UNPRESSED_DELIVERIES_SQL).bind(String(company), from).all<UnpressedRow>()).results ?? [];
  };
  const numbers = (list: UnpressedRow[]) => list.map((r) => Number(r.do_number!.slice(3))).sort((a, b) => a - b);

  beforeAll(async () => {
    client = postgres(url, { max: 1, onnotice: () => {} });
    await client.unsafe(DDL);
    for (const [table, list] of WORLD) {
      for (const r of list) {
        const cols = Object.keys(r);
        await client.unsafe(`INSERT INTO scm.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => r[k]) as never[]);
      }
    }
    rows = await read(1);
  });
  afterAll(async () => { await client?.end(); });

  test('the company\'s deliveries on the way, one line each, with any date since the start day', () => {
    expect(numbers(rows)).toEqual([1, 2, 3, 5, 7, 41, 42, 50, 51, 52]);
  });

  test('the other company reads only its own', async () => {
    expect(numbers(await read(2))).toEqual([30]);
  });

  test('dates are plain text, so the due-day rule reads them as they are', () => {
    expect(rows.find((r) => r.do_number === 'DO-1')).toEqual({
      id: uuid(1), do_number: 'DO-1', so_doc_no: 'SO-1', debtor_name: 'Buyer', status: 'LOADED', local_total_sen: 120000,
      do_date: '2026-12-27', customer_delivery_date: '2026-12-29', amended_delivery_date: null, so_amended_delivery_date: null,
      customer_state: 'Selangor', customer_country: 'Malaysia', salesperson_id: REP,
      driver: 'Driver One', plate: 'AAA1', own_lorry: false, transporter: 'Carrier One',
    });
    expect(rows.find((r) => r.do_number === 'DO-5')!.so_amended_delivery_date).toBe('2026-12-30');
    const list = overdue(rows, { from: '2026-12-26', today: '2026-12-30', salespersonIds: null });
    expect(list[0]).toMatchObject({ doNumber: 'DO-7', dueDay: '2026-12-28' });
    expect(list.map((r) => r.doNumber)).not.toContain('DO-5');
  });

  test('who was to deliver: the crew first, else what the delivery order names', () => {
    const who = (n: number) => {
      const r = rows.find((x) => x.do_number === `DO-${n}`)!;
      return [r.driver, r.plate, r.own_lorry, r.transporter];
    };
    expect(who(2)).toEqual(['Driver One', 'BBB2', true, null]);
    expect(who(3)).toEqual([null, null, null, null]);
    expect(who(50)).toEqual(['Driver Two', null, null, 'Haulier Two']);
    expect(who(51)).toEqual(['Casual Driver', null, null, null]);
    expect(who(52)).toEqual([null, 'CCC3', null, null]);
  });
});
