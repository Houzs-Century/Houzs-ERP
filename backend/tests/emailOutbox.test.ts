import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { drainEmailOutbox, EMAIL_CLAIM_LEASE_MS, sendEmail } from "../src/services/email";
import { createOutboundFetchMock } from "./outboundFetchMock";

// Durable email outbox (migrations 095 / 0005). sendEmail() enqueues a row and
// tries an immediate Resend delivery; on failure the row stays 'pending' for the
// */5 cron drain (drainEmailOutbox), up to 3 attempts, then 'failed'. The Resend
// POST is the only network call, so we mock api.resend.com and pass an env with
// a key set (the real test env leaves RESEND_API_KEY unset on purpose).

const liveEnv = { ...env, RESEND_API_KEY: "re_test_key" } as typeof env;
let outbound: ReturnType<typeof createOutboundFetchMock>;

function mockResend(status: number, body: unknown) {
  outbound.replyOnce("https://api.resend.com/emails", "POST", status, body);
}

async function outbox(id: string) {
  return env.DB.prepare(
    `SELECT status, attempts, last_error FROM email_outbox WHERE id = ?`,
  )
    .bind(id)
    .first<{ status: string; attempts: number; last_error: string | null }>();
}

async function onlyOutboxRow() {
  return env.DB.prepare(
    `SELECT id, status, attempts FROM email_outbox ORDER BY created_at LIMIT 1`,
  ).first<{ id: string; status: string; attempts: number }>();
}

afterEach(() => {
  // Surface any intercept that a test registered but didn't consume.
  outbound.assertDone();
});

beforeEach(async () => {
  outbound = createOutboundFetchMock();
  await env.DB.exec(`DELETE FROM email_outbox`);
  await env.DB.exec(`DELETE FROM email_log`);
});

