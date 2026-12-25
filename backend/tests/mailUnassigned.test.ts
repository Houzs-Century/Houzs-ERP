import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import mailCenter from '../src/routes/mail-center';
import mailUnassigned from '../src/routes/mail-unassigned';

const CO_A = 1;
const CO_B = 2;
const ADMIN_ID = 7801;
const STAFF_ID = 7802;

let session: { id: number; permissions: string[]; companyId: number } = { id: ADMIN_ID, permissions: ['mail_center.manage'], companyId: CO_A };

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('user' as never, { id: session.id, department_id: null, permissions: session.permissions, permissions_set: new Set(session.permissions) } as never);
  c.set('userId' as never, session.id as never);
  c.set('companyId' as never, session.companyId as never);
  c.set('allowedCompanyIds' as never, [session.companyId] as never);
  await next();
});
app.route('/api/mail-center', mailUnassigned);
app.route('/api/mail-center', mailCenter);

const req = (method: string, path: string, body?: unknown) =>
  app.request(`/api/mail-center${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);

type Summary = {
  mailboxes: Array<{ address: string; addressId: string | null; state: string; threads: number; unread: number }>;
  threads: number;
  unread: number;
};
type ThreadPage = { threads: Array<{ id: string; mailboxAddress: string }>; total: number };

beforeAll(async () => {
  const schema = [
    `CREATE TABLE IF NOT EXISTS email_addresses (id TEXT PRIMARY KEY, address TEXT NOT NULL, label TEXT, assigned_user_id INTEGER, assigned_user_name TEXT, assigned_dept TEXT, assigned_position TEXT, department_id INTEGER, requested_department_id INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1, mail_host_status TEXT, mail_host_confirmed_at TEXT, mail_host_confirmed_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS email_address_access (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, user_id INTEGER NOT NULL, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_address_aliases (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, alias TEXT NOT NULL, company_id INTEGER NOT NULL, created_at TEXT NOT NULL, created_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS mail_user_scope (user_id INTEGER PRIMARY KEY, level TEXT NOT NULL DEFAULT 'personal', created_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_threads (id TEXT PRIMARY KEY, mailbox_address TEXT, subject TEXT, counterparty_email TEXT, counterparty_name TEXT, status TEXT NOT NULL DEFAULT 'open', assigned_to_user_id INTEGER, assigned_to_name TEXT, last_message_at TEXT, last_direction TEXT, last_snippet TEXT, message_count INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1, starred INTEGER NOT NULL DEFAULT 0, labels TEXT, trashed_at TEXT, last_inbound_at TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, direction TEXT NOT NULL, message_id TEXT, in_reply_to TEXT, reference_ids TEXT, from_address TEXT, from_name TEXT, to_addresses TEXT, cc_addresses TEXT, subject TEXT, text_body TEXT, html_body TEXT, sent_at TEXT, received_at TEXT, sent_by_user_id INTEGER, sent_by_name TEXT, provider_message_id TEXT, outbox_id TEXT, needs_ack INTEGER NOT NULL DEFAULT 0, ack_escalated_at TEXT, delivery_status TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1, skipped_attachments TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_thread_reads (thread_id TEXT NOT NULL, user_id INTEGER NOT NULL, read_at TEXT, PRIMARY KEY (thread_id, user_id))`,
    `CREATE TABLE IF NOT EXISTS email_message_acks (message_id TEXT NOT NULL, user_id INTEGER NOT NULL, requested_at TEXT NOT NULL, acked_at TEXT, PRIMARY KEY (message_id, user_id))`,
    `CREATE TABLE IF NOT EXISTS email_attachments (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT, content_type TEXT, size_bytes INTEGER, storage_path TEXT, content_id TEXT, created_at TEXT)`,
  ];
  for (const s of schema) await env.DB.prepare(s).run();
});

beforeEach(async () => {
  session = { id: ADMIN_ID, permissions: ['mail_center.manage'], companyId: CO_A };
  for (const t of ['email_address_aliases', 'email_attachments', 'email_messages', 'email_thread_reads', 'email_threads', 'email_addresses', 'mail_user_scope']) {
    await env.DB.exec(`DELETE FROM ${t}`);
  }
  await env.DB.prepare(
    `INSERT INTO email_addresses (id, address, active, company_id) VALUES
       ('addr-live', 'sales@a.example.test', 1, ?),
       ('addr-off', 'ops@a.example.test', 0, ?),
       ('addr-b-live', 'shared@b.example.test', 1, ?),
       ('addr-b-off', 'ops@b.example.test', 0, ?)`,
  ).bind(CO_A, CO_A, CO_B, CO_B).run();
  await env.DB.prepare(
    `INSERT INTO email_threads (id, mailbox_address, subject, unread, last_inbound_at, last_message_at, company_id) VALUES
       ('t-live', 'sales@a.example.test', 'REACHABLE', 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', ?),
       ('t-off-1', 'ops@a.example.test', 'HIDDEN ONE', 1, '2026-11-02T00:00:00Z', '2026-11-02T00:00:00Z', ?),
       ('t-off-2', 'Ops@A.example.test', 'HIDDEN TWO', 1, '2026-11-03T00:00:00Z', '2026-11-03T00:00:00Z', ?),
       ('t-none', 'buying@a.example.test', 'NO MAILBOX ROW', 1, '2026-11-04T00:00:00Z', '2026-11-04T00:00:00Z', ?),
       ('t-foreign-row', 'shared@b.example.test', 'ROW REGISTERED ELSEWHERE', 1, '2026-11-05T00:00:00Z', '2026-11-05T00:00:00Z', ?),
       ('t-b-off', 'ops@b.example.test', 'OTHER COMPANY HIDDEN', 1, '2026-11-06T00:00:00Z', '2026-11-06T00:00:00Z', ?)`,
  ).bind(CO_A, CO_A, CO_A, CO_A, CO_A, CO_B).run();
  await env.DB.prepare(
    `INSERT INTO email_messages (id, thread_id, direction, subject, text_body, created_at, company_id) VALUES
       ('m-off-1', 't-off-1', 'inbound', 'HIDDEN ONE', 'hidden body', '2026-11-02T00:00:00Z', ?),
       ('m-b-off', 't-b-off', 'inbound', 'OTHER COMPANY HIDDEN', 'OTHER COMPANY BODY', '2026-11-06T00:00:00Z', ?)`,
  ).bind(CO_A, CO_B).run();
  await env.DB.prepare(
    `INSERT INTO email_thread_reads (thread_id, user_id, read_at) VALUES ('t-off-2', 9999, '2026-11-09T00:00:00Z')`,
  ).run();
});

describe('a mail admin and mail no mailbox reaches', () => {
  test('the summary counts threads and unread per mailbox, for the active company only', async () => {
    const res = await req('GET', '/unassigned');
    expect(res.status).toBe(200);
    const body = await res.json() as Summary;
    const byAddress = new Map(body.mailboxes.map((m) => [m.address, m]));
    expect([...byAddress.keys()].sort()).toEqual(['buying@a.example.test', 'ops@a.example.test', 'shared@b.example.test']);
    expect(byAddress.get('ops@a.example.test')).toMatchObject({ addressId: 'addr-off', state: 'inactive', threads: 2, unread: 1 });
    expect(byAddress.get('buying@a.example.test')).toMatchObject({ addressId: null, state: 'unregistered', threads: 1, unread: 1 });
    expect(byAddress.get('shared@b.example.test')).toMatchObject({ addressId: null, state: 'unregistered', threads: 1 });
    expect(body.threads).toBe(4);
    expect(body.unread).toBe(3);
  });

  test('the thread list holds only this company\'s unreachable threads', async () => {
    const res = await req('GET', '/unassigned/threads');
    expect(res.status).toBe(200);
    const body = await res.json() as ThreadPage;
    expect(body.threads.map((t) => t.id).sort()).toEqual(['t-foreign-row', 't-none', 't-off-1', 't-off-2']);
    expect(body.total).toBe(4);
    expect(JSON.stringify(body)).not.toContain('OTHER COMPANY');
  });

  test('the thread list narrows to one mailbox', async () => {
    const res = await req('GET', '/unassigned/threads?mailbox=ops%40a.example.test');
    const body = await res.json() as ThreadPage;
    expect(body.threads.map((t) => t.id).sort()).toEqual(['t-off-1', 't-off-2']);
  });

  test('an unreachable thread opens with its messages', async () => {
    const res = await req('GET', '/threads/t-off-1');
    expect(res.status).toBe(200);
    const body = await res.json() as { messages: Array<{ id: string }> };
    expect(body.messages.map((m) => m.id)).toEqual(['m-off-1']);
  });

  test('a reachable thread outside the admin\'s own mail scope still answers 404', async () => {
    expect((await req('GET', '/threads/t-live')).status).toBe(404);
  });

  test('switching the mailbox back on takes its threads out of the folder', async () => {
    expect((await req('PATCH', '/addresses/addr-off', { active: true })).status).toBe(200);
    const body = await (await req('GET', '/unassigned')).json() as Summary;
    expect(body.mailboxes.map((m) => m.address)).not.toContain('ops@a.example.test');
  });
});

describe('the other company\'s unreachable mail', () => {
  test('is not listed and does not open', async () => {
    const res = await req('GET', '/threads/t-b-off');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('OTHER COMPANY');
    const narrowed = await (await req('GET', '/unassigned/threads?mailbox=ops%40b.example.test')).json() as ThreadPage;
    expect(narrowed.threads).toEqual([]);
  });

  test('is what that company\'s own admin sees', async () => {
    session = { id: ADMIN_ID, permissions: ['mail_center.manage'], companyId: CO_B };
    const body = await (await req('GET', '/unassigned/threads')).json() as ThreadPage;
    expect(body.threads.map((t) => t.id)).toEqual(['t-b-off']);
    expect((await req('GET', '/threads/t-off-1')).status).toBe(404);
  });
});

describe('someone who is not a mail admin', () => {
  beforeEach(() => {
    session = { id: STAFF_ID, permissions: ['mail_center.view'], companyId: CO_A };
  });

  test('gets 403 from the folder', async () => {
    expect((await req('GET', '/unassigned')).status).toBe(403);
    expect((await req('GET', '/unassigned/threads')).status).toBe(403);
  });

  test('still cannot open an unreachable thread', async () => {
    const res = await req('GET', '/threads/t-off-1');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('hidden body');
  });
});
