import { SELF, env } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import { currentTotp, generateSecret } from "../src/services/totp";
import {
  CREW_SHORT_TTL_SECONDS,
  PHONE_REMEMBER_TTL_SECONDS,
  REMEMBER_TTL_SECONDS,
  createPasswordSession,
  getUserBySession,
  hashPassword,
  mintSessionPass,
} from "../src/services/auth";
import { verifySessionToken } from "../src/services/session-token";
import { bustUserSessions } from "../src/services/sessionCache";
import { storedTokenPair } from "../src/services/storedToken";

const PW = "Sup3r-Secret-Pw!";
const DAY = 86_400;
const WEEK = 7 * DAY;

async function seedUser(opts: { totpSecret?: string; flagged?: boolean } = {}) {
  const tag = crypto.randomUUID();
  const role = await env.DB.prepare(
    `INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'phone remember test', ?, 0)`,
  )
    .bind(`phone-remember-${tag}`, JSON.stringify(["*"]))
    .run();
  const email = `phone-${tag}@test.local`;
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, status, joined_at, totp_secret, totp_enabled, password_change_required_at)
     VALUES (?, 'Phone Test', ?, ?, 'active', datetime('now'), ?, ?, ?)`,
  )
    .bind(
      email,
      await hashPassword(PW),
      Number(role.meta.last_row_id),
      opts.totpSecret ?? null,
      opts.totpSecret ? 1 : 0,
      opts.flagged ? "2026-11-10 00:00:00" : null,
    )
    .run();
  return { email, id: Number(user.meta.last_row_id) };
}

let ip = 0;
async function post(path: string, body: unknown, token?: string) {
  ip += 1;
  const res = await SELF.fetch(`https://test.local${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "CF-Connecting-IP": `198.51.100.${ip}`,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { token: string; challenge: string };
}

const rowOf = async (token: string) =>
  env.DB.prepare(`SELECT expires_at, renew_seconds, origin FROM sessions WHERE token IN (?, ?)`)
    .bind(...(await storedTokenPair(token)))
    .first<{ expires_at: string; renew_seconds: number | null; origin: string | null }>();

async function expectLifetime(token: string, seconds: number, renew: number | null) {
  const row = await rowOf(token);
  expect(Math.abs(Date.parse(row!.expires_at) - (Date.now() + seconds * 1000))).toBeLessThan(60_000);
  expect(row!.renew_seconds).toBe(renew);
}

