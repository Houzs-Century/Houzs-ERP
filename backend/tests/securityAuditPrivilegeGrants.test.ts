// Security audit ERP-02/03/04 (2026-12-15): privilege escalation and
// cross-company account control.
//   - nobody grants a permission, role or Title they do not hold;
//   - only the Owner changes the Owner, only a `*` holder a `*` holder;
//   - account takeover writes (email, 2FA, PIN) need the actor to cover the
//     target and to confirm with their own password;
//   - every write on another member stays inside the actor's companies.
// Route tests run where the gate precedes the Drizzle/Postgres read; the
// users.ts handlers are Drizzle-first, so they are pinned by source (the same
// reason tests/salesDirectorInviteRole.test.ts gives).
import { describe, expect, test } from "vitest";
import { Hono } from "hono";
import roles from "../src/routes/roles";
import positionPolicy from "../src/routes/position-policy";
import positions from "../src/routes/positions";
import {
  assignmentRefusal,
  effectivePermissions,
  grantRefusal,
  manageRefusal,
  privilegeRefusal,
  stepUpRefusal,
  targetControlRefusal,
} from "../src/routes/lib/actor-grant-gate";
import { hashPassword } from "../src/services/auth";

type Row = Record<string, unknown> | null;

function fakeDb(answer: (sql: string, binds: unknown[]) => Row | Row[]) {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => { calls.push({ sql, binds }); const r = answer(sql, binds); return Array.isArray(r) ? r[0] ?? null : r; },
    all: async () => { calls.push({ sql, binds }); const r = answer(sql, binds); return { results: Array.isArray(r) ? r : r ? [r] : [] }; },
    run: async () => { calls.push({ sql, binds }); return { meta: { changes: 1, last_row_id: 1 } }; },
  });
  return { DB: { prepare: (sql: string) => stmt(sql, []) }, calls };
}

type Actor = { id: number; perms: string[]; role_name?: string; position_name?: string | null; position_policy?: unknown; companies?: number[] };

function actorUser(a: Actor) {
  return {
    id: a.id, email: `u${a.id}@test.local`, name: null, role_id: 1, role_name: a.role_name ?? "HR",
    position_id: null, position_name: a.position_name ?? null, position_policy: a.position_policy ?? null,
    status: "active", permissions: a.perms, permissions_set: new Set(a.perms), page_access: {},
  };
}

function ctx(a: Actor, db: ReturnType<typeof fakeDb>, kv?: unknown) {
  const vars: Record<string, unknown> = { user: actorUser(a), allowedCompanyIds: a.companies };
  return {
    env: { DB: db.DB, SESSION_CACHE: kv },
    get: (k: string) => vars[k],
    json: (body: unknown, status?: number) => new Response(JSON.stringify(body), { status: status ?? 200 }),
    req: { header: () => undefined },
  } as never;
}

function appWith(a: Actor, route: Hono<never>, mount: string, env: unknown) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, actorUser(a) as never);
    await next();
  });
  app.route(mount, route as never);
  return (path: string, init: RequestInit) => app.request(path, init, env as never);
}

const HR = { id: 20, perms: ["users.manage", "users.read", "roles.manage", "roles.read"], companies: [1] };
const OWNER = { perms: ["*"], owner: true };
const SUPER = { perms: ["*"], owner: false };

describe("the rules themselves", () => {
  test("only the Owner changes the Owner; `*` stays out of a non-`*` actor's reach", () => {
    const hr = { perms: HR.perms, owner: false };
    expect(manageRefusal(hr, OWNER)?.body.code).toBe("owner_only");
    expect(manageRefusal(SUPER, OWNER)?.body.code).toBe("owner_only");
    expect(manageRefusal(OWNER, OWNER)).toBeNull();
    expect(privilegeRefusal(hr, SUPER)?.body.code).toBe("target_outranks_you");
    expect(privilegeRefusal(hr, { perms: ["users.read"], owner: false })).toBeNull();
  });

  test("a member holding access the actor lacks is out of reach for takeover writes", () => {
    expect(manageRefusal({ perms: HR.perms, owner: false }, { perms: ["finance.post"], owner: false })?.body.code).toBe("target_outranks_you");
  });

  test("nobody grants `*` or a key they do not hold", () => {
    expect(grantRefusal({ perms: HR.perms, owner: false }, ["*"])?.body.code).toBe("grant_exceeds_yours");
    expect(grantRefusal({ perms: HR.perms, owner: false }, ["users.read"])).toBeNull();
    expect(grantRefusal(SUPER, ["*", "finance.post"])).toBeNull();
  });

  test("a god Title confers `*` exactly as session hydration does", () => {
    expect(effectivePermissions("[]", "Clerk", "god")).toContain("*");
    expect(effectivePermissions("[]", "Super Admin", null)).toContain("*");
    expect(effectivePermissions('["users.read"]', "Clerk", "full")).toEqual(["users.read"]);
  });
});

describe("ERP-02: a users.manage holder cannot make anyone Owner or `*`", () => {
  test("assigning the Owner role is refused", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM roles WHERE id") ? { name: "Owner", permissions: '["*"]' } : null));
    expect((await assignmentRefusal(ctx(HR, db), 1, null))?.body.code).toBe("owner_only");
  });

  test("assigning a role with keys the actor lacks is refused", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM roles WHERE id") ? { name: "Settings", permissions: '["settings.manage"]' } : null));
    expect((await assignmentRefusal(ctx(HR, db), 5, null))?.body.code).toBe("grant_exceeds_yours");
  });

  test("assigning a god Title is refused", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM positions p") ? { position_name: "Clerk", policy_cohort: "god" } : null));
    expect((await assignmentRefusal(ctx(HR, db), null, 9))?.body.code).toBe("grant_exceeds_yours");
  });

  test("taking over the Owner (2FA reset, email change) is refused", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM user_companies")) return [{ company_id: 1 }];
      if (sql.includes("FROM users u")) return { role_name: "Owner", role_permissions: '["*"]', position_name: "Owner", policy_cohort: "god" };
      return null;
    });
    expect((await targetControlRefusal(ctx(HR, db), 1))?.body.code).toBe("owner_only");
  });
});

