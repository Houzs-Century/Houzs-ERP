import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { DO_ARRIVED_STATES, DO_STATUSES } from '../src/scm/shared/do-shipped-states';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* EXECUTES *_scm_vp_delivery_photos.sql: which 2990 deliveries the Venture Portal is due, and with what.
 * Everything that must not leave is spelled PRIVATE in the fixture, so one search proves none got out. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const CO = 2;
const A = '00000000-0000-4000-8000-00000000000a';
const MODEL = '22222222-2222-4222-8222-222222222222';
type Obj = { [k: string]: unknown };
type Delivery = { deliveryId: string; doNo: string; state: string; town: string; homeType: string; deliveredAt: string | null; photos: Obj[]; lines: Obj[]; digest: string; tries: number };
type Due = { snapshotAt: string; refused: string[]; deliveries: Delivery[] };
let sql: Sql;
let madeCompanies = false;

const DROP_FIXTURE = `
  DROP TABLE IF EXISTS scm.venture_portal_delivery_state CASCADE;
  DROP FUNCTION IF EXISTS scm.vp_delivery_summary(bigint), scm.vp_deliveries_due(bigint, integer), scm.vp_delivery_rows(bigint) CASCADE;
  DROP TABLE IF EXISTS scm.delivery_order_items, scm.delivery_orders, scm.mfg_products, scm.product_models, scm.mfg_sales_order_items,
    scm.my_localities, scm.pending_slip_uploads CASCADE;
`;

const due = async (co = CO, limit = 10) => (await sql`SELECT scm.vp_deliveries_due(${co}::bigint, ${limit}) AS d`)[0]!.d as Due | null;
const deliveries = async () => (await due())!.deliveries;
const summary = async () => (await sql`SELECT scm.vp_delivery_summary(${CO}::bigint) AS s`)[0]!.s as Obj;
const key = (n: number) => `slips/2099/01/aaaaaaaa-0000-4000-8000-00000000000${n}.webp`;
const keys = (...n: number[]) => JSON.stringify(n.map(key));
const setDo = (set: string) => sql.unsafe(`UPDATE scm.delivery_orders SET ${set} WHERE id = '${A}'`);

async function markSent(): Promise<void> {
  for (const d of await deliveries()) {
    await sql`INSERT INTO scm.venture_portal_delivery_state (delivery_order_id, company_id, do_number, sent_digest, sent_at, sent_photos, last_digest, last_outcome, last_attempt_at)
              VALUES (${d.deliveryId}, ${CO}, ${d.doNo}, ${d.digest}, now(), ${d.photos.length}, ${d.digest}, 'sent', now())
              ON CONFLICT (delivery_order_id) DO UPDATE SET sent_digest = excluded.sent_digest, sent_photos = excluded.sent_photos, last_digest = excluded.last_digest, last_outcome = 'sent', attempts = 0`;
  }
}

