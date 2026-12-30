import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { stockTxOver } from '../src/scm/lib/stock-post-tx';
import { createPostageDrafts, type PostageDraftDeps } from '../src/scm/lib/tms-postage-drafts';
import type { PostageParcel } from '../src/scm/lib/tms-postage-drafts-parse';
import { postageDraftId, repeatedPostageDrafts } from '../src/scm/lib/tms-postage-repeat';
import { autocommitClient } from './lib/autocommit-client';
import { applyDocNoCounterMigration, assertDisposableTestDatabase, postgrestOver } from './lib/doc-no-fixture';

/** Contract endpoint 4 on real Postgres: every parcel or none, and one set of DOs per Idempotency-Key. */
const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = id(901);
const KEY = id(5000);
const parcel = (...lines: Array<[number, number]>): PostageParcel => ({ warehouseId: WH, addressSoNumber: null, lines: lines.map(([n, qty]) => ({ soItemId: id(n), qty })) });

let sql: Sql;

function deps(idempotencyKey: string): PostageDraftDeps {
  const client = autocommitClient(sql);
  const company = { select: () => company, eq: () => company, maybeSingle: async () => ({ data: { code: 'HOUZS' }, error: null }) };
  const sb = { from: client.from, rpc: postgrestOver(sql).rpc, schema: () => ({ from: () => company }) } as unknown as PostageDraftDeps['sb'];
  return {
    sb, runTx: stockTxOver(sql), companyId: 1, actor: 'TMS (user-7)', idempotencyKey,
    rules: {
      checkStock: async () => [],
      resolveCommitments: async () => new Map(),
      loadSoHeader: async (_sb, docNo) => ({ head: ((await sql`SELECT * FROM scm.mfg_sales_orders WHERE doc_no = ${docNo}`)[0] as Record<string, unknown>) ?? null, error: null }),
    },
  };
}
const counts = async () => (await sql`SELECT (SELECT count(*)::int FROM scm.delivery_orders) AS dos, (SELECT count(*)::int FROM scm.delivery_order_items) AS lines, (SELECT count(*)::int FROM scm.entity_audit_log) AS history`)[0];

const TEXT_HEADER = ['do_number', 'so_doc_no', 'debtor_code', 'debtor_name', 'address1', 'address2', 'city', 'state', 'customer_state', 'customer_country', 'postcode', 'phone', 'email', 'building_type',
  'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship', 'agent', 'customer_type', 'branding', 'venue', 'ref', 'sales_location', 'currency', 'note'];
const SUMS = ['mattress_sofa_sen', 'bedframe_sen', 'accessories_sen', 'others_sen', 'service_sen', 'mattress_sofa_cost_sen', 'bedframe_cost_sen', 'accessories_cost_sen', 'others_cost_sen', 'service_cost_sen',
  'local_total_sen', 'total_cost_sen', 'total_margin_sen', 'margin_pct_basis', 'line_count'];
const LINE_NUMBERS = ['line_no', 'qty', 'm3_milli', 'unit_price_sen', 'discount_sen', 'line_total_sen', 'unit_cost_sen', 'line_cost_sen', 'line_margin_sen', 'gap_inches', 'divan_height_inches', 'divan_price_sen',
  'leg_height_inches', 'leg_price_sen', 'special_order_price_sen'];
const SO_TEXT = ['agent', 'address1', 'address2', 'address3', 'address4', 'city', 'customer_state', 'postcode', 'phone', 'debtor_code', 'debtor_name', 'currency'];
const cols = (names: string[], type: string) => names.map((n) => `${n} ${type}`).join(', ');

