/* EXECUTES lib/delivery-message-latest.ts on real Postgres: the board's
   /delivery-messages/statuses now reads one row per order (DISTINCT ON) instead of
   every log row through PostgREST. Its answer must equal the old fold: every
   delivery-planning row, newest created_at first (then id), first hit per doc. */
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { latestDeliveryMessageStatuses } from '../src/scm/lib/delivery-message-latest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
let sql: Sql;

type LogRow = { id: string; doc_no: string; source: string; success: boolean; http_code: number | null; created_at: string };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ROWS: LogRow[] = [
  { id: id(1), doc_no: 'SO-1', source: 'delivery-planning', success: false, http_code: 500, created_at: '2026-11-27T01:00:00.000Z' },
  { id: id(2), doc_no: 'SO-1', source: 'delivery-planning', success: true, http_code: 200, created_at: '2026-11-27T02:00:00.123Z' },
  { id: id(3), doc_no: 'SO-1', source: 'chat-callback', success: true, http_code: null, created_at: '2026-11-27T03:00:00.000Z' },
  { id: id(5), doc_no: 'SO-2', source: 'delivery-planning', success: true, http_code: 200, created_at: '2026-11-27T05:00:00.000Z' },
  { id: id(4), doc_no: 'SO-2', source: 'delivery-planning', success: false, http_code: 429, created_at: '2026-11-27T05:00:00.000Z' },
  { id: id(6), doc_no: 'SO-3', source: 'chat-callback', success: true, http_code: null, created_at: '2026-11-27T06:00:00.000Z' },
  { id: id(7), doc_no: 'SO-9', source: 'delivery-planning', success: true, http_code: 200, created_at: '2026-11-27T07:00:00.000Z' },
];

function oldFold(rows: LogRow[], docNos: string[]) {
  const sorted = rows
    .filter((r) => r.source === 'delivery-planning' && docNos.includes(r.doc_no))
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
  const out: Record<string, { success: boolean; http_code: number | null; created_at: string }> = {};
  for (const r of sorted) if (!(r.doc_no in out)) out[r.doc_no] = { success: r.success, http_code: r.http_code, created_at: r.created_at };
  return out;
}

describePg('latest delivery message per order (DISTINCT ON)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    await sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS scm;
      DROP TABLE IF EXISTS scm.wa_message_log CASCADE;
      CREATE TABLE scm.wa_message_log (id uuid PRIMARY KEY, doc_no text NOT NULL, source text NOT NULL,
        success boolean NOT NULL DEFAULT false, http_code integer, created_at timestamptz NOT NULL);`);
    for (const r of ROWS) {
      await sql`INSERT INTO scm.wa_message_log (id, doc_no, source, success, http_code, created_at)
                VALUES (${r.id}, ${r.doc_no}, ${r.source}, ${r.success}, ${r.http_code}, ${r.created_at})`;
    }
  });
  afterAll(async () => { await sql?.end(); });

  test('equals the old every-row fold, compared as instants', async () => {
    const docs = ['SO-1', 'SO-2', 'SO-3', 'SO-4'];
    const got = await latestDeliveryMessageStatuses(sql, docs);
    const want = oldFold(ROWS, docs);
    const asInstants = (m: typeof want) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ...v, created_at: new Date(v.created_at).toISOString() }]));
    expect(asInstants(got)).toEqual(asInstants(want));
    expect(Object.keys(got).sort()).toEqual(['SO-1', 'SO-2']);
    expect(got['SO-1']!.http_code).toBe(200);
    expect(got['SO-2']!.http_code).toBe(429);
  });

  test('created_at keeps the ISO shape PostgREST sent (T separator, offset)', async () => {
    const got = await latestDeliveryMessageStatuses(sql, ['SO-1']);
    expect(got['SO-1']!.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}:\d{2}$/);
  });

  test('no docs: no query, empty answer', async () => {
    expect(await latestDeliveryMessageStatuses(sql, [])).toEqual({});
  });
});