async function setExpiry(token: string, msFromNow: number) {
  await env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE token IN (?, ?)`)
    .bind(new Date(Date.now() + msFromNow).toISOString(), ...(await storedTokenPair(token)))
    .run();
}

describe("office password sign-in", () => {
  test.each([
    ["ticked in the phone app: 30 days, not renewed", { remember: true, app: true }, PHONE_REMEMBER_TTL_SECONDS, null],
    ["ticked on a computer: a year, renewed by use", { remember: true }, REMEMBER_TTL_SECONDS, REMEMBER_TTL_SECONDS],
    ["unticked in the phone app: 7 days", { remember: false, app: true }, WEEK, null],
    ["unticked on a computer: 7 days", { remember: false }, WEEK, null],
    ["a made-up remember value counts as unticked", { remember: "true", app: true }, WEEK, null],
    ["a made-up app value counts as a computer", { remember: true, app: "true" }, REMEMBER_TTL_SECONDS, REMEMBER_TTL_SECONDS],
  ])("%s", async (_name, wishes, seconds, renew) => {
    const u = await seedUser();
    const { token } = await post("/api/auth/login", { email: u.email, password: PW, ...wishes });
    await expectLifetime(token, seconds, renew);
  });

  test.each([
    ["phone app", { remember: true, app: true }, PHONE_REMEMBER_TTL_SECONDS, null],
    ["computer", { remember: true }, REMEMBER_TTL_SECONDS, REMEMBER_TTL_SECONDS],
    ["unticked", { remember: false, app: true }, WEEK, null],
  ])("the two-step code keeps the choice: %s", async (_name, wishes, seconds, renew) => {
    const secret = generateSecret();
    const u = await seedUser({ totpSecret: secret });
    const { challenge } = await post("/api/auth/login", { email: u.email, password: PW, ...wishes });
    const { token } = await post("/api/auth/totp/login", { challenge, code: await currentTotp(secret) });
    await expectLifetime(token, seconds, renew);
  });

  test("a challenge issued before the change keeps its old meaning", async () => {
    const secret = generateSecret();
    const u = await seedUser({ totpSecret: secret });
    await env.SESSION_CACHE.put("2fa:old-challenge", `${u.id}:1`);
    const { token } = await post("/api/auth/totp/login", { challenge: "old-challenge", code: await currentTotp(secret) });
    await expectLifetime(token, REMEMBER_TTL_SECONDS, REMEMBER_TTL_SECONDS);
  });

  test("the session re-issued by a required password change follows the same rule", async () => {
    const u = await seedUser({ flagged: true });
    const first = await post("/api/auth/login", { email: u.email, password: PW, remember: true, app: true });
    const next = await post(
      "/api/auth/me/password",
      { current: PW, next: "New-Str0ng#Passw0rd-2026", remember: true, app: true },
      first.token,
    );
    await expectLifetime(next.token, PHONE_REMEMBER_TTL_SECONDS, null);
  });
});

describe("crew two-step", () => {
  test.each([
    ["ticked: 30 days", "1", PHONE_REMEMBER_TTL_SECONDS],
    ["unticked, or a challenge from before the change: 12 hours", "0", CREW_SHORT_TTL_SECONDS],
  ])("%s", async (_name, flag, seconds) => {
    const secret = generateSecret();
    const u = await seedUser({ totpSecret: secret });
    await env.SESSION_CACHE.put(`2fa:crew-${flag}`, `${u.id}:${flag}:field`);
    const { token } = await post("/api/auth/totp/login", { challenge: `crew-${flag}`, code: await currentTotp(secret) });
    await expectLifetime(token, seconds, null);
    expect((await rowOf(token))!.origin).toBe("field");
  });
});

describe("a remembered phone session", () => {
  test("use does not extend it, and it ends on its date", async () => {
    const u = await seedUser();
    const token = await createPasswordSession(env as never, u.id, true, true);
    await setExpiry(token, 60_000);
    const before = (await rowOf(token))!.expires_at;
    expect((await getUserBySession(env as never, token))?.id).toBe(u.id);
    expect((await rowOf(token))!.expires_at).toBe(before);
    await setExpiry(token, -60_000);
    expect(await getUserBySession(env as never, token)).toBeNull();
  });

  test.each(["disabled", "removed"])("ends at once for a %s account", async (how) => {
    const u = await seedUser();
    const token = await createPasswordSession(env as never, u.id, true, true);
    expect((await getUserBySession(env as never, token))?.id).toBe(u.id);
    if (how === "disabled") await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(u.id).run();
    else await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(u.id).run();
    await bustUserSessions(env as never, u.id);
    expect(await getUserBySession(env as never, token)).toBeNull();
    expect(await rowOf(token)).toBeNull();
  });

  test("its signed pass does not outlast it", async () => {
    const secret = "a-sufficiently-long-signing-secret";
    const companies = { bind: () => ({ all: async () => ({ results: [{ id: 1, code: "HOUZS", granted_id: 1 }] }) }) };
    const DB = { prepare: (sql: string) => (/FROM companies/.test(sql) ? companies : env.DB.prepare(sql)) };
    const signing = { ...env, DB, SESSION_SIGNING_KEY: secret } as never;
    const u = await seedUser();
    const token = await createPasswordSession(env as never, u.id, true, true);
    await setExpiry(token, 60 * 60 * 1000);
    const now = Date.now();
    const pass = await mintSessionPass(signing, token, now);
    const check = await verifySessionToken(pass!, secret, now);
    expect(check.ok && check.claims.exp).toBe(Date.parse((await rowOf(token))!.expires_at));
  });
});