describe("email outbox", () => {
  test("send enqueues then marks the row sent on a 200", async () => {
    mockResend(200, { id: "prov-123" });
    const res = await sendEmail(liveEnv, {
      to: "alice@test.local",
      subject: "Hello",
      html: "<p>hi</p>",
      purpose: "generic",
    });
    expect(res.status).toBe("sent");
    expect(res.providerId).toBe("prov-123");

    const row = await onlyOutboxRow();
    expect(row?.status).toBe("sent");

    // email_log carries the per-attempt audit.
    const log = await env.DB.prepare(
      `SELECT status, provider_id FROM email_log ORDER BY id DESC LIMIT 1`,
    ).first<{ status: string; provider_id: string | null }>();
    expect(log?.status).toBe("sent");
    expect(log?.provider_id).toBe("prov-123");
  });

  test("a 5xx leaves the row pending; the cron drain retries to 'failed' after 3 attempts", async () => {
    // Immediate send fails (attempt 1) -> row stays pending.
    mockResend(500, "boom");
    const res = await sendEmail(liveEnv, {
      to: "bob@test.local",
      subject: "Reset",
      html: "<p>reset</p>",
      purpose: "password_reset",
    });
    expect(res.status).toBe("error");

    let row = await onlyOutboxRow();
    const id = row!.id;
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(1);

    // First drain (attempt 2) -> still under the cap, stays pending.
    mockResend(500, "boom");
    const d1 = await drainEmailOutbox(liveEnv);
    expect(d1).toEqual({ processed: 1, sent: 0, failed: 0 });
    row = await outbox(id);
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(2);

    // Second drain (attempt 3) -> hits the cap, marked failed.
    mockResend(500, "boom");
    const d2 = await drainEmailOutbox(liveEnv);
    expect(d2).toEqual({ processed: 1, sent: 0, failed: 1 });
    row = await outbox(id);
    expect(row?.status).toBe("failed");
    expect(row?.attempts).toBe(3);
    expect(row?.last_error).toContain("500");

    // Drained-out: nothing left pending, so the next drain is a clean no-op.
    const d3 = await drainEmailOutbox(liveEnv);
    expect(d3).toEqual({ processed: 0, sent: 0, failed: 0 });
  });

  test("drain is a no-op without RESEND_API_KEY (and never touches pending rows)", async () => {
    // Seed a pending row directly; with no key configured the drain must not
    // attempt delivery or mutate it.
    await env.DB.prepare(
      `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, status, attempts)
       VALUES ('seed-1', 'c@test.local', 'Q', '<p>q</p>', 'generic', 'pending', 0)`,
    ).run();

    const r = await drainEmailOutbox(env); // real env: RESEND_API_KEY unset
    expect(r).toEqual({ processed: 0, sent: 0, failed: 0 });

    const row = await outbox("seed-1");
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(0);
  });
  /* B14: the row is written 'pending' before Resend answers, and the drain used
     to take every 'pending' row, so a cron tick during a send delivered a second
     copy. A claim younger than the lease is now left to its holder. */
  test("a row left over from a purpose that no longer exists is closed, never sent", async () => {
    await env.DB.prepare(
      `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, status, attempts)
       VALUES ('old-1', 'f@test.local', 'Brief', '<p>b</p>', 'ai_brief', 'pending', 1)`,
    ).run();
    // No Resend intercept registered: a send would fail the fetch mock.
    expect(await drainEmailOutbox(liveEnv)).toMatchObject({ sent: 0 });
    expect(await outbox("old-1")).toMatchObject({ status: "failed", last_error: "channel disabled at drain" });
  });

  test("drain leaves a row another sender still holds, and takes it once the lease has run out", async () => {
    const fresh = new Date(Date.now() - 60_000).toISOString();
    await env.DB.prepare(
      `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, status, attempts, claimed_at)
       VALUES ('held-1', 'd@test.local', 'DO', '<p>do</p>', 'generic', 'pending', 1, ?)`,
    ).bind(fresh).run();

    // No Resend intercept registered: a send here would fail assertDone / the fetch mock.
    const r1 = await drainEmailOutbox(liveEnv);
    expect(r1).toEqual({ processed: 0, sent: 0, failed: 0 });
    expect((await outbox("held-1"))?.status).toBe("pending");

    const stale = new Date(Date.now() - EMAIL_CLAIM_LEASE_MS - 60_000).toISOString();
    await env.DB.prepare(`UPDATE email_outbox SET claimed_at = ? WHERE id = 'held-1'`).bind(stale).run();
    mockResend(200, { id: "prov-held" });
    const r2 = await drainEmailOutbox(liveEnv);
    expect(r2).toEqual({ processed: 1, sent: 1, failed: 0 });
    const row = await env.DB.prepare(`SELECT status, claimed_at FROM email_outbox WHERE id = 'held-1'`)
      .first<{ status: string; claimed_at: string | null }>();
    expect(row).toEqual({ status: "sent", claimed_at: null });
  });

  test("a failed immediate send releases its claim so the drain retries it", async () => {
    mockResend(500, "boom");
    const res = await sendEmail(liveEnv, { to: "e@test.local", subject: "PO", html: "<p>po</p>", purpose: "generic" });
    expect(res.status).toBe("error");
    const row = await env.DB.prepare(`SELECT status, claimed_at FROM email_outbox LIMIT 1`)
      .first<{ status: string; claimed_at: string | null }>();
    expect(row).toEqual({ status: "pending", claimed_at: null });
    mockResend(200, { id: "prov-retry" });
    expect(await drainEmailOutbox(liveEnv)).toEqual({ processed: 1, sent: 1, failed: 0 });
  });

  const monthlyRefusal = { name: "monthly_quota_exceeded", message: "You have reached your monthly email sending quota." };

  test("a provider quota refusal stays queued through every drain and goes out once the quota is back", async () => {
    mockResend(429, monthlyRefusal);
    const res = await sendEmail(liveEnv, {
      to: "carol@test.local",
      subject: "PO",
      html: "<p>po</p>",
      purpose: "generic",
      attachments: [{ filename: "po.pdf", content: btoa("%PDF-1.4 po") }],
    });
    expect(res.status).toBe("error");
    expect(res.retrying).toBe(true);
    const id = res.outboxId!;

    for (let i = 0; i < 4; i++) {
      mockResend(429, monthlyRefusal);
      expect(await drainEmailOutbox(liveEnv)).toEqual({ processed: 1, sent: 0, failed: 0 });
    }
    const queued = await outbox(id);
    expect(queued).toMatchObject({ status: "pending", attempts: 1 });
    expect(queued?.last_error).toContain("monthly_quota_exceeded");

    mockResend(200, { id: "prov-after-quota" });
    expect(await drainEmailOutbox(liveEnv)).toEqual({ processed: 1, sent: 1, failed: 0 });
    expect((await outbox(id))?.status).toBe("sent");
  });

  test("a daily quota refusal during the drain stops the run and leaves every row queued", async () => {
    for (const id of ["q-1", "q-2"]) {
      await env.DB.prepare(
        `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, status, attempts)
         VALUES (?, 'dan@test.local', 'DO', '<p>do</p>', 'generic', 'pending', 2)`,
      ).bind(id).run();
    }
    mockResend(429, { name: "daily_quota_exceeded", message: "You have exceeded your daily email sending quota." });
    expect(await drainEmailOutbox(liveEnv)).toEqual({ processed: 1, sent: 0, failed: 0 });
    expect(await outbox("q-1")).toMatchObject({ status: "pending", attempts: 2 });
    expect(await outbox("q-2")).toMatchObject({ status: "pending", attempts: 2 });
  });

  test("a caller that reports its own failure is still not re-sent after a quota refusal", async () => {
    mockResend(429, monthlyRefusal);
    const res = await sendEmail(liveEnv, { to: "erin@test.local", subject: "Meeting", html: "<p>m</p>", purpose: "meeting", outboxRetry: false });
    expect(res.retrying).toBe(false);
    expect((await outbox(res.outboxId!))?.status).toBe("failed");
  });

  const sentKeys = () =>
    vi.mocked(globalThis.fetch).mock.calls.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));

  test("the first send and every retry carry the outbox row id as the idempotency key", async () => {
    mockResend(500, "boom");
    const res = await sendEmail(liveEnv, { to: "fay@test.local", subject: "Digest", html: "<p>d</p>", purpose: "generic" });
    mockResend(200, { id: "prov-key" });
    await drainEmailOutbox(liveEnv);
    expect(sentKeys()).toEqual([res.outboxId, res.outboxId]);
  });

  test("a row Resend says it already took is marked sent, not sent again or failed", async () => {
    await env.DB.prepare(
      `INSERT INTO email_outbox (id, to_address, subject, body_html, purpose, status, attempts)
       VALUES ('took-1', 'gil@test.local', 'PO', '<p>po</p>', 'generic', 'pending', 2)`,
    ).run();
    mockResend(409, { name: "invalid_idempotent_request", message: "Same idempotency key used with a different payload." });
    expect(await drainEmailOutbox(liveEnv)).toEqual({ processed: 1, sent: 1, failed: 0 });
    expect((await outbox("took-1"))?.status).toBe("sent");
  });

  test("a 409 for a send still in flight is retried later", async () => {
    mockResend(409, { name: "concurrent_idempotent_requests", message: "Another request is in progress." });
    const res = await sendEmail(liveEnv, { to: "hal@test.local", subject: "DO", html: "<p>do</p>", purpose: "generic" });
    expect(res.status).toBe("error");
    expect((await outbox(res.outboxId!))?.status).toBe("pending");
  });
});
