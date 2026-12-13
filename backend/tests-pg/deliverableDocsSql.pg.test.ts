/* GET /deliverable-so-lines without ?docNos used to run soDeliverableRemaining
   over EVERY non-cancelled order of the company. lib/deliverable-docs-sql.ts now
   picks, in SQL, only the orders that can still ship. This holds it to the old
   answer: the same world goes to Postgres (the SQL pre-filter) and to the fake
   PostgREST (soDeliverableRemaining), and the picker lines (remaining > 0) must be
   identical. The world covers returns, a cancelled return, cancelled / draft /
   loaded DOs, a DO line whose DO is missing, unlinked DO lines, a cancelled line,
   a cancelled order and a second company. */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { openDeliverableDocNosSql } from '../src/scm/lib/deliverable-docs-sql';
import { soDeliverableRemaining } from '../src/scm/lib/so-deliverable-remaining';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const DDL = `
  CREATE SCHEMA IF NOT EXISTS scm;
  DROP TABLE IF EXISTS scm.mfg_sales_orders, scm.mfg_sales_order_items, scm.delivery_orders,
    scm.delivery_order_items, scm.delivery_returns, scm.delivery_return_items CASCADE;
  CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint NOT NULL, status text NOT NULL, debtor_code text, debtor_name text);
  CREATE TABLE scm.mfg_sales_order_items (
    id text PRIMARY KEY, doc_no text NOT NULL, company_id bigint, item_code text, item_group text, qty numeric,
    cancelled boolean NOT NULL DEFAULT false, line_no integer, created_at timestamptz
  );
  CREATE TABLE scm.delivery_orders (id text PRIMARY KEY, so_doc_no text, company_id bigint, status text NOT NULL);
  CREATE TABLE scm.delivery_order_items (id text PRIMARY KEY, delivery_order_id text, so_item_id text, item_code text, qty numeric);
  CREATE TABLE scm.delivery_returns (id text PRIMARY KEY, status text);
  CREATE TABLE scm.delivery_return_items (id text PRIMARY KEY, delivery_return_id text, do_item_id text, qty_returned numeric);
`;

const so = (doc_no: string, status = 'CONFIRMED', company_id = 1): Row => ({ doc_no, company_id, status, debtor_code: 'D', debtor_name: 'N' });
const line = (id: string, doc_no: string, item_code: string, qty: number, extra: Row = {}): Row => ({
  id, doc_no, company_id: doc_no === 'SO-X' ? 2 : 1, item_code, item_group: 'ACCESSORY', qty, cancelled: false,
  line_no: Number(id.replace(/\D/g, '')) || null, created_at: '2026-10-01T00:00:00+00:00', ...extra,
});
const dOrder = (id: string, so_doc_no: string | null, status: string): Row => ({ id, so_doc_no, company_id: 1, status });
const dLine = (id: string, delivery_order_id: string, so_item_id: string | null, item_code: string, qty: number): Row =>
  ({ id, delivery_order_id, so_item_id, item_code, qty });
const rLine = (id: string, delivery_return_id: string, do_item_id: string, qty_returned: number): Row =>
  ({ id, delivery_return_id, do_item_id, qty_returned });

