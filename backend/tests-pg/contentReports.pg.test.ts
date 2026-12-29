import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
// @ts-expect-error — plain .mjs helper, no types; the SAME splitter pg-migrate.mjs uses.
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { d1Compat } from '../src/db/d1-compat';
import contentReports, { REPORTS_PER_HOUR } from '../src/routes/content-reports';

/** The report routes against the real migration, through the same SQL layer production uses. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'content_reports_test';
const MIGRATION = fileURLToPath(new URL('../src/db/migrations-pg/20261229T2100_content_reports.sql', import.meta.url));

const FIXTURE = `
  DROP SCHEMA IF EXISTS public CASCADE;
  CREATE SCHEMA public;
  CREATE TABLE public.companies (id serial PRIMARY KEY, code text);
  CREATE TABLE public.users (id serial PRIMARY KEY, name text, email text, status text, role_id integer);
  CREATE TABLE public.roles (id serial PRIMARY KEY, permissions text);
  CREATE TABLE public.user_companies (user_id integer, company_id integer);
  CREATE TABLE public.projects (id serial PRIMARY KEY, company_id integer);
  CREATE TABLE public.project_activity (id serial PRIMARY KEY, project_id integer, action text, note text,
    user_id integer, archived_at text);
  CREATE TABLE public.assistant_messages (id text PRIMARY KEY, user_id text, role text, content text);
  CREATE TABLE public.announcements (id text PRIMARY KEY, title text, body text, is_active integer, expires_at text,
    created_by integer, created_at text, translations text, attachments text, target_type text, target_dept_ids text,
    target_position_ids text, target_user_ids text, category text, source text);
  CREATE TABLE public.announcement_acks (announcement_id text, user_id integer);

  INSERT INTO public.companies (code) VALUES ('ONE'), ('TWO');
  INSERT INTO public.roles (permissions) VALUES ('["users.manage"]'), ('[]');
  -- 1 manages users, 2 and 3 are staff, 4 manages users and is the one reported.
  INSERT INTO public.users (name, status, role_id) VALUES ('Manager', 'active', 1), ('Reporter', 'active', 2),
    ('Writer', 'active', 2), ('Reported Manager', 'active', 1);
  INSERT INTO public.user_companies VALUES (1, 1), (2, 1), (3, 1), (4, 1);
  INSERT INTO public.projects (company_id) VALUES (1), (2);
  INSERT INTO public.project_activity (project_id, action, note, user_id) VALUES
    (1, 'note', 'a rude line', 3), (1, 'note', 'my own line', 2), (2, 'note', 'other company', 3),
    (1, 'stage_change', NULL, 3), (1, 'note', 'from a manager', 4);
  INSERT INTO public.assistant_messages VALUES ('a1', '2', 'assistant', 'an answer'), ('a2', '3', 'assistant', 'theirs');
`;

/** The tables that say who stands at an event, so may read its sales report messages. */
const SALES_PEOPLE = `
  CREATE TABLE public.sales_reps (id serial PRIMARY KEY, user_id integer);
  CREATE TABLE public.project_sales_attendees (project_id integer, sales_rep_id integer);
  ALTER TABLE public.projects ADD COLUMN pic_id integer;
`;

let admin: Sql;
let sql: Sql;

