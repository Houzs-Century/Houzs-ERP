import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";

type Cell = string | number | null;
let sqlite: DatabaseSync;
let grantsDown = false;
let mine = ["*"];
const ACTOR = 1, MEMBER = 5;

const run = (sql: string, args: readonly unknown[] = []) => {
  if (grantsDown && sql.includes("FROM user_companies") && args[0] === ACTOR) throw new Error("down");
  return sqlite.prepare(sql.replaceAll("scm.", "scm_").replaceAll("public.", "")).all(...(args as Cell[])) as Record<string, Cell>[];
};

vi.mock("../src/db/client", async (original) => ({
  ...(await original<typeof import("../src/db/client")>()),
  getDb: () =>
    drizzle(async (sql, params) => {
      const rows = run(sql.replace(/\$\d+/g, "?"), params).map((r) => Object.values(r));
      return { rows: Object.assign(rows, { count: 1 }) };
    }, { schema }),
}));
vi.mock("../src/middleware/auth", () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next();
  const auth = async (c: { set(k: string, v: unknown): void }, next: () => Promise<void>) => {
    c.set("user", { id: ACTOR, name: "ZZ Admin", permissions: mine, permissions_set: new Set(mine) });
    await next();
  };
  return { auth, requirePermission: () => pass, requirePermissionOrSalesDirector: () => pass, requireAnyPermission: () => pass };
});
vi.mock("../src/services/audit", async (original) => ({ ...(await original<typeof import("../src/services/audit")>()), audit: vi.fn() }));
vi.mock("../src/services/email", async (original) => ({ ...(await original<typeof import("../src/services/email")>()), sendEmail: vi.fn(async () => ({ status: "sent" })) }));

const { auth } = await import("../src/middleware/auth");
const { companyContext, __resetCompanyContextCacheForTest } = await import("../src/middleware/companyContext");
const { default: users } = await import("../src/routes/users");
const { default: fieldPin } = await import("../src/routes/fieldPinAdmin");
const { default: pos } = await import("../src/routes/pos");
const { audit } = await import("../src/services/audit");
const { passIsRevoked } = await import("../src/services/session-revocation");

const DB = {
  prepare: (sql: string) => {
    let args: unknown[] = [];
    const rows = async () => run(sql, args);
    const st = {
      bind: (...a: unknown[]) => ((args = a), st),
      first: async () => (await rows()).at(0) ?? null,
      all: async () => ({ results: await rows() }),
      run: async () => ({ meta: {}, results: await rows() }),
    };
    return st;
  },
  batch: (all: { run(): Promise<unknown> }[]) => Promise.all(all.map((s) => s.run())),
};

/* Mounted as src/index.ts mounts them: /api/pos comes before the app-wide auth and company context. */
const send = (method: string, path: string, body?: object, env: object = {}) => {
  const app = new Hono();
  app.route("/api/pos", pos as unknown as Hono);
  app.use("/api/*", auth as never, companyContext as never);
  app.route("/api/users", users as unknown as Hono);
  app.route("/api/field-pin", fieldPin as unknown as Hono);
  return app.request(path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }, { DB, ...env });
};

const holds = (...ids: number[]) => {
  run("DELETE FROM user_companies WHERE user_id = ?", [ACTOR]);
  for (const id of ids) run("INSERT INTO user_companies VALUES (?, ?)", [ACTOR, id]);
};
const state = () => [run("SELECT email, name FROM users ORDER BY id"), run("SELECT staff_id, pin_hash FROM scm_pos_pins")];

