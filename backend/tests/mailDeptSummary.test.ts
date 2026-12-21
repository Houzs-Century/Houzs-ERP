import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import mailDeptSummary from '../src/routes/mail-dept-summary';

const CO_A = 1;
const CO_B = 2;
const HOLDER_ID = 7951;
const ADMIN_ID = 7952;

let session: { id: number; permissions: string[] } = { id: HOLDER_ID, permissions: ['mail_center.read'] };

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('user' as never, { id: session.id, department_id: null, permissions: session.permissions, permissions_set: new Set(session.permissions) } as never);
  c.set('userId' as never, session.id as never);
  c.set('companyId' as never, CO_A as never);
  c.set('allowedCompanyIds' as never, [CO_A] as never);
  await next();
});
app.route('/api/mail-center', mailDeptSummary);

type Summary = {
  companyScope: boolean;
  myDepartmentIds: number[];
  mailboxes: Array<{ address: string; unread: number; open: number; oldestUnansweredAt: string | null }>;
};

const summary = async (): Promise<Summary> => (await (await app.request('/api/mail-center/dept-summary', {}, env)).json()) as Summary;

beforeAll(async () => {
  for (const s of [
    `CREATE TABLE IF NOT EXISTS email_addresses (id TEXT PRIMARY KEY, address TEXT NOT NULL, label TEXT, assigned_user_id INTEGER, assigned_user_name TEXT, assigned_dept TEXT, assigned_position TEXT, department_id INTEGER, requested_department_id INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1, mail_host_status TEXT, mail_host_confirmed_at TEXT, mail_host_confirmed_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS email_address_access (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, user_id INTEGER NOT NULL, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_address_aliases (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, alias TEXT NOT NULL, company_id INTEGER NOT NULL, created_at TEXT NOT NULL, created_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS mail_user_scope (user_id INTEGER PRIMARY KEY, level TEXT NOT NULL DEFAULT 'personal', created_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_threads (id TEXT PRIMARY KEY, mailbox_address TEXT, subject TEXT, counterparty_email TEXT, counterparty_name TEXT, status TEXT NOT NULL DEFAULT 'open', assigned_to_user_id INTEGER, assigned_to_name TEXT, last_message_at TEXT, last_direction TEXT, last_snippet TEXT, message_count INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1, starred INTEGER NOT NULL DEFAULT 0, labels TEXT, trashed_at TEXT, last_inbound_at TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_thread_reads (thread_id TEXT NOT NULL, user_id INTEGER NOT NULL, read_at TEXT, PRIMARY KEY (thread_id, user_id))`,
  ]) {
    await env.DB.prepare(s).run();
  }
});

beforeEach(async () => {
  session = { id: HOLDER_ID, permissions: ['mail_center.read'] };
  for (const t of ['email_address_aliases', 'email_address_access', 'email_thread_reads', 'email_threads', 'email_addresses', 'mail_user_scope']) {
    await env.DB.exec(`DELETE FROM ${t}`);
  }
  await env.DB.prepare(
    `INSERT INTO email_addresses (id, address, active, assigned_user_id, company_id) VALUES
       ('addr-ops', 'ops@a.example.test', 1, ?, ?),
       ('addr-other', 'other@a.example.test', 1, NULL, ?)`,
  ).bind(HOLDER_ID, CO_A, CO_A).run();
  await env.DB.prepare(
    `INSERT INTO email_address_aliases (id, address_id, alias, company_id, created_at) VALUES ('al-1', 'addr-ops', 'buying@a.example.test', ?, '2026-12-01T00:00:00Z')`,
  ).bind(CO_A).run();
  await env.DB.prepare(
    `INSERT INTO email_threads (id, mailbox_address, status, last_direction, last_message_at, unread, trashed_at, company_id) VALUES
       ('t1', 'ops@a.example.test', 'open', 'inbound', '2026-12-10T00:00:00Z', 1, NULL, ?),
       ('t2', 'Buying@a.example.test', 'open', 'inbound', '2026-12-05T00:00:00Z', 0, NULL, ?),
       ('t3', 'ops@a.example.test', 'open', 'outbound', '2026-12-01T00:00:00Z', 1, NULL, ?),
       ('t4', 'ops@a.example.test', 'closed', 'inbound', '2026-11-01T00:00:00Z', 1, NULL, ?),
       ('t5', 'ops@a.example.test', 'open', 'inbound', '2026-10-01T00:00:00Z', 1, '2026-12-01T00:00:00Z', ?),
       ('t6', 'ops@a.example.test', 'open', 'inbound', '2026-09-01T00:00:00Z', 1, NULL, ?),
       ('t7', 'other@a.example.test', 'open', 'inbound', '2026-09-01T00:00:00Z', 1, NULL, ?)`,
  ).bind(CO_A, CO_A, CO_A, CO_A, CO_A, CO_B, CO_A).run();
});

describe('Mail Center department summary', () => {
  test('counts open threads of the held mailbox, its alias included, and nothing else', async () => {
    const s = await summary();
    expect(s.companyScope).toBe(false);
    expect(s.mailboxes).toEqual([
      { address: 'ops@a.example.test', unread: 2, open: 3, oldestUnansweredAt: '2026-12-05T00:00:00.000Z' },
    ]);
  });

  test('a thread the person has read is not unread for them', async () => {
    await env.DB.prepare(`INSERT INTO email_thread_reads (thread_id, user_id, read_at) VALUES ('t1', ?, '2026-12-11T00:00:00Z')`).bind(HOLDER_ID).run();
    expect((await summary()).mailboxes[0].unread).toBe(1);
  });

  test('a mail admin is company scope for the overview', async () => {
    session = { id: ADMIN_ID, permissions: ['mail_center.manage'] };
    expect((await summary()).companyScope).toBe(true);
  });

  test('a company-level person sees every mailbox of the active company', async () => {
    await env.DB.prepare(`INSERT INTO mail_user_scope (user_id, level) VALUES (?, 'company')`).bind(ADMIN_ID).run();
    session = { id: ADMIN_ID, permissions: ['mail_center.read'] };
    const s = await summary();
    expect(s.companyScope).toBe(true);
    expect(s.mailboxes.map((m) => m.address).sort()).toEqual(['ops@a.example.test', 'other@a.example.test']);
  });
});
