import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { currentTotp, generateSecret } from "../src/services/totp";
import { hashPassword } from "../src/services/auth";
import { storedTokenKey } from "../src/services/storedToken";

const PW = "Sup3r-Secret-Pw!";
const PROXY_IP = "2a06:98c0:3600::103";

async function seedUser(opts: { perms?: string[]; totpSecret?: string | null } = {}) {
  const role = await env.DB.prepare(
    `INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'test', ?, 0)`,
  )
    .bind(`role_${Math.random().toString(36).slice(2)}`, JSON.stringify(opts.perms ?? ["*"]))
    .run();
  const roleId = role.meta.last_row_id as number;
  const email = `zztest_${Math.random().toString(36).slice(2)}@test.local`;
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, status, joined_at, totp_secret, totp_enabled)
     VALUES (?, 'ZZTEST User', ?, ?, 'active', datetime('now'), ?, ?)`,
  )
    .bind(email, await hashPassword(PW), roleId, opts.totpSecret ?? null, opts.totpSecret ? 1 : 0)
    .run();
  return { id: user.meta.last_row_id as number, email, roleId };
}

async function call(path: string, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10", ...(init.headers ?? {}) };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const res = await SELF.fetch(`https://test.local${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const login = (email: string, password: string, ip: string) =>
  call("/api/auth/login", { body: { email, password }, headers: { "CF-Connecting-IP": ip } });

