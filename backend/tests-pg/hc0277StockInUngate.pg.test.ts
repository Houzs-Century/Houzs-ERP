/* HC-0277: migrations 20261124T1000 + 20261202T0900 on real Postgres. Stock In
   rows and template items lose the stock_in.approve gate and their review
   state; Stock Out keeps both. */
import { readFileSync } from 'node:fs';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
let sql: Sql;

const read = (f: string) => readFileSync(new URL(`../src/db/migrations-pg/${f}`, import.meta.url), 'utf8');
const migrations = () => read('20261124T1000_pm_stock_in_no_review.sql') + '\n' + read('20261202T0900_pm_stock_in_ungate.sql');

describePg('Stock In Transfer Record ungated (HC-0277)', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
    if (parsed.pathname !== '/houzs_test') throw new Error('PG integration tests require the disposable houzs_test database');
    sql = postgres(url, { max: 1, onnotice: () => undefined, connection: { search_path: 'hc0277' } });
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS hc0277 CASCADE;
      CREATE SCHEMA hc0277;
      CREATE TABLE hc0277.project_checklist (
        id serial PRIMARY KEY, project_id integer NOT NULL, title text NOT NULL, required_perm text,
        status text NOT NULL DEFAULT 'pending', completed_by integer, completed_at text,
        review_status text, rejection_reason text, updated_at text);
      CREATE TABLE hc0277.project_checklist_attachments (
        id serial PRIMARY KEY, item_id integer NOT NULL, uploaded_by integer, archived_at text);
      CREATE TABLE hc0277.project_checklist_template_items (
        id serial PRIMARY KEY, title text NOT NULL, required_perm text, requires_review integer NOT NULL DEFAULT 0);
      INSERT INTO hc0277.project_checklist (id, project_id, title, required_perm, status, review_status) VALUES
        (1, 1, 'Stock In Transfer Record', 'stock_in.approve', 'pending', NULL),
        (2, 1, 'Stock In Transfer Record', 'stock_in.approve', 'pending', 'pending_review'),
        (3, 1, 'Stock Out Transfer Record', 'stock_transfer.approve', 'pending', 'pending_review'),
        (4, 2, 'Stock In Transfer Record', 'stock_in.approve', 'na', NULL);
      INSERT INTO hc0277.project_checklist_attachments (item_id, uploaded_by) VALUES (2, 7), (3, 7);
      INSERT INTO hc0277.project_checklist_template_items (id, title, required_perm, requires_review) VALUES
        (1, 'Stock In Transfer Record', 'stock_in.approve', 1),
        (2, 'Stock Out Transfer Record', 'stock_transfer.approve', 1);
    `);
  });
  afterAll(async () => {
    await sql?.unsafe('DROP SCHEMA IF EXISTS hc0277 CASCADE');
    await sql?.end();
  });

  test('Stock In loses its gate and review state; Stock Out keeps both; safe to run twice', async () => {
    await sql.unsafe(migrations());
    await sql.unsafe(migrations());
    const rows = await sql<Array<{ id: number; required_perm: string | null; status: string; review_status: string | null; completed_by: number | null }>>`
      SELECT id, required_perm, status, review_status, completed_by FROM project_checklist ORDER BY id`;
    expect(rows.map((r) => [r.id, r.required_perm, r.status, r.review_status, r.completed_by])).toEqual([
      [1, null, 'pending', null, null],
      [2, null, 'done', null, 7],
      [3, 'stock_transfer.approve', 'pending', 'pending_review', null],
      [4, null, 'na', null, null],
    ]);
    const tpl = await sql<Array<{ id: number; required_perm: string | null; requires_review: number }>>`
      SELECT id, required_perm, requires_review FROM project_checklist_template_items ORDER BY id`;
    expect(tpl.map((t) => [t.id, t.required_perm, t.requires_review])).toEqual([
      [1, null, 0],
      [2, 'stock_transfer.approve', 1],
    ]);
  });
});