describePg('createPostageDrafts on Postgres', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, {
      max: 4, prepare: false, fetch_types: false, onnotice: () => {},
      types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number | string) => String(x) } },
    });
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DROP TABLE IF EXISTS scm.delivery_order_items, scm.delivery_orders, scm.mfg_sales_order_items, scm.mfg_sales_orders, scm.so_amendments, scm.warehouses, scm.delivery_return_items, scm.delivery_returns, scm.consignment_delivery_order_items, scm.mfg_products, scm.entity_audit_log, scm.doc_number_counters CASCADE;
      DROP TYPE IF EXISTS scm.delivery_type CASCADE;
      CREATE TYPE scm.delivery_type AS ENUM ('LORRY', 'POSTAGE');
      CREATE TABLE scm.warehouses (id uuid PRIMARY KEY, code text, name text, type text, company_id bigint, is_default boolean, is_loan boolean DEFAULT false);
      CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint, status text, on_hold boolean DEFAULT false, customer_delivery_date date, amended_delivery_date date, version integer NOT NULL DEFAULT 1, postage_converted_at timestamptz DEFAULT now(), postage_address jsonb, postage_address_status text, ${cols(SO_TEXT, 'text')});
      CREATE TABLE scm.so_amendments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), so_doc_no text, company_id bigint, status text, header_changes jsonb);
      CREATE TABLE scm.mfg_sales_order_items (
        id uuid PRIMARY KEY, doc_no text, company_id bigint, warehouse_id uuid, cancelled boolean DEFAULT false, item_code text, item_group text, stock_status text DEFAULT 'READY', description text, description2 text, uom text,
        variants jsonb, custom_specials jsonb, line_suffix text, photo_urls text[] DEFAULT '{}', allocated_batch_no text, created_at timestamptz DEFAULT now(), ${cols(LINE_NUMBERS, 'integer DEFAULT 0')});
      CREATE TABLE scm.delivery_orders (
        id uuid PRIMARY KEY, company_id bigint NOT NULL, delivery_type scm.delivery_type NOT NULL, status text NOT NULL, is_dropship boolean, warehouse_id uuid, do_date date, expected_delivery_at date,
        customer_delivery_date date, salesperson_id uuid, venue_id uuid, created_by uuid NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz, courier_code text, courier_order_ref text, courier_tracking_no text,
        ${cols(TEXT_HEADER, 'text')}, ${cols(SUMS, 'bigint DEFAULT 0')}, UNIQUE (do_number));
      CREATE TABLE scm.delivery_order_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_order_id uuid NOT NULL REFERENCES scm.delivery_orders(id), company_id bigint NOT NULL, so_item_id uuid, photo_urls text[] NOT NULL,
        item_code text CHECK (item_code <> 'BOOM'), item_group text, description text, description2 text, uom text, variants jsonb, custom_specials jsonb, line_suffix text, line_delivery_date date,
        committed_po_batch_no text, committed_variant_key text, committed_batch_strict boolean, created_at timestamptz DEFAULT now(), ${cols(LINE_NUMBERS, 'integer')});
      CREATE TABLE scm.consignment_delivery_order_items (id uuid PRIMARY KEY, so_item_id uuid, item_code text, qty integer, consignment_delivery_order_id uuid);
      CREATE TABLE scm.mfg_products (code text, category text, company_id bigint);
      CREATE TABLE scm.delivery_returns (id uuid PRIMARY KEY, status text);
      CREATE TABLE scm.delivery_return_items (id uuid PRIMARY KEY, do_item_id uuid, delivery_return_id uuid, qty_returned integer);
      CREATE TABLE scm.entity_audit_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity_type text, entity_id text, entity_doc_no text, company_id bigint, action text, actor_id uuid, actor_name_snapshot text, field_changes jsonb,
        status_snapshot text, source text, note text, session_id text, ip text, user_agent text, created_at timestamptz DEFAULT now());`).simple();
    await applyDocNoCounterMigration(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP TABLE IF EXISTS scm.delivery_order_items, scm.delivery_orders, scm.mfg_sales_order_items, scm.mfg_sales_orders, scm.so_amendments, scm.warehouses, scm.delivery_return_items, scm.delivery_returns, scm.consignment_delivery_order_items, scm.mfg_products, scm.entity_audit_log CASCADE; DROP TYPE IF EXISTS scm.delivery_type CASCADE`).simple();
    await sql.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await sql.unsafe('TRUNCATE scm.delivery_order_items, scm.delivery_orders, scm.mfg_sales_order_items, scm.mfg_sales_orders, scm.so_amendments, scm.warehouses, scm.entity_audit_log').simple();
    await sql`INSERT INTO scm.warehouses (id, code, company_id, is_default) VALUES (${WH}, 'KL', 1, true)`;
    await sql`INSERT INTO scm.mfg_sales_orders (doc_no, company_id, status, debtor_code, debtor_name, address1, phone, postcode) VALUES ('SO-1', 1, 'CONFIRMED', 'C-1', 'Tan', '12 Jalan ABC', '0123456789', '40000'), ('SO-2', 1, 'CONFIRMED', 'C-1', 'Tan', '12 Jln ABC', '0123456789', '40100')`;
    for (const [n, code] of [[1, 'CHAIR-1'], [2, 'CHAIR-2'], [3, 'BOOM']] as const) {
      await sql`INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id, warehouse_id, item_code, item_group, description, line_no, qty, unit_price_sen) VALUES (${id(n)}, 'SO-1', 1, ${WH}, ${code}, 'accessory', ${code}, ${n}, 5, 1000)`;
    }
  });

  test('two parcels: two DRAFT postage DOs with their lines, totals and history', async () => {
    const r = await createPostageDrafts(deps(KEY), [parcel([1, 2]), parcel([2, 1])]);
    expect(r).toMatchObject({ ok: true });
    expect(await counts()).toEqual({ dos: 2, lines: 2, history: 2 });
    const dos = await sql`SELECT id, status, delivery_type, local_total_sen, line_count FROM scm.delivery_orders ORDER BY do_number`;
    expect(dos.map((d) => ({ ...d }))).toEqual([
      { id: await postageDraftId(1, KEY, 0), status: 'DRAFT', delivery_type: 'POSTAGE', local_total_sen: 2000, line_count: 1 },
      { id: await postageDraftId(1, KEY, 1), status: 'DRAFT', delivery_type: 'POSTAGE', local_total_sen: 1000, line_count: 1 },
    ]);
  });

  test('an address change still waiting for approval stops the parcel, an applied one does not', async () => {
    await sql`INSERT INTO scm.so_amendments (so_doc_no, company_id, status, header_changes) VALUES ('SO-1', 1, 'REQUESTED', ${sql.json({ postcode: '81300' })})`;
    expect(await createPostageDrafts(deps(KEY), [parcel([1, 1])])).toMatchObject({ ok: false, status: 409, body: { error: 'so_not_deliverable' } });
    expect(await counts()).toEqual({ dos: 0, lines: 0, history: 0 });
    await sql`UPDATE scm.so_amendments SET status = 'SO_APPROVED'`;
    expect(await createPostageDrafts(deps(KEY), [parcel([1, 1])])).toMatchObject({ ok: true });
  });

  test('the parcel address staff typed is read from the column and written on the DO', async () => {
    await sql`UPDATE scm.mfg_sales_orders SET postage_address = ${sql.json({ address1: '9 Jalan XYZ', address2: null, city: 'Kulai', postcode: '81000', state: 'Johor', country: 'Malaysia' })} WHERE doc_no = 'SO-1'`;
    expect(await createPostageDrafts(deps(KEY), [parcel([1, 1])])).toMatchObject({ ok: true });
    const [made] = await sql`SELECT address1, city, postcode, customer_state FROM scm.delivery_orders`;
    expect({ ...made }).toEqual({ address1: '9 Jalan XYZ', city: 'Kulai', postcode: '81000', customer_state: 'Johor' });
  });

  test('the database refuses the second parcel\'s line: the first parcel\'s DO is gone too', async () => {
    expect(await createPostageDrafts(deps(KEY), [parcel([1, 1]), parcel([3, 1])])).toMatchObject({ ok: false, status: 503, body: { error: 'not_created' } });
    expect(await counts()).toEqual({ dos: 0, lines: 0, history: 0 });
  });

  test('the same key twice at the same moment: one set of DOs, the same answer to both', async () => {
    const [a, b] = await Promise.all([createPostageDrafts(deps(KEY), [parcel([1, 1])]), createPostageDrafts(deps(KEY), [parcel([1, 1])])]);
    expect(a.ok).toBe(true);
    expect(b).toEqual(a);
    expect(await counts()).toEqual({ dos: 1, lines: 1, history: 1 });
  });

  test('two keys at the same moment for the same goods: one DO, the other request is told which draft has them', async () => {
    const both = await Promise.all([6001, 6002].map((n) => createPostageDrafts(deps(id(n)), [parcel([1, 5])])));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const made = await sql`SELECT do_number FROM scm.delivery_orders`;
    expect(made).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toMatchObject({ status: 409, body: { error: 'already_on_draft', soItemId: id(1), drafts: [{ doNumber: made[0]!.do_number, deliveryType: 'POSTAGE', qty: 5 }] } });
  });

  test('a lorry DO confirmed after the first check: the check under the lock sees it, nothing is written', async () => {
    const d = deps(id(6003));
    const loadSoHeader = d.rules.loadSoHeader;
    d.rules = {
      ...d.rules,
      loadSoHeader: async (...args) => {
        await sql`INSERT INTO scm.delivery_orders (id, company_id, delivery_type, status, do_number, created_by) VALUES (${id(700)}, 1, 'LORRY', 'CONFIRMED', 'HC-DO-LORRY', ${id(1)})`;
        await sql`INSERT INTO scm.delivery_order_items (delivery_order_id, company_id, so_item_id, item_code, qty, photo_urls) VALUES (${id(700)}, 1, ${id(1)}, 'CHAIR-1', 4, '{}')`;
        return loadSoHeader(...args);
      },
    };
    expect(await createPostageDrafts(d, [parcel([1, 5])])).toMatchObject({ status: 409, body: { error: 'over_remaining', message: 'CHAIR-1 on SO-1: 5 asked, 1 left to deliver' } });
    expect(await sql`SELECT do_number FROM scm.delivery_orders`).toEqual([{ do_number: 'HC-DO-LORRY' }]);
  });

  test('another address under the same key: the draft is changed; with a courier order it is refused and stays', async () => {
    await sql`INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id, warehouse_id, item_code, item_group, line_no, qty) VALUES (${id(4)}, 'SO-2', 1, ${WH}, 'CHAIR-4', 'accessory', 1, 5)`;
    const choose = (addressSoNumber: string) => [{ ...parcel([1, 1], [4, 1]), addressSoNumber }];
    const saved = async () => (await sql`SELECT address1, postcode FROM scm.delivery_orders`).map((d) => ({ ...d }));
    const first = await createPostageDrafts(deps(KEY), choose('SO-1'));
    expect(first).toMatchObject({ ok: true });
    expect(await repeatedPostageDrafts(deps(KEY), choose('SO-2'))).toEqual(first);
    expect(await saved()).toEqual([{ address1: '12 Jln ABC', postcode: '40100' }]);
    await sql`UPDATE scm.delivery_orders SET courier_code = 'SPX', courier_order_ref = 'R-1'`;
    expect(await repeatedPostageDrafts(deps(KEY), choose('SO-1'))).toMatchObject({ status: 409, body: { error: 'courier_order_exists' } });
    expect(await saved()).toEqual([{ address1: '12 Jln ABC', postcode: '40100' }]);
  });

  test('the TMS books the courier while the address is being changed: refused, the address stays', async () => {
    await sql`INSERT INTO scm.mfg_sales_order_items (id, doc_no, company_id, warehouse_id, item_code, item_group, line_no, qty) VALUES (${id(4)}, 'SO-2', 1, ${WH}, 'CHAIR-4', 'accessory', 1, 5)`;
    const choose = (addressSoNumber: string) => [{ ...parcel([1, 1], [4, 1]), addressSoNumber }];
    expect(await createPostageDrafts(deps(KEY), choose('SO-1'))).toMatchObject({ ok: true });
    const d = deps(KEY);
    const loadSoHeader = d.rules.loadSoHeader;
    d.rules = { ...d.rules, loadSoHeader: async (...args) => { await sql`UPDATE scm.delivery_orders SET courier_order_ref = 'R-1'`; return loadSoHeader(...args); } };
    expect(await repeatedPostageDrafts(d, choose('SO-2'))).toMatchObject({ status: 409, body: { error: 'courier_order_exists' } });
    expect((await sql`SELECT address1 FROM scm.delivery_orders`)[0]!.address1).toBe('12 Jalan ABC');
  });

  test('two keys at the same moment: two DOs with different numbers', async () => {
    const both = await Promise.all([createPostageDrafts(deps(id(6001)), [parcel([1, 1])]), createPostageDrafts(deps(id(6002)), [parcel([2, 1])])]);
    const numbers = both.flatMap((r) => (r.ok ? r.parcels.map((p) => p.doNumber) : []));
    expect(new Set(numbers).size).toBe(2);
  });
});