async function sessionToken(email: string): Promise<string> {
  const r = await login(email, PW, "198.51.100.20");
  expect(r.status).toBe(200);
  return r.json.token as string;
}

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM sessions`);
  await env.DB.exec(`DELETE FROM password_resets`);
  await env.DB.exec(`DELETE FROM auth_attempts`);
  await env.DB.exec(`DELETE FROM audit_events`);
  await env.DB.exec(`UPDATE users SET position_id = NULL, department_id = NULL`);
  await env.DB.exec(`DELETE FROM position_policy`);
  await env.DB.exec(`DELETE FROM position_capabilities`);
  await env.DB.exec(`DELETE FROM invitations`);
  await env.DB.exec(`DELETE FROM users`);
  await env.DB.exec(`DELETE FROM positions`);
  await env.DB.exec(`DELETE FROM departments`);
  await env.DB.exec(`DELETE FROM roles WHERE is_system = 0`);
  const keys = await env.SESSION_CACHE.list();
  for (const k of keys.keys) await env.SESSION_CACHE.delete(k.name);
});

describe("ERP-24: session and reset tokens are stored as hashes", () => {
  test("a new session row holds the hash, not the token, and still signs in", async () => {
    const u = await seedUser();
    const token = await sessionToken(u.email);
    const rows = await env.DB.prepare(`SELECT token FROM sessions WHERE user_id = ?`).bind(u.id).all<{ token: string }>();
    expect(rows.results.map((r) => r.token)).toEqual([await storedTokenKey(token)]);
    expect((await call("/api/auth/me", { token })).status).toBe(200);
  });

  test("the stored hash itself is not a usable bearer", async () => {
    const u = await seedUser();
    const token = await sessionToken(u.email);
    expect((await call("/api/auth/me", { token: await storedTokenKey(token) })).status).toBe(401);
  });

  test("a session written before the change keeps working and is rehashed on first use", async () => {
    const u = await seedUser();
    await env.DB.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`)
      .bind("zztest-legacy-token", u.id, new Date(Date.now() + 3_600_000).toISOString())
      .run();
    expect((await call("/api/auth/me", { token: "zztest-legacy-token" })).status).toBe(200);
    const stored = await env.DB.prepare(`SELECT token FROM sessions WHERE user_id = ?`).bind(u.id).first<{ token: string }>();
    expect(stored?.token).toBe(await storedTokenKey("zztest-legacy-token"));
    expect((await call("/api/auth/me", { token: "zztest-legacy-token" })).status).toBe(200);
  });

  test("logout removes a hashed session", async () => {
    const u = await seedUser();
    const token = await sessionToken(u.email);
    await call("/api/auth/logout", { method: "POST", token });
    expect((await call("/api/auth/me", { token })).status).toBe(401);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?`).bind(u.id).first<{ n: number }>();
    expect(Number(n?.n)).toBe(0);
  });

  test("a reset link's token is stored hashed and the link still opens", async () => {
    const u = await seedUser();
    const raw = "zztest-reset-token";
    await env.DB.prepare(`INSERT INTO password_resets (user_id, token, expires_at) VALUES (?, ?, ?)`)
      .bind(u.id, await storedTokenKey(raw), new Date(Date.now() + 3_600_000).toISOString())
      .run();
    expect((await call(`/api/auth/reset/${raw}`)).status).toBe(200);
    expect((await call(`/api/auth/reset/${await storedTokenKey(raw)}`)).status).toBe(404);
  });

  test("forgot-password writes the hashed form", async () => {
    const u = await seedUser();
    await call("/api/auth/forgot-password", { body: { email: u.email } });
    const row = await vi.waitFor(async () => {
      const r = await env.DB.prepare(`SELECT token FROM password_resets WHERE user_id = ?`).bind(u.id).first<{ token: string }>();
      if (!r) throw new Error("the link is written after the answer");
      return r;
    });
    expect(row.token).toMatch(/^h1:[0-9a-f]{64}$/);
  });
});

describe("a new password ends the member's AI connections", () => {
  const connect = (userId: number) =>
    env.DB.prepare(
      `INSERT INTO mcp_tokens (id, user_id, client_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
       VALUES (?, ?, 'zz', 'zz', '2099-01-01', 'zz', '2099-01-01')`,
    ).bind(`zz_${userId}`, userId).run();
  const live = async () =>
    (await env.DB.prepare(`SELECT user_id FROM mcp_tokens WHERE revoked_at IS NULL ORDER BY user_id`).all<{ user_id: number }>()).results.map((r) => r.user_id);

  beforeEach(async () => void (await env.DB.exec(`DELETE FROM mcp_tokens`)));

  test("changing it, and only theirs", async () => {
    const [a, b] = [await seedUser(), await seedUser()];
    await connect(a.id);
    await connect(b.id);
    const token = await sessionToken(a.email);
    expect((await call("/api/auth/me/password", { token, body: { current: PW, next: "An0ther-Secret-Pw!" } })).status).toBe(200);
    expect(await live()).toEqual([b.id]);
  });

  test("a connection that was approved but not finished cannot finish afterwards", async () => {
    const u = await seedUser();
    const code = (id: string) => env.DB.prepare(`INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at) VALUES (?, 'zz', ?, 'zz', 'zz', '2099-01-01')`).bind(id, u.id).run();
    await code("zz_before");
    await call("/api/auth/me/password", { token: await sessionToken(u.email), body: { current: PW, next: "An0ther-Secret-Pw!" } });
    expect((await env.DB.prepare(`SELECT code_hash FROM mcp_oauth_codes WHERE used = 0 AND user_id = ?`).bind(u.id).all()).results).toEqual([]);
  });

  test("setting it from a reset link", async () => {
    const u = await seedUser();
    await connect(u.id);
    const raw = `zz-reset-${u.id}`;
    await env.DB.prepare(`INSERT INTO password_resets (user_id, token, requested_by, expires_at) VALUES (?, ?, NULL, '2099-01-01')`)
      .bind(u.id, await storedTokenKey(raw)).run();
    const r = await call(`/api/auth/reset/${raw}`, { body: { password: "An0ther-Secret-Pw!" } });
    expect(r.status).toBe(200);
    expect(await live()).toEqual([]);
  });
});

describe("a new password ends every reset link already sent to that member", () => {
  const link = async (userId: number, raw: string) =>
    env.DB.prepare(`INSERT INTO password_resets (user_id, token, requested_by, expires_at) VALUES (?, ?, NULL, '2099-01-01')`)
      .bind(userId, await storedTokenKey(raw)).run();

  test.each(["changing it", "using one of two links"])("%s", async (how) => {
    const [a, b] = [await seedUser(), await seedUser()];
    for (const [id, raw] of [[a.id, "zz-one"], [a.id, "zz-two"], [b.id, "zz-other"]] as const) await link(id, raw);
    const next = "An0ther-Secret-Pw!";
    const done = how === "changing it"
      ? await call("/api/auth/me/password", { token: await sessionToken(a.email), body: { current: PW, next } })
      : await call("/api/auth/reset/zz-one", { body: { password: next } });
    expect(done.status).toBe(200);
    expect((await call("/api/auth/reset/zz-two", { body: { password: "Y3t-Another-Pw-99!" } })).status).toBe(410);
    expect((await call("/api/auth/reset/zz-other")).status).toBe(200);
  });
});

describe("invitation links are stored as hashes", () => {
  const invite = async (stored: string) => {
    const u = await seedUser();
    await env.DB.prepare(`INSERT INTO invitations (email, role_id, token, invited_by, expires_at) VALUES (?, ?, ?, ?, '2099-01-01')`)
      .bind(u.email, u.roleId, stored, u.id).run();
    return u;
  };

  test("the link opens, the stored value does not", async () => {
    const key = await storedTokenKey("zz-invite-1");
    const u = await invite(key);
    expect((await call("/api/auth/invite/zz-invite-1")).json.email).toBe(u.email);
    expect((await call(`/api/auth/invite/${encodeURIComponent(key)}`)).status).toBe(404);
  });

  test("a link sent before the change still opens", async () => {
    const u = await invite("zz-invite-old");
    expect((await call("/api/auth/invite/zz-invite-old")).json.email).toBe(u.email);
  });

  test("the link signs the member up", async () => {
    const u = await invite(await storedTokenKey("zz-invite-2"));
    await env.DB.prepare(`UPDATE users SET status = 'invited' WHERE id = ?`).bind(u.id).run();
    expect((await call("/api/auth/accept-invite", { body: { token: "zz-invite-2", password: "An0ther-Secret-Pw!" } })).status).toBe(200);
  });
});

describe("the shared limiter counts a burst", () => {
  test("of 40 calls at once from one address only the cap pass", async () => {
    const all = await Promise.all(Array.from({ length: 40 }, () => call("/api/track", { body: {}, headers: { "CF-Connecting-IP": "198.51.100.77" } })));
    expect(all.filter((r) => r.status !== 429)).toHaveLength(20);
  });
});

describe("ERP-07: guesses are capped per account, not per address", () => {
  test("wrong passwords from 30 different addresses lock the account's login for the hour", async () => {
    const u = await seedUser();
    for (let i = 0; i < 30; i++) expect((await login(u.email, "wrong", `203.0.113.${i + 1}`)).status).toBe(401);
    const next = await login(u.email, PW, "203.0.113.200");
    expect(next.status).toBe(429);
    expect(next.json.retryAfterSec).toBeGreaterThan(0);
  });

  test("a correct password clears the per-account count", async () => {
    const u = await seedUser();
    for (let i = 0; i < 20; i++) await login(u.email, "wrong", `203.0.113.${i + 1}`);
    expect((await login(u.email, PW, "203.0.113.150")).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await login(u.email, "wrong", `203.0.113.${i + 30}`)).status).toBe(401);
  });

  test("2FA guesses are capped per user across fresh challenges a correct password mints", async () => {
    const secret = generateSecret();
    const u = await seedUser({ totpSecret: secret });
    const good = await currentTotp(secret);
    const wrong = good === "000000" ? "111111" : "000000";
    let lastStatus = 0;
    for (let round = 0; round < 3; round++) {
      const first = await login(u.email, PW, `198.51.100.${round + 50}`);
      expect(first.json.totp_required).toBe(true);
      for (let i = 0; i < 4; i++) {
        lastStatus = (await call("/api/auth/totp/login", { body: { challenge: first.json.challenge, code: wrong } })).status;
      }
    }
    expect(lastStatus).toBe(429);
    const fresh = await login(u.email, PW, "198.51.100.99");
    const blocked = await call("/api/auth/totp/login", { body: { challenge: fresh.json.challenge, code: good } });
    expect(blocked.status).toBe(429);
  });

  test("a correct 2FA code clears the per-user count", async () => {
    const secret = generateSecret();
    const u = await seedUser({ totpSecret: secret });
    const first = await login(u.email, PW, "198.51.100.60");
    for (let i = 0; i < 3; i++) await call("/api/auth/totp/login", { body: { challenge: first.json.challenge, code: "000001" } });
    const ok = await call("/api/auth/totp/login", { body: { challenge: first.json.challenge, code: await currentTotp(secret) } });
    expect(ok.status).toBe(200);
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ?`).bind(`totp-user:${u.id}`).first<{ n: number }>();
    expect(Number(row?.n)).toBe(0);
  });
});

