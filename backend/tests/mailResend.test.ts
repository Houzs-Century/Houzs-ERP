import { env } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { storedTokenKey, storedTokenPair } from "../src/services/storedToken";
import { app } from "../src/index";
import catalog from "../src/services/mcp-write-catalog.json";
import type { Env } from "../src/types";

// HC-0307: a failed mail is queued again as it was, once, and never without an attachment it had.

const BOX = "rs-ops@houzscentury.com";
const tokens: string[] = [];
const users: number[] = [];
const roles: number[] = [];
let admin = "";
let outsider = "";

async function session(permissions: string[]): Promise<string> {
  const role = await env.DB.prepare(`INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'rs', ?, 0)`)
    .bind(`rs-${crypto.randomUUID()}`, JSON.stringify(permissions))
    .run();
  roles.push(Number(role.meta.last_row_id));
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, status, joined_at) VALUES (?, 'Rs', 'unused', ?, 'active', datetime('now'))`,
  )
    .bind(`rs-${crypto.randomUUID().slice(0, 8)}@test.local`, role.meta.last_row_id)
    .run();
  users.push(Number(user.meta.last_row_id));
  const token = `rs-${crypto.randomUUID()}`;
  tokens.push(token);
  await env.DB.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`)
    .bind(token, user.meta.last_row_id, new Date(Date.now() + 3_600_000).toISOString())
    .run();
  return token;
}

async function call(token: string, id: string, method: "GET" | "POST") {
  const res = await app.request(
    `/api/mail-center/outbox/${id}/resend`,
    { method, headers: { Authorization: `Bearer ${token}` } },
    env as unknown as Env,
  );
  return { status: res.status, body: (await res.json()) as { canResend?: boolean; reason?: string; error?: string } };
}

async function row(id: string, status: string, lastError: string | null, attachments: string | null = null) {
  await env.DB.prepare(
    `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, from_address, status, attempts, last_error, attachments)
     VALUES (?, 'supplier@test.local', ?, '<p>po</p>', 'generic', ?, ?, 3, ?, ?)`,
  )
    .bind(id, `PO ${id}`, BOX, status, lastError, attachments)
    .run();
}

const stored = (id: string) =>
  env.DB.prepare(`SELECT status, attempts, last_error, attachments FROM email_outbox WHERE id = ?`).bind(id).first();

beforeAll(async () => {
  for (const s of [
    `CREATE TABLE IF NOT EXISTS email_addresses (id TEXT PRIMARY KEY, address TEXT NOT NULL, label TEXT, assigned_user_id INTEGER, assigned_user_name TEXT, assigned_dept TEXT, assigned_position TEXT, department_id INTEGER, requested_department_id INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1, mail_host_status TEXT, mail_host_confirmed_at TEXT, mail_host_confirmed_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS email_address_access (id TEXT PRIMARY KEY, address_id TEXT NOT NULL, user_id INTEGER NOT NULL, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS mail_user_scope (user_id INTEGER PRIMARY KEY, level TEXT NOT NULL DEFAULT 'personal', created_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_threads (id TEXT PRIMARY KEY, mailbox_address TEXT, subject TEXT, counterparty_email TEXT, counterparty_name TEXT, status TEXT NOT NULL DEFAULT 'open', assigned_to_user_id INTEGER, assigned_to_name TEXT, last_message_at TEXT, last_direction TEXT, last_snippet TEXT, message_count INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1, starred INTEGER NOT NULL DEFAULT 0, labels TEXT, trashed_at TEXT, last_inbound_at TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, direction TEXT NOT NULL, message_id TEXT, in_reply_to TEXT, reference_ids TEXT, from_address TEXT, from_name TEXT, to_addresses TEXT, cc_addresses TEXT, subject TEXT, text_body TEXT, html_body TEXT, sent_at TEXT, received_at TEXT, sent_by_user_id INTEGER, sent_by_name TEXT, provider_message_id TEXT, outbox_id TEXT, needs_ack INTEGER NOT NULL DEFAULT 0, ack_escalated_at TEXT, delivery_status TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1, skipped_attachments TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_thread_reads (thread_id TEXT NOT NULL, user_id INTEGER NOT NULL, read_at TEXT, PRIMARY KEY (thread_id, user_id))`,
    `CREATE TABLE IF NOT EXISTS email_message_acks (message_id TEXT NOT NULL, user_id INTEGER NOT NULL, requested_at TEXT NOT NULL, acked_at TEXT, PRIMARY KEY (message_id, user_id))`,
    `CREATE TABLE IF NOT EXISTS email_attachments (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT, content_type TEXT, size_bytes INTEGER, storage_path TEXT, content_id TEXT, created_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS mail_thread_replying (thread_id TEXT NOT NULL, user_id INTEGER NOT NULL, company_id INTEGER, at TEXT NOT NULL, PRIMARY KEY (thread_id, user_id))`,
  ]) {
    await env.DB.prepare(s).run();
  }
  admin = await session(["mail_center.read", "mail_center.manage"]);
  outsider = await session(["mail_center.read"]);
});

afterAll(async () => {
  for (const t of tokens) {
    await env.SESSION_CACHE.delete(`sess:${await storedTokenKey(t)}`);
    await env.DB.prepare(`DELETE FROM sessions WHERE token IN (?, ?)`).bind(...(await storedTokenPair(t))).run();
  }
  await env.DB.exec(`DELETE FROM email_outbox`);
  for (const id of users) await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(id).run();
  for (const id of roles) await env.DB.prepare(`DELETE FROM roles WHERE id = ?`).bind(id).run();
});

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM email_outbox`);
});

describe("re-send a failed mail", () => {
  test("queues the same row again with its attachment, and a second click is refused", async () => {
    const pdf = JSON.stringify([{ filename: "po.pdf", key: "mail-outbox/a/1" }]);
    await row("a", "failed", "resend 429: monthly_quota_exceeded", pdf);
    expect((await call(admin, "a", "GET")).body.canResend).toBe(true);
    expect((await call(admin, "a", "POST")).status).toBe(200);
    expect(await stored("a")).toEqual({ status: "pending", attempts: 0, last_error: null, attachments: pdf });
    expect((await call(admin, "a", "POST")).status).toBe(409);
  });

  test("is closed to the AI Connector, like every other mail send", () => {
    expect(catalog.routes.find((r) => r.path === "/api/mail-center/outbox/:id/resend")?.tier).toBe("never");
  });

  test("refuses a mail whose attachments were never kept", async () => {
    await row("b", "failed", "resend 429: monthly_quota_exceeded [not retried: provider quota reached]");
    const check = await call(admin, "b", "GET");
    expect(check.body.canResend).toBe(false);
    expect(check.body.reason).toContain("attachments");
    expect((await call(admin, "b", "POST")).status).toBe(409);
    expect(await stored("b")).toMatchObject({ status: "failed" });
  });

  test("refuses when the same mail was sent since", async () => {
    await row("c", "failed", "resend 500: boom");
    await row("d", "sent", null);
    await env.DB.prepare(`UPDATE email_outbox SET subject = 'PO c' WHERE id = 'd'`).run();
    expect((await call(admin, "c", "POST")).status).toBe(409);
    expect(await stored("c")).toMatchObject({ status: "failed" });
  });

  test("refuses someone who cannot send from that mailbox", async () => {
    await row("e", "failed", "resend 500: boom");
    expect((await call(outsider, "e", "POST")).status).toBe(403);
    expect(await stored("e")).toMatchObject({ status: "failed" });
  });
});
