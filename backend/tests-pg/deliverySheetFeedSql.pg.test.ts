/* EXECUTES the HC Delivery sheet feed's SQL (src/lib/delivery-sheet-feed.ts)
 * against real Postgres. The statements lean on Postgres-only shapes —
 * `GREATEST` over three timestamps, `string_agg ... FILTER`, `?2::timestamptz`,
 * `RETURNING` — that the workers suite's D1 cannot parse, so without this file
 * their first contact with a Postgres parser would be production, at the
 * sheet's next 15-minute pull.
 *
 * Asserted: the page is the secret's company only, DRAFT/CANCELLED never
 * appear, a payment or a delivery order newer than the header MOVES the row's
 * LastModified (116 live orders had exactly that on 2026-09-15), the checkpoint
 * is strict so a page never re-sends its last row, cancelled DOs and POs are not
 * named, and the write leg finds a migrated order by its AutoCount number,
 * keeps whichever column the sheet did not send, and moves the order forward
 * so the next pull carries it.
 *
 * SKIPPED, not failed, without TEST_DATABASE_URL, matching the other pg suites.
 */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { toPgPlaceholders } from '../src/db/d1-compat';
import {
  EAST_SALES_LOCATIONS,
  emTransporterUpdateSql,
  FEED_BALANCE_COLLECTION_SQL,
  FEED_EM_TRANSPORTER_SQL,
  FEED_EPOCH,
  FEED_OVERDUE_SQL,
  FEED_READY_OPEN_SQL,
  FEED_SINCE_SQL,
  feedFullByDocNosSql,
  feedLinesSql,
  updateFromSheetSql,
  toSheetRecord,
  type FeedHeadRow,
  type FeedLineRow,
} from '../src/lib/delivery-sheet-feed';
import { FEED_OUTSTANDING_PO_SQL, poHeadsForSheetSql, toOutstandingPoRecord, type PoFeedRow, type PoHeadForSheet } from '../src/lib/delivery-sheet-po-feed';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

let sql: Sql;

const SP1 = '11111111-1111-4111-8111-111111111111';
const ITEM1 = '22222222-2222-4222-8222-222222222222';
const PO_LIVE = '33333333-3333-4333-8333-333333333333';
const PO_DEAD = '44444444-4444-4444-8444-444444444444';
const PO_PART = '55555555-5555-4555-8555-555555555555';
const PO_DONE = '66666666-6666-4666-8666-666666666666';
const PO_OTHER = '77777777-7777-4777-8777-777777777777';
const SUP1 = '88888888-8888-4888-8888-888888888888';
const WH_KL = '99999999-9999-4999-8999-999999999999';
const WH_PG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