async function call(method: string, path: string, body?: unknown, who = 2, permissions: string[] = ['*'], position = '') {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('user' as never, { id: who, position_name: position, permissions, permissions_set: new Set(permissions), page_access: {} } as never);
    c.set('companyId' as never, 1 as never);
    c.set('allowedCompanyIds' as never, [1] as never);
    await next();
  });
  app.route('/r', contentReports);
  const res = await app.request(
    `/r${path}`,
    { method, body: body === undefined ? undefined : JSON.stringify(body) },
    { DB: d1Compat(() => sql) } as never,
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const chat = (activityId: number, target = 'message', who = 2) =>
  call('POST', '/project-chat', { activityId, target, reason: 'rude' }, who);

describePg('content reports', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('refusing a non-local TEST_DATABASE_URL');
    admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${DB}`);
    const u = new URL(url);
    u.pathname = `/${DB}`;
    sql = postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
  });

  afterAll(async () => {
    await sql?.end();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await sql.unsafe(FIXTURE);
    for (const s of splitSqlStatements(await readFile(MIGRATION, 'utf8')) as string[]) await sql.unsafe(s);
  });

  const reports = () => sql`SELECT target_kind, message_ref, reported_user_id::int AS about, reporter_user_id::int AS by FROM content_reports ORDER BY id`;
  const notices = () => sql`SELECT target_user_ids AS to, body FROM announcements ORDER BY created_at`;

  test('the rules are accepted once', async () => {
    expect((await call('GET', '/rules')).json).toEqual({ agreed: false });
    await call('POST', '/rules/agree');
    await call('POST', '/rules/agree');
    expect((await call('GET', '/rules')).json).toEqual({ agreed: true });
  });

  test('a report is stored once and the managers are told, without the reporter\'s name', async () => {
    expect((await chat(1)).json.message).toBe('Thank you. Your report was sent to the management.');
    expect((await chat(1)).status).toBe(200);
    expect(await reports()).toEqual([{ target_kind: 'message', message_ref: '1', about: 3, by: 2 }]);
    const sent = await notices();
    expect(sent.map((n) => n.to)).toEqual(['[1,4]']);
    expect(sent[0]!.body).toContain('About: Writer');
    expect(sent[0]!.body).not.toContain('Reporter');
  });

  test('a second open report about the same person adds nothing', async () => {
    await chat(1, 'person');
    await chat(1, 'person');
    expect(await reports()).toHaveLength(1);
  });

  test('only a message the reporter can see, written by somebody else', async () => {
    expect((await chat(3)).status).toBe(404);
    expect((await chat(4)).status).toBe(404);
    expect((await chat(2)).status).toBe(400);
    expect((await call('POST', '/project-chat', { activityId: 1, reason: 'rude' }, 2, [])).status).toBe(403);
    expect((await call('POST', '/project-chat', { activityId: 1, reason: 'no' })).status).toBe(400);
    expect((await call('POST', '/assistant', { messageId: 'a2', reason: 'other' })).status).toBe(404);
    expect((await call('POST', '/assistant', { messageId: 'a1', reason: 'other' })).status).toBe(200);
    expect(await reports()).toEqual([{ target_kind: 'message', message_ref: 'a1', about: null, by: 2 }]);
  });

  test('a limit on how many one person sends in an hour', async () => {
    await sql`INSERT INTO content_reports (company_id, surface, target_kind, message_ref, reporter_user_id, reason)
      SELECT 1, 'assistant', 'message', g::text, 2, 'other' FROM generate_series(1, ${REPORTS_PER_HOUR}) g`;
    expect((await chat(1)).status).toBe(429);
  });

  test('the person reported is neither told nor shown the report', async () => {
    await chat(5);
    expect((await notices()).map((n) => n.to)).toEqual(['[1]']);
    expect((await call('GET', '', undefined, 4)).json.data).toEqual([]);
    expect((await call('POST', '/1/done', {}, 4)).status).toBe(404);
    expect((await call('GET', '', undefined, 1)).json.data).toMatchObject([{ reported_name: 'Reported Manager', reporter_name: 'Reporter' }]);
    expect((await call('GET', '', undefined, 1, [])).status).toBe(403);
  });

  test('removing takes the message out of the chat and marks the report done', async () => {
    await chat(1);
    expect((await call('POST', '/1/done', { remove: true }, 1)).status).toBe(200);
    expect((await sql`SELECT id FROM project_activity WHERE archived_at IS NOT NULL`).map((r) => r.id)).toEqual([1]);
    expect((await call('GET', '', undefined, 1)).json.data[0].handled_at).not.toBeNull();
  });

  test('a message with sales numbers is not copied into the report and is not removed from here', async () => {
    await sql`UPDATE project_activity SET note = '10/10\n1. HC13316 RM3388 Shawn' WHERE id = 1`;
    await sql.unsafe(SALES_PEOPLE);
    await sql`UPDATE users SET email = 'reporter@example.test' WHERE id = 2`;
    expect((await call('POST', '/project-chat', { activityId: 1, reason: 'rude' }, 2)).status).toBe(404);
    expect((await call('POST', '/project-chat', { activityId: 1, reason: 'rude' }, 2, ['*'], 'Finance Manager')).status).toBe(200);
    const [row] = (await call('GET', '', undefined, 1)).json.data;
    expect(row.excerpt).not.toContain('3388');
    expect((await notices())[0]!.body).not.toContain('3388');
    expect((await call('POST', '/1/done', { remove: true }, 1)).status).toBe(409);
    expect(await sql`SELECT id FROM project_activity WHERE archived_at IS NOT NULL`).toHaveLength(0);
    expect((await call('GET', '', undefined, 1)).json.data[0].handled_at).toBeNull();
    expect((await call('POST', '/1/done', {}, 1)).status).toBe(200);
  });
});