describe("ERP-08: behind the Pages proxy each visitor has its own bucket", () => {
  test("a stranger's wrong passwords through the proxy do not lock the member out at their own address", async () => {
    const u = await seedUser();
    const viaProxy = (visitor: string, password: string) =>
      call("/api/auth/login", { body: { email: u.email, password }, headers: { "CF-Connecting-IP": PROXY_IP, "X-Houzs-Client-IP": visitor } });
    for (let i = 0; i < 11; i++) await viaProxy("203.0.113.66", "wrong");
    expect((await viaProxy("203.0.113.66", "wrong")).status).toBe(429);
    expect((await viaProxy("198.51.100.5", PW)).status).toBe(200);
  });

  test("a public token read limit is per visitor behind the proxy", async () => {
    const viaProxy = (visitor: string) =>
      call("/api/survey/zztest-unknown", { headers: { "CF-Connecting-IP": PROXY_IP, "X-Houzs-Client-IP": visitor } });
    for (let i = 0; i < 30; i++) await viaProxy("203.0.113.77");
    expect((await viaProxy("203.0.113.77")).status).toBe(429);
    expect((await viaProxy("198.51.100.6")).status).not.toBe(429);
  });
});

describe("ERP-18: grant changes revoke the holders' signed passes", () => {
  const revokedAt = (uid: number) => env.SESSION_CACHE.get(`sess:revoked-uid:${uid}`);

  async function adminAndMember() {
    const admin = await seedUser();
    const adminToken = await sessionToken(admin.email);
    const dept = await env.DB.prepare(`INSERT INTO departments (name) VALUES ('ZZTEST Dept')`).run();
    const deptId = dept.meta.last_row_id as number;
    const pos = await env.DB.prepare(`INSERT INTO positions (slug, name, department_id) VALUES ('zztest-title', 'ZZTEST Title', ?)`).bind(deptId).run();
    const posId = pos.meta.last_row_id as number;
    const member = await seedUser({ perms: ["users.read"] });
    await env.DB.prepare(`UPDATE users SET position_id = ?, department_id = ? WHERE id = ?`).bind(posId, deptId, member.id).run();
    await env.SESSION_CACHE.delete(`sess:revoked-uid:${member.id}`);
    return { adminToken, member, deptId, posId };
  }

  test("setting a Title's policy", async () => {
    const { adminToken, member, posId } = await adminAndMember();
    const r = await call(`/api/position-policy/${posId}`, {
      method: "PUT",
      token: adminToken,
      body: { cohort: "full", profile: null, can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" },
    });
    expect(r.status).toBe(200);
    expect(await revokedAt(member.id)).not.toBeNull();
  });

  test("setting a Title's capabilities", async () => {
    const { adminToken, member, posId } = await adminAndMember();
    const r = await call(`/api/position-capabilities/${posId}`, { method: "PUT", token: adminToken, body: { capabilities: ["scm.do.load"] } });
    expect(r.status).toBe(200);
    expect(await revokedAt(member.id)).not.toBeNull();
  });

  test.each(["scm.do.courier_view", "scm.do.courier_manage"])("ticking and unticking %s", async (key) => {
    const { adminToken, member, posId } = await adminAndMember();
    const save = async (capabilities: string[]) => {
      await env.SESSION_CACHE.delete(`sess:revoked-uid:${member.id}`);
      const r = await call(`/api/position-capabilities/${posId}`, { method: "PUT", token: adminToken, body: { capabilities } });
      expect(r.status).toBe(200);
      expect(await revokedAt(member.id)).not.toBeNull();
      const rows = await env.DB.prepare(`SELECT capability FROM position_capabilities WHERE position_id = ?`).bind(posId).all<{ capability: string }>();
      return rows.results.map((x) => x.capability);
    };
    expect(await save([key])).toEqual([key]);
    expect(await save([])).toEqual([]);
  });

  test("bustMembersOf revokes every holder of the Title and no one else", async () => {
    const { member, posId } = await adminAndMember();
    const bystander = await seedUser({ perms: ["users.read"] });
    await env.SESSION_CACHE.delete(`sess:revoked-uid:${bystander.id}`);
    const { bustMembersOf } = await import("../src/services/sessionCache");
    expect(await bustMembersOf(env as never, "position_id", posId)).toBe(1);
    expect(await revokedAt(member.id)).not.toBeNull();
    expect(await revokedAt(bystander.id)).toBeNull();
  });
});
