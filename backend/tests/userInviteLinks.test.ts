import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";
import { storedTokenKey } from "../src/services/storedToken";

type Cell = string | number | null;
let sqlite: DatabaseSync;
const run = (sql: string, args: readonly unknown[] = []) => sqlite.prepare(sql).all(...(args as Cell[])) as Record<string, Cell>[];

vi.mock("../src/db/client", async (original) => ({
  ...(await original<typeof import("../src/db/client")>()),
  getDb: () =>
    drizzle((sql, params) => Promise.resolve({ rows: run(sql.replace(/\$\d+/g, "?").replace(/([(,] ?)default(?=[,)])/g, "$1null"), params).map((r) => Object.values(r)) }), { schema }),
}));
vi.mock("../src/middleware/auth", () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next();
  return { auth: pass, requirePermission: () => pass, requirePermissionOrSalesDirector: () => pass, requireAnyPermission: () => pass };
});
vi.mock("../src/services/audit", async (original) => ({ ...(await original<typeof import("../src/services/audit")>()), audit: vi.fn() }));
vi.mock("../src/services/email", async (original) => ({
  ...(await original<typeof import("../src/services/email")>()),
  sendEmail: vi.fn(() => Promise.resolve({ status: "sent" })),
}));
vi.mock("../src/services/branding", async (original) => ({
  ...(await original<typeof import("../src/services/branding")>()),
  resolveCompanyCode: () => Promise.resolve("HOUZS"),
  getBrandingForCompany: () => Promise.resolve({}),
}));

const { default: links } = await import("../src/routes/userInviteLinks");
const { default: users } = await import("../src/routes/users");

const DB = {
  prepare: (sql: string) => {
    let args: unknown[] = [];
    const st = {
      bind: (...a: unknown[]) => ((args = a), st),
      first: () => Promise.resolve(run(sql, args).at(0) ?? null),
      all: () => Promise.resolve({ results: run(sql, args) }),
      run: () => Promise.resolve({ meta: {}, results: run(sql, args) }),
    };
    return st;
  },
  batch: (all: { run(): Promise<unknown> }[]) => Promise.all(all.map((s) => s.run())),
};

