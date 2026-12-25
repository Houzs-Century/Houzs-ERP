import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import worker from "../src/index";

const known = `forgot-${crypto.randomUUID()}@test.local`;
const NOTICE = "Emails are not going out right now. Ask your manager or IT to reset your password for you.";

async function ask(email: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request("http://erp.test/api/auth/forgot-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res.json();
}

const resetLinks = async () =>
  Number((await env.DB.prepare(`SELECT COUNT(*) AS n FROM password_resets p JOIN users u ON u.id = p.user_id WHERE u.email = ?`).bind(known).first<{ n: number }>())?.n);

const logged = (status: string, error: string | null) =>
  env.DB.prepare(`INSERT INTO email_log (purpose, to_addr, subject, status, error, created_at) VALUES ('generic', 'a@test.local', 's', ?, ?, ?)`)
    .bind(status, error, new Date().toISOString())
    .run();

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM email_log`);
  await env.DB.exec(`DELETE FROM app_settings WHERE key = 'email.password_reset'`);
  await env.DB.prepare(`INSERT OR IGNORE INTO users (email, name, password_hash, role_id, status, joined_at) VALUES (?, 'Forgot', 'unused', (SELECT id FROM roles LIMIT 1), 'active', datetime('now'))`)
    .bind(known)
    .run();
});

describe("forgot password while mail cannot leave", () => {
  test.each([
    ["the reset channel is off", () => env.DB.prepare(`INSERT INTO app_settings (key, value) VALUES ('email.password_reset', '{"value":false}')`).run()],
    ["the email limit is used up", () => logged("error", "resend 429: daily_quota_exceeded")],
  ])("says so, the same for any address, when %s", async (_why, arrange) => {
    await arrange();
    const before = await resetLinks();
    expect(await ask(known)).toEqual({ ok: true, notice: NOTICE });
    expect(await ask(`nobody-${crypto.randomUUID()}@test.local`)).toEqual({ ok: true, notice: NOTICE });
    expect(await resetLinks()).toBe(before);
  });

  test("works as usual once a mail has gone out again", async () => {
    await logged("error", "resend 429: monthly_quota_exceeded");
    await logged("sent", null);
    expect(await ask(known)).toEqual({ ok: true });
    expect(await resetLinks()).toBeGreaterThan(0);
  });
});
