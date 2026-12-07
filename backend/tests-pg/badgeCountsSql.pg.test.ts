/* The sidebar badge counts moved from PostgREST HEAD reads (one billed Supabase
   log row each, every minute per open tab) to one SQL read each through the
   request's env.DB. This holds the SQL to the old answer on real Postgres,
   through the same D1 shim production uses: fair-pending against the fake
   PostgREST read it replaced, the payment waiting count against the page's own
   stage rule, and the status counts against a plain filter — for company 1,
   company 2 and an unresolved company. */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { d1Compat } from '../src/db/d1-compat';
import {
  countSql, PAYMENT_WAITING_COUNT_SQL, SO_AMENDMENT_PENDING_SQL, statusCountSql, type CountDb,
  type StatusCountTable,
} from '../src/scm/lib/badge-counts-sql';
import { countFairPending, FAIR_PENDING_COUNT_SQL } from '../src/scm/lib/fair-pending';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { awaitsRefundApproval, requestStage } from '../src/scm/lib/payment-request';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const STATUS_TABLES: StatusCountTable[] = ['po_amendments', 'product_requests', 'so_payment_backdate_requests', 'stock_takes'];

const DDL = `
  CREATE SCHEMA IF NOT EXISTS scm;
  DROP TABLE IF EXISTS scm.mfg_sales_orders, scm.acc_payment_requests, scm.ap_invoices, scm.payment_vouchers,
    scm.so_amendments, ${STATUS_TABLES.map((t) => `scm.${t}`).join(', ')} CASCADE;
  CREATE TABLE scm.mfg_sales_orders (
    doc_no text PRIMARY KEY, company_id bigint NOT NULL, so_date date, status text, project_id bigint,
    fair_match text, fair_put_aside_at timestamptz
  );
  CREATE TABLE scm.ap_invoices (id text PRIMARY KEY, status text NOT NULL);
  CREATE TABLE scm.payment_vouchers (id text PRIMARY KEY, status text NOT NULL);
  CREATE TABLE scm.acc_payment_requests (
    id text PRIMARY KEY, company_id bigint NOT NULL, status text NOT NULL, pv_id text, ap_invoice_id text,
    refund_source_doc_no text, refund_approved_at timestamptz
  );
  CREATE TABLE scm.so_amendments (id text PRIMARY KEY, company_id bigint NOT NULL, status text NOT NULL, lane text, pair_approved_at timestamptz);
  ${STATUS_TABLES.map((t) => `CREATE TABLE scm.${t} (id text PRIMARY KEY, company_id bigint NOT NULL, status text NOT NULL);`).join('\n  ')}
`;

const so = (doc_no: string, over: Row): Row => ({
  doc_no, company_id: 1, so_date: '2026-10-06', status: 'CONFIRMED', project_id: null, fair_match: null,
  fair_put_aside_at: null, ...over,
});
const req = (id: string, status: string, over: Row = {}): Row => ({
  id, company_id: 1, status, pv_id: null, ap_invoice_id: null, refund_source_doc_no: null, refund_approved_at: null, ...over,
});

function world(): Record<string, Row[]> {
  const status = (prefix: string, open: string): Row[] => [
    { id: `${prefix}-1`, company_id: 1, status: open }, { id: `${prefix}-2`, company_id: 1, status: open },
    { id: `${prefix}-3`, company_id: 1, status: 'APPROVED' }, { id: `${prefix}-4`, company_id: 2, status: open },
  ];
  return {
    mfg_sales_orders: [
      so('A', { fair_match: 'AMBIGUOUS' }), so('B', { fair_match: 'UNMATCHED', so_date: '2026-08-01' }),
      so('C', { fair_match: 'PENDING' }), so('D', { fair_match: 'NO_FAIR' }),
      so('E', { so_date: '2026-09-01' }), so('F', { so_date: '2026-08-31' }), so('G', { so_date: null }),
      so('H', { fair_match: 'PICKED', project_id: 9 }), so('I', { fair_match: 'AMBIGUOUS', project_id: 9 }),
      so('J', { fair_match: 'PENDING', status: 'CANCELLED' }), so('K', { fair_match: 'PENDING', status: null }),
      so('L', { fair_match: 'PENDING', fair_put_aside_at: '2026-10-21T00:00:00Z' }),
      so('M', { company_id: 2, fair_match: 'PENDING' }), so('N', { company_id: 2 }),
    ],
    ap_invoices: [{ id: 'api-1', status: 'POSTED' }, { id: 'api-2', status: 'CANCELLED' }],
    payment_vouchers: [{ id: 'pv-1', status: 'DRAFT' }, { id: 'pv-2', status: 'CANCELLED' }],
    acc_payment_requests: [
      req('r-sub', 'SUBMITTED'), req('r-pv-live', 'VOUCHERED', { pv_id: 'pv-1' }),
      req('r-pv-gone', 'VOUCHERED', { pv_id: 'pv-2' }), req('r-api-gone', 'VOUCHERED', { ap_invoice_id: 'api-2' }),
      req('r-api-live', 'VOUCHERED', { pv_id: 'pv-2', ap_invoice_id: 'api-1' }),
      req('r-api-gone-pv-live', 'VOUCHERED', { pv_id: 'pv-1', ap_invoice_id: 'api-2' }),
      req('r-none', 'VOUCHERED'), req('r-back', 'REJECTED'), req('r-off', 'WITHDRAWN'),
      req('r-refund-wait', 'SUBMITTED', { refund_source_doc_no: 'SO-1' }),
      req('r-refund-ok', 'SUBMITTED', { refund_source_doc_no: 'SO-2', refund_approved_at: '2026-11-27T03:00:00Z' }),
      req('r-other-co', 'SUBMITTED', { company_id: 2 }), req('r-other-none', 'VOUCHERED', { company_id: 2 }),
    ],
    so_amendments: [
      { id: 'a1', company_id: 1, status: 'REQUESTED', lane: 'LINES' }, { id: 'a2', company_id: 1, status: 'REQUESTED', lane: 'PRICE' },
      { id: 'a3', company_id: 1, status: 'REQUESTED', lane: null }, { id: 'a4', company_id: 1, status: 'SENT', lane: 'LINES' },
      { id: 'a5', company_id: 1, status: 'REQUESTED', lane: 'DELIVERY' }, { id: 'a6', company_id: 2, status: 'REQUESTED', lane: 'LINES' },
      { id: 'a7', company_id: 1, status: 'REQUESTED', lane: 'LINES', pair_approved_at: '2026-12-04T03:00:00Z' },
    ],
    po_amendments: status('po', 'REQUESTED'),
    product_requests: status('pr', 'REQUESTED'),
    so_payment_backdate_requests: status('bd', 'REQUESTED'),
    stock_takes: status('st', 'PENDING_APPROVAL'),
  };
}