const columns = (table: object) => Object.values(table).flatMap((c) => (c && typeof c === "object" && "name" in c && typeof c.name === "string" ? [`"${c.name}"`] : []));
const make = (name: string, table: object) => {
  const cols = columns(table).filter((c) => c !== '"id"');
  sqlite.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY, ${[...new Set(cols)].join(", ")})`);
};

const send = (method: string, path: string, holds: number[], body: object = {}) => {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 1, name: "ZZ Admin", permissions: ["*"], permissions_set: new Set(["*"]) });
    c.set("allowedCompanyIds", holds);
    c.set("companyId", holds[0]);
    await next();
  });
  app.route("/", links as unknown as Hono<{ Variables: Record<string, unknown> }>);
  app.route("/", users as unknown as Hono<{ Variables: Record<string, unknown> }>);
  return app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, { DB });
};

const post = (path: string, holds: number[], body: object = {}) => send("POST", path, holds, body);
const pending = () => run("SELECT id, token FROM invitations WHERE accepted_at IS NULL ORDER BY id");
const reInvite = { email: "zz@new.test", role_id: 3, company_ids: [2] };

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.function("now", () => "now");
  sqlite.function("timezone", (_zone: unknown, at: Cell) => at);
  sqlite.function("to_char", (_at: unknown, _format: unknown) => "2026-12-25 00:00:00");
  make("users", schema.users);
  make("roles", schema.roles);
  make("invitations", schema.invitations);
  sqlite.exec(`
    CREATE TABLE companies (id INTEGER PRIMARY KEY);
    CREATE TABLE user_companies (user_id INTEGER, company_id INTEGER);
    CREATE TABLE mcp_oauth_codes (id INTEGER PRIMARY KEY, user_id INTEGER, used INTEGER);
    CREATE TABLE mcp_tokens (id INTEGER PRIMARY KEY, user_id INTEGER, revoked_at TEXT);
    INSERT INTO companies VALUES (1), (2);
    INSERT INTO roles (id, name) VALUES (3, 'ZZ Role');
    INSERT INTO users (id, email, status) VALUES (5, 'zz@new.test', 'invited');
    INSERT INTO user_companies VALUES (5, 1);
    INSERT INTO mcp_tokens VALUES (9, 5, NULL);
    INSERT INTO invitations (id, email, role_id, token, expires_at) VALUES
      (7, 'zz@new.test', 3, 'first', '2099-01-01'), (8, 'zz@new.test', 3, 'second', '2099-01-01'), (9, 'zz-other@new.test', 3, 'other', '2099-01-01');
    INSERT INTO invitations (id, email, role_id, token, expires_at, accepted_at) VALUES (6, 'zz@new.test', 3, 'used', '2099-01-01', '2026-01-01');
  `);
});

describe("every way to make a link for an invited member needs that member's companies", () => {
  it.each([
    ["Copy Link", "/invitations/7/link", {}],
    ["Resend in the invitation list", "/invitations/7/resend", {}],
    ["Resend on the member", "/5/resend-invite", {}],
    ["Invite again", "/invite", reInvite],
  ])("%s", async (_name, path, body) => {
    const before = [run("SELECT * FROM users"), run("SELECT * FROM invitations"), run("SELECT * FROM user_companies"), run("SELECT * FROM mcp_tokens")];
    const refused = await post(path, [2], body);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "not_in_your_companies" });
    expect([run("SELECT * FROM users"), run("SELECT * FROM invitations"), run("SELECT * FROM user_companies"), run("SELECT * FROM mcp_tokens")]).toEqual(before);
    expect((await post(path, [1, 2], body)).status).toBe(200);
  });

  it("a new person needs no such check", async () => {
    expect((await post("/invite", [2], { ...reInvite, email: "zz-brand@new.test" })).status).toBe(200);
  });
});

describe("a new link is the only one that works", () => {
  it.each([
    ["Copy Link", "/invitations/7/link", {}],
    ["Resend in the invitation list", "/invitations/7/resend", {}],
    ["Resend on the member", "/5/resend-invite", {}],
    ["Invite again", "/invite", reInvite],
  ])("%s", async (_name, path, body) => {
    const { invite_url } = (await (await post(path, [1, 2], body)).json()) as { invite_url: string };
    const mine = run("SELECT token FROM invitations WHERE email = 'zz@new.test' AND accepted_at IS NULL");
    expect(mine).toEqual([{ token: await storedTokenKey(invite_url.split("/invite/")[1] ?? "") }]);
    expect(run("SELECT id FROM invitations WHERE id IN (6, 9) ORDER BY id")).toEqual([{ id: 6 }, { id: 9 }]);
  });
});

describe("withdrawing an invitation", () => {
  it("needs the member's companies", async () => {
    expect((await send("DELETE", "/invitations/7", [2])).status).toBe(403);
    expect(run("SELECT id FROM users")).toEqual([{ id: 5 }]);
    expect(pending()).toHaveLength(3);
  });

  it("ends every link still waiting for that person, and nobody else's", async () => {
    expect((await send("DELETE", "/invitations/7", [1, 2])).status).toBe(200);
    expect(run("SELECT id FROM invitations ORDER BY id")).toEqual([{ id: 6 }, { id: 9 }]);
  });
});

it("a new person's invitation replaces a link left over from an earlier one", async () => {
  run("DELETE FROM users");
  const { invite_url } = (await (await post("/invite", [1, 2], reInvite)).json()) as { invite_url: string };
  expect(run("SELECT token FROM invitations WHERE email = 'zz@new.test' AND accepted_at IS NULL")).toEqual([
    { token: await storedTokenKey(invite_url.split("/invite/")[1] ?? "") },
  ]);
});

it.each([[[2], 2], [[1, 2], 1], [[2, 1], 1]])("an invitation that names no company, sent by a holder of %j, gives company %i and can be sent again", async (holds, given) => {
  const brand = { email: "zz-brand@new.test", role_id: 3 };
  expect((await post("/invite", holds, brand)).status).toBe(200);
  expect(run("SELECT company_id FROM user_companies WHERE user_id <> 5")).toEqual([{ company_id: given }]);
  expect((await post("/invite", holds, brand)).status).toBe(200);
});

it("inviting an existing account again ends its AI connections", async () => {
  await post("/invite", [1, 2], reInvite);
  expect(run("SELECT id FROM mcp_tokens WHERE revoked_at IS NULL")).toEqual([]);
  expect(pending()).toHaveLength(2);
});