describePg('2990`s delivered sofas for the Venture Portal', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
    madeCompanies = (await sql`SELECT to_regclass('public.companies') IS NULL AS missing`)[0]!.missing as boolean;
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_scm_vp_delivery_photos.sql'));
    expect(files).toHaveLength(1);
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm; ${DROP_FIXTURE}
      DROP TYPE IF EXISTS scm.vp_photo_test_status; CREATE TYPE scm.vp_photo_test_status AS ENUM (${DO_STATUSES.map((s) => `'${s}'`).join(', ')});
      ${madeCompanies ? 'CREATE TABLE public.companies (id bigint PRIMARY KEY, code text UNIQUE, name text);' : ''}
      INSERT INTO public.companies (id, code, name) VALUES (1, 'HOUZS', 'Houzs'), (2, '2990', '2990') ON CONFLICT DO NOTHING;
      CREATE TABLE scm.product_models (id uuid PRIMARY KEY, model_code text, name text, company_id bigint);
      CREATE TABLE scm.mfg_products (id text PRIMARY KEY, code text, model_id uuid, sell_price_sen integer, cost_price_sen integer, company_id bigint);
      CREATE TABLE scm.mfg_sales_order_items (id uuid PRIMARY KEY, doc_no text);
      CREATE TABLE scm.my_localities (id serial PRIMARY KEY, postcode text, city text, state text);
      CREATE TABLE scm.pending_slip_uploads (id serial PRIMARY KEY, upload_session_id text UNIQUE, r2_key text, content_type text, content_size integer);
      CREATE TABLE scm.delivery_orders (id uuid PRIMARY KEY, do_number text NOT NULL, company_id bigint, status scm.vp_photo_test_status, delivered_at timestamptz,
        city text, building_type text, pod_r2_key text, pod_photo_keys jsonb NOT NULL DEFAULT '[]', debtor_name text, phone text, email text, address1 text, address2 text,
        postcode text, signature_data text, pod_lat numeric, pod_lng numeric, driver_name text, agent text, note text, notes text, local_total_sen integer);
      CREATE TABLE scm.delivery_order_items (id serial PRIMARY KEY, delivery_order_id uuid, so_item_id uuid, item_code text, item_group text, description text, description2 text,
        qty integer, variants jsonb, notes text, unit_price_sen integer, line_no integer, created_at timestamptz DEFAULT now());
    `);
    const stmts = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
    for (const _twice of [1, 2]) await sql.begin(async (tx) => { for (const st of stmts) await tx.unsafe(st); });
  });

  afterAll(async () => {
    await sql.unsafe(`${DROP_FIXTURE} DROP TYPE IF EXISTS scm.vp_photo_test_status; ${madeCompanies ? 'DROP TABLE IF EXISTS public.companies CASCADE;' : ''}`);
    await sql.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await sql.unsafe(`
      TRUNCATE scm.venture_portal_delivery_state, scm.delivery_orders, scm.delivery_order_items, scm.mfg_products, scm.product_models,
        scm.mfg_sales_order_items, scm.my_localities, scm.pending_slip_uploads;
      UPDATE public.companies SET code = '2990' WHERE id = 2;
      INSERT INTO scm.product_models VALUES ('${MODEL}', 'Demo', 'PRIVATE model name', 2);
      INSERT INTO scm.mfg_products VALUES ('p1', 'DEMO-2A(LHF)', '${MODEL}', 77701, 77702, 2), ('p2', 'DEMO-L(RHF)', '${MODEL}', 77703, 77704, 2), ('p3', 'DEMO-2A(LHF)', NULL, 1, 1, 1);
      INSERT INTO scm.mfg_sales_order_items VALUES ('33333333-3333-4333-8333-333333333333', '2990-SO-9999-001');
      INSERT INTO scm.my_localities (postcode, city, state) VALUES ('47000', 'Petaling Jaya', 'Selangor'), ('47100', 'Petaling Jaya', 'Selangor');
      INSERT INTO scm.pending_slip_uploads (upload_session_id, r2_key, content_type, content_size) VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '${key(1)}', 'image/webp', 94294);
      INSERT INTO scm.delivery_orders VALUES ('${A}', '2990-DO-9999-001', 2, 'DELIVERED', '2099-01-05 07:12:00+00', ' petaling jaya', 'Condo', '${key(1)}', '${keys(1, 2)}',
        'PRIVATE NAME', 'PRIVATE PHONE', 'PRIVATE EMAIL', 'PRIVATE ADDRESS', 'PRIVATE ADDRESS 2', 'PRIVATE POSTCODE', 'PRIVATE SIGNATURE', 3.0738, 101.5183, 'PRIVATE DRIVER', 'PRIVATE SALES', 'PRIVATE NOTE', 'PRIVATE NOTES', 77705);
      INSERT INTO scm.delivery_order_items (delivery_order_id, so_item_id, item_code, item_group, description, description2, qty, variants, notes, unit_price_sen, line_no) VALUES
        ('${A}', '33333333-3333-4333-8333-333333333333', 'DEMO-L(RHF)', 'sofa', 'PRIVATE', 'PRIVATE', 1,
          '{"x":178,"y":0,"rot":0,"cellIndex":1,"buildKey":"build-1","seatHeight":"28","summary":"PRIVATE 24","fabricCode":"XX-001","colourLabel":"XX-001 Sand","legHeight":"6\\"","specials":["Latex Seat",{"note":"PRIVATE"}],"remark":"PRIVATE","extraAddonNote":"PRIVATE","extraAddonAmountRM":77706}', 'PRIVATE', 77707, 2),
        ('${A}', NULL, 'DEMO-2A(LHF)', 'sofa', NULL, NULL, 1, '{"depth":"30","sofaLegHeight":"2\\""}', NULL, 0, 1),
        ('${A}', NULL, 'DEMO-ZEROED', 'sofa', NULL, NULL, 0, '{}', NULL, 0, 3),
        ('${A}', NULL, 'PILLOW', 'accessory', NULL, NULL, 1, '{}', NULL, 0, 4);
    `);
  });

  test('a delivered sofa with photos goes with its named fields, and nothing private with it', async () => {
    const [d, ...rest] = await deliveries();
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ deliveryId: A, doNo: '2990-DO-9999-001', state: 'delivered', deliveredAt: '2099-01-05T07:12:00Z', town: 'Petaling Jaya', homeType: 'Condo', tries: 0 });
    expect(d!.photos).toEqual([
      { photoId: expect.stringMatching(/^[0-9a-f-]{36}$/), n: 1, key: key(1), mime: 'image/webp', bytes: 94294 },
      { photoId: expect.stringMatching(/^[0-9a-f-]{36}$/), n: 2, key: key(2), mime: 'image/webp', bytes: null },
    ]);
    expect(d!.lines).toEqual([
      { itemCode: 'DEMO-2A(LHF)', qty: 1, modelId: MODEL, modelCode: 'Demo', seatSize: '30', leg: '2"' },
      { itemCode: 'DEMO-L(RHF)', qty: 1, modelId: MODEL, modelCode: 'Demo', orderNo: '2990-SO-9999-001', buildKey: 'build-1', cellIndex: 1, x: 178, y: 0, rot: 0,
        seatSize: '28', fabricCode: 'XX-001', colour: 'XX-001 Sand', leg: '6"', specials: ['Latex Seat'] },
    ]);
    expect(JSON.stringify(await due())).not.toMatch(/PRIVATE|777\d\d|3\.0738|101\.5183/);
  });

  test('a photo keeps its id wherever it stands, and the id does not give the file away', async () => {
    const before = (await deliveries())[0]!.photos;
    await setDo(`pod_photo_keys = '${keys(3, 1, 2)}'`);
    const after = (await deliveries())[0]!.photos;
    expect(after.map((p) => p.photoId).slice(1)).toEqual(before.map((p) => p.photoId));
    expect(new Set(after.map((p) => p.photoId)).size).toBe(3);
    expect(key(1)).not.toContain(before[0]!.photoId as string);
  });

  test('a town the locality list does not know is left blank', async () => {
    for (const city of ['12, Jalan Demo 3', '', null]) {
      await sql`UPDATE scm.delivery_orders SET city = ${city}, building_type = NULL`;
      expect((await deliveries())[0]).toMatchObject({ town: '', homeType: '' });
    }
  });

  test('only what has arrived, with a photo and a sofa, in 2990', async () => {
    for (const status of DO_STATUSES) {
      await setDo(`status = '${status}'`);
      expect([status, (await deliveries()).length]).toEqual([status, (DO_ARRIVED_STATES as readonly string[]).includes(status) ? 1 : 0]);
    }
    await setDo(`status = 'DELIVERED', pod_photo_keys = '[]', pod_r2_key = NULL`);
    expect(await deliveries()).toEqual([]);
    await setDo(`pod_r2_key = '${key(1)}'`);
    expect((await deliveries())[0]!.photos.map((p) => p.key)).toEqual([key(1)]);
    await sql`UPDATE scm.delivery_order_items SET item_group = 'bedframe' WHERE item_group = 'sofa'`;
    expect(await deliveries()).toEqual([]);
    expect(await due(1)).toBeNull();
    expect(await due(99)).toBeNull();
  });

  test('sent once it is sent, and again only when something the portal shows has changed', async () => {
    await markSent();
    expect(await deliveries()).toEqual([]);
    await setDo(`debtor_name = 'PRIVATE other', note = 'PRIVATE other', local_total_sen = 1`);
    await sql`UPDATE scm.delivery_order_items SET unit_price_sen = 5, notes = 'PRIVATE other'`;
    expect(await deliveries()).toEqual([]);
    for (const change of [`pod_photo_keys = '${keys(1, 2, 3)}'`, `city = 'PETALING JAYA '`, `building_type = 'Landed'`]) {
      await setDo(change);
      expect([change, (await deliveries()).length]).toEqual([change, change.startsWith('city') ? 0 : 1]);
      await markSent();
    }
    await sql`UPDATE scm.delivery_order_items SET variants = variants || '{"seatHeight":"24"}' WHERE item_code = 'DEMO-L(RHF)'`;
    expect(await deliveries()).toHaveLength(1);
  });

  test('undone, cancelled, emptied or gone: withdrawn once, and only if the portal may hold it', async () => {
    const gone = [`UPDATE scm.delivery_orders SET status = 'DISPATCHED', pod_photo_keys = '[]', pod_r2_key = NULL`, `UPDATE scm.delivery_orders SET status = 'CANCELLED'`,
      `UPDATE scm.delivery_order_items SET item_group = 'accessory'`, `DELETE FROM scm.delivery_orders`];
    for (const change of gone) {
      await sql.unsafe('TRUNCATE scm.venture_portal_delivery_state');
      const [id, doNo] = ['00000000-0000-4000-8000-0000000000f1', `2990-DO-${gone.indexOf(change)}`];
      await sql`INSERT INTO scm.delivery_orders (id, do_number, company_id, status, pod_photo_keys) VALUES (${id}, ${doNo}, 2, 'DELIVERED', ${sql.json([key(1)])}) ON CONFLICT (id) DO NOTHING`;
      await sql`INSERT INTO scm.delivery_order_items (delivery_order_id, item_code, item_group, qty, variants) VALUES (${id}, 'DEMO-2A(LHF)', 'sofa', 1, '{}')`;
      await markSent();
      await sql.unsafe(change);
      const back = await deliveries();
      expect(back.length).toBeGreaterThan(0);
      for (const d of back) expect(d).toMatchObject({ state: 'withdrawn', deliveredAt: null, town: '', homeType: '', photos: [], lines: [] });
      await markSent();
      expect(await deliveries()).toEqual([]);
      await sql.unsafe(`DELETE FROM scm.delivery_orders; DELETE FROM scm.delivery_order_items`);
    }
  });

  test('never sent and cancelled: the portal hears nothing', async () => {
    await setDo(`status = 'CANCELLED'`);
    expect(await deliveries()).toEqual([]);
  });

  test('a delivery the portal may hold half of is withdrawn too, and delivered again is sent again', async () => {
    await sql`INSERT INTO scm.venture_portal_delivery_state (delivery_order_id, company_id, do_number, last_outcome) VALUES (${A}, 2, '2990-DO-9999-001', 'retry')`;
    await setDo(`status = 'CANCELLED'`);
    expect((await deliveries())[0]!.state).toBe('withdrawn');
    await markSent();
    await setDo(`status = 'DELIVERED'`);
    expect((await deliveries())[0]!.state).toBe('delivered');
  });

  test('a renamed company sends nothing; it does not withdraw everything', async () => {
    await markSent();
    await sql`UPDATE public.companies SET code = 'X2990' WHERE id = 2`;
    expect(await due()).toBeNull();
    expect((await sql`SELECT count(*)::int AS n FROM scm.vp_delivery_rows(2)`)[0]!.n).toBe(0);
  });

  test('refused waits for a change; not answered is tried six times, then once an hour', async () => {
    const digest = (await deliveries())[0]!.digest;
    await sql`INSERT INTO scm.venture_portal_delivery_state (delivery_order_id, company_id, do_number, last_digest, last_outcome, last_error, last_attempt_at, attempts)
              VALUES (${A}, 2, '2990-DO-9999-001', ${digest}, 'failed', 'http 422', now(), 1)`;
    expect(await due()).toMatchObject({ refused: ['2990-DO-9999-001'], deliveries: [] });
    for (const [attempts, minutes, sends] of [[5, 0, 1], [6, 59, 0], [6, 61, 1]] as const) {
      await sql`UPDATE scm.venture_portal_delivery_state SET last_outcome = 'retry', attempts = ${attempts}, last_attempt_at = now() - ${`${minutes} minutes`}::interval`;
      const d = await deliveries();
      expect([attempts, minutes, d.length]).toEqual([attempts, minutes, sends]);
      if (sends) expect(d[0]!.tries).toBe(attempts);
    }
    await sql`UPDATE scm.venture_portal_delivery_state SET last_outcome = 'failed', attempts = 6, last_attempt_at = now()`;
    await setDo(`building_type = 'Landed'`);
    expect(await due()).toMatchObject({ refused: [], deliveries: [{ tries: 0 }] });
  });

  test('a run takes its share, never tried first, and the page counts the rest', async () => {
    await sql`UPDATE scm.delivery_orders SET delivered_at = '2099-01-05'`;
    for (const n of [2, 3]) {
      const id = `00000000-0000-4000-8000-00000000000${n}`;
      await sql`INSERT INTO scm.delivery_orders (id, do_number, company_id, status, delivered_at, pod_photo_keys) VALUES (${id}, ${`2990-DO-9999-00${n}`}, 2, 'DELIVERED', ${`2099-01-0${n}`}, ${sql.json([key(n)])})`;
      await sql`INSERT INTO scm.delivery_order_items (delivery_order_id, item_code, item_group, qty, variants) VALUES (${id}, 'DEMO-2A(LHF)', 'Sofa', 1, '{}')`;
    }
    expect((await due(CO, 2))!.deliveries.map((d) => d.doNo)).toEqual(['2990-DO-9999-002', '2990-DO-9999-003']);
    await sql`INSERT INTO scm.venture_portal_delivery_state (delivery_order_id, company_id, do_number, last_outcome, last_error, last_attempt_at)
              VALUES ('00000000-0000-4000-8000-000000000002', 2, '2990-DO-9999-002', 'retry', 'photo 1: http 500', now())`;
    expect((await deliveries()).map((d) => d.doNo)).toEqual(['2990-DO-9999-003', '2990-DO-9999-001', '2990-DO-9999-002']);
    expect(await summary()).toMatchObject({ sentDeliveries: 0, sentPhotos: 0, waitingDeliveries: 3, waitingPhotos: 4,
      notes: [{ doNo: '2990-DO-9999-002', outcome: 'retry', note: 'photo 1: http 500' }] });
    await markSent();
    expect(await summary()).toMatchObject({ sentDeliveries: 3, sentPhotos: 4, waitingDeliveries: 0, waitingPhotos: 0, refusedDeliveries: 0 });
    await sql`UPDATE scm.venture_portal_delivery_state SET sent_photos = 1, last_error = 'photo 2: the portal did not take it (http 413)' WHERE delivery_order_id = ${A}`;
    expect(await summary()).toMatchObject({ sentDeliveries: 3, sentPhotos: 3 });
  });

  test('a refused delivery stays at the top of the page however many others went with a note', async () => {
    const digest = (await deliveries())[0]!.digest;
    await sql`INSERT INTO scm.venture_portal_delivery_state (delivery_order_id, company_id, do_number, last_digest, last_outcome, last_error, last_attempt_at)
              VALUES (${A}, 2, '2990-DO-9999-001', ${digest}, 'failed', 'http 422', now() - interval '9 days')`;
    await sql`INSERT INTO scm.venture_portal_delivery_state (delivery_order_id, company_id, do_number, last_outcome, last_error, last_attempt_at)
              SELECT ('00000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 2, '2990-DO-8888-' || n, CASE WHEN n = 1 THEN 'retry' ELSE 'sent' END, 'a note', now() FROM generate_series(1, 60) n`;
    const s = await summary();
    const notes = s.notes as Array<{ doNo: string; outcome: string }>;
    expect(s.refusedDeliveries).toBe(1);
    expect(notes).toHaveLength(50);
    expect(notes.slice(0, 3).map((n) => n.outcome)).toEqual(['failed', 'retry', 'sent']);
    expect(notes[0]!.doNo).toBe('2990-DO-9999-001');
    await setDo(`building_type = 'Landed'`);
    expect((await summary()).refusedDeliveries).toBe(0);
  });
});