async function seed(s: Sql, t: Record<string, Row[]>): Promise<void> {
  for (const [name, rows] of Object.entries(t)) {
    for (const r of rows) {
      const cols = Object.keys(r);
      await s.unsafe(`INSERT INTO scm.${name} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => r[k]) as never[]);
    }
  }
}

const inCompany = (company: number | null) => (r: Row) => company == null || r.company_id === company;

const OPEN_STATUS: Record<StatusCountTable, string> = {
  po_amendments: 'REQUESTED', product_requests: 'REQUESTED', so_payment_backdate_requests: 'REQUESTED', stock_takes: 'PENDING_APPROVAL',
};

function waitingByStage(company: number | null): number {
  const t = world();
  const inv = new Map(t.ap_invoices!.map((r) => [r.id, r.status]));
  const pv = new Map(t.payment_vouchers!.map((r) => [r.id, r.status]));
  return t.acc_payment_requests!.filter(inCompany(company)).filter((q) => {
    const i = q.ap_invoice_id ? { id: String(q.ap_invoice_id), status: inv.get(q.ap_invoice_id) } : null;
    const v = q.pv_id ? { id: String(q.pv_id), status: pv.get(q.pv_id) } : null;
    const stage = requestStage(String(q.status), v as never, false, i as never);
    if (awaitsRefundApproval(q, stage)) return false;
    return stage === 'SUBMITTED' || stage === 'VOUCHER_CANCELLED';
  }).length;
}

async function fairPendingViaPostgrest(company: number | null): Promise<number> {
  const scope = <Q,>(q: Q): Q => (company == null ? q : (q as unknown as { eq(c: string, v: unknown): Q }).eq('company_id', company));
  // The fake's chained .neq() keeps a NULL status; PostgREST's `<>` drops it. Order K is pinned by the "A B C D E" test.
  const withStatus = world().mfg_sales_orders!.filter((r) => r.status != null);
  const res = await countFairPending(fakeSb({ mfg_sales_orders: withStatus }), scope);
  if (!res.ok) throw new Error('fake read failed');
  return res.count;
}

describePg('badge counts in SQL (real Postgres, through the D1 shim)', () => {
  let client: Sql;
  let db: CountDb;
  beforeAll(async () => {
    client = postgres(url, { max: 1, onnotice: () => {} });
    await client.unsafe(DDL);
    await seed(client, world());
    db = d1Compat(() => client) as unknown as CountDb;
  });
  afterAll(async () => { await client?.end(); });

  test.each([[1], [2], [null]])('company %s: Fair Links to Settle counts what the PostgREST read counted', async (company) => {
    expect(await countSql(db, FAIR_PENDING_COUNT_SQL, company)).toBe(await fairPendingViaPostgrest(company));
  });

  test('company 1: A B C D E are listed; an order with no status is not', async () => {
    expect(await countSql(db, FAIR_PENDING_COUNT_SQL, 1)).toBe(5);
  });

  test.each([[1], [2], [null]])('company %s: payment requests waiting for Finance match the page stage', async (company) => {
    expect(await countSql(db, PAYMENT_WAITING_COUNT_SQL, company)).toBe(waitingByStage(company));
  });

  test.each([
    [['LINES'], false, 1], [['LINES', 'PRICE'], false, 2], [[], true, 1], [['LINES', 'DELIVERY'], true, 3], [[], false, 0],
  ])('SO amendments for lanes %j, legacy %s: %i', async (lanes, legacy, expected) => {
    expect(await countSql(db, SO_AMENDMENT_PENDING_SQL, 1, (lanes as string[]).join(','), legacy)).toBe(expected);
  });

  test.each(STATUS_TABLES.flatMap((t) => [[t, 1], [t, 2], [t, null]] as Array<[StatusCountTable, number | null]>))(
    '%s for company %s counts the open rows',
    async (table, company) => {
      const expected = world()[table]!.filter(inCompany(company)).filter((r) => r.status === OPEN_STATUS[table]).length;
      expect(await countSql(db, statusCountSql(table, OPEN_STATUS[table]), company)).toBe(expected);
    },
  );
});
