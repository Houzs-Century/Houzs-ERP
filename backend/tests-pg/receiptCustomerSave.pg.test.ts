import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { pgTransactionSupabase, settleScmStatements } from '../src/scm/lib/pg-supabase-transaction';
import { saveReceiptCustomer } from '../src/scm/routes/accounting-receipts';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* owner 2026-12-28: one official receipt's customer details, changed on that receipt alone. The columns come from
 * *_acc_official_receipt_customer_details.sql and the save runs on the real transaction client: the receipt and its
 * Trail row commit together or not at all, and two people saving the same field do not write over each other.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

const CO = 2;
const ANA = '00000000-0000-4000-8000-0000000000b1';
const ctx = {
  get: (k: string) => (k === 'houzsUser' ? { id: 41, name: 'Finance Ana' } : undefined),
  json: (body: unknown, status = 200) => new Response(JSON.stringify(body), { status }),
} as unknown as Parameters<typeof saveReceiptCustomer>[0];

const DROP = 'DROP TABLE IF EXISTS scm.acc_official_receipts, scm.mfg_sales_orders, scm.sales_invoices, scm.staff, scm.entity_audit_log CASCADE;';
const TABLES = `
  CREATE TABLE scm.acc_official_receipts (
    id bigint PRIMARY KEY, company_id integer NOT NULL, or_number text NOT NULL, status text NOT NULL, payment_source text NOT NULL, payment_id text NOT NULL,
    doc_no text, customer_name text, method text, amount_sen bigint NOT NULL, paid_at date);
  CREATE TABLE scm.mfg_sales_orders (
    company_id bigint NOT NULL, doc_no text NOT NULL, debtor_name text, phone text, email text, address1 text, address2 text, city text, postcode text, customer_state text);
  CREATE TABLE scm.staff (id uuid PRIMARY KEY, user_id bigint, name text);
  CREATE TABLE scm.entity_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, entity_type text NOT NULL, entity_id text NOT NULL, entity_doc_no text, action text NOT NULL, actor_id uuid,
    actor_name_snapshot text, actor_user_id bigint, field_changes jsonb NOT NULL DEFAULT '[]', status_snapshot text, source text, note text, created_at timestamptz NOT NULL DEFAULT now(),
    impersonator_name text, acting_staff_name text);`;
const ROWS = `
  INSERT INTO scm.staff VALUES ('${ANA}', 41, 'Finance Ana');
  INSERT INTO scm.mfg_sales_orders VALUES (${CO}, '2990-SO-2612-900', 'Tan Ah Kow', '+60123456789', 'ahkow@example.com', 'No. 5, Jalan Bunga Raya', NULL, 'Puchong', '47100', 'Selangor');
  INSERT INTO scm.acc_official_receipts (id, company_id, or_number, status, payment_source, payment_id, doc_no, customer_name, method, amount_sen, paid_at) VALUES
    (1, ${CO}, '2990-HOR-2612-901', 'FORMAL', 'SOPAY', 'p1', '2990-SO-2612-900', 'Tan Ah Kow', 'merchant', 123400, '2026-12-08'),
    (2, ${CO}, '2990-HOR-2612-902', 'FORMAL', 'SOPAY', 'p2', '2990-SO-2612-900', 'Tan Ah Kow', 'cash', 1000, '2026-12-09'),
    (3, 1, 'HC-HOR-2612-903', 'FORMAL', 'SOPAY', 'p3', '2990-SO-2612-900', 'Tan Ah Kow', 'cash', 1000, '2026-12-09');`;

let sql: Sql;
let theirs: Sql;

const migrate = async () => {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('_acc_official_receipt_customer_details.sql'));
  if (files.length !== 1) throw new Error(`expected one *_acc_official_receipt_customer_details.sql, found ${files.length}`);
  const statements = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await sql.begin(async (tx) => { for (const s of statements) await tx.unsafe(s); });
};

/** runScmPgCommand's own shape: one transaction, and a refused answer rolls it back. */
const save = async (id: number, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
  let refused: Response | null = null;
  const answer = await sql.begin(async (tx) => {
    const res = await saveReceiptCustomer(ctx, pgTransactionSupabase(tx as unknown as Sql), CO, id, body);
    await settleScmStatements(tx as unknown as Sql);
    if (!res.ok) { refused = res; throw new Error('refused'); }
    return res;
  }).catch((e: unknown) => { if (refused) return refused; throw e; });
  return { status: answer.status, body: await answer.json() as Record<string, unknown> };
};
const receipts = async () => (await sql`
  SELECT id::int AS id, customer_name, customer_phone, customer_address, customer_email, status, amount_sen::int AS amount_sen FROM scm.acc_official_receipts ORDER BY id`).map((r) => ({ ...r }));
