import { DatabaseSync } from "node:sqlite";
import { sendEmail } from "../src/services/email";
import { drizzle } from "drizzle-orm/pg-proxy";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";
import { rewriteDialect } from "../src/db/d1-compat";
import { storedTokenKey } from "../src/services/storedToken";

type Cell = string | number | null;
const rowsOf = (sql: string, args: readonly unknown[]) =>
  Object.assign(run(sql.replace('"ib"."email"', '"ib"."email" AS inviter_email'), args).map((r) => Object.values(r)), { count: 1 });
let sqlite: DatabaseSync;
const asked: string[] = [];
const run = (sql: string, args: readonly unknown[] = []) => (asked.push(sql), sqlite.prepare(sql).all(...(args as Cell[])) as Record<string, Cell>[]);

vi.mock("../src/db/client", async (original) => ({
  ...(await original<typeof import("../src/db/client")>()),
  getDb: () =>
    drizzle((sql, params) => Promise.resolve({ rows: rowsOf(sql.replace(/\$\d+/g, "?").replace(/([(,] ?)default(?=[,)])/g, "$1null"), params) }), { schema }),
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
vi.mock("../src/services/salesTeam", async (original) => ({ ...(await original<object>()), syncSalesRepFromUser: vi.fn() }));
vi.mock("../src/lib/mail-provision", async (original) => ({ ...(await original<object>()), closePersonalMailOnDisable: vi.fn(), reopenPersonalMailbox: vi.fn(), provisionPersonalMailbox: vi.fn() }));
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

const ADMIN = { id: 1, name: "ZZ Admin", permissions: ["*"], can_create_projects: true };
const DIRECTOR = { id: 1, name: "ZZ Director", permissions: ["users.read"], position_name: "Sales Director", department_id: 50 };

const send = (method: string, path: string, holds: number[] | null, body: object = {}, me: { permissions: string[] } = ADMIN) => {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("user", { ...me, permissions_set: new Set(me.permissions) });
    if (holds) c.set("allowedCompanyIds", holds);
    c.set("companyId", holds?.[0]);
    c.set("companies", [{ id: 1 }, { id: 2 }]);
    await next();
  });
  app.route("/", links as unknown as Hono<{ Variables: Record<string, unknown> }>);
  app.route("/", users as unknown as Hono<{ Variables: Record<string, unknown> }>);
  return app.request(path, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body) }, { DB, POD_BUCKET: { put: () => Promise.resolve() } });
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
  make("positions", schema.positions);
  make("departments", schema.departments);
  make("password_resets", schema.password_resets);
  sqlite.exec("ALTER TABLE users ADD COLUMN password_change_required_at TEXT");
  make("user_departments", schema.user_departments);
  make("sessions", schema.sessions);
  asked.length = 0;
  sqlite.exec(`
    CREATE TABLE user_brands (user_id INTEGER, brand TEXT);
    CREATE TABLE field_pins (user_id INTEGER);
    CREATE TABLE email_log (id INTEGER PRIMARY KEY, ref_type TEXT, ref_id INTEGER, status TEXT, created_at TEXT);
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

describe("inviting someone again keeps what the form did not fill in", () => {
  beforeEach(() => {
    run("INSERT INTO departments (id, name) VALUES (50, 'ZZ Dept'), (51, 'ZZ Other')");
    run("CREATE TABLE position_policy (position_id INTEGER, cohort TEXT, profile TEXT, can_move_money INTEGER, can_write_config INTEGER, is_fleet INTEGER, duty TEXT)");
    run("INSERT INTO positions (id, name, department_id) VALUES (60, 'ZZ Title', 50)");
    run("UPDATE users SET name = 'ZZ Name', department_id = 50, position_id = 60, manager_id = 1, phone = '+60111234567' WHERE id = 5");
    run("UPDATE user_companies SET company_id = 2 WHERE user_id = 5");
  });
  const place = () => run("SELECT name, department_id AS dept, position_id AS title, manager_id AS boss, phone FROM users WHERE id = 5")[0];
  const kept = { name: "ZZ Name", dept: 50, title: 60, boss: 1, phone: "+60111234567" };

  it.each<[string, object]>([
    ["left out", {}],
    ["sent empty, as the phone and the desktop form do", { name: null, department_id: null, position_id: null, manager_id: null, phone: null, company_ids: null }],
  ])("%s", async (_how, blank) => {
    expect((await post("/invite", [1, 2], { email: "zz@new.test", role_id: 3, ...blank })).status).toBe(200);
    expect(place()).toEqual(kept);
    expect(run("SELECT company_id FROM user_companies WHERE user_id = 5")).toEqual([{ company_id: 2 }]);
    expect(run("SELECT department_id AS dept, position_id AS title, manager_id AS boss FROM invitations WHERE email = 'zz@new.test' AND accepted_at IS NULL")).toEqual([{ dept: 50, title: 60, boss: 1 }]);
  });

  it("a new department moves them, without the title of the old one", async () => {
    expect((await post("/invite", [1, 2], { email: "zz@new.test", role_id: 3, department_id: 51, position_id: null, company_ids: [1] })).status).toBe(200);
    expect(place()).toEqual({ ...kept, dept: 51, title: null });
    expect(run("SELECT company_id FROM user_companies WHERE user_id = 5")).toEqual([{ company_id: 1 }]);
  });

  it("a title of another department is refused", async () => {
    expect((await post("/invite", [1, 2], { email: "zz@new.test", role_id: 3, department_id: 51, position_id: 60 })).status).toBe(400);
    expect(place()).toEqual(kept);
  });
});

it("inviting an existing account again ends its AI connections", async () => {
  await post("/invite", [1, 2], reInvite);
  expect(run("SELECT id FROM mcp_tokens WHERE revoked_at IS NULL")).toEqual([]);
  expect(pending()).toHaveLength(2);
});

const PERSON = 20;
const everything = () => ["users", "user_companies", "user_brands", "user_departments", "sessions", "invitations"].map((t) => run(`SELECT * FROM ${t}`));

describe("another company's member", () => {
  beforeEach(() => {
    run("INSERT INTO users (id, email, name, status, role_id, department_id, can_create_projects) VALUES (20, 'zz-person@new.test', 'ZZ Person', 'active', 3, 50, 0)");
    run("INSERT INTO user_companies VALUES (20, 1)");
    run("INSERT INTO roles (id, name) VALUES (4, 'ZZ Other')");
  });

  const writes = users.routes.filter((r) => r.method !== "GET" && r.method !== "ALL" && r.path.startsWith("/:id"));
  const doors = [...new Set(writes.map((r) => `${r.method} ${r.path}`))];

  it("has these doors, so a new one is checked below too", () => {
    expect(doors.length).toBeGreaterThanOrEqual(11);
  });

  it.each(doors)("%s is refused to someone who shares no company, or whose companies are unread", async (door) => {
    const [method, path] = door.split(" ");
    if (path.endsWith("resend-invite")) {
      run("UPDATE users SET status = 'invited' WHERE id = 20");
      run("INSERT INTO invitations (id, email, role_id, token, expires_at) VALUES (20, 'zz-person@new.test', 3, 'person', '2099-01-01')");
    }
    const before = everything();
    for (const holds of [[2], [], null]) {
      const res = await send(method, path.replace(":id", String(PERSON)), holds, { name: "ZZ New", companies: [2], brands: [] });
      expect([holds, res.status]).toEqual([holds, 403]);
    }
    expect(everything()).toEqual(before);
  });

  it.each<[string, object]>([
    ["password", { password: "zz-Long-Enough-9931" }],
    ["email", { email: "zz-changed@new.test" }],
    ["role", { role_id: 4 }],
    ["Title", { position_id: 9 }],
    ["company email", { email_alias: "zz@company.test" }],
    ["who may open projects", { can_create_projects: true }],
    ["who sees other people's orders", { can_view_other_sales: true }],
  ])("who also works in a company the editor does not hold: %s needs every company", async (_what, body) => {
    run("INSERT INTO user_companies VALUES (20, 2)");
    const before = everything();
    expect((await send("PATCH", `/${PERSON}`, [1], body)).status).toBe(403);
    expect(everything()).toEqual(before);
  });

  it("removing such a person needs every company, their ordinary details need one", async () => {
    run("INSERT INTO user_companies VALUES (20, 2)");
    expect((await send("DELETE", `/${PERSON}`, [1])).status).toBe(403);
    expect((await send("DELETE", `/${PERSON}?hard=1`, [1])).status).toBe(403);
    const same = { name: "ZZ Renamed", role_id: 3, email: "ZZ-person@new.test", can_create_projects: false };
    expect((await send("PATCH", `/${PERSON}`, [1], same)).status).toBe(200);
    expect(run("SELECT name, status FROM users WHERE id = 20")).toEqual([{ name: "ZZ Renamed", status: "active" }]);
  });

  it("with no company at all is put back by someone who holds every company, and by nobody else", async () => {
    run("DELETE FROM user_companies WHERE user_id = 20");
    expect((await send("PUT", `/${PERSON}/companies`, [1], { companies: [1] })).status).toBe(403);
    expect((await send("PUT", `/${PERSON}/companies`, [1, 2], { companies: [1] })).status).toBe(200);
    expect(run("SELECT company_id FROM user_companies WHERE user_id = 20")).toEqual([{ company_id: 1 }]);
  });

  it.each<[string, string, object]>([
    ["PUT", `/${PERSON}/companies`, { companies: [] }],
    ["PUT", `/${PERSON}/companies`, { companies: "1" }],
    ["PUT", `/${PERSON}/companies`, { companies: [2] }],
    ["PATCH", `/${PERSON}`, { company_ids: [], name: "ZZ Renamed" }],
  ])("is never left with no company: %s %s %j", async (method, path, body) => {
    const before = everything();
    expect((await send(method, path, [1], body)).status).toBe(400);
    expect(everything()).toEqual(before);
  });

  it("gives up one company and keeps the other, which the editor does not hold", async () => {
    run("INSERT INTO user_companies VALUES (20, 2)");
    expect((await send("PATCH", `/${PERSON}`, [1], { company_ids: [] })).status).toBe(200);
    expect(run("SELECT company_id FROM user_companies WHERE user_id = 20")).toEqual([{ company_id: 2 }]);
  });

  it("a required new password is written as a time, which the live column takes", async () => {
    expect((await send("POST", `/${PERSON}/require-password-change`, [1])).status).toBe(200);
    expect(run("SELECT password_change_required_at AS at FROM users WHERE id = 20")).toEqual([{ at: expect.any(String) }]);
    const write = asked.find((q) => q.includes("SET password_change_required_at ="));
    expect(rewriteDialect(write ?? "")).toContain("password_change_required_at = CURRENT_TIMESTAMP");
  });
});

describe("the list of waiting invitations", () => {
  const listed = async (holds: number[] | null) => {
    const res = await send("GET", "/invitations", holds);
    return res.status === 200 ? (await res.json<{ invitations: { id: number }[] }>()).invitations : res.status;
  };

  it("shows a person only the invitations of companies they hold", async () => {
    run("INSERT INTO users (id, email, status) VALUES (6, 'ZZ-Other@new.test', 'invited')");
    run("INSERT INTO user_companies VALUES (6, 2)");
    run("INSERT INTO invitations (id, email, role_id, token, expires_at) VALUES (10, 'zz-nobody@new.test', 3, 'nobody', '2099-01-01')");
    const ids = async (holds: number[]) => ((await listed(holds)) as { id: number }[]).map((i) => i.id).sort();
    expect(await ids([1])).toEqual([7, 8]);
    expect(await ids([2])).toEqual([9]);
    expect(await ids([1, 2])).toEqual([10, 7, 8, 9]);
    expect(await ids([])).toEqual([]);
    expect(await listed(null)).toBe(503);
    run("INSERT INTO user_companies VALUES (6, 1)");
    expect([await ids([1]), await ids([2])]).toEqual([[7, 8], []]);
  });

  it("never carries the link or its key", async () => {
    const text = JSON.stringify(await listed([1, 2]));
    expect(text).toContain("zz@new.test");
    expect(text).not.toMatch(/token|invite_url|\/invite\/|"(first|second|other)"/);
  });
});

describe("a Sales Director who invites an email that already has an account", () => {
  const invite = (email: string) => send("POST", "/invite", [1, 2], { email, password: "zz-Long-Enough-9931" }, DIRECTOR);

  it.each<[string, string, number, number]>([
    ["disabled, own department", "disabled", 50, 409],
    ["disabled, another department", "disabled", 51, 409],
    ["invited, another department", "invited", 51, 409],
    ["invited, own department", "invited", 50, 200],
  ])("%s", async (_who, status, department, answer) => {
    run("INSERT INTO users (id, email, status, department_id, password_hash) VALUES (30, 'zz-back@new.test', ?, ?, 'old')", [status, department]);
    run("INSERT INTO user_companies VALUES (30, 1)");
    const before = everything();
    expect((await invite("zz-back@new.test")).status).toBe(answer);
    if (answer === 409) expect(everything()).toEqual(before);
    else expect(run("SELECT status FROM users WHERE id = 30")).toEqual([{ status: "active" }]);
  });

  it("an admin still brings a disabled account back", async () => {
    run("INSERT INTO users (id, email, status, department_id, password_hash) VALUES (30, 'zz-back@new.test', 'disabled', 51, 'old')");
    run("INSERT INTO user_companies VALUES (30, 1)");
    expect((await send("POST", "/invite", [1, 2], { email: "zz-back@new.test", role_id: 3, password: "zz-Long-Enough-9931" })).status).toBe(200);
  });
});

describe("a disabled account in a Sales Director's own department", () => {
  const status = () => run("SELECT status FROM users WHERE id = 30");
  beforeEach(() => {
    run("INSERT INTO users (id, email, name, status, department_id) VALUES (30, 'zz-back@new.test', 'ZZ Back', 'disabled', 50)");
    run("INSERT INTO user_companies VALUES (30, 1)");
  });

  it("is not enabled by the director, who can still correct its details", async () => {
    const before = everything();
    expect((await send("PATCH", "/30", [1], { status: "active", name: "ZZ Renamed" }, DIRECTOR)).status).toBe(403);
    expect(everything()).toEqual(before);
    expect((await send("PATCH", "/30", [1], { status: "disabled", name: "ZZ Renamed" }, DIRECTOR)).status).toBe(200);
    expect(run("SELECT name, status FROM users WHERE id = 30")).toEqual([{ name: "ZZ Renamed", status: "disabled" }]);
  });

  it("is enabled by an admin", async () => {
    expect((await send("PATCH", "/30", [1], { status: "active" })).status).toBe(200);
    expect(status()).toEqual([{ status: "active" }]);
  });

  it("an active one can still be disabled by the director", async () => {
    run("UPDATE users SET status = 'active' WHERE id = 30");
    expect((await send("PATCH", "/30", [1], { status: "disabled" }, DIRECTOR)).status).toBe(200);
    expect(status()).toEqual([{ status: "disabled" }]);
  });
});

describe("a password reset link already sent", () => {
  beforeEach(() => {
    for (const id of [40, 41]) {
      run("INSERT INTO users (id, email, name, status) VALUES (?, ?, 'ZZ', 'active')", [id, `zz-${id}@new.test`]);
      run("INSERT INTO user_companies VALUES (?, 1)", [id]);
      run("INSERT INTO password_resets (user_id, token, expires_at) VALUES (?, ?, '2099-01-01')", [id, `zz-${id}`]);
    }
  });
  const open = () => run("SELECT user_id FROM password_resets WHERE consumed_at IS NULL ORDER BY user_id").map((r) => r.user_id);

  it.each<[string, object, number[]]>([
    ["ends when an admin sets a new password", { password: "zz-Long-Enough-9931" }, [41]],
    ["ends when the sign-in email changes", { email: "zz-moved@new.test" }, [41]],
    ["stays for any other change", { name: "ZZ Renamed", email: "zz-40@new.test" }, [40, 41]],
  ])("%s", async (_what, body, left) => {
    expect((await send("PATCH", "/40", [1], body)).status).toBe(200);
    expect(open()).toEqual(left);
  });

  it("ends when the account is invited again with a password", async () => {
    run("UPDATE users SET status = 'disabled' WHERE id = 40");
    expect((await send("POST", "/invite", [1, 2], { email: "zz-40@new.test", role_id: 3, password: "zz-Long-Enough-9931" })).status).toBe(200);
    expect(open()).toEqual([41]);
  });
});

describe("an invitation to a company the inviter does not hold", () => {
  it.each([["a new person", "zz-new@new.test"], ["a disabled member", "zz-back@new.test"]])("%s: refused, nothing changes", async (_who, email) => {
    run("INSERT INTO users (id, email, status, password_hash) VALUES (30, 'zz-back@new.test', 'disabled', 'old')");
    run("INSERT INTO user_companies VALUES (30, 2)");
    const before = everything();
    expect((await send("POST", "/invite", [2], { email, role_id: 3, password: "zz-Long-Enough-9931", company_ids: [1] })).status).toBe(400);
    expect(everything()).toEqual(before);
  });
});

it("reset links end before the new email is saved, so a save that fails half-way leaves none open", async () => {
  run("INSERT INTO users (id, email, name, status) VALUES (40, 'zz-40@new.test', 'ZZ', 'active')");
  run("INSERT INTO user_companies VALUES (40, 1)");
  run("INSERT INTO password_resets (user_id, token, expires_at) VALUES (40, 'zz', '2099-01-01')");
  run("DROP TABLE user_departments");
  expect((await send("PATCH", "/40", [1], { email: "zz-moved@new.test", department_ids: [] })).status).toBe(500);
  expect(run("SELECT id FROM password_resets WHERE consumed_at IS NULL")).toEqual([]);
});

it("a Sales Director's save that repeats the status does not write it", async () => {
  run("INSERT INTO users (id, email, name, status, department_id) VALUES (30, 'zz-30@new.test', 'ZZ', 'active', 50)");
  run("INSERT INTO user_companies VALUES (30, 1)");
  asked.length = 0;
  expect((await send("PATCH", "/30", [1], { name: "ZZ Renamed", status: "active" }, DIRECTOR)).status).toBe(200);
  const saved = asked.find((q) => /^update "users" set/i.test(q));
  expect(saved).toContain('"name"');
  expect(saved).not.toMatch(/"status" =/);
});

describe("a member who has not joined yet", () => {
  const patch = (body: object) => send("PATCH", "/5", [1, 2], body);
  const member = () => run("SELECT status, email FROM users WHERE id = 5")[0];
  const waiting = () => run("SELECT email, expires_at FROM invitations WHERE accepted_at IS NULL AND email <> 'zz-other@new.test'");

  it("stays waiting to join when switched on, and gets a fresh invitation", async () => {
    run("UPDATE users SET status = 'disabled', role_id = 3, invited_at = '2026-01-01' WHERE id = 5");
    const res = await patch({ status: "active" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ invitation: { email: "zz@new.test", email_sent: true } });
    expect(member()).toEqual({ status: "invited", email: "zz@new.test" });
    expect(waiting()).toHaveLength(1);
  });

  it("who holds a crew PIN is simply switched on", async () => {
    run("UPDATE users SET status = 'disabled', role_id = 3, invited_at = '2026-01-01' WHERE id = 5");
    run("INSERT INTO field_pins (user_id) VALUES (5)");
    expect((await patch({ status: "active" })).status).toBe(200);
    expect(member()).toEqual({ status: "active", email: "zz@new.test" });
  });

  it("has their invitation moved when the email address is corrected", async () => {
    run("UPDATE users SET role_id = 3 WHERE id = 5");
    const res = await patch({ email: "zz-right@new.test" });
    expect(await res.json()).toMatchObject({ invitation: { email: "zz-right@new.test" } });
    expect(waiting().map((r) => r.email)).toEqual(["zz-right@new.test"]);
  });

  it.each([
    ["Resend in the invitation list", "/invitations/7/resend"],
    ["Resend on the member", "/5/resend-invite"],
  ])("%s renews an expired invitation", async (_name, path) => {
    run("UPDATE invitations SET expires_at = '2000-01-01' WHERE email = 'zz@new.test' AND accepted_at IS NULL");
    expect((await post(path, [1, 2], {})).status).toBe(200);
    const [row] = waiting();
    expect(String(row.expires_at) > new Date().toISOString()).toBe(true);
  });
});

it("a person invited by a Sales Director joins the company the director is working in", async () => {
  const res = await send("POST", "/invite", [2, 1], { email: "zz-recruit@new.test", department_id: 50, company_ids: [1] }, DIRECTOR);
  expect(res.status).toBe(200);
  expect(run("SELECT company_id FROM user_companies WHERE user_id <> 5")).toEqual([{ company_id: 2 }]);
});

it("a changed sign-in email is announced to the old and the new address", async () => {
  run("INSERT INTO users (id, email, status, role_id, password_hash, joined_at) VALUES (40, 'zz-old@new.test', 'active', 3, 'set', '2026-01-01')");
  run("INSERT INTO user_companies VALUES (40, 1)");
  vi.mocked(sendEmail).mockClear();
  expect((await send("PATCH", "/40", [1], { email: "zz-moved@new.test" })).status).toBe(200);
  expect(vi.mocked(sendEmail).mock.calls.map(([, mail]) => mail.to)).toEqual(["zz-old@new.test", "zz-moved@new.test"]);
});

describe("switching an account off names the booth cashier entry that is still on", () => {
  beforeEach(() => {
    sqlite.exec(`
      ALTER TABLE companies ADD COLUMN code TEXT;
      UPDATE companies SET code = 'C' || id;
      CREATE TABLE pos_cashiers (id INTEGER PRIMARY KEY, company_id INTEGER, code TEXT, name TEXT, phone TEXT, active INTEGER);
      UPDATE users SET name = 'ZZ Booth Person', phone = '012-345 6789', status = 'active', role_id = 3 WHERE id = 5;
      INSERT INTO pos_cashiers VALUES (1, 1, 'C01', 'zz  booth person', NULL, 1), (2, 1, 'C02', 'ZZ Other', '+60123456789', 1),
        (3, 1, 'C03', 'ZZ Booth Person', NULL, 0), (4, 2, 'C04', 'ZZ Booth Person', NULL, 1), (5, 1, 'C05', 'ZZ Unrelated', '0199999999', 1);
    `);
  });
  const named = async (res: Response) => ((await res.json()) as { booth_cashiers?: { code: string; same: string }[] }).booth_cashiers?.map((b) => `${b.code}:${b.same}`);
  const stillOn = () => run("SELECT COUNT(*) AS n FROM pos_cashiers WHERE active = 1");

  it("on a switch off: by phone or name, in the admin's companies only, and nothing is switched off", async () => {
    const res = await send("PATCH", "/5", [1], { status: "disabled" });
    expect(res.status).toBe(200);
    expect(await named(res)).toEqual(["C01:name", "C02:phone"]);
    expect(stillOn()).toEqual([{ n: 4 }]);
  });

  it("on a remove", async () => {
    const res = await send("DELETE", "/5", [1, 2]);
    expect(res.status).toBe(200);
    expect(await named(res)).toEqual(["C01:name", "C02:phone", "C04:name"]);
  });
});