function world(): Record<string, Row[]> {
  return {
    mfg_sales_orders: [
      so('SO-A'), so('SO-B'), so('SO-C', 'DRAFT'), so('SO-D', 'DELIVERED'), so('SO-E'), so('SO-F'),
      so('SO-U'), so('SO-G'), so('SO-Z', 'CANCELLED'), so('SO-X', 'CONFIRMED', 2), so('SO-N'),
    ],
    mfg_sales_order_items: [
      line('a1', 'SO-A', 'PIL-1', 4), line('a2', 'SO-A', 'PIL-1', 2), line('a3', 'SO-A', 'MAT-1', 3),
      line('a4', 'SO-A', 'SVC-1', 1), line('a5', 'SO-A', 'MAT-1', 9, { cancelled: true }),
      line('b1', 'SO-B', 'PIL-1', 5), line('b2', 'SO-B', 'MAT-1', 1, { line_no: null }),
      line('c1', 'SO-C', 'PIL-1', 2),
      line('d1', 'SO-D', 'PIL-1', 2), line('d2', 'SO-D', 'MAT-1', 1),
      line('e1', 'SO-E', 'PIL-1', 2),
      line('f1', 'SO-F', 'PIL-1', 2),
      line('u1', 'SO-U', 'PIL-1', 2),
      line('g1', 'SO-G', 'PIL-1', 2),
      line('z1', 'SO-Z', 'PIL-1', 2),
      line('x1', 'SO-X', 'PIL-1', 2),
      line('n1', 'SO-N', 'PIL-1', 3, { cancelled: true }),
    ],
    delivery_orders: [
      dOrder('do-1', 'SO-A', 'DELIVERED'), dOrder('do-2', 'SO-A', 'DRAFT'), dOrder('do-3', 'SO-A', 'CANCELLED'),
      dOrder('do-4', 'SO-B', 'IN_TRANSIT'), dOrder('do-5', 'SO-A', 'LOADED'), dOrder('do-6', null, 'DELIVERED'),
      dOrder('do-d', 'SO-D', 'DELIVERED'), dOrder('do-e', 'SO-E', 'loaded'), dOrder('do-f', 'SO-F', 'SIGNED'),
      dOrder('do-u', 'SO-U', 'DELIVERED'), dOrder('do-g', 'SO-G', 'DISPATCHED'), dOrder('do-g2', 'SO-G', 'DRAFT'),
    ],
    delivery_order_items: [
      dLine('dl-01', 'do-1', 'a1', 'PIL-1', 2), dLine('dl-02', 'do-2', 'a1', 'PIL-1', 1),
      dLine('dl-03', 'do-3', 'a3', 'MAT-1', 3), dLine('dl-04', 'do-5', 'a3', 'MAT-1', 1),
      dLine('dl-05', 'do-1', 'a3', 'MAT-1', 3), dLine('dl-06', 'do-1', null, 'pil-1 ', 3),
      dLine('dl-07', 'do-4', 'b1', 'PIL-1', 5), dLine('dl-08', 'do-6', null, 'MAT-1', 1),
      dLine('dl-09', 'do-missing', 'a4', 'SVC-1', 1), dLine('dl-10', 'do-4', 'a5', 'MAT-1', 1),
      dLine('dl-d1', 'do-d', 'd1', 'PIL-1', 2), dLine('dl-d2', 'do-d', 'd2', 'MAT-1', 1),
      dLine('dl-e1', 'do-e', 'e1', 'PIL-1', 2),
      dLine('dl-f1', 'do-f', 'f1', 'PIL-1', 2),
      dLine('dl-u1', 'do-u', 'u1', 'PIL-1', 2), dLine('dl-u2', 'do-u', null, 'PIL-1', 1),
      dLine('dl-g1', 'do-g', null, 'PIL-1', 2), dLine('dl-g2', 'do-g2', null, 'PIL-1', 1),
    ],
    delivery_returns: [{ id: 'dr-1', status: 'RECEIVED' }, { id: 'dr-2', status: 'CANCELLED' }],
    delivery_return_items: [
      rLine('ri-1', 'dr-1', 'dl-05', 1), rLine('ri-2', 'dr-2', 'dl-07', 2), rLine('ri-3', 'dr-1', 'dl-06', 1),
      rLine('ri-e', 'dr-1', 'dl-e1', 1), rLine('ri-f', 'dr-2', 'dl-f1', 2),
    ],
  };
}

/* The fake PostgREST answers embeds from object-valued keys: `parent` on DO lines
   and return lines. SO lines carry no `do_lines`, so soDeliverableRemaining takes
   its two-step read (pinned equal to the embedded one in delivery-orders-mfg.read-pin). */
function fakeWorld(t: Record<string, Row[]>) {
  const doById = new Map(t.delivery_orders!.map((d) => [d.id, d]));
  const drById = new Map(t.delivery_returns!.map((d) => [d.id, d]));
  return fakeSb({
    ...t,
    delivery_order_items: t.delivery_order_items!.map((l) => {
      const d = doById.get(l.delivery_order_id);
      return { ...l, parent: d ? { status: d.status } : null };
    }),
    delivery_return_items: t.delivery_return_items!.map((l) => {
      const r = drById.get(l.delivery_return_id);
      return { ...l, parent: r ? { status: r.status } : null };
    }),
  });
}

async function seed(s: Sql, t: Record<string, Row[]>): Promise<void> {
  for (const [name, rows] of Object.entries(t)) {
    for (const r of rows) {
      const cols = Object.keys(r);
      await s.unsafe(`INSERT INTO scm.${name} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => r[k]) as never[]);
    }
  }
}

const pickerLines = async (docNos: string[]) =>
  [...(await soDeliverableRemaining(fakeWorld(world()), docNos)).values()]
    .filter((l) => l.remaining > 0)
    .sort((a, b) => a.soItemId.localeCompare(b.soItemId));

describePg('deliverable-so-lines SQL pre-filter (real Postgres)', () => {
  let client: Sql;
  beforeAll(async () => {
    client = postgres(url, { max: 1, onnotice: () => {} });
    await client.unsafe(DDL);
    await seed(client, world());
  });
  afterAll(async () => { await client?.end(); });

  const everyOrder = (company: number | null) => world().mfg_sales_orders!
    .filter((s) => s.status !== 'CANCELLED' && (company == null || s.company_id === company))
    .map((s) => String(s.doc_no));

  test.each([[1], [null]])('company %s: the picker shows the same lines as before', async (company) => {
    const docs = await openDeliverableDocNosSql(client, company);
    expect(await pickerLines(docs)).toEqual(await pickerLines(everyOrder(company)));
  });

  test('it skips the orders with nothing left to ship', async () => {
    const docs = await openDeliverableDocNosSql(client, 1);
    expect(docs).toEqual(['SO-U', 'SO-G', 'SO-E', 'SO-C', 'SO-B', 'SO-A']);
  });
});