beforeEach(() => {
  __resetCompanyContextCacheForTest();
  grantsDown = false;
  mine = ["*"];
  sqlite = new DatabaseSync(":memory:");
  sqlite.function("now", () => "now");
  const cols = Object.values(schema.users).flatMap((c) => (c && typeof c === "object" && "name" in c && typeof c.name === "string" && c.name !== "id" ? [`"${c.name}"`] : []));
  sqlite.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, ${[...new Set(cols)].join(", ")});
    CREATE TABLE companies (id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active INTEGER);
    CREATE TABLE user_companies (user_id INTEGER, company_id INTEGER);
    CREATE TABLE roles (id INTEGER PRIMARY KEY, permissions TEXT, name TEXT);
    CREATE TABLE position_policy (position_id INTEGER, cohort TEXT, profile TEXT, can_move_money INTEGER, can_write_config INTEGER, is_fleet INTEGER, duty TEXT);
    INSERT INTO roles VALUES (4, '["*"]', 'ZZ Full'), (5, '[]', 'ZZ Plain');
    CREATE TABLE positions (id INTEGER PRIMARY KEY, slug TEXT, name TEXT);
    CREATE TABLE scm_staff (id TEXT, user_id INTEGER, active INTEGER, staff_code TEXT);
    CREATE TABLE scm_pos_pins (staff_id TEXT PRIMARY KEY, pin_hash TEXT, updated_at TEXT);
    CREATE TABLE field_pins (user_id INTEGER PRIMARY KEY, pin_hash TEXT, failed_count INTEGER, locked_until TEXT, set_at TEXT, set_by INTEGER, updated_at TEXT);
    CREATE TABLE sessions (token TEXT, user_id INTEGER, origin TEXT);
    CREATE TABLE auth_attempts (key TEXT PRIMARY KEY, count INTEGER, window_start INTEGER);
    CREATE TABLE password_resets (id INTEGER PRIMARY KEY, user_id INTEGER, token TEXT, consumed_at TEXT);
    CREATE TABLE invitations (id INTEGER PRIMARY KEY, email TEXT, token TEXT, role_id INTEGER, position_id INTEGER, expires_at TEXT, accepted_at TEXT);
    CREATE TABLE mcp_oauth_codes (user_id INTEGER, used INTEGER);
    CREATE TABLE mcp_tokens (id INTEGER, user_id INTEGER, revoked_at TEXT);
    INSERT INTO companies VALUES (1, 'HOUZS', 'ZZ A', 1), (2, '2990', 'ZZ B', 1);
    INSERT INTO positions VALUES (3, 'sales_executive', 'ZZ Sales');
    INSERT INTO users (id, email, name, status, position_id, can_grant_full_access) VALUES (1, 'zz-admin@a.test', 'ZZ Admin', 'active', NULL, 0), (5, 'zz-member@a.test', 'ZZ Member', 'active', 3, 0);
    INSERT INTO user_companies VALUES (5, 1);
    INSERT INTO scm_staff VALUES ('zz-staff', 5, 1, 'EMP-ZZ');
    INSERT INTO scm_pos_pins VALUES ('zz-staff', 'old', 'then');
  `);
});

describe.each<[string, string, string, object]>([
  ["the sign-in email", "PATCH", `/api/users/${MEMBER}`, { email: "zz-new@b.test" }],
  ["the shop PIN", "POST", `/api/pos/admin-set-pin/${MEMBER}`, { pin: "482915" }],
  ["removing the shop PIN", "POST", `/api/pos/admin-reset-pin/${MEMBER}`, {}],
])("%s is changed only by someone who holds the member's companies", (_what, method, path, body) => {
  it("refused for another company, and nothing is written", async () => {
    holds(2);
    const before = state();
    const res = await send(method, path, body);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "not_in_your_companies" });
    expect(state()).toEqual(before);
  });

  it("refused while the editor's own companies cannot be read", async () => {
    holds(2);
    grantsDown = true;
    const before = state();
    const res = await send(method, path, body);
    expect(res.status).toBe(503);
    expect(state()).toEqual(before);
  });

  it("refused when neither the company list nor any company of the editor is there to compare", async () => {
    holds();
    run("DELETE FROM companies");
    const before = state();
    const res = await send(method, path, body);
    expect([res.status, await res.json()]).toMatchObject([403, { error: "companies_unread" }]);
    expect(state()).toEqual(before);
  });

  it("done for a holder", async () => {
    holds(1, 2);
    const before = state();
    expect((await send(method, path, body)).status).toBe(200);
    expect(state()).not.toEqual(before);
  });
});

it("a form that sends the same email back still saves the rest, for a person who also works elsewhere", async () => {
  holds(1);
  run("INSERT INTO user_companies VALUES (5, 2)");
  expect((await send("PATCH", `/api/users/${MEMBER}`, { email: " ZZ-Member@a.test ", name: "ZZ Renamed" })).status).toBe(200);
  expect(run("SELECT email, name FROM users WHERE id = 5")).toEqual([{ email: "zz-member@a.test", name: "ZZ Renamed" }]);
});

it.each([
  ["a new sign-in email ends the passes issued on the old one", "zz-new@a.test", true],
  ["the same email sent back leaves them alone", " ZZ-Member@a.test ", false],
])("%s", async (_what, email, ended) => {
  holds(1, 2);
  const kv = new Map<string, string>();
  const env = { SESSION_CACHE: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k) } };
  const issued = Date.now() - 60_000;
  expect((await send("PATCH", `/api/users/${MEMBER}`, { email }, env)).status).toBe(200);
  expect(await passIsRevoked(env as never, MEMBER, null, issued)).toBe(ended);
});

describe.each([
  ["POST", "/api/pos/admin-set-pin"],
  ["POST", "/api/pos/admin-reset-pin"],
  ["DELETE", "/api/field-pin"],
])("%s %s on a member with full access", (method, route) => {
  const press = () => send(method, `${route}/${MEMBER}`, method === "DELETE" ? undefined : { pin: "482915" });
  beforeEach(() => holds(1, 2));

  it("is refused to someone without full access", async () => {
    mine = ["users.manage"];
    run("UPDATE users SET role_id = 4 WHERE id = 5");
    const res = await press();
    expect([res.status, await res.json()]).toMatchObject([403, { code: "owner_only" }]);
  });

  it("is refused on a ticked member to a holder who is not ticked, and done by one who is", async () => {
    run("UPDATE users SET role_id = 4, can_grant_full_access = 1 WHERE id = 5");
    const before = state();
    const res = await press();
    expect([res.status, await res.json()]).toMatchObject([403, { code: "full_access_granter_only" }]);
    expect(state()).toEqual(before);
    run("UPDATE users SET can_grant_full_access = 1 WHERE id = 1");
    expect((await press()).status).toBe(200);
  });
});

it("a password set by an administrator ends the cashier PIN and says so", async () => {
  holds(1, 2);
  const res = await send("PATCH", `/api/users/${MEMBER}`, { password: "An0ther-Long-Pw!" });
  expect([res.status, await res.json()]).toMatchObject([200, { ok: true, pos_pin_cleared: true }]);
  expect(run("SELECT staff_id FROM scm_pos_pins")).toEqual([]);
});

it("an invitation sent again is written down", async () => {
  holds(1, 2);
  run("INSERT INTO invitations VALUES (9, 'zz-member@a.test', 'old', 5, NULL, '2099-01-01', NULL)");
  expect((await send("POST", "/api/users/invitations/9/resend", {})).status).toBe(200);
  expect(vi.mocked(audit)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "user.invite_resend" }));
});
