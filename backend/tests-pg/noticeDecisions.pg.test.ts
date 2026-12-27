import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { d1Compat } from '../src/db/d1-compat';
import { loadNoticeFacts, type NoticeFact } from '../src/lib/noticeDecisions';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const ME = 5;
const NOW = Date.parse('2026-12-27T00:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const DROP = `DROP TABLE IF EXISTS public.announcements, public.users, public.hr_leave_requests, public.hr_punch_corrections, public.hr_ot_claims,
    scm.so_amendments, scm.po_amendments, scm.document_cancel_requests, scm.so_payment_backdate_requests,
    scm.product_requests, scm.payment_vouchers, scm.staff CASCADE;`;

const DDL = `
  CREATE SCHEMA IF NOT EXISTS scm;
  ${DROP}
  CREATE TABLE public.announcements (id text PRIMARY KEY, title text, body text, source text, is_active integer DEFAULT 1,
    target_type text DEFAULT 'USER_IDS', target_user_ids text, created_at text, expires_at text);
  CREATE TABLE public.users (id integer PRIMARY KEY, name text);
  CREATE TABLE scm.staff (id uuid PRIMARY KEY, name text, user_id integer);
  CREATE TABLE scm.so_amendments (id uuid PRIMARY KEY, company_id bigint, so_doc_no text, amendment_no text, status text, lane text, resolution text,
    so_approved_by uuid, so_approved_at timestamptz, rejected_by uuid, rejected_at timestamptz, purchaser_ok_by uuid, purchaser_ok_at timestamptz,
    pair_approved_by uuid, pair_approved_at timestamptz, updated_at timestamptz DEFAULT now());
  CREATE TABLE scm.po_amendments (id uuid PRIMARY KEY, company_id bigint, po_number text, amendment_no text, status text, resolution text,
    approved_by uuid, approved_at timestamptz, rejected_by uuid, rejected_at timestamptz, updated_at timestamptz DEFAULT now());
  CREATE TABLE scm.document_cancel_requests (id uuid PRIMARY KEY, company_id bigint, doc_number text, status text, requested_at timestamptz,
    l1_by integer, l1_by_name text, l1_at timestamptz, l2_by integer, l2_by_name text, l2_at timestamptz,
    rejected_by integer, rejected_by_name text, rejected_at timestamptz, updated_at timestamptz DEFAULT now());
  CREATE TABLE scm.so_payment_backdate_requests (id uuid PRIMARY KEY, company_id bigint, so_doc_no text, status text, requested_at timestamptz,
    decided_by integer, decided_by_name text, decided_at timestamptz, updated_at timestamptz DEFAULT now());
  CREATE TABLE scm.product_requests (id uuid PRIMARY KEY, company_id bigint, request_no text, status text, decided_by text, decided_at timestamptz,
    updated_at timestamptz DEFAULT now());
  CREATE TABLE scm.payment_vouchers (id uuid PRIMARY KEY, company_id bigint, status text, checked_at timestamptz, approved_at timestamptz,
    approved_by text, posted_at timestamptz, updated_at timestamptz DEFAULT now());
  CREATE TABLE public.hr_leave_requests (id integer PRIMARY KEY, company_id bigint, status text, reviewed_by integer, reviewed_at timestamptz);
  CREATE TABLE public.hr_punch_corrections (LIKE public.hr_leave_requests);
  CREATE TABLE public.hr_ot_claims (LIKE public.hr_leave_requests);
`;

const DATA = `
  INSERT INTO public.users VALUES (5, 'ZZTEST Mei'), (6, 'ZZTEST Ben');
  INSERT INTO scm.staff VALUES ('${id(905)}', 'ZZTEST Mei', 5), ('${id(906)}', 'ZZTEST Ben', 6);
  INSERT INTO scm.so_amendments (id, company_id, so_doc_no, amendment_no, status, lane, resolution, so_approved_by, so_approved_at, rejected_by, rejected_at, purchaser_ok_by, purchaser_ok_at) VALUES
    ('${id(1)}', 1, 'ZZ-SO-1', 'ZZ-SO-1/A1', 'REQUESTED', 'LINES', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
    ('${id(2)}', 1, 'ZZ-SO-2', 'ZZ-SO-2/A1', 'SENT', 'LINES', NULL, '${id(906)}', '2026-12-26T01:00:00Z', NULL, NULL, NULL, NULL),
    ('${id(3)}', 1, 'ZZ-SO-3', 'ZZ-SO-3/A1', 'REJECTED', 'LINES', 'REJECTED', NULL, NULL, '${id(905)}', '2026-12-26T02:00:00Z', NULL, NULL),
    ('${id(4)}', 1, 'ZZ-SO-4', 'ZZ-SO-4/A1', 'REQUESTED', 'DELIVERY', NULL, NULL, NULL, NULL, NULL, '${id(906)}', '2026-12-26T03:00:00Z'),
    ('${id(5)}', 2, 'ZZ-SO-5', 'ZZ-SO-5/A1', 'REQUESTED', 'LINES', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
    ('${id(6)}', 1, 'ZZ-SO-6', 'ZZ-SO-6/A1', 'SENT', 'LINES', NULL, '${id(906)}', '2026-10-01T00:00:00Z', NULL, NULL, NULL, NULL);
  INSERT INTO scm.po_amendments (id, company_id, po_number, amendment_no, status, resolution, approved_by, approved_at) VALUES
    ('${id(11)}', 1, 'ZZ-PO-1', 'ZZ-PO-1/A1', 'REQUESTED', NULL, NULL, NULL),
    ('${id(12)}', 1, 'ZZ-PO-2', 'ZZ-PO-2/A1', 'REJECTED', 'WITHDRAWN', NULL, NULL);
  INSERT INTO scm.document_cancel_requests (id, company_id, doc_number, status, requested_at, l1_by, l1_by_name, l1_at) VALUES
    ('${id(21)}', 1, 'ZZ-SO-7', 'REJECTED', '2026-12-01T00:00:00Z', NULL, NULL, NULL),
    ('${id(22)}', 1, 'ZZ-SO-7', 'L1_APPROVED', '2026-12-20T00:00:00Z', 6, 'ZZTEST Ben', '2026-12-21T00:00:00Z');
  INSERT INTO scm.so_payment_backdate_requests (id, company_id, so_doc_no, status, requested_at, decided_by, decided_by_name, decided_at) VALUES
    ('${id(31)}', 1, 'ZZ-SO-8', 'APPROVED', '2026-12-20T00:00:00Z', 6, 'ZZTEST Ben', '2026-12-22T00:00:00Z'),
    ('${id(32)}', 1, 'ZZ-SO-8', 'REQUESTED', '2026-12-20T00:00:05Z', NULL, NULL, NULL);
  INSERT INTO scm.product_requests (id, company_id, request_no, status, decided_by, decided_at) VALUES
    ('${id(41)}', 1, 'ZZ-PDR-1', 'PCO_ISSUED', 'ZZTEST Mei', '2026-12-22T00:00:00Z');
  INSERT INTO scm.payment_vouchers (id, company_id, status, checked_at, approved_at, approved_by, posted_at) VALUES
    ('${id(51)}', 1, 'DRAFT', '2026-12-20T00:00:00Z', NULL, NULL, NULL),
    ('${id(52)}', 1, 'POSTED', '2026-12-20T00:00:00Z', '2026-12-21T00:00:00Z', 'ZZTEST Ben', '2026-12-21T00:00:00Z'),
    ('${id(53)}', 1, 'DRAFT', NULL, NULL, NULL, NULL);
  INSERT INTO public.hr_leave_requests VALUES (61, 1, 'PENDING', NULL, NULL), (62, 1, 'APPROVED', 6, '2026-12-22T00:00:00Z');
`;

const LATER = '2027-01-10T00:00:00.000Z';
const GONE = '2026-12-10T00:00:00.000Z';
const NOTICES: Array<[string, string, string, string, string?]> = [
  ['so-wait', 'so_amendment', 'SO amendment ZZ-SO-1/A1 needs approval', GONE, 'and is waiting for product lines approval.'],
  ['so-moved', 'so_amendment', 'SO amendment ZZ-SO-4/A1 needs approval', LATER, 'and is waiting for product lines approval.'],
  ['so-ok', 'so_amendment', 'SO amendment ZZ-SO-4/A1 needs Purchaser OK', LATER],
  ['so-other', 'so_amendment', 'SO amendment ZZ-SO-2/A1 needs approval', GONE],
  ['so-mine', 'so_amendment', 'SO amendment ZZ-SO-3/A1 needs approval', LATER],
  ['so-co2', 'so_amendment', 'SO amendment ZZ-SO-5/A1 needs approval', LATER],
  ['so-old', 'so_amendment', 'SO amendment ZZ-SO-6/A1 needs approval', GONE],
  ['so-news', 'so_amendment', 'SO amendment ZZ-SO-2/A1 approved', LATER],
  ['po-wait', 'po_amendment', 'PO amendment ZZ-PO-1/A1 needs confirmation', LATER],
  ['po-gone', 'po_amendment', 'PO amendment ZZ-PO-2/A1 needs confirmation', LATER],
  ['c-l1', 'document_cancel', 'Sales Order ZZ-SO-7 — cancellation needs level-1 approval', LATER],
  ['c-l2', `document_cancel:1:${id(22)}`, 'Sales Order ZZ-SO-7 — cancellation needs level-2 approval', LATER],
  ['b-first', `payment_backdate:1:${id(31)}`, 'ZZ-SO-8 — backdated payment needs approval', LATER],
  ['b-second', `payment_backdate:1:${id(32)}`, 'ZZ-SO-8 — backdated payment needs approval', LATER],
  ['p-mine', 'product_request', 'ZZ-PDR-1 — product request needs approval', LATER],
  ['v-one', `pv_approval:1:${id(51)}`, 'ZZTEST Ann asks', GONE],
  ['v-some', `pv_approval:1::${id(51)},${id(52)}`, 'ZZTEST Ann asks', LATER],
  ['v-done', `pv_approval:1::${id(52)}`, 'ZZTEST Ann asks', LATER],
  ['v-back', `pv_approval:1:${id(53)}`, 'ZZTEST Ann asks', LATER],
  ['v-old', 'pv_approval:1', 'ZZTEST Ann asks', LATER],
  ['h-wait', 'hr_request:1:leave:do:61:2026-12', 'Leave to approve: x', GONE],
  ['h-done', 'hr_request:1:leave:do:62:2026-12', 'Leave to approve: x', LATER],
  ['h-gone', 'hr_request:1:ot:do:99:2026-12', 'Overtime to confirm: x', LATER],
  ['h-mine', 'hr_request:1:leave:mine:62:2026-12', 'Leave approved', LATER],
];

describePg('what became of the document behind each approval notice (real Postgres, through the D1 shim)', () => {
  let client: Sql;
  let facts: Map<string, NoticeFact>;
  const read = (user: number, companySql: string) =>
    loadNoticeFacts(d1Compat(() => client) as never, user, NOW, companySql);

  beforeAll(async () => {
    client = postgres(url, { max: 1, onnotice: () => {} });
    await client.unsafe(DDL);
    await client.unsafe(DATA);
    for (const [nid, source, title, expires, body] of NOTICES) {
      await client`INSERT INTO public.announcements (id, title, body, source, target_user_ids, created_at, expires_at)
        VALUES (${nid}, ${title}, ${body ?? ''}, ${source}, '[5,15]', '2026-12-20T00:00:10.000Z', ${expires})`;
    }
    facts = new Map((await read(ME, ' AND f.co IN (1)')).map((f) => [f.nid, f]));
  });
  afterAll(async () => {
    await client?.unsafe(DROP);
    await client?.end();
  });

  test.each([
    ['so-wait', 'waiting'], ['so-moved', 'moved'], ['so-ok', 'approved'], ['so-other', 'approved'], ['so-mine', 'rejected'],
    ['po-wait', 'waiting'], ['po-gone', 'withdrawn'], ['c-l1', 'approved'], ['c-l2', 'waiting'],
    ['b-first', 'approved'], ['b-second', 'waiting'], ['p-mine', 'approved'],
    ['v-one', 'waiting'], ['v-some', 'waiting'], ['v-done', 'approved'], ['v-back', 'sent_back'],
    ['h-wait', 'waiting'], ['h-done', 'approved'], ['h-gone', 'withdrawn'],
  ])('%s is %s', (nid, state) => expect(facts.get(nid)?.state).toBe(state));

  test('says who decided and when', () => {
    expect(facts.get('so-other')).toMatchObject({ uid: 6, who: 'ZZTEST Ben', at: '2026-12-26T01:00:00.000Z', doc: id(2), no: 'ZZ-SO-2' });
    expect(facts.get('so-mine')).toMatchObject({ uid: 5 });
    expect(facts.get('c-l1')).toMatchObject({ who: 'ZZTEST Ben', doc: id(22) });
    expect(facts.get('h-done')).toMatchObject({ uid: 6, who: 'ZZTEST Ben' });
    expect(facts.get('v-done')).toMatchObject({ who: 'ZZTEST Ben' });
  });

  test('leaves out news, a decision long past, another company and a reminder that names no voucher', () => {
    for (const nid of ['so-news', 'so-old', 'so-co2', 'v-old', 'h-mine']) expect(facts.has(nid)).toBe(false);
  });

  test("another user's notices are not read, even when the id is part of a longer one", async () => {
    expect(await read(1, '')).toEqual([]);
  });
});
