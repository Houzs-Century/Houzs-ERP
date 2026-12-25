import { env } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { storedTokenKey, storedTokenPair } from "../src/services/storedToken";
import posRoutes from "../src/routes/pos";
import authRoutes from "../src/routes/auth";
import { auth } from "../src/middleware/auth";
import { createSession, SESSION_ORIGIN_POS, type SessionOrigin } from "../src/services/auth";
import { SESSION_ORIGIN_POS_AI } from "../src/services/posAiSession";
import type { Env } from "../src/types";

let roleId = 0;
let userId = 0;
const minted: string[] = [];

const mint = async (origin?: SessionOrigin): Promise<string> => {
  const token = await createSession(env as unknown as Env, userId, origin);
  minted.push(token);
  return token;
};

const connect = async (token: string | null) => {
  const res = await posRoutes.request("/connector-login", { method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {} }, env as never);
  const body = (await res.json()) as { token?: string; userId?: number };
  if (body.token) minted.push(body.token);
  return { status: res.status, ...body };
};

const row = (token: string) =>
  storedTokenPair(token).then((pair) => env.DB.prepare(`SELECT user_id, origin, renew_seconds, expires_at FROM sessions WHERE token IN (?, ?)`).bind(...pair)
    .first<{ user_id: number; origin: string | null; renew_seconds: number | null; expires_at: string }>());

const app = new Hono<{ Bindings: Env }>();
app.use("/api/*", auth);
app.all("/api/*", (c) => c.json({ origin: c.get("sessionOrigin") ?? null, via: (c.get("user") as { audit_via?: string }).audit_via ?? null }));
const ask = (token: string, path: string, method = "GET") => app.request(path, { method, headers: { Authorization: `Bearer ${token}` } }, env as never);

beforeEach(async () => {
  const role = await env.DB.prepare(`INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'pos connector test', ?, 0)`)
    .bind(`pos-connector-${crypto.randomUUID()}`, JSON.stringify(["*"])).run();
  roleId = Number(role.meta.last_row_id);
  const user = await env.DB.prepare(`INSERT INTO users (email, name, password_hash, role_id, status, joined_at) VALUES (?, 'Salesperson', 'unused', ?, 'active', datetime('now'))`)
    .bind(`pos-connector-${crypto.randomUUID()}@test.local`, roleId).run();
  userId = Number(user.meta.last_row_id);
});

afterEach(async () => {
  for (const t of minted) {
    await env.SESSION_CACHE.delete(`sess:${await storedTokenKey(t)}`);
    await env.DB.prepare(`DELETE FROM sessions WHERE token IN (?, ?)`).bind(...(await storedTokenPair(t))).run();
  }
  minted.length = 0;
  await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(userId).run();
  await env.DB.prepare(`DELETE FROM roles WHERE id = ?`).bind(roleId).run();
});

describe("POST /api/pos/connector-login", () => {
  test.each([[undefined], [SESSION_ORIGIN_POS]] as [SessionOrigin | undefined][])("gives a member signed in (%s) a session of their own for the 2990's AI Connector", async (origin) => {
    const asked = await mint(origin);
    const r = await connect(asked);
    expect(r).toMatchObject({ status: 200, userId });
    const s = await row(r.token!);
    expect(s).toMatchObject({ user_id: userId, origin: SESSION_ORIGIN_POS_AI, renew_seconds: 90 * 86_400 });
    expect(Date.parse(s!.expires_at) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    expect((await row(asked))!.origin).toBe(origin ?? null);
  });

  test("that session opens the 2990's POS's doors, recorded as an AI Connector's work, and no other door, even for a wildcard", async () => {
    const { token } = await connect(await mint());
    const open = await ask(token!, "/api/scm/mfg-sales-orders/mine");
    expect(await open.json()).toEqual({ origin: SESSION_ORIGIN_POS_AI, via: "ai-connector" });
    for (const [method, path] of [["GET", "/api/users"], ["DELETE", "/api/scm/mfg-sales-orders/SO-1"], ["POST", "/api/scm/payment-vouchers"]]) {
      const res = await ask(token!, path, method);
      expect([res.status, ((await res.json()) as { code?: string }).code], `${method} ${path}`).toEqual([403, "pos_ai_session_scope"]);
    }
  });

  test("it cannot be traded for another session, and no other kind of session may ask for one", async () => {
    const { token } = await connect(await mint());
    expect((await connect(token!)).status).toBe(403);
    expect((await posRoutes.request("/exchange-web-session", { method: "POST", headers: { Authorization: `Bearer ${token}` } }, env as never)).status).toBe(403);
    expect((await connect(await mint("password_change"))).status).toBe(403);
    expect((await connect(null)).status).toBe(401);
  });

  test("it may read who it works as and end itself, and never touch the account", async () => {
    const { token } = await connect(await mint());
    const account = (method: string, path: string, body?: unknown) => authRoutes.request(path, {
      method, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    }, env as never);
    expect((await account("PATCH", "/me", { name: "Someone else" })).status).toBe(401);
    expect((await account("POST", "/me/password", { current: "unused", next: "Another-long-one-2026" })).status).toBe(401);
    expect((await account("POST", "/logout-all")).status).toBe(401);
    expect(await (await account("GET", "/me")).json()).toMatchObject({ user: { id: userId, name: "Salesperson", session_origin: SESSION_ORIGIN_POS_AI } });
    await account("POST", "/logout");
    expect(await row(token!)).toBeNull();
    expect((await account("GET", "/me")).status).toBe(401);
  });

  test("an ordinary session is recorded as before", async () => {
    expect(await (await ask(await mint(SESSION_ORIGIN_POS), "/api/users")).json()).toEqual({ origin: "pos", via: null });
  });
});
