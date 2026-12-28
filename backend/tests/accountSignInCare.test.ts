import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import worker from "../src/index";
import { hashPassword } from "../src/services/auth";
import { storedTokenKey } from "../src/services/storedToken";

const PW = "Sup3r-Secret-Pw!";
const NEXT = "An0ther-Long-Pw!";
const HOME_IP = "198.51.100.10";

// The test database has no schemas; the cashier PIN tables stand in under flat names.
const withPosTables = {
  ...env,
  DB: {
    prepare: (sql: string) => env.DB.prepare(sql.replaceAll("scm.", "scm_")),
    batch: env.DB.batch.bind(env.DB),
    exec: env.DB.exec.bind(env.DB),
  },
} as typeof env;

async function call(path: string, body?: unknown, o: { token?: string; ip?: string; method?: string; env?: typeof env } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": o.ip ?? HOME_IP };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, { method: o.method ?? (body === undefined ? "GET" : "POST"), headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    o.env ?? env,
    ctx,
  );
  const json: any = await res.json().catch(() => null);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json };
}

async function seedUser(status = "active") {
  const role = await env.DB.prepare(`INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'test', '["*"]', 0)`)
    .bind(`care_${crypto.randomUUID()}`)
    .run();
  const roleId = role.meta.last_row_id as number;
  const email = `care_${crypto.randomUUID()}@test.local`;
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, status, joined_at) VALUES (?, 'Care', ?, ?, ?, datetime('now'))`,
  )
    .bind(email, status === "active" ? await hashPassword(PW) : "", roleId, status)
    .run();
  const id = user.meta.last_row_id as number;
  return { id, email, roleId };
}

let inviter = 0;
async function invite(email: string, roleId: number, token: string) {
  await env.DB.prepare(`INSERT INTO invitations (email, role_id, token, invited_by, expires_at) VALUES (?, ?, ?, ?, datetime('now', '+1 day'))`)
    .bind(email, roleId, await storedTokenKey(token), inviter)
    .run();
}

const actions = async () =>
  (await env.DB.prepare(`SELECT action FROM audit_events ORDER BY id`).all<{ action: string }>()).results.map((r) => r.action);
const openInvites = async (email: string) =>
  Number((await env.DB.prepare(`SELECT COUNT(*) AS n FROM invitations WHERE email = ? AND accepted_at IS NULL`).bind(email).first<{ n: number }>())?.n);
const signIn = (email: string, password: string, extra: Record<string, unknown> = {}, ip = HOME_IP) =>
  call("/api/auth/login", { email, password, ...extra }, { ip });

beforeEach(async () => {
  for (const t of ["sessions", "password_resets", "auth_attempts", "audit_events", "invitations"]) await env.DB.exec(`DELETE FROM ${t}`);
  await env.DB.exec(`CREATE TABLE IF NOT EXISTS scm_staff (id TEXT, user_id INTEGER, active INTEGER, staff_code TEXT)`);
  await env.DB.exec(`CREATE TABLE IF NOT EXISTS scm_pos_pins (staff_id TEXT PRIMARY KEY, pin_hash TEXT, updated_at TEXT)`);
  await env.DB.prepare(`INSERT OR IGNORE INTO users (id, email, name, password_hash, role_id, status) SELECT 0, 'zero@test.local', 'Zero', '', id, 'disabled' FROM roles LIMIT 1`).run();
  inviter = 0;
  const keys = await env.SESSION_CACHE.list();
  for (const k of keys.keys) await env.SESSION_CACHE.delete(k.name);
});

describe("invitations", () => {
  test("accepting ends the others for that address and is written down", async () => {
    const u = await seedUser("invited");
    await invite(u.email, u.roleId, "a".repeat(64));
    await invite(u.email, u.roleId, "b".repeat(64));
    const first = await call("/api/auth/accept-invite", { token: "b".repeat(64), name: "Care", password: NEXT });
    expect(first.status).toBe(200);
    expect(await openInvites(u.email)).toBe(0);
    expect((await call("/api/auth/accept-invite", { token: "a".repeat(64), password: PW })).status).not.toBe(200);
    expect(await actions()).toContain("user.accept_invite");
  });

  test("asking again from the sign-in page ends the older invitation and is written down", async () => {
    const u = await seedUser("invited");
    await invite(u.email, u.roleId, "c".repeat(64));
    await env.DB.prepare(`UPDATE invitations SET created_at = datetime('now', '-1 hour') WHERE email = ?`).bind(u.email).run();
    expect((await call("/api/auth/forgot-password", { email: u.email })).json).toEqual({ ok: true });
    expect(await openInvites(u.email)).toBe(1);
    expect(await actions()).toContain("user.forgot_password");
  });

  test("forgot password answers before the message is sent", async () => {
    const u = await seedUser();
    const later: Promise<unknown>[] = [];
    const res = await worker.fetch(
      new Request("https://test.local/api/auth/forgot-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: u.email }) }),
      env,
      { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(later.length).toBeGreaterThan(0);
    await Promise.all(later);
    expect(await actions()).toContain("user.forgot_password");
  });
});

describe("wrong tries", () => {
  test("do not stop a device that signed in before", async () => {
    const u = await seedUser();
    const mine = (await signIn(u.email, PW)).json.device;
    expect(mine.email).toBe(u.email);
    await env.DB.prepare(`INSERT INTO auth_attempts (key, count, window_start) VALUES (?, 1000, ?)`)
      .bind(`login-email:${u.email}`, Math.floor(Date.now() / 1000))
      .run();
    expect((await signIn(u.email, PW, {}, "203.0.113.7")).status).toBe(429);
    expect((await signIn(u.email, PW, { device: "0".repeat(32) + "." + "0".repeat(64) }, "203.0.113.8")).status).toBe(429);
    expect((await signIn(u.email, PW, { device: mine.pass }, "203.0.113.9")).status).toBe(200);
  });

  test("at the current password are limited", async () => {
    const u = await seedUser();
    const token = (await signIn(u.email, PW)).json.token;
    const tries: number[] = [];
    for (let i = 0; i < 11; i++) tries.push((await call("/api/auth/me/password", { current: "wrong-guess-here", next: NEXT }, { token })).status);
    expect(tries.slice(0, 10).every((s) => s === 403)).toBe(true);
    expect(tries[10]).toBe(429);
  });
});

describe("a check that cannot be made", () => {
  test("at the second step is try again, not an ended sign-in", async () => {
    const broken = { ...env, SESSION_CACHE: { get: async () => { throw new Error("KV down"); }, put: async () => {}, delete: async () => {} } } as unknown as typeof env;
    const res = await call("/api/auth/totp/login", { challenge: "abc", code: "123456" }, { env: broken });
    expect(res.status).toBe(503);
    expect(res.json.error).toBe("We could not check that just now. Please try again in a moment.");
  });
});

describe("the cashier PIN", () => {
  async function withPin() {
    const u = await seedUser();
    const staffId = `staff-${u.id}`;
    await env.DB.prepare(`INSERT INTO scm_staff (id, user_id, active) VALUES (?, ?, 1)`).bind(staffId, u.id).run();
    await env.DB.prepare(`INSERT INTO scm_pos_pins (staff_id, pin_hash) VALUES (?, 'x')`).bind(staffId).run();
    const left = async () => Number((await env.DB.prepare(`SELECT COUNT(*) AS n FROM scm_pos_pins WHERE staff_id = ?`).bind(staffId).first<{ n: number }>())?.n);
    return { u, left };
  }

  test("is cleared by a reset link", async () => {
    const { u, left } = await withPin();
    await env.DB.prepare(`INSERT INTO password_resets (user_id, token, requested_by, expires_at) VALUES (?, ?, NULL, datetime('now', '+1 day'))`)
      .bind(u.id, await storedTokenKey("d".repeat(64)))
      .run();
    const res = await call(`/api/auth/reset/${"d".repeat(64)}`, { password: NEXT }, { env: withPosTables });
    expect(res.status).toBe(200);
    expect(res.json.pos_pin_cleared).toBe(true);
    expect(await left()).toBe(0);
  });

  test("stays when the person changes their own password", async () => {
    const { u, left } = await withPin();
    const token = (await signIn(u.email, PW)).json.token;
    expect((await call("/api/auth/me/password", { current: PW, next: NEXT }, { token, env: withPosTables })).status).toBe(200);
    expect(await left()).toBe(1);
  });
});