describe("ERP-04: account control stays inside the actor's companies", () => {
  test("a member of another company is refused before anything else is read", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM user_companies") ? [{ company_id: 2 }] : { role_name: "Staff", role_permissions: "[]", position_name: null, policy_cohort: null }));
    const r = await targetControlRefusal(ctx(HR, db), 77);
    expect(r?.status).toBe(403);
    expect(r?.body.code).toBe("not_in_your_companies");
  });
});

describe("ERP-02: changing another member's email or PIN needs the actor's own second factor", () => {
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  test("no password: 428 asks for it", async () => {
    const db = fakeDb(() => null);
    expect((await stepUpRefusal(ctx(HR, db, kv), {}))?.status).toBe(428);
  });

  test("a wrong password is refused; the right one passes", async () => {
    const hash = await hashPassword("actor-own-password");
    const db = fakeDb((sql) => (sql.includes("SELECT password_hash") ? { password_hash: hash, totp_enabled: 0, totp_secret: null, totp_last_step: null } : null));
    expect((await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "guess" }))?.status).toBe(422);
    expect(await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "actor-own-password" })).toBeNull();
  });

  test("an actor with 2FA must also give the code", async () => {
    const hash = await hashPassword("actor-own-password");
    const db = fakeDb((sql) => (sql.includes("SELECT password_hash") ? { password_hash: hash, totp_enabled: 1, totp_secret: "x", totp_last_step: null } : null));
    const r = await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "actor-own-password" });
    expect(r?.status).toBe(428);
    expect(r?.body.needs_code).toBe(true);
  });
});

describe("ERP-03: roles.manage cannot grant `*`", () => {
  test("POST /api/roles with `*` is refused before anything is written", async () => {
    const db = fakeDb(() => null);
    const call = appWith(HR, roles as never, "/api/roles", { DB: db.DB });
    const res = await call("/api/roles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Mine", permissions: ["*"] }) });
    expect(res.status).toBe(403);
  });

  test("PUT /api/position-policy into the god cohort is refused", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM positions p")) return { id: 4, name: "HR Executive", slug: "hr_exec", active: 1, department_name: "HR" };
      return null;
    });
    const call = appWith(HR, positionPolicy as never, "/api/position-policy", { DB: db.DB });
    const res = await call("/api/position-policy/4", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cohort: "god", profile: null, can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" }),
    });
    expect(res.status).toBe(403);
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO position_policy"))).toBe(false);
  });

  test("creating a Title whose name alone confers `*` is refused", async () => {
    const db = fakeDb(() => null);
    const call = appWith({ ...HR, perms: ["users.manage"] }, positions as never, "/api/positions", { DB: db.DB });
    const res = await call("/api/positions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Super Admin" }) });
    expect(res.status).toBe(403);
  });
});

const sources = import.meta.glob(["../src/routes/users.ts", "../src/routes/roles.ts", "../src/routes/pos.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const src = (name: string) => Object.entries(sources).find(([k]) => k.endsWith(name))![1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function handler(file: string, registration: string): string {
  const s = src(file);
  const start = s.indexOf(registration);
  expect(start, registration).toBeGreaterThan(-1);
  const rest = s.slice(start + 1);
  const next = rest.search(/\n(app|pos)\.(post|get|patch|put|delete)\(/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("every users.ts write on another member runs a gate", () => {
  test.each([
    ['app.patch("/:id"', "targetControlRefusal(c, id)"],
    ['app.patch("/:id"', "targetPrivilegeRefusal(c, id)"],
    ['app.patch("/:id"', "assignmentRefusal(c, body.role_id"],
    ['app.patch("/:id"', "stepUpRefusal(c, body)"],
    ['app.delete("/:id"', "targetPrivilegeRefusal(c, id)"],
    ['app.put("/:id/companies"', "targetPrivilegeRefusal(c, id)"],
    ['app.put("/:id/brands"', "targetWithinActorCompanies(c, id)"],
    ['app.post("/invite"', "assignmentRefusal(c,"],
    ['app.post("/:id/totp/disable"', "targetControlRefusal(c, id)"],
    ['app.post("/:id/reset-password"', "targetPrivilegeRefusal(c, id)"],
    ['app.post("/:id/require-password-change"', "targetPrivilegeRefusal(c, id)"],
  ])("%s calls %s", (reg, call) => {
    expect(handler("users.ts", reg)).toContain(call);
  });

  test("PATCH never writes a password an admin typed", () => {
    const body = handler("users.ts", 'app.patch("/:id"');
    expect(body).toContain('code: "use_reset_link"');
    expect(body).not.toContain("hashPassword(");
  });

  test("roles PATCH refuses new keys the caller lacks", () => {
    expect(handler("roles.ts", 'app.patch("/:id"')).toContain("grantRefusal(actorAuthority(c.get(\"user\"))");
  });

  test("the admin PIN door checks the target and the actor's second factor", () => {
    const body = handler("pos.ts", 'pos.post("/admin-set-pin/:userId"');
    expect(body).toContain("targetPrivilegeRefusal(");
    expect(body).toContain("stepUpRefusal(");
  });
});
