import { env } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import authRoutes from "../src/routes/auth";
import { auth } from "../src/middleware/auth";
import { createSession, getUserById, getUserBySession, hashPassword, mintSessionPass } from "../src/services/auth";
import { bustMembersOf, bustUserSessions } from "../src/services/sessionCache";
import { tryPassAuth } from "../src/services/session-pass";
import type { Env } from "../src/types";
import { Hono } from "hono";

const SECRET = "a-signing-secret-for-these-tests-only";
const OLD_PASSWORD = "first-Pass-2027";
const NEW_PASSWORD = "second-Pass-2027";

function meteredEnv() {
  const used = { queries: 0, kv: 0 };
  const kv = {
    get: async () => { used.kv += 1; return null; },
    put: async () => { used.kv += 1; },
    delete: async () => { used.kv += 1; },
  };
  const DB = {
    prepare: (sql: string) => { used.queries += 1; return env.DB.prepare(sql); },
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
  };
  const testEnv = { ...env, DB, SESSION_CACHE: kv, SESSION_SIGNING_KEY: SECRET } as unknown as Env;
  return { testEnv, used };
}

let roleId = 0;
let userId = 0;
let token = "";
let pass = "";
let testEnv: Env;
let used: { queries: number; kv: number };

const passStillWorks = async () => (await tryPassAuth(testEnv, pass, token, Date.now())) !== null;

beforeEach(async () => {
  ({ testEnv, used } = meteredEnv());
  const role = await env.DB.prepare(`INSERT INTO roles (name, permissions, scope_to_pic) VALUES (?, ?, 0)`)
    .bind(`pass-role-${crypto.randomUUID()}`, JSON.stringify(["projects.read"])).run();
  roleId = Number(role.meta.last_row_id);
  await env.DB.prepare(`INSERT INTO role_page_access (role_id, page_key, level) VALUES (?, 'projects', 'partial')`).bind(roleId).run();
  const position = await env.DB.prepare(`INSERT INTO positions (slug, name) VALUES (?, 'Pass Tester')`)
    .bind(`pass-${crypto.randomUUID()}`).run();
  const positionId = Number(position.meta.last_row_id);
  await env.DB.prepare(`INSERT INTO position_capabilities (position_id, capability) VALUES (?, 'scm.do.load')`).bind(positionId).run();
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, position_id, status, joined_at, points_balance)
     VALUES (?, 'Pass Test', ?, ?, ?, 'active', '2026-01-02', 7)`,
  ).bind(`pass-${crypto.randomUUID()}@test.local`, await hashPassword(OLD_PASSWORD), roleId, positionId).run();
  userId = Number(user.meta.last_row_id);
  token = await createSession(testEnv, userId);
  pass = (await mintSessionPass(testEnv, token, Date.now() - 1000))!;
  used.queries = 0;
  used.kv = 0;
});

describe("a signed pass is checked in the database, with a KV that knows nothing", () => {
  test("a live pass costs one query and no KV operation", async () => {
    expect(await passStillWorks()).toBe(true);
    expect(used).toEqual({ queries: 1, kv: 0 });
  });

  test("signing out stops it", async () => {
    await authRoutes.request("/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }, testEnv);
    expect(await passStillWorks()).toBe(false);
  });

  test("switching the member off stops it", async () => {
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(userId).run();
    expect(await passStillWorks()).toBe(false);
  });

  test("a change to the role's own rights stops it", async () => {
    await bustMembersOf(testEnv, "role_id", roleId);
    expect(await passStillWorks()).toBe(false);
  });

  test("a second mark for the same member replaces the first", async () => {
    await bustUserSessions(testEnv, userId);
    await bustUserSessions(testEnv, userId);
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM session_revocations WHERE user_id = ?`).bind(userId).first<{ n: number }>();
    expect(row?.n).toBe(1);
  });

  test("a password change stops the other device, whose pass was renewed in between", async () => {
    pass = (await mintSessionPass(testEnv, token, Date.now() + 60_000))!;
    expect(await passStillWorks()).toBe(true);
    const other = await createSession(testEnv, userId);
    const res = await authRoutes.request("/me/password", {
      method: "POST",
      headers: { Authorization: `Bearer ${other}`, "Content-Type": "application/json" },
      body: JSON.stringify({ current: OLD_PASSWORD, next: NEW_PASSWORD }),
    }, testEnv);
    expect(res.status).toBe(200);
    expect(await passStillWorks()).toBe(false);
    expect((await getUserBySession(testEnv, other))?.id).toBe(userId);
  });

  test("the signed-in request passes on the fast path, and is refused once signed out", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.use("/api/*", auth);
    app.get("/api/x", (c) => c.json({ path: c.get("authPath") }));
    const call = () => app.request("/api/x", { headers: { Authorization: `Bearer ${token}`, "X-Session-Pass": pass } }, testEnv);
    expect(await (await call()).json()).toEqual({ path: "pass" });
    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId).run();
    expect((await call()).status).toBe(401);
  });
});

describe("the full session read", () => {
  test("two queries, no KV operation, and the same person getUserById builds", async () => {
    const user = (await getUserBySession(testEnv, token))!;
    expect(used).toEqual({ queries: 2, kv: 0 });
    const byId = (await getUserById(testEnv, userId))!;
    for (const key of ["id", "email", "name", "role_name", "position_name", "permissions", "page_access",
      "position_capabilities", "position_policy", "scm_l2_configured", "scm_finance_configured", "points_balance"] as const) {
      expect(user[key], key).toEqual(byId[key]);
    }
    expect(user.position_capabilities).toEqual(["scm.do.load"]);
    expect(user.joined_at).toBe("2026-01-02");
  });
});
