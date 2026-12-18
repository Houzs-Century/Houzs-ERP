import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import mailAliases from '../src/routes/mail-aliases';
import mailCenter from '../src/routes/mail-center';
import mailUnassigned from '../src/routes/mail-unassigned';
import { brandingKeyForCompany, resolveCompanyCode } from '../src/services/branding';

const CO_A = 1;
const CO_B = 2;
const ADMIN_ID = 7901;
const HOLDER_ID = 7902;
const OUTSIDER_ID = 7903;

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
app.route('/api/mail-center', mailAliases);
app.route('/api/mail-center', mailCenter);

const req = (method: string, path: string, body?: unknown) =>
  app.request(`/api/mail-center${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);

const as = (id: number, permissions: string[], companyId = CO_A) => {
  session = { id, permissions, companyId };
};
const addAlias = (addressId: string, alias: string) => req('POST', `/addresses/${addressId}/aliases`, { alias });

type ThreadList = Array<{ id: string; mailboxAddress: string }>;
type Summary = { mailboxes: Array<{ address: string }> };

beforeAll(async () => {
  const schema = [
    `CREATE TABLE IF NOT EXISTS email_addresses (id TEXT PRIMARY KEY, address TEXT NOT NULL, label TEXT, assigned_user_id INTEGER, assigned_user_name TEXT, assigned_dept TEXT, assigned_position TEXT, department_id INTEGER, requested_department_id INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1, mail_host_status TEXT, mail_host_confirmed_at TEXT, mail_host_confirmed_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS email_address_access (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, user_id INTEGER NOT NULL, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_address_aliases (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, alias TEXT NOT NULL, company_id INTEGER NOT NULL, created_at TEXT NOT NULL, created_by INTEGER)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_email_address_aliases_alias ON email_address_aliases (lower(alias))`,
    `CREATE TABLE IF NOT EXISTS mail_user_scope (user_id INTEGER PRIMARY KEY, level TEXT NOT NULL DEFAULT 'personal', created_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_threads (id TEXT PRIMARY KEY, mailbox_address TEXT, subject TEXT, counterparty_email TEXT, counterparty_name TEXT, status TEXT NOT NULL DEFAULT 'open', assigned_to_user_id INTEGER, assigned_to_name TEXT, last_message_at TEXT, last_direction TEXT, last_snippet TEXT, message_count INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1, starred INTEGER NOT NULL DEFAULT 0, labels TEXT, trashed_at TEXT, last_inbound_at TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, direction TEXT NOT NULL, message_id TEXT, in_reply_to TEXT, reference_ids TEXT, from_address TEXT, from_name TEXT, to_addresses TEXT, cc_addresses TEXT, subject TEXT, text_body TEXT, html_body TEXT, sent_at TEXT, received_at TEXT, sent_by_user_id INTEGER, sent_by_name TEXT, provider_message_id TEXT, outbox_id TEXT, needs_ack INTEGER NOT NULL DEFAULT 0, ack_escalated_at TEXT, delivery_status TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1, skipped_attachments TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_thread_reads (thread_id TEXT NOT NULL, user_id INTEGER NOT NULL, read_at TEXT, PRIMARY KEY (thread_id, user_id))`,
    `CREATE TABLE IF NOT EXISTS email_message_acks (message_id TEXT NOT NULL, user_id INTEGER NOT NULL, requested_at TEXT NOT NULL, acked_at TEXT, PRIMARY KEY (message_id, user_id))`,
    `CREATE TABLE IF NOT EXISTS email_attachments (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT, content_type TEXT, size_bytes INTEGER, storage_path TEXT, content_id TEXT, created_at TEXT)`,
  ];
  for (const s of schema) await env.DB.prepare(s).run();
  const key = brandingKeyForCompany(await resolveCompanyCode(env as never, CO_A));
  await env.DB.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(key, JSON.stringify({ email: 'office@a.example.test' }))
    .run();
});

beforeEach(async () => {
  as(ADMIN_ID, ['mail_center.manage']);
  for (const t of ['email_address_aliases', 'email_address_access', 'email_attachments', 'email_messages', 'email_thread_reads', 'email_threads', 'email_addresses', 'mail_user_scope']) {
    await env.DB.exec(`DELETE FROM ${t}`);
  }
  await env.DB.prepare(
    `INSERT INTO email_addresses (id, address, active, assigned_user_id, company_id) VALUES
       ('addr-ops', 'ops@a.example.test', 1, ?, ?),
       ('addr-sales', 'sales@a.example.test', 1, ?, ?),
       ('addr-b', 'ops@b.example.test', 1, NULL, ?)`,
  ).bind(HOLDER_ID, CO_A, OUTSIDER_ID, CO_A, CO_B).run();
  await env.DB.prepare(
    `INSERT INTO email_threads (id, mailbox_address, subject, last_message_at, company_id) VALUES
       ('t-ops', 'ops@a.example.test', 'DIRECT', '2026-11-01T00:00:00Z', ?),
       ('t-buying', 'Buying@A.example.test', 'TO THE ALIAS', '2026-11-02T00:00:00Z', ?),
       ('t-b-buying', 'buying@a.example.test', 'OTHER COMPANY COPY', '2026-11-03T00:00:00Z', ?)`,
  ).bind(CO_A, CO_A, CO_B).run();
  await env.DB.prepare(
    `INSERT INTO email_messages (id, thread_id, direction, subject, text_body, created_at, company_id)
     VALUES ('m-buying', 't-buying', 'inbound', 'TO THE ALIAS', 'alias body', '2026-11-02T00:00:00Z', ?)`,
  ).bind(CO_A).run();
});

describe('mail stored under an alias of a mailbox', () => {
  test('is unassigned until the alias exists, then leaves the Unassigned folder', async () => {
    const before = await (await req('GET', '/unassigned')).json() as Summary;
    expect(before.mailboxes.map((m) => m.address)).toEqual(['buying@a.example.test']);
    expect((await addAlias('addr-ops', 'buying@a.example.test')).status).toBe(201);
    const after = await (await req('GET', '/unassigned')).json() as Summary;
    expect(after.mailboxes).toEqual([]);
    expect(((await (await req('GET', '/unassigned/threads')).json()) as { total: number }).total).toBe(0);
  });

  test('is listed under the mailbox for someone who holds it, and opens', async () => {
    await addAlias('addr-ops', 'buying@a.example.test');
    as(HOLDER_ID, ['mail_center.view']);
    const list = await (await req('GET', '/threads')).json() as ThreadList;
    expect(list.map((t) => t.id).sort()).toEqual(['t-buying', 't-ops']);
    expect(new Set(list.map((t) => t.mailboxAddress))).toEqual(new Set(['ops@a.example.test']));
    const narrowed = await (await req('GET', '/threads?mailbox=ops%40a.example.test')).json() as ThreadList;
    expect(narrowed.map((t) => t.id).sort()).toEqual(['t-buying', 't-ops']);
    const opened = await req('GET', '/threads/t-buying');
    expect(opened.status).toBe(200);
    const body = await opened.json() as { thread: { mailboxAddress: string }; messages: Array<{ id: string }> };
    expect(body.thread.mailboxAddress).toBe('ops@a.example.test');
    expect(body.messages.map((m) => m.id)).toEqual(['m-buying']);
    expect((await req('PATCH', '/threads/t-buying', { starred: true })).status).toBe(200);
  });

  test('stays hidden from someone who holds a different mailbox', async () => {
    await addAlias('addr-ops', 'buying@a.example.test');
    as(OUTSIDER_ID, ['mail_center.view']);
    const list = await (await req('GET', '/threads')).json() as ThreadList;
    expect(list.map((t) => t.id)).toEqual([]);
    const res = await req('GET', '/threads/t-buying');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('alias body');
  });

  test('does not make the alias an address to send from', async () => {
    await addAlias('addr-ops', 'buying@a.example.test');
    as(HOLDER_ID, ['mail_center.view']);
    const res = await req('POST', '/compose', { fromAddress: 'buying@a.example.test', to: 'supplier@example.test', subject: 's', text: 'x' });
    expect(res.status).toBe(403);
  });

  test('goes back to hidden for the holder once the alias is removed, with no stored mail changed', async () => {
    const created = await (await addAlias('addr-ops', 'buying@a.example.test')).json() as { id: string };
    expect((await req('DELETE', `/addresses/addr-ops/aliases/${created.id}`)).status).toBe(200);
    as(HOLDER_ID, ['mail_center.view']);
    expect((await req('GET', '/threads/t-buying')).status).toBe(404);
    const row = await env.DB.prepare(`SELECT mailbox_address FROM email_threads WHERE id = 't-buying'`).first<{ mailbox_address: string }>();
    expect(row?.mailbox_address).toBe('Buying@A.example.test');
  });

  test('does not reach the other company\'s thread stored under the same address', async () => {
    await addAlias('addr-ops', 'buying@a.example.test');
    as(HOLDER_ID, ['mail_center.view']);
    expect((await req('GET', '/threads/t-b-buying')).status).toBe(404);
    as(ADMIN_ID, ['mail_center.manage'], CO_B);
    const unassignedInB = await (await req('GET', '/unassigned/threads')).json() as { threads: Array<{ id: string }> };
    expect(unassignedInB.threads.map((t) => t.id)).toEqual(['t-b-buying']);
  });
});

describe('adding an alias is refused', () => {
  test('for someone who is not a mail admin', async () => {
    as(HOLDER_ID, ['mail_center.view']);
    expect((await addAlias('addr-ops', 'buying@a.example.test')).status).toBe(403);
    expect((await req('GET', '/aliases')).status).toBe(403);
  });

  test('when the address is outside the company\'s domain', async () => {
    const res = await addAlias('addr-ops', 'buying@elsewhere.example.test');
    expect(res.status).toBe(400);
  });

  test('when the address is already a mailbox, in this company or another', async () => {
    expect((await addAlias('addr-ops', 'sales@a.example.test')).status).toBe(409);
    await env.DB.prepare(`INSERT INTO email_addresses (id, address, active, company_id) VALUES ('addr-b2', 'taken@a.example.test', 1, ?)`).bind(CO_B).run();
    expect((await addAlias('addr-ops', 'taken@a.example.test')).status).toBe(409);
  });

  test('when the address is already an alias of another mailbox', async () => {
    expect((await addAlias('addr-ops', 'buying@a.example.test')).status).toBe(201);
    expect((await addAlias('addr-sales', 'BUYING@a.example.test')).status).toBe(409);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM email_address_aliases`).first<{ n: number }>();
    expect(Number(n?.n)).toBe(1);
  });

  test('on a mailbox of another company', async () => {
    expect((await addAlias('addr-b', 'buying@a.example.test')).status).toBe(404);
  });
});

describe('an alias address', () => {
  test('cannot then be registered as a mailbox of its own', async () => {
    await addAlias('addr-ops', 'buying@a.example.test');
    const res = await req('POST', '/addresses', { address: 'buying@a.example.test', assignedDept: 'Operation' });
    expect(res.status).toBe(409);
  });

  test('of another company cannot be removed from here', async () => {
    const created = await (await addAlias('addr-ops', 'buying@a.example.test')).json() as { id: string };
    as(ADMIN_ID, ['mail_center.manage'], CO_B);
    expect((await req('DELETE', `/addresses/addr-ops/aliases/${created.id}`)).status).toBe(404);
    expect((await req('GET', '/aliases').then((r) => r.json())) as unknown[]).toEqual([]);
  });
});