const trail = async () => (await sql`
  SELECT entity_type, entity_id, entity_doc_no, company_id::int AS company_id, action, actor_id, actor_name_snapshot, jsonb_typeof(field_changes) AS shape, field_changes FROM scm.entity_audit_log ORDER BY created_at, id`).map((r) => ({ ...r }));

describePg('the customer details of one official receipt', () => {
  beforeAll(() => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 1, prepare: false, fetch_types: false, onnotice: () => {} });
    theirs = postgres(url, { max: 2, prepare: false, fetch_types: false, onnotice: () => {} });
  });
  beforeEach(async () => {
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS scm; ${DROP} ${TABLES} ${ROWS}`);
    await migrate();
  });
  afterAll(async () => {
    await sql.unsafe(DROP);
    await Promise.all([sql.end({ timeout: 5 }), theirs.end({ timeout: 5 })]);
  });

  test('the columns are empty on every receipt on file, and the migration runs twice', async () => {
    await migrate();
    expect(await receipts()).toEqual([1, 2, 3].map((id) => ({
      id, customer_name: 'Tan Ah Kow', customer_phone: null, customer_address: null, customer_email: null, status: 'FORMAL', amount_sen: id === 1 ? 123_400 : 1_000,
    })));
  });

  test('a save writes that receipt and its Trail row together, and no other receipt', async () => {
    const before = await receipts();
    expect(await save(1, { name: 'Tan Ah Seng', phone: '019-8765432', address: 'Lot 9\nShah Alam', email: 'a@example.com' })).toEqual({ status: 200, body: { ok: true } });
    expect(await receipts()).toEqual([
      { ...before[0], customer_name: 'TAN AH SENG', customer_phone: '+60198765432', customer_address: 'LOT 9\nSHAH ALAM', customer_email: 'a@example.com' }, before[1], before[2],
    ]);
    expect(await trail()).toEqual([{
      entity_type: 'OFFICIAL_RECEIPT', entity_id: '1', entity_doc_no: '2990-HOR-2612-901', company_id: CO, action: 'UPDATE', actor_id: ANA, actor_name_snapshot: 'Finance Ana', shape: 'array',
      field_changes: [
        { field: 'customerName', from: 'Tan Ah Kow', to: 'TAN AH SENG' }, { field: 'phone', from: '+60123456789', to: '+60198765432' },
        { field: 'address', from: 'No. 5, Jalan Bunga Raya\n47100 Puchong\nSelangor', to: 'LOT 9\nSHAH ALAM' }, { field: 'email', from: null, to: 'a@example.com' },
      ],
    }]);
    await save(1, { phone: '012-3456789', address: 'No. 5, Jalan Bunga Raya\n47100 Puchong\nSelangor' });
    expect((await receipts())[0]).toMatchObject({ customer_phone: null, customer_address: null });
  });

  test("another company's receipt is not found, and nothing is written", async () => {
    const before = await receipts();
    expect(await save(3, { name: 'New' })).toMatchObject({ status: 404 });
    expect(await receipts()).toEqual(before);
  });

  test('with no Trail row the receipt is left as it was', async () => {
    const before = await receipts();
    await sql.unsafe('ALTER TABLE scm.entity_audit_log ADD CONSTRAINT refuse_all CHECK (false) NOT VALID');
    expect(await save(1, { name: 'Tan Ah Seng' })).toMatchObject({ status: 409, body: { error: 'audit_trail_unavailable' } });
    expect(await receipts()).toEqual(before);
  });

  test('two people on the same field: the second waits, sees the first and is refused', async () => {
    let saved!: () => void;
    const wait = new Promise<void>((resolve) => { saved = resolve; });
    let locked!: () => void;
    const held = new Promise<void>((resolve) => { locked = resolve; });
    const first = theirs.begin(async (tx) => {
      await tx`UPDATE scm.acc_official_receipts SET customer_phone = '+60155555555' WHERE id = 1`;
      locked();
      await wait;
    });
    await held;
    const second = save(1, { phone: '019-8765432' });
    const blocked = async () => (await theirs<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n > 0;
    await expect.poll(blocked, { timeout: 10_000 }).toBe(true);
    saved();
    await first;
    expect(await second).toMatchObject({ status: 409, body: { error: 'changed_meanwhile' } });
    expect((await receipts())[0]).toMatchObject({ customer_phone: '+60155555555' });
    expect(await trail()).toEqual([]);
  });
});
