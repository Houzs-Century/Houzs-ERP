import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { app } from "../src/index";
import { ingestInboundEmail } from "../src/routes/mail-center";
import { alertStaleMailSync, reportMailSync, readMailSyncState, staleMailAccounts } from "../src/lib/mail-sync-state";
import type { Env } from "../src/types";

const SECRET = ["sync", "job", "test", "value", "only"].join("-");
const inboundEnv = { ...env, MAIL_INBOUND_SECRET: SECRET } as unknown as Env;
const ACCOUNT = "shared@example.test";

beforeAll(async () => {
  const schema = [
    `CREATE TABLE IF NOT EXISTS companies (id INTEGER PRIMARY KEY, code TEXT NOT NULL)`,
    `INSERT OR IGNORE INTO companies (id, code) VALUES (1, 'HOUZS'), (2, '2990')`,
    `CREATE TABLE IF NOT EXISTS email_addresses (id TEXT PRIMARY KEY, address TEXT NOT NULL, label TEXT, assigned_user_id INTEGER, assigned_user_name TEXT, assigned_dept TEXT, assigned_position TEXT, department_id INTEGER, requested_department_id INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT, created_by INTEGER, company_id INTEGER NOT NULL DEFAULT 1, mail_host_status TEXT, mail_host_confirmed_at TEXT, mail_host_confirmed_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS email_threads (id TEXT PRIMARY KEY, mailbox_address TEXT, subject TEXT, counterparty_email TEXT, counterparty_name TEXT, status TEXT NOT NULL DEFAULT 'open', assigned_to_user_id INTEGER, assigned_to_name TEXT, last_message_at TEXT, last_direction TEXT, last_snippet TEXT, message_count INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1, starred INTEGER NOT NULL DEFAULT 0, labels TEXT, trashed_at TEXT, last_inbound_at TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS email_messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, direction TEXT NOT NULL, message_id TEXT, in_reply_to TEXT, reference_ids TEXT, from_address TEXT, from_name TEXT, to_addresses TEXT, cc_addresses TEXT, subject TEXT, text_body TEXT, html_body TEXT, sent_at TEXT, received_at TEXT, sent_by_user_id INTEGER, sent_by_name TEXT, provider_message_id TEXT, outbox_id TEXT, needs_ack INTEGER NOT NULL DEFAULT 0, ack_escalated_at TEXT, delivery_status TEXT, created_at TEXT, company_id INTEGER NOT NULL DEFAULT 1, skipped_attachments TEXT)`,
    `CREATE TABLE IF NOT EXISTS email_attachments (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT, content_type TEXT, size_bytes INTEGER, storage_path TEXT, content_id TEXT, created_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS mail_sync_state (account TEXT PRIMARY KEY, last_attempt_at TEXT, last_success_at TEXT, last_error TEXT, alerted_at TEXT, created_at TEXT, failed_messages TEXT)`,
  ];
  for (const s of schema) await env.DB.prepare(s).run();
});

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM email_messages`);
  await env.DB.exec(`DELETE FROM email_threads`);
  await env.DB.exec(`DELETE FROM mail_sync_state`);
});

function post(path: string, body: unknown, secret: string | null = SECRET) {
  return app.request(
    `/api/mail-center/inbound${path}`,
    { method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-mail-secret": secret } : {}) }, body: JSON.stringify(body) },
    inboundEnv,
  );
}

async function ingest(deliveredTo: string, messageId: string, extra: Record<string, unknown> = {}) {
  const r = await ingestInboundEmail(
    env.DB,
    { from: "someone@example.com", to: [deliveredTo], deliveredTo, subject: "Hello", text: "hi", messageId, ...extra },
    inboundEnv,
  );
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("the sync asks which mail the ERP already has before downloading it", () => {
  test("only Message-IDs stored as inbound mail for the recipients' company are reported known", async () => {
    await ingest("hello@houzscentury.com", "<stored@example.com>");
    const res = await post("/known", {
      items: [
        { messageId: "<stored@example.com>", recipients: ["hello@houzscentury.com"] },
        { messageId: "<stored@example.com>", recipients: ["hello@2990shome.com"] },
        { messageId: "<new@example.com>", recipients: ["hello@houzscentury.com"] },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { known: string[] };
    expect(body.known).toEqual(["<stored@example.com>"]);
    const other = (await (await post("/known", { items: [{ messageId: "<stored@example.com>", recipients: ["hello@2990shome.com"] }] })).json()) as { known: string[] };
    expect(other.known).toEqual([]);
  });

  test("a mail we sent is not mistaken for one we received", async () => {
    await env.DB.prepare(`INSERT INTO email_threads (id, mailbox_address, company_id) VALUES ('t-out', 'hello@houzscentury.com', 1)`).run();
    await env.DB.prepare(`INSERT INTO email_messages (id, thread_id, direction, message_id, company_id) VALUES ('m-out', 't-out', 'outbound', '<sent@example.com>', 1)`).run();
    const body = (await (await post("/known", { items: [{ messageId: "<sent@example.com>", recipients: ["hello@houzscentury.com"] }] })).json()) as { known: string[] };
    expect(body.known).toEqual([]);
  });

  test("the helper endpoints refuse a caller without the sync secret", async () => {
    for (const path of ["/known", "/sync-state", "/sync-report"]) {
      expect((await post(path, { items: [], account: ACCOUNT }, null)).status).toBe(401);
    }
  });

  test("more than the batch limit is refused, not silently truncated", async () => {
    const items = Array.from({ length: 501 }, (_, i) => ({ messageId: `<m${i}@example.com>`, recipients: [] }));
    expect((await post("/known", { items })).status).toBe(400);
  });
});

describe("the ERP remembers each account's last finished pull", () => {
  test("a success is read back; a later failure keeps it and records the error", async () => {
    expect((await (await post("/sync-state", { account: ACCOUNT })).json()) as unknown).toEqual({ lastSuccessAt: null, retry: [] });
    expect((await post("/sync-report", { account: ACCOUNT, ok: true })).status).toBe(200);
    const first = await readMailSyncState(env.DB, "Shared@Example.test");
    expect(first.lastSuccessAt).toBeTruthy();

    await reportMailSync(env.DB, { account: ACCOUNT, ok: false, error: "Connection not available", failed: null }, new Date(Date.now() + 60_000));
    expect((await readMailSyncState(env.DB, ACCOUNT)).lastSuccessAt).toBe(first.lastSuccessAt);
    const row = await env.DB.prepare(`SELECT last_error FROM mail_sync_state WHERE account = ?`).bind(ACCOUNT).first<{ last_error: string }>();
    expect(row?.last_error).toBe("Connection not available");
  });
});

describe("a mail that could not be saved is asked for again until it is", () => {
  const retry = async () => (await readMailSyncState(env.DB, ACCOUNT)).retry;
  const report = (failed: unknown, ok = true) => post("/sync-report", { account: ACCOUNT, ok, failed });

  test("it stays on the list however old it is, and leaves it once a pull saved it", async () => {
    await report(["INBOX|7|41", "INBOX|7|42"]);
    expect(await retry()).toEqual(["INBOX|7|41", "INBOX|7|42"]);
    await report(["INBOX|7|42"]);
    expect(await retry()).toEqual(["INBOX|7|42"]);
    await report([]);
    expect(await retry()).toEqual([]);
  });

  test("a pull that did not finish, or a job that sends no list, changes nothing", async () => {
    await report(["INBOX|7|41"]);
    await report(null, false);
    await post("/sync-report", { account: ACCOUNT, ok: true });
    expect(await retry()).toEqual(["INBOX|7|41"]);
  });

  test("one a person marked as dealt with is not asked for again, and an address is never stored", async () => {
    await report(["INBOX|7|41", "someone@example.com"]);
    expect(await retry()).toEqual(["INBOX|7|41"]);
    await env.DB.prepare(`UPDATE mail_sync_state SET failed_messages = ?`)
      .bind(JSON.stringify([{ key: "INBOX|7|41", at: "2027-01-01T00:00:00Z", closed_at: "2027-01-01T01:00:00Z" }])).run();
    await report(["INBOX|7|41"]);
    expect(await retry()).toEqual([]);
  });
});

describe("a mailbox that stops syncing is flagged once per outage", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const row = (last: string | null, alerted: string | null) => ({ account: ACCOUNT, last_success_at: last, last_error: null, alerted_at: alerted });

  test("fresh, never-synced and already-flagged accounts are left alone", () => {
    expect(staleMailAccounts([row("2026-12-17T11:50:00Z", null)], now)).toEqual([]);
    expect(staleMailAccounts([row(null, null)], now)).toEqual([]);
    expect(staleMailAccounts([row("2026-12-17T11:00:00Z", "2026-12-17T11:25:00Z")], now)).toEqual([]);
  });

  test("20 minutes without a finished pull is stale, and so is a new outage after a recovery", () => {
    expect(staleMailAccounts([row("2026-12-17T11:39:00Z", null)], now)).toHaveLength(1);
    expect(staleMailAccounts([row("2026-12-17T11:00:00Z", "2026-12-17T09:00:00Z")], now)).toHaveLength(1);
  });

  test("the cron check marks a stale account as flagged so it is not repeated every five minutes", async () => {
    await reportMailSync(env.DB, { account: ACCOUNT, ok: true, error: null, failed: null }, new Date(now.getTime() - 45 * 60_000));
    expect(await alertStaleMailSync(inboundEnv, now)).toEqual({ alerted: 1 });
    expect(await alertStaleMailSync(inboundEnv, new Date(now.getTime() + 5 * 60_000))).toEqual({ alerted: 0 });
  });
});

describe("files the sync left in Gmail are named on the message", () => {
  test("skipped attachments are stored with the mail and a mail without any stores nothing", async () => {
    const withSkipped = await ingest("hello@houzscentury.com", "<big@example.com>", {
      skippedAttachments: [{ filename: "drawing.pdf", sizeBytes: 9_209_806 }],
    });
    const plain = await ingest("hello@houzscentury.com", "<plain@example.com>");
    const read = (id: string) => env.DB.prepare(`SELECT skipped_attachments FROM email_messages WHERE id = ?`).bind(id).first<{ skipped_attachments: string | null }>();
    expect(JSON.parse((await read(withSkipped.messageId))?.skipped_attachments ?? "[]")).toEqual([{ filename: "drawing.pdf", sizeBytes: 9209806 }]);
    expect((await read(plain.messageId))?.skipped_attachments).toBeNull();
  });
});
