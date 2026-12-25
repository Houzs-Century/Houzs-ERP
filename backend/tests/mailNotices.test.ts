import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mailNotices } from "../src/lib/mail-notices";
import { drainEmailOutbox, mailHeldByLimit } from "../src/services/email";
import type { Env } from "../src/types";

const liveEnv = { ...env, RESEND_API_KEY: "re_test_key" } as unknown as Env;
const HOUR = 60 * 60_000;
const NOW = new Date("2026-12-25T10:00:00Z");
const DAILY = 'resend 429: {"name":"daily_quota_exceeded"}';
const every = { sql: "", binds: [] };

const logAt = (status: string, error: string | null, at: Date) =>
  env.DB.prepare(`INSERT INTO email_log (purpose, to_addr, subject, status, error, created_at) VALUES ('generic', 'a@test.local', 's', ?, ?, ?)`)
    .bind(status, error, at.toISOString())
    .run();

const queued = (id: string, company: string, lastError: string | null, status = "pending") =>
  env.DB.prepare(
    `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, status, attempts, last_error, company_code) VALUES (?, 'a@test.local', 's', '<p>s</p>', 'generic', ?, 1, ?, ?)`,
  )
    .bind(id, status, lastError, company)
    .run();

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM email_outbox`);
  await env.DB.exec(`DELETE FROM email_log`);
});

afterEach(() => vi.restoreAllMocks());

describe("mail held back by the email limit", () => {
  test("held after a refusal inside the window, until a mail goes out", async () => {
    const held = (windowMs: number) => mailHeldByLimit(liveEnv, windowMs, NOW.getTime());
    expect(await held(HOUR)).toBe(false);
    await logAt("error", DAILY, new Date(NOW.getTime() - 2 * HOUR));
    expect(await held(HOUR)).toBe(false);
    expect(await held(24 * HOUR)).toBe(true);
    await logAt("sent", null, new Date(NOW.getTime() - HOUR));
    expect(await held(24 * HOUR)).toBe(false);
  });

  test("counts only the queued mails of the company that the limit refused", async () => {
    await queued("h1", "HOUZS", DAILY);
    await queued("h2", "HOUZS", "resend 500: boom");
    await queued("h3", "HOUZS", DAILY, "failed");
    await queued("t1", "2990", DAILY);
    const houzs = { sql: " AND company_code = ?", binds: ["HOUZS"] };
    expect(await mailNotices(liveEnv, houzs, NOW)).toMatchObject({ waitingForLimit: 0 });
    await logAt("error", DAILY, new Date(NOW.getTime() - HOUR));
    expect(await mailNotices(liveEnv, houzs, NOW)).toMatchObject({ waitingForLimit: 1 });
    expect(await mailNotices(liveEnv, every, NOW)).toMatchObject({ waitingForLimit: 2 });
  });

  test("a refusal met by the queue is recorded once, not on every run", async () => {
    await queued("d1", "HOUZS", null);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ name: "daily_quota_exceeded" }, { status: 429 }));
    await drainEmailOutbox(liveEnv);
    await drainEmailOutbox(liveEnv);
    const log = await env.DB.prepare(`SELECT COUNT(*) AS n FROM email_log`).first<{ n: number }>();
    expect(Number(log?.n)).toBe(1);
    expect(await mailHeldByLimit(liveEnv, HOUR, Date.now())).toBe(true);
  });
});