async function resetFixture(s: Sql): Promise<void> {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
  }
  if (parsed.pathname !== '/houzs_test') {
    throw new Error('PG integration tests require the disposable houzs_test database');
  }
  await s.unsafe(`
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP VIEW IF EXISTS scm.mfg_sales_orders_with_payment_totals CASCADE;
    DROP TABLE IF EXISTS scm.purchase_order_items CASCADE;
    DROP TABLE IF EXISTS scm.purchase_orders CASCADE;
    DROP TABLE IF EXISTS scm.mfg_sales_order_items CASCADE;
    DROP TABLE IF EXISTS scm.delivery_orders CASCADE;
    DROP TABLE IF EXISTS scm.mfg_sales_order_payments CASCADE;
    DROP TABLE IF EXISTS scm.staff CASCADE;
    DROP TABLE IF EXISTS scm.mfg_sales_orders CASCADE;
    CREATE TABLE scm.staff (id uuid PRIMARY KEY, name text);
    DROP TABLE IF EXISTS scm.app_config CASCADE;
    CREATE TABLE scm.app_config (key text PRIMARY KEY, value text NOT NULL, description text, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid);
    CREATE TABLE scm.mfg_sales_orders (
      doc_no text PRIMARY KEY, linked_ac_docno text, company_id bigint NOT NULL,
      so_date date NOT NULL DEFAULT now(), ref text, customer_so_no text, branding text, debtor_name text NOT NULL, phone text,
      sales_location text, agent text, salesperson_id uuid,
      local_total_sen integer NOT NULL DEFAULT 0,
      remark2 text, remark3 text, remark4 text, note text,
      processing_date date, customer_delivery_date date, sales_exemption_expiry date,
      address1 text, address2 text, address3 text, address4 text, postcode text, city text, customer_state text, customer_country text,
      venue text, delivery_message_status text, dp_remark text,
      status text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE scm.mfg_sales_order_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), so_doc_no text NOT NULL, amount_sen integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE scm.delivery_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), do_number text NOT NULL, so_doc_no text, status text NOT NULL,
      do_date date, updated_at timestamptz NOT NULL DEFAULT now(),
      ctn text, em_delivery_status text, consignment_no text, vessel_voyage text,
      etd_port_klang date, eta_arriving_port text, arrives_em_warehouse_date date,
      bs_delivery_date date, esb_remarks text, bs_remarks text, delivery_type text
    );
    CREATE TABLE scm.mfg_sales_order_items (
      id uuid PRIMARY KEY, doc_no text NOT NULL, item_group text, item_code text, stock_status text NOT NULL DEFAULT 'PENDING',
      cancelled boolean DEFAULT false,
      line_delivery_date date, line_delivery_date_overridden boolean NOT NULL DEFAULT false
    );
    DROP TABLE IF EXISTS scm.delivery_order_items CASCADE;
    DROP TABLE IF EXISTS scm.sales_invoice_items CASCADE;
    DROP TABLE IF EXISTS scm.sales_invoices CASCADE;
    CREATE TABLE scm.delivery_order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_order_id uuid NOT NULL, so_item_id uuid
    );
    CREATE TABLE scm.sales_invoices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), so_doc_no text, status text NOT NULL
    );
    CREATE TABLE scm.sales_invoice_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sales_invoice_id uuid NOT NULL, so_item_id uuid, do_item_id uuid, to_follow boolean NOT NULL DEFAULT false
    );
    DROP TABLE IF EXISTS scm.mfg_so_status_changes CASCADE;
    CREATE TABLE scm.mfg_so_status_changes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), doc_no text NOT NULL,
      from_status text, to_status text, created_at timestamptz NOT NULL DEFAULT now()
    );
    DROP TABLE IF EXISTS scm.suppliers CASCADE;
    DROP TABLE IF EXISTS scm.warehouses CASCADE;
    CREATE TABLE scm.suppliers (id uuid PRIMARY KEY, code text, name text);
    CREATE TABLE scm.warehouses (id uuid PRIMARY KEY, code text, name text);
    CREATE TABLE scm.purchase_orders (
      id uuid PRIMARY KEY, po_number text, status text NOT NULL, cancelled_at timestamptz,
      company_id bigint NOT NULL DEFAULT 1, linked_ac_docno text, supplier_id uuid, purchase_location_id uuid, on_hold boolean DEFAULT false,
      po_date date NOT NULL DEFAULT '2026-09-01', expected_at date,
      supplier_delivery_date_2 date, supplier_delivery_date_3 date, supplier_delivery_date_4 date
    );
    CREATE TABLE scm.purchase_order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_order_id uuid NOT NULL, so_item_id uuid,
      item_code text, material_name text, description text, description2 text, item_group text,
      qty integer NOT NULL DEFAULT 1, received_qty integer DEFAULT 0, delivery_date date, warehouse_id uuid,
      line_no integer, created_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO scm.staff VALUES ('${SP1}', 'Lim Yau Wei');
    INSERT INTO scm.mfg_sales_orders
      (doc_no, linked_ac_docno, company_id, so_date, ref, branding, debtor_name, phone, sales_location, agent, salesperson_id,
       local_total_sen, remark2, status, updated_at, postcode, city, customer_state, address3)
    VALUES
      ('HC-SO-013495', 'SO-013495', 1, '2026-08-20', 'HC12481', 'AKEMI', 'Wendy', '60127712155', 'KL WAREHOUSE', '', '${SP1}',
       500000, NULL, 'CONFIRMED', '2026-09-01 00:00:00+00', '43300', 'Seri Kembangan', 'Selangor', NULL),
      ('HC-SO-2609-078', 'HC-SO-2609-078', 1, '2026-09-02', NULL, 'NONE', 'Dickson', '6582888243', 'SRW WAREHOUSE', 'SALLY', NULL,
       300000, 'READY (PARTIAL)', 'DELIVERED', '2026-09-02 00:00:00+00', NULL, NULL, NULL, 'SINGAPORE 123456'),
      ('HC-SO-000001', 'SO-000001', 1, '2026-09-03', NULL, NULL, 'Draft', NULL, 'KL WAREHOUSE', NULL, NULL,
       100, NULL, 'DRAFT', '2026-09-09 00:00:00+00', NULL, NULL, NULL, NULL),
      ('HC-SO-000002', 'SO-000002', 1, '2026-09-03', NULL, NULL, 'Cancelled', NULL, 'KL WAREHOUSE', NULL, NULL,
       100, NULL, 'CANCELLED', '2026-09-09 00:00:00+00', NULL, NULL, NULL, NULL),
      ('2990-SO-2609-001', NULL, 2, '2026-09-03', NULL, NULL, 'Other company', NULL, 'KL WAREHOUSE', NULL, NULL,
       100, NULL, 'CONFIRMED', '2026-09-10 00:00:00+00', NULL, NULL, NULL, NULL);
    -- Phase-2 fixture: an overdue undelivered order, a delivered-but-owing
    -- order, a delivered-and-paid one and an overdue one in the other company.
    -- All dated 2026-07 on updated_at so the since-feed tests above keep their
    -- order (they read from the epoch and assert who comes after whom).
    INSERT INTO scm.mfg_sales_orders
      (doc_no, linked_ac_docno, company_id, so_date, debtor_name, sales_location, local_total_sen, status, updated_at, customer_delivery_date, venue)
    VALUES
      ('HC-SO-000010', 'SO-000010', 1, '2026-01-02', 'Late', 'PG WAREHOUSE', 100000, 'CONFIRMED', '2026-07-01 00:00:00+00', '2026-01-05', 'PG Showroom'),
      ('HC-SO-000011', 'SO-000011', 1, '2026-01-03', 'Owes', 'KL WAREHOUSE', 100000, 'DELIVERED', '2026-07-02 00:00:00+00', '2026-02-01', NULL),
      ('HC-SO-000012', 'SO-000012', 1, '2026-01-04', 'Paid', 'KL WAREHOUSE', 100000, 'DELIVERED', '2026-07-03 00:00:00+00', '2026-02-02', NULL),
      ('2990-SO-000013', NULL, 2, '2026-01-04', 'Other late', 'KL WAREHOUSE', 100000, 'CONFIRMED', '2026-07-04 00:00:00+00', '2026-01-05', NULL);
    INSERT INTO scm.mfg_sales_order_payments (so_doc_no, amount_sen, created_at)
      VALUES ('HC-SO-013495', 200000, '2026-09-05 10:00:00+00'),
             ('HC-SO-000011', 40000, '2026-07-02 00:00:00+00'),
             ('HC-SO-000012', 100000, '2026-07-03 00:00:00+00');
    INSERT INTO scm.delivery_orders (do_number, so_doc_no, status, do_date, updated_at) VALUES
      ('HC-DO-2609-001', 'HC-SO-013495', 'LOADED', '2026-09-10', '2026-09-03 00:00:00+00'),
      ('HC-DO-2609-002', 'HC-SO-013495', 'CANCELLED', '2099-01-01', '2026-09-06 00:00:00+00');
    INSERT INTO scm.mfg_sales_order_items (id, doc_no, item_group, item_code, stock_status) VALUES
      ('${ITEM1}', 'HC-SO-013495', 'MATTRESS', 'M1', 'READY');
    -- HC-SO-013495 is dated 2026-08-20 but only ENTERED READY_TO_SHIP on
    -- 2026-08-25 (KL) — the pre-cutover-order-became-ready case the ready-open
    -- readiness arm exists for (prod: HC-SO-013389 / 013504 / 013391).
    INSERT INTO scm.mfg_so_status_changes (doc_no, from_status, to_status, created_at) VALUES
      ('HC-SO-013495', 'IN_PRODUCTION', 'READY_TO_SHIP', '2026-08-25 12:00:00+08');
    INSERT INTO scm.suppliers VALUES ('${SUP1}', '400-S001', 'Sleep Well Sdn Bhd');
    INSERT INTO scm.warehouses VALUES ('${WH_KL}', 'KL', 'KL Warehouse'), ('${WH_PG}', 'PG', 'Penang');
    INSERT INTO scm.purchase_orders (id, po_number, status, cancelled_at, company_id, linked_ac_docno, supplier_id, purchase_location_id, po_date, expected_at, supplier_delivery_date_2) VALUES
      ('${PO_LIVE}', 'PO-2609-001', 'SUBMITTED', NULL, 1, 'PO-004521', '${SUP1}', '${WH_KL}', '2026-09-01', '2026-09-20', '2026-09-25'),
      ('${PO_DEAD}', 'PO-2609-002', 'CANCELLED', '2026-09-04 00:00:00+00', 1, NULL, '${SUP1}', '${WH_KL}', '2026-09-02', NULL, NULL),
      ('${PO_PART}', 'PO-2608-009', 'PARTIALLY_RECEIVED', NULL, 1, 'PO-004400', '${SUP1}', '${WH_KL}', '2026-08-15', '2026-09-10', NULL),
      ('${PO_DONE}', 'PO-2608-001', 'RECEIVED', NULL, 1, 'PO-004300', '${SUP1}', '${WH_KL}', '2026-08-01', NULL, NULL),
      ('${PO_OTHER}', '2990-PO-2609-001', 'SUBMITTED', NULL, 2, NULL, '${SUP1}', '${WH_KL}', '2026-09-01', NULL, NULL);
    -- Phase-3 lines: PO-2609-001 has a mattress line from the SO (2 of 3 left,
    -- line warehouse PG overrides the header) and a stock line (fully received,
    -- so not outstanding); the partial PO has one line left; the received and
    -- other-company POs have quantity left but never appear.
    INSERT INTO scm.purchase_order_items (purchase_order_id, so_item_id, item_code, material_name, description, description2, item_group, qty, received_qty, delivery_date, warehouse_id, line_no) VALUES
      ('${PO_LIVE}', '${ITEM1}', 'M1', 'Queen mattress', NULL, 'Firm', 'MATTRESS', 3, 1, '2026-09-22', '${WH_PG}', 1),
      ('${PO_LIVE}', NULL, 'A1', 'Pillow', 'Pillow (stock)', NULL, 'ACCESSORIES', 4, 4, NULL, NULL, 2),
      ('${PO_DEAD}', '${ITEM1}', 'M1', 'Queen mattress', NULL, NULL, 'MATTRESS', 1, 0, NULL, NULL, 1),
      ('${PO_PART}', NULL, 'B1', 'Bed frame', NULL, NULL, 'BEDFRAME', 2, 1, NULL, NULL, 1),
      ('${PO_DONE}', NULL, 'B2', 'Bed frame', NULL, NULL, 'BEDFRAME', 2, 0, NULL, NULL, 1),
      ('${PO_OTHER}', NULL, 'M9', 'Other company', NULL, NULL, 'MATTRESS', 2, 0, NULL, NULL, 1);
  `);
}

async function page(company: number, since: string, limit: number): Promise<FeedHeadRow[]> {
  return (await sql.unsafe(toPgPlaceholders(FEED_SINCE_SQL), [company, since, limit] as never[])) as unknown as FeedHeadRow[];
}

describePg('HC Delivery sheet feed SQL — real Postgres', () => {
  beforeAll(async () => {
    // Same int8 → number parsing as src/db/pg.ts, so `balance_sen_live`
    // (integer minus a bigint SUM) lands as a number here as in the Worker.
    sql = postgres(url, {
      max: 1,
      prepare: false,
      types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number | string) => String(x) } },
    });
    await resetFixture(sql);
  });
  afterAll(async () => {
    await sql?.end();
  });

  const byDoc = (rows: FeedHeadRow[], doc: string) => rows.find((r) => r.doc_no === doc)!;

  test('from the epoch: the company\'s live orders only, oldest change first, one row each', async () => {
    const rows = await page(1, FEED_EPOCH, 10);
    expect(rows.map((r) => r.doc_no)).toEqual(['HC-SO-000010', 'HC-SO-000011', 'HC-SO-000012', 'HC-SO-2609-078', 'HC-SO-013495']);
    expect(rows.every((r) => typeof r.last_modified_text === 'string')).toBe(true);
    expect(await page(2, FEED_EPOCH, 10)).toHaveLength(2);
  });

  test('a payment and a delivery order newer than the header move LastModified; the cancelled DO is not named', async () => {
    const so = byDoc(await page(1, FEED_EPOCH, 10), 'HC-SO-013495');
    // header 09-01, payment 09-05, cancelled DO touched 09-06 → 09-06
    expect(so!.last_modified_text.startsWith('2026-09-06')).toBe(true);
    expect(so!.balance_sen_live).toBe(300000);
    expect(so!.do_numbers).toBe('HC-DO-2609-001');
    // SHIPOUT DATE = the latest NON-cancelled DO's date; the cancelled DO's
    // later 2099 date is excluded by the FILTER.
    expect(so!.shipout_date).toBe('2026-09-10');
    expect(toSheetRecord(so!, []).ShipoutDate).toBe('2026-09-10');
    expect(so!.po_numbers).toBe('PO-2609-001');
    expect(so!.salesperson_name).toBe('Lim Yau Wei');
    expect(so!.so_date).toBe('2026-08-20');
  });

  test('Transfer To labels every live DO SPX or Lorry, a lorry DO only while postage by SPX is on; SHIPOUT DATE is the latest lorry DO only', async () => {
    const cases = [
      { doc: 'HC-SO-DT-1', dos: [['P1', 'POSTAGE', '2026-12-20', 'LOADED']], transferTo: 'P1 (SPX)', shipout: null },
      { doc: 'HC-SO-DT-2', dos: [['L1', 'LORRY', '2026-12-21', 'LOADED']], transferTo: 'L1 (Lorry)', shipout: '2026-12-21' },
      { doc: 'HC-SO-DT-3', dos: [['L1', 'LORRY', '2026-12-21', 'LOADED'], ['P1', 'POSTAGE', '2026-12-28', 'LOADED']], transferTo: 'L1 (Lorry), P1 (SPX)', shipout: '2026-12-21' },
      { doc: 'HC-SO-DT-4', dos: [['L1', 'LORRY', '2026-12-21', 'LOADED'], ['L2', 'LORRY', '2026-12-24', 'LOADED'], ['P1', 'POSTAGE', '2026-12-28', 'LOADED'], ['P2', 'POSTAGE', '2026-12-29', 'CANCELLED'], ['L3', 'LORRY', '2026-12-30', 'CANCELLED']], transferTo: 'L1 (Lorry), L2 (Lorry), P1 (SPX)', shipout: '2026-12-24' },
      { doc: 'HC-SO-DT-5', dos: [['OLD1', null, '2026-09-10', 'DELIVERED']], transferTo: 'OLD1 (Lorry)', shipout: '2026-09-10' },
      { doc: 'HC-SO-DT-6', dos: [], transferTo: null, shipout: null },
    ] as const;
    try {
      for (const c of cases) {
        await sql`INSERT INTO scm.mfg_sales_orders (doc_no, company_id, debtor_name, status) VALUES (${c.doc}, 1, 'Delivery type', 'CONFIRMED')`;
        for (const [no, type, date, status] of c.dos) {
          await sql`INSERT INTO scm.delivery_orders (do_number, so_doc_no, status, do_date, delivery_type) VALUES (${no}, ${c.doc}, ${status}, ${date}, ${type})`;
        }
      }
      for (const on of [null, true, false]) {
        await sql`DELETE FROM scm.app_config WHERE key = 'scm.postage_by_spx'`;
        if (on !== null) await sql`INSERT INTO scm.app_config (key, value) VALUES ('scm.postage_by_spx', ${JSON.stringify({ on, by: 'Mei' })})`;
        const rows = (await sql.unsafe(toPgPlaceholders(feedFullByDocNosSql(cases.length)), [1, ...cases.map((c) => c.doc)] as never[])) as unknown as FeedHeadRow[];
        expect(rows).toHaveLength(cases.length);
        for (const c of cases) {
          const transferTo = on ? c.transferTo : c.transferTo?.replaceAll(' (Lorry)', '') ?? null;
          expect(toSheetRecord(byDoc(rows, c.doc), []), `${c.doc}, switch ${on}`).toMatchObject({ TransferTo: transferTo, ShipoutDate: c.shipout });
        }
      }
    } finally {
      await sql`DELETE FROM scm.app_config WHERE key = 'scm.postage_by_spx'`;
      await sql`DELETE FROM scm.delivery_orders WHERE so_doc_no LIKE 'HC-SO-DT-%'`;
      await sql`DELETE FROM scm.mfg_sales_orders WHERE doc_no LIKE 'HC-SO-DT-%'`;
    }
  });

  test('the checkpoint is strict — a page never re-sends its own last row', async () => {
    const all = await page(1, FEED_EPOCH, 10);
    const afterSg = await page(1, byDoc(all, 'HC-SO-2609-078').last_modified_text, 10);
    expect(afterSg.map((r) => r.doc_no)).toEqual(['HC-SO-013495']);
    expect(await page(1, byDoc(all, 'HC-SO-013495').last_modified_text, 10)).toHaveLength(0);
    // The old script's checkpoint format still parses.
    expect(await page(1, '2026-09-02 00:00:00', 10)).toHaveLength(1);
  });

  test('overdue: undelivered orders past their delivery date, this company only, oldest first', async () => {
    const rows = (await sql.unsafe(toPgPlaceholders(FEED_OVERDUE_SQL), [1] as never[])) as unknown as FeedHeadRow[];
    // HC-SO-000010 (CONFIRMED, 2026-01-05) yes; HC-SO-000011/12 are DELIVERED;
    // HC-SO-013495 has no date; 2990-SO-000013 is the other company.
    expect(rows.map((r) => r.doc_no)).toEqual(['HC-SO-000010']);
    expect(rows[0]!.venue).toBe('PG Showroom');
    expect(toSheetRecord(rows[0]!, [])).toMatchObject({ DocNo: 'SO-000010', SalesExemptionExpiryDate: '2026-01-05', SOUDF_VENUE: 'PG Showroom', SalesLocation: 'PG' });
    // A date pushed into the future takes the order off the list.
    await sql`UPDATE scm.mfg_sales_orders SET customer_delivery_date = '2099-01-01' WHERE doc_no = 'HC-SO-000010'`;
    expect(await sql.unsafe(toPgPlaceholders(FEED_OVERDUE_SQL), [1] as never[])).toHaveLength(0);
    await sql`UPDATE scm.mfg_sales_orders SET customer_delivery_date = '2026-01-05' WHERE doc_no = 'HC-SO-000010'`;
  });

  test('ready-open: dated on/after the from-date OR became READY_TO_SHIP on/after it, this company only, oldest first', async () => {
    const open = async (company: number, from: string) =>
      ((await sql.unsafe(toPgPlaceholders(FEED_READY_OPEN_SQL), [company, from, from] as never[])) as unknown as FeedHeadRow[]).map((r) => r.doc_no);
    // DELIVERED (000011, 000012, 2609-078), DRAFT and CANCELLED never appear.
    expect(await open(1, '2026-01-01')).toEqual(['HC-SO-000010', 'HC-SO-013495']);
    expect(await open(1, '2026-08-20')).toEqual(['HC-SO-013495']);
    // HC-SO-013495 is dated 2026-08-20 but ENTERED READY_TO_SHIP on 2026-08-25
    // (KL): a from-date past its order date still catches it via the readiness
    // arm — the pre-cutover order that became ready afterwards.
    expect(await open(1, '2026-08-21')).toEqual(['HC-SO-013495']);
    // ...but a from-date past the transition day drops it: neither arm matches.
    expect(await open(1, '2026-08-26')).toEqual([]);
    expect(await open(2, '2026-01-01')).toEqual(['2990-SO-000013', '2990-SO-2609-001']);
  });

  test('feed-by-docnos: full records for the requested numbers, no date/ready/delivered gate, this company, either key', async () => {
    // Requests an OLD order (000010, before any from-date), a DELIVERED order
    // (2609-078) and another company's number (2990-...). Unlike ready-open,
    // the old and delivered ones DO come back; the other company's does not.
    const rows = (await sql.unsafe(
      toPgPlaceholders(feedFullByDocNosSql(4)),
      [1, 'SO-013495', 'SO-000010', 'HC-SO-2609-078', '2990-SO-2609-001'] as never[],
    )) as unknown as FeedHeadRow[];
    expect(rows.map((r) => r.doc_no).sort()).toEqual(['HC-SO-000010', 'HC-SO-013495', 'HC-SO-2609-078']);
  });

  test('balance-collection: delivered orders still owing, this company only', async () => {
    const rows = (await sql.unsafe(toPgPlaceholders(FEED_BALANCE_COLLECTION_SQL), [1] as never[])) as unknown as FeedHeadRow[];
    // HC-SO-000011 owes 600.00 (dated 2026-02-01); HC-SO-2609-078 is DELIVERED with
    // nothing paid and no date, so it comes last; HC-SO-000012 is paid in full;
    // the CONFIRMED ones are not delivered.
    expect(rows.map((r) => [r.doc_no, r.balance_sen_live])).toEqual([['HC-SO-000011', 60000], ['HC-SO-2609-078', 300000]]);
    expect(toSheetRecord(rows[0]!, [])).toMatchObject({ DocNo: 'SO-000011', Total: 1000, SOUDF_BALANCE: 600, Status: 'DELIVERED' });
  });

  test('limit pages, and the lines query answers the page\'s doc numbers', async () => {
    const first = await page(1, FEED_EPOCH, 1);
    expect(first).toHaveLength(1);
    const lines = (await sql.unsafe(toPgPlaceholders(feedLinesSql(2)), ['HC-SO-013495', 'HC-SO-2609-078'] as never[])) as unknown as FeedLineRow[];
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ doc_no: 'HC-SO-013495', item_group: 'MATTRESS', stock_status: 'READY' });
  });

  test('the mapped record is what the sheet writes: AutoCount key, short location, ringgit, region', async () => {
    const all = await page(1, FEED_EPOCH, 10);
    const sg = byDoc(all, 'HC-SO-2609-078');
    const so = byDoc(all, 'HC-SO-013495');
    const rec = toSheetRecord(so!, [{ doc_no: so!.doc_no, item_group: 'MATTRESS', item_code: 'M1', stock_status: 'READY', cancelled: false }]);
    expect(rec).toMatchObject({
      DocNo: 'SO-013495',
      ErpDocNo: 'HC-SO-013495',
      TransferTo: 'HC-DO-2609-001',
      SalesLocation: 'KL',
      Total: 5000,
      SOUDF_BALANCE: 3000,
      Remark2: 'READY',
      SOUDF_ToPONo: 'PO-2609-001',
      InvAddr3: '43300 Seri Kembangan',
      InvAddr4: 'Selangor',
      Region: 'WEST',
    });
    expect(rec.SalesAgent).toBeTruthy();
    const recSg = toSheetRecord(sg!, []);
    expect(recSg).toMatchObject({ DocNo: 'HC-SO-2609-078', Region: 'SG', Remark2: 'READY (PARTIAL)', SalesLocation: 'SRW' });
  });

  test('the write leg: found by the AutoCount number, keeps what the sheet did not send, moves the order forward', async () => {
    const before = byDoc(await page(1, FEED_EPOCH, 10), 'HC-SO-013495').last_modified_text;
    const upd1 = toPgPlaceholders(updateFromSheetSql(1));
    const hit = await sql.unsafe(upd1, ['SO-013495', 'Done Scheduling', '2026-10-01', 1] as never[]);
    expect(hit.map((r) => [r.doc_no, r.sheet_doc_no])).toEqual([['HC-SO-013495', 'SO-013495']]);
    const [row1] = await sql`SELECT remark4, customer_delivery_date::text AS d FROM scm.mfg_sales_orders WHERE doc_no = 'HC-SO-013495'`;
    expect(row1).toEqual({ remark4: 'Done Scheduling', d: '2026-10-01' });

    // Only the date this time (Remark4 absent) — by the ERP number.
    await sql.unsafe(upd1, ['HC-SO-013495', null, '2026-10-02', 1] as never[]);
    const [row2] = await sql`SELECT remark4, customer_delivery_date::text AS d FROM scm.mfg_sales_orders WHERE doc_no = 'HC-SO-013495'`;
    expect(row2).toEqual({ remark4: 'Done Scheduling', d: '2026-10-02' });
    // Owner 2026-12-15: the Sales Exemption Expiry moves with the reschedule.
    const [exp] = await sql`SELECT sales_exemption_expiry::text AS e FROM scm.mfg_sales_orders WHERE doc_no = 'HC-SO-013495'`;
    expect(exp).toEqual({ e: '2026-10-02' });

    // Only the remark, blank on purpose (col A cleared) — the date stays.
    await sql.unsafe(upd1, ['SO-013495', '', null, 1] as never[]);
    const [row3] = await sql`SELECT remark4, customer_delivery_date::text AS d FROM scm.mfg_sales_orders WHERE doc_no = 'HC-SO-013495'`;
    expect(row3).toEqual({ remark4: '', d: '2026-10-02' });

    // The order now sits past the old checkpoint, so the next pull carries it.
    const after = await page(1, before, 10);
    expect(after.map((r) => r.doc_no)).toEqual(['HC-SO-013495']);

    // A batch: two live orders and two misses in ONE statement — only the
    // hits come back, each with the sheet's own key. Nulls in every column of
    // a VALUES row still type-check (the casts carry the types).
    const upd4 = toPgPlaceholders(updateFromSheetSql(4));
    const batch = await sql.unsafe(upd4, [
      'SO-013495', 'Done Delivered', null,
      'HC-SO-2609-078', null, '2026-10-05',
      '2990-SO-2609-001', 'x', null,
      'SO-999999', null, null,
      1,
    ] as never[]);
    expect(batch.map((r) => [r.doc_no, r.sheet_doc_no]).sort()).toEqual([
      ['HC-SO-013495', 'SO-013495'],
      ['HC-SO-2609-078', 'HC-SO-2609-078'],
    ]);
    const [b1] = await sql`SELECT remark4, customer_delivery_date::text AS d FROM scm.mfg_sales_orders WHERE doc_no = 'HC-SO-013495'`;
    expect(b1).toEqual({ remark4: 'Done Delivered', d: '2026-10-02' });
    const [b2] = await sql`SELECT customer_delivery_date::text AS d FROM scm.mfg_sales_orders WHERE doc_no = 'HC-SO-2609-078'`;
    expect(b2).toEqual({ d: '2026-10-05' });

    // Other company, DRAFT, CANCELLED, unknown: nothing written.
    for (const key of ['2990-SO-2609-001', 'SO-000001', 'SO-000002', 'SO-999999']) {
      expect(await sql.unsafe(upd1, [key, 'x', null, 1] as never[])).toHaveLength(0);
    }
  });

  test('HC-0118: a sheet date that moves the header moves the lines, except shipped / invoiced ones; an unchanged date moves none', async () => {
    const L = (n: number) => `0118${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;
    await sql.unsafe(`
      INSERT INTO scm.mfg_sales_orders (doc_no, linked_ac_docno, company_id, debtor_name, status, updated_at, customer_delivery_date) VALUES
        ('HC-SO-012526', 'HC-SO-012526', 1, 'Gloria', 'READY_TO_SHIP', '2026-06-01 00:00:00+00', '2026-09-15'),
        ('HC-SO-012527', 'HC-SO-012527', 1, 'Unlinked', 'READY_TO_SHIP', '2026-06-01 00:00:00+00', '2026-09-15');
      INSERT INTO scm.mfg_sales_order_items (id, doc_no, item_code, line_delivery_date, line_delivery_date_overridden) VALUES
        ('${L(1)}', 'HC-SO-012526', 'SOFA', '2026-09-15', false),
        ('${L(2)}', 'HC-SO-012526', 'PILLOW', '2026-09-20', true),
        ('${L(3)}', 'HC-SO-012526', 'ON-DO', '2026-09-15', false),
        ('${L(4)}', 'HC-SO-012526', 'ON-SI', '2026-09-15', false),
        ('${L(5)}', 'HC-SO-012526', 'ON-DEAD-DO', '2026-09-15', false),
        ('${L(7)}', 'HC-SO-012526', 'TO-FOLLOW', '2026-09-15', false),
        ('${L(6)}', 'HC-SO-012527', 'SOFA', '2026-09-15', false);
      INSERT INTO scm.delivery_orders (id, do_number, so_doc_no, status) VALUES
        ('${L(11)}', 'HC-DO-0118-1', 'HC-SO-012526', 'DRAFT'),
        ('${L(12)}', 'HC-DO-0118-2', 'HC-SO-012526', 'CANCELLED'),
        ('${L(13)}', 'HC-DO-0118-3', 'HC-SO-012527', 'LOADED');
      INSERT INTO scm.delivery_order_items (delivery_order_id, so_item_id) VALUES
        ('${L(11)}', '${L(3)}'), ('${L(12)}', '${L(5)}'), ('${L(13)}', NULL);
      INSERT INTO scm.sales_invoices (id, so_doc_no, status) VALUES ('${L(21)}', 'HC-SO-012526', 'POSTED');
      INSERT INTO scm.sales_invoice_items (sales_invoice_id, so_item_id, to_follow) VALUES ('${L(21)}', '${L(4)}', false), ('${L(21)}', '${L(7)}', true), ('${L(21)}', NULL, true);
    `);
    const lines = async () => Object.fromEntries((await sql`
      SELECT item_code || '@' || doc_no AS k, line_delivery_date::text AS d, line_delivery_date_overridden AS o
        FROM scm.mfg_sales_order_items WHERE doc_no IN ('HC-SO-012526', 'HC-SO-012527')`).map((r) => [r.k, [r.d, r.o]]));
    try {
      const upd2 = toPgPlaceholders(updateFromSheetSql(2));
      const hit = await sql.unsafe(upd2, ['HC-SO-012526', null, '2026-10-30', 'HC-SO-012527', null, '2026-10-30', 1] as never[]);
      expect(hit.map((r) => r.doc_no).sort()).toEqual(['HC-SO-012526', 'HC-SO-012527']);
      expect(await lines()).toEqual({
        'SOFA@HC-SO-012526': ['2026-10-30', false],
        'PILLOW@HC-SO-012526': ['2026-10-30', false],     // hand-set: header wins, flag resets
        'ON-DO@HC-SO-012526': ['2026-09-15', false],      // on a live (DRAFT) delivery order
        'ON-SI@HC-SO-012526': ['2026-09-15', false],      // on a live invoice
        'ON-DEAD-DO@HC-SO-012526': ['2026-10-30', false], // its delivery order is cancelled
        'TO-FOLLOW@HC-SO-012526': ['2026-10-30', false],  // a gift the invoice lists before it is delivered
        'SOFA@HC-SO-012527': ['2026-09-15', false],       // a live DO line names no SO line
      });

      // Same date again, a line hand-set in between: nothing moves.
      await sql`UPDATE scm.mfg_sales_order_items SET line_delivery_date = '2026-11-02', line_delivery_date_overridden = true WHERE id = ${L(1)}`;
      await sql.unsafe(toPgPlaceholders(updateFromSheetSql(1)), ['HC-SO-012526', 'Done Scheduling', '2026-10-30', 1] as never[]);
      expect((await lines())['SOFA@HC-SO-012526']).toEqual(['2026-11-02', true]);

      // Remark only: nothing moves either.
      await sql.unsafe(toPgPlaceholders(updateFromSheetSql(1)), ['HC-SO-012526', 'x', null, 1] as never[]);
      expect((await lines())['SOFA@HC-SO-012526']).toEqual(['2026-11-02', true]);
    } finally {
      await sql.unsafe(`
        DELETE FROM scm.sales_invoice_items WHERE sales_invoice_id = '${L(21)}';
        DELETE FROM scm.sales_invoices WHERE id = '${L(21)}';
        DELETE FROM scm.delivery_order_items WHERE delivery_order_id IN ('${L(11)}', '${L(12)}', '${L(13)}');
        DELETE FROM scm.delivery_orders WHERE id IN ('${L(11)}', '${L(12)}', '${L(13)}');
        DELETE FROM scm.mfg_sales_order_items WHERE doc_no IN ('HC-SO-012526', 'HC-SO-012527');
        DELETE FROM scm.mfg_sales_orders WHERE doc_no IN ('HC-SO-012526', 'HC-SO-012527');
      `);
    }
  });

  test('outstanding PO: lines with quantity left on SUBMITTED / PARTIALLY_RECEIVED orders, this company, oldest PO first', async () => {
    const rows = (await sql.unsafe(toPgPlaceholders(FEED_OUTSTANDING_PO_SQL), [1] as never[])) as unknown as PoFeedRow[];
    expect(rows.map((r) => [r.po_number, r.item_code, r.remaining_qty])).toEqual([
      ['PO-2608-009', 'B1', 1],
      ['PO-2609-001', 'M1', 2],
    ]);
    // Line warehouse beats the header's; line date beats expected_at; the SO
    // is named by the book's number; supplier dates are the HEADER slots.
    expect(toOutstandingPoRecord(rows[1]!)).toMatchObject({
      DocNo: 'PO-004521',
      ErpDocNo: 'PO-2609-001',
      SODocNo: 'SO-013495',
      CreditorCode: '400-S001',
      CreditorName: 'Sleep Well Sdn Bhd',
      ItemDescription: 'Queen mattress',
      ItemDescription2: 'Firm',
      Location: 'PG',
      ItemGroup: 'MATTRESS',
      DocDate: '2026-09-01',
      RemainingQty: 2,
      DeliveryDate: '2026-09-22',
      SupplierDeliveryDate1: '2026-09-25',
      SupplierDeliveryDate2: null,
      Status: 'SUBMITTED',
    });
    expect(toOutstandingPoRecord(rows[0]!)).toMatchObject({ DocNo: 'PO-004400', SODocNo: null, Location: 'KL', DeliveryDate: '2026-09-10', Status: 'PARTIALLY_RECEIVED' });
    expect(await sql.unsafe(toPgPlaceholders(FEED_OUTSTANDING_PO_SQL), [2] as never[])).toHaveLength(1);
  });

  test('the PO heads read finds each sheet number by the book number or the ERP number, within the company', async () => {
    const heads = (await sql.unsafe(toPgPlaceholders(poHeadsForSheetSql(4)), ['PO-004521', 'PO-2608-009', '2990-PO-2609-001', 'PO-999999', 1] as never[])) as unknown as PoHeadForSheet[];
    expect(heads.map((h) => [h.sheet_doc_no, h.po_number, h.status, h.supplier_delivery_date_2]).sort()).toEqual([
      ['PO-004521', 'PO-2609-001', 'SUBMITTED', '2026-09-25'],
      ['PO-2608-009', 'PO-2608-009', 'PARTIALLY_RECEIVED', null],
    ]);
    expect(typeof heads[0]!.company_id).toBe('number');
  });

  test('em-transporter: East (SBH / SRW) live orders only; DRAFT / KL excluded; a Singapore-addressed SRW order is SQL-East but Region SG', async () => {
    // EAST_SALES_LOCATIONS is derived from LOCATION_MAP + the short codes.
    expect(EAST_SALES_LOCATIONS).toEqual(expect.arrayContaining(['SRW WAREHOUSE', 'SBH WAREHOUSE', 'SRW', 'SBH', 'KOTA KINABALU']));
    expect(EAST_SALES_LOCATIONS).not.toContain('KL WAREHOUSE');

    await sql.unsafe(`
      INSERT INTO scm.mfg_sales_orders
        (doc_no, linked_ac_docno, company_id, so_date, debtor_name, sales_location, local_total_sen, remark2, status, updated_at, postcode, city, customer_state, address3)
      VALUES
        ('HC-SO-EM-01', 'SO-EM-01', 1, '2026-10-01', 'Kuching ready', 'SRW WAREHOUSE', 400000, 'READY', 'CONFIRMED', '2026-10-01 00:00:00+00', '93050', 'Kuching', 'Sarawak', NULL),
        ('HC-SO-EM-02', 'SO-EM-02', 1, '2026-10-02', 'KK not ready', 'SBH WAREHOUSE', 500000, NULL, 'CONFIRMED', '2026-10-02 00:00:00+00', '88000', 'Kota Kinabalu', 'Sabah', NULL),
        ('HC-SO-EM-03', 'SO-EM-03', 1, '2026-10-03', 'KL west', 'KL WAREHOUSE', 100000, 'READY', 'CONFIRMED', '2026-10-03 00:00:00+00', '50000', 'Kuala Lumpur', 'Wilayah Persekutuan', NULL),
        ('HC-SO-EM-04', 'SO-EM-04', 1, '2026-10-04', 'Draft east', 'SRW WAREHOUSE', 100000, 'READY', 'DRAFT', '2026-10-04 00:00:00+00', NULL, NULL, 'Sarawak', NULL),
        ('HC-SO-EM-05', 'SO-EM-05', 1, '2026-10-05', 'SRW-coded SG', 'SRW WAREHOUSE', 200000, 'READY (PARTIAL)', 'CONFIRMED', '2026-10-05 00:00:00+00', NULL, NULL, NULL, 'SINGAPORE 123456');
      INSERT INTO scm.mfg_sales_order_items (id, doc_no, item_group, item_code, stock_status) VALUES
        ('${'0e510001-0000-4000-8000-000000000000'}', 'HC-SO-EM-01', 'MATTRESS', 'M1', 'READY');
      -- Board-owned fields pushed ERP -> ESB (A col / Houzs Remark 2), and a DO
      -- carrying the board CTN + the ESB-written em_delivery_status (TO BRIGHTSUN).
      UPDATE scm.mfg_sales_orders SET delivery_message_status = 'Pending Delivery (EM)', dp_remark = 'ori 25 Jan' WHERE doc_no = 'HC-SO-EM-01';
      INSERT INTO scm.delivery_orders (do_number, so_doc_no, status, do_date, ctn, em_delivery_status) VALUES
        ('HC-DO-EM-01', 'HC-SO-EM-01', 'LOADED', '2026-10-05', '5 ctn', 'TO BRIGHTSUN');
    `);
    try {
      const rows = (await sql.unsafe(toPgPlaceholders(FEED_EM_TRANSPORTER_SQL), [1] as never[])) as unknown as FeedHeadRow[];
      const docs = rows.map((r) => r.doc_no);
      // SQL is East by sales_location: every returned row is SRW/SBH. The East
      // rows are present; KL (EM-03) and DRAFT (EM-04) are not. The SRW-coded SG
      // order IS returned here (East sales_location); the route drops it on Region.
      expect(docs).toEqual(expect.arrayContaining(['HC-SO-EM-01', 'HC-SO-EM-02', 'HC-SO-EM-05']));
      expect(docs).not.toContain('HC-SO-EM-03'); // KL WAREHOUSE
      expect(docs).not.toContain('HC-SO-EM-04'); // DRAFT
      const eastLoc = new Set(['SRW WAREHOUSE', 'SBH WAREHOUSE']);
      expect(rows.every((r) => eastLoc.has((r.sales_location ?? '').toUpperCase()))).toBe(true);
      // The other company (2) has no East orders in the fixture.
      expect(await sql.unsafe(toPgPlaceholders(FEED_EM_TRANSPORTER_SQL), [2] as never[])).toHaveLength(0);

      const byDocE = (doc: string) => rows.find((r) => r.doc_no === doc)!;
      const kuching = toSheetRecord(byDocE('HC-SO-EM-01'), [{ doc_no: 'HC-SO-EM-01', item_group: 'MATTRESS', item_code: 'M1', stock_status: 'READY', cancelled: false }]);
      expect(kuching).toMatchObject({ DocNo: 'SO-EM-01', Region: 'EAST', SalesLocation: 'SRW', Ready: true });
      // The board-owned pushes + the DO-carried gate field all land on the record.
      expect(kuching).toMatchObject({
        DeliveryMessageStatus: 'Pending Delivery (EM)',  // -> ESB/BS col A
        DpRemark: 'ori 25 Jan',                          // -> ESB Houzs Remark 2
        Ctn: '5 ctn',                                    // -> ESB CTN (latest live DO)
        EmDeliveryStatus: 'TO BRIGHTSUN',                // BS gate only
        ShipoutDate: '2026-10-05',                       // latest live DO date
      });
      const kk = toSheetRecord(byDocE('HC-SO-EM-02'), []);
      expect(kk).toMatchObject({ Region: 'EAST', SalesLocation: 'SBH', Ready: false });
      // The SRW order addressed in Singapore maps to Region SG — the route's
      // Region re-check is what keeps it off the EM transporter feed.
      expect(toSheetRecord(byDocE('HC-SO-EM-05'), []).Region).toBe('SG');
    } finally {
      await sql.unsafe(`
        DELETE FROM scm.delivery_orders WHERE so_doc_no LIKE 'HC-SO-EM-%';
        DELETE FROM scm.mfg_sales_order_items WHERE doc_no LIKE 'HC-SO-EM-%';
        DELETE FROM scm.mfg_sales_orders WHERE doc_no LIKE 'HC-SO-EM-%';
      `);
    }
  });

  test('em-transporter write-back: sheet edits land on the latest live DO; blank keeps; no live DO is skipped', async () => {
    await sql.unsafe(`
      INSERT INTO scm.mfg_sales_orders (doc_no, linked_ac_docno, company_id, debtor_name, sales_location, status, updated_at) VALUES
        ('HC-SO-WB-1', 'SO-WB-1', 1, 'Has DO', 'SBH WAREHOUSE', 'CONFIRMED', now()),
        ('HC-SO-WB-2', 'SO-WB-2', 1, 'No live DO', 'SRW WAREHOUSE', 'CONFIRMED', now()),
        ('2990-SO-WB-3', NULL, 2, 'Other co', 'SBH WAREHOUSE', 'CONFIRMED', now());
      INSERT INTO scm.delivery_orders (do_number, so_doc_no, status, do_date, consignment_no, bs_remarks) VALUES
        ('HC-DO-WB-1a', 'HC-SO-WB-1', 'LOADED', '2026-10-01', 'OLD-CONSIGN', 'keep me'),
        ('HC-DO-WB-1b', 'HC-SO-WB-1', 'CANCELLED', '2026-10-09', NULL, NULL),
        ('HC-DO-WB-2x', 'HC-SO-WB-2', 'CANCELLED', '2026-10-02', NULL, NULL),
        ('2990-DO-WB-3', '2990-SO-WB-3', 'LOADED', '2026-10-03', NULL, NULL);
      INSERT INTO scm.delivery_orders (do_number, so_doc_no, status, do_date, ctn, delivery_type) VALUES
        ('HC-DO-WB-1p', 'HC-SO-WB-1', 'LOADED', '2026-10-15', 'PARCEL', 'POSTAGE'),
        ('HC-DO-WB-2p', 'HC-SO-WB-2', 'LOADED', '2026-10-15', 'PARCEL', 'POSTAGE');
      UPDATE scm.delivery_orders SET ctn = '7' WHERE do_number = 'HC-DO-WB-1a';
    `);
    const sheetCtn = async () => (await sql.unsafe(toPgPlaceholders(feedFullByDocNosSql(2)), [1, 'HC-SO-WB-1', 'HC-SO-WB-2'] as never[]) as unknown as Array<{ doc_no: string; ctn: string | null }>).map((r) => [r.doc_no, r.ctn]).sort();
    try {
      const sqlText = toPgPlaceholders(emTransporterUpdateSql(3));
      // One row each: WB-1 (has a live DO), WB-2 (only a cancelled DO -> skipped),
      // 2990-WB-3 (other company -> not matched under company 1). Order of the 9
      // EM_WRITEBACK_COLS values per row: emDeliveryStatus, consignmentNo,
      // vesselVoyage, etdPortKlang, etaArrivingPort, arrivesEmWarehouseDate,
      // esbRemarks, bsDeliveryDate, bsRemarks. Blank bs_remarks on WB-1 must KEEP.
      const binds = [
        'SO-WB-1', 'TO BRIGHTSUN', 'NEW-CONSIGN', 'DANUM 9', '2026-10-20', 'KK PORT', '2026-10-25', 'esb note', '2026-11-01', null,
        'SO-WB-2', 'x', 'y', null, null, null, null, null, null, null,
        '2990-SO-WB-3', 'z', 'zz', null, null, null, null, null, null, null,
        1,
      ];
      const hit = (await sql.unsafe(sqlText, binds as never[])) as unknown as Array<{ sheet_doc_no: string; so_doc_no: string }>;
      // Only WB-1 is written: WB-2 has no live DO, 2990 is another company.
      expect(hit.map((r) => r.sheet_doc_no)).toEqual(['SO-WB-1']);
      expect(await sheetCtn()).toEqual([['HC-SO-WB-1', '7'], ['HC-SO-WB-2', null]]);
      expect(await sql`SELECT consignment_no FROM scm.delivery_orders WHERE delivery_type = 'POSTAGE'`).toEqual([{ consignment_no: null }, { consignment_no: null }]);
      const [do1] = await sql`SELECT consignment_no, vessel_voyage, etd_port_klang::text AS etd, eta_arriving_port, arrives_em_warehouse_date::text AS arr, em_delivery_status, esb_remarks, bs_delivery_date::text AS bsd, bs_remarks FROM scm.delivery_orders WHERE do_number = 'HC-DO-WB-1a'`;
      expect(do1).toEqual({
        consignment_no: 'NEW-CONSIGN', vessel_voyage: 'DANUM 9', etd: '2026-10-20', eta_arriving_port: 'KK PORT',
        arr: '2026-10-25', em_delivery_status: 'TO BRIGHTSUN', esb_remarks: 'esb note', bsd: '2026-11-01',
        bs_remarks: 'keep me', // blank in the payload -> COALESCE kept the old value
      });
      // The cancelled DO on WB-1 is never touched.
      const [doCancelled] = await sql`SELECT consignment_no FROM scm.delivery_orders WHERE do_number = 'HC-DO-WB-1b'`;
      expect(doCancelled).toEqual({ consignment_no: null });
      // Company 2's order is invisible to the company-1 key even though its sheet doc matched shape.
      const [do3] = await sql`SELECT vessel_voyage FROM scm.delivery_orders WHERE do_number = '2990-DO-WB-3'`;
      expect(do3).toEqual({ vessel_voyage: null });
    } finally {
      await sql.unsafe(`
        DELETE FROM scm.delivery_orders WHERE so_doc_no IN ('HC-SO-WB-1', 'HC-SO-WB-2', '2990-SO-WB-3');
        DELETE FROM scm.mfg_sales_orders WHERE doc_no IN ('HC-SO-WB-1', 'HC-SO-WB-2', '2990-SO-WB-3');
      `);
    }
  });
});
