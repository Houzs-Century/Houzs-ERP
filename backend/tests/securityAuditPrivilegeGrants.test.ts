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
import positionCapabilities from "../src/routes/position-capabilities";
import { resolvePositionPolicy } from "../src/services/positionPolicy";
import { actorReach, beyondActor, titleGrantFrom } from "../src/routes/lib/grant-reach";

type Row = Record<string, unknown> | null;

function fakeDb(answer: (sql: string, binds: unknown[]) => Row | Row[], guard: { throws?: boolean } = {}) {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const counts = new Map<string, number>();
  const reserve = (binds: unknown[]) => {
    if (guard.throws) throw new Error("database unavailable");
    const k = String(binds[0]);
    const n = (counts.get(k) ?? 0) + 1;
    counts.set(k, n);
    return n > Number(binds[1]) ? { allowed: false, retry_after: 900, newly_locked: true } : { allowed: true, retry_after: 0, newly_locked: false };
  };
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => {
      calls.push({ sql, binds });
      if (sql.includes("scm.reserve_attempt")) return reserve(binds);
      const r = answer(sql, binds);
      return Array.isArray(r) ? r[0] ?? null : r;
    },
    all: async () => { calls.push({ sql, binds }); const r = answer(sql, binds); return { results: Array.isArray(r) ? r : r ? [r] : [] }; },
    run: async () => {
      calls.push({ sql, binds });
      const k = String(binds[0]);
      if (sql.startsWith("UPDATE scm.attempt_guard")) counts.set(k, Math.max((counts.get(k) ?? 0) - 1, 0));
      if (sql.startsWith("DELETE FROM scm.attempt_guard")) counts.delete(k);
      return { meta: { changes: 1, last_row_id: 1 } };
    },
  });
  return { DB: { prepare: (sql: string) => stmt(sql, []) }, calls };
}

type Actor = {
  id: number; perms: string[]; role_name?: string; role_id?: number; position_id?: number | null; position_name?: string | null;
  position_policy?: unknown; companies?: number[]; page_access?: Record<string, string>; position_capabilities?: string[];
};

function actorUser(a: Actor) {
  return {
    id: a.id, email: `u${a.id}@test.local`, name: null, role_id: a.role_id ?? 1, role_name: a.role_name ?? "HR",
    position_id: a.position_id ?? null, position_name: a.position_name ?? null, position_policy: a.position_policy ?? null,
    status: "active", permissions: a.perms, permissions_set: new Set(a.perms), page_access: a.page_access ?? {},
    position_capabilities: a.position_capabilities ?? [], department_name: null,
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

const member = (roleId: number | null, positionId: number | null) => ({ roleId, positionId, departmentId: null, canCreateProjects: null });

describe("ERP-02: a users.manage holder cannot make anyone Owner or `*`", () => {
  test("assigning the Owner role is refused", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM roles WHERE id") ? { name: "Owner", permissions: '["*"]' } : null));
    expect((await assignmentRefusal(ctx(HR, db), member(1, null)))?.body.code).toBe("owner_only");
  });

  test("assigning a role with keys the actor lacks is refused", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM roles WHERE id") ? { name: "Settings", permissions: '["settings.manage"]' } : null));
    expect((await assignmentRefusal(ctx(HR, db), member(5, null)))?.body.code).toBe("grant_exceeds_yours");
  });

  test("assigning a god Title is refused", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM positions p")) return { name: "Clerk", department_name: null };
      if (sql.includes("FROM position_policy WHERE position_id")) return { position_id: 9, cohort: "god", profile: null, can_move_money: 1, can_write_config: 1, is_fleet: 0, duty: "management" };
      return null;
    });
    expect((await assignmentRefusal(ctx(HR, db), member(null, 9)))?.body.code).toBe("grant_exceeds_yours");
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
  const pwRow = async (totp: number) => ({ password_hash: await hashPassword("actor-own-password"), totp_enabled: totp, totp_secret: "JBSWY3DPEHPK3PXP", totp_last_step: null });

  test("no password: 428 asks for it", async () => {
    const db = fakeDb(() => null);
    expect((await stepUpRefusal(ctx(HR, db, kv), {}))?.status).toBe(428);
  });

  test("a wrong password is refused and audited; the right one passes", async () => {
    const row = await pwRow(0);
    const db = fakeDb((sql) => (sql.includes("SELECT password_hash") ? row : null));
    expect((await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "guess" }))?.status).toBe(422);
    expect(db.calls.some((c) => c.binds.includes("auth.step_up.failed"))).toBe(true);
    expect(await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "actor-own-password" })).toBeNull();
  });

  test("a 2FA actor is asked for password AND code before either is checked (428 never says the password was right)", async () => {
    const row = await pwRow(1);
    const db = fakeDb((sql) => (sql.includes("SELECT password_hash") ? row : null));
    const right = await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "actor-own-password" });
    const wrong = await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "guess" });
    expect(right).toEqual(wrong);
    expect(right?.status).toBe(428);
    expect(right?.body.needs_code).toBe(true);
    expect(db.calls.some((c) => c.sql.includes("scm.reserve_attempt"))).toBe(false);
  });

  test("guesses are counted atomically in the database; only failures count", async () => {
    const row = await pwRow(0);
    const db = fakeDb((sql) => (sql.includes("SELECT password_hash") ? row : null));
    for (let i = 0; i < 8; i++) expect(await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "actor-own-password" })).toBeNull();
    const refunds = db.calls.filter((c) => c.sql.startsWith("UPDATE scm.attempt_guard") && c.binds[0] === "stepup:20").length;
    expect(refunds).toBe(8);
    const statuses: (number | undefined)[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "guess" }))?.status);
    expect(statuses.slice(-1)[0]).toBe(429);
  });

  test("a guard that cannot count refuses (fail-closed)", async () => {
    const row = await pwRow(0);
    const db = fakeDb((sql) => (sql.includes("SELECT password_hash") ? row : null), { throws: true });
    expect((await stepUpRefusal(ctx(HR, db, kv), { confirm_password: "actor-own-password" }))?.status).toBe(503);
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
    ['app.patch("/:id"', "assignmentRefusal(c, await memberAfterPatch("],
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

  test("re-inviting an existing account never sets a password the admin typed", () => {
    const body = handler("users.ts", 'app.post("/invite"');
    const gate = body.indexOf("targetPrivilegeRefusal(c, existing[0].id)");
    expect(gate).toBeGreaterThan(-1);
    expect(body.slice(gate, gate + 400)).toMatch(/if \(directPassword\)\s*\{\s*return c\.json\(\{ error: "use_reset_link"/);
  });

  test("PATCH never writes a password an admin typed", () => {
    const body = handler("users.ts", 'app.patch("/:id"');
    expect(body).toContain('code: "use_reset_link"');
    expect(body).not.toContain("hashPassword(");
  });

  test("every roles / Title write runs the one reach comparison", () => {
    expect(handler("roles.ts", 'app.patch("/:id"')).toContain("roleEditRefusal(c, id,");
    expect(handler("roles.ts", 'app.patch("/:id/page-access"')).toContain("roleEditRefusal(c, id,");
  });

  test("the admin PIN door checks the target and the actor's second factor", () => {
    const body = handler("pos.ts", 'pos.post("/admin-set-pin/:userId"');
    expect(body).toContain("targetControlRefusal(");
    expect(body).toContain("stepUpRefusal(");
  });
});

const FULL_ROW = { position_id: 9, cohort: "full", profile: null, can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" } as const;
const fullAccess = resolvePositionPolicy({ position_name: "Operations Executive", department_name: null }, FULL_ROW).pageAccess;
const OPS: Actor = { id: 30, perms: ["users.manage", "roles.manage", "users.read"], role_id: 3, position_id: 9, position_name: "Operations Executive", position_policy: FULL_ROW, page_access: fullAccess, position_capabilities: ["scm.do.load"] };
const VIEWER_ROW = { position_id: 4, cohort: "restricted", profile: "calendar_viewer", can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" };

function titleDb(row: Record<string, unknown> | null, caps: string[] = [], extra?: (sql: string) => Row | Row[] | undefined) {
  return fakeDb((sql) => {
    const e = extra?.(sql);
    if (e !== undefined) return e;
    if (sql.includes("FROM positions p LEFT JOIN departments d")) return { id: 4, name: "Calendar Viewer", slug: "calendar_viewer", active: 1, department_name: null };
    if (sql.includes("FROM position_policy WHERE position_id")) return row;
    if (sql.includes("FROM position_capabilities WHERE position_id")) return caps.map((capability) => ({ capability }));
    if (sql.includes("SELECT id, name, slug FROM positions")) return { id: 4, name: "Calendar Viewer", slug: "calendar_viewer" };
    return null;
  });
}

const putJson = (body: unknown): RequestInit => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("review M2: role page access cannot exceed the caller's own", () => {
  const roleDb = () => fakeDb((sql) => {
    if (sql.includes("FROM roles WHERE id")) return { name: "Sales", permissions: "[]" };
    if (sql.includes("FROM role_page_access")) return [];
    return null;
  });
  const patch = (entries: unknown): RequestInit => ({ method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ entries }) });

  test("a level above the caller's is refused before anything is written", async () => {
    const db = roleDb();
    const call = appWith({ ...HR, page_access: { "projects.list": "view" } }, roles as never, "/api/roles", { DB: db.DB });
    const res = await call("/api/roles/5/page-access", patch([{ pageKey: "projects.list", level: "full" }]));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { message: string }).message).toContain("projects.list:full");
  });

  test("a non-`*` caller cannot edit the Role they hold", async () => {
    const db = roleDb();
    const call = appWith({ ...HR, role_id: 5, page_access: { "projects.list": "full" } }, roles as never, "/api/roles", { DB: db.DB });
    const res = await call("/api/roles/5/page-access", patch([{ pageKey: "projects.list", level: "view" }]));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("own_grant");
  });
});

describe("review M3: Titles cannot be raised past the caller", () => {
  test("(a) PUT /api/position-capabilities adding a capability the caller lacks is refused", async () => {
    const db = titleDb(VIEWER_ROW);
    const call = appWith(OPS, positionCapabilities as never, "/api/position-capabilities", { DB: db.DB });
    const res = await call("/api/position-capabilities/4", putJson({ capabilities: ["scm.do.dispatch"] }));
    expect(res.status).toBe(403);
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO position_capabilities"))).toBe(false);
    const ok = await call("/api/position-capabilities/4", putJson({ capabilities: ["scm.do.load"] }));
    expect(ok.status).not.toBe(403);
  });

  test.each([
    ["money", { cohort: "full", profile: null, can_move_money: true, can_write_config: false, is_fleet: false, duty: "other" }, "canMoveMoney"],
    ["finance duty", { ...VIEWER_ROW, duty: "finance" }, "duty:finance"],
    ["settings", { cohort: "full", profile: null, can_move_money: false, can_write_config: true, is_fleet: false, duty: "other" }, "canWriteConfig"],
  ])("(b) PUT /api/position-policy granting %s is refused", async (_label, body, missing) => {
    const db = titleDb(VIEWER_ROW);
    const call = appWith(OPS, positionPolicy as never, "/api/position-policy", { DB: db.DB });
    const res = await call("/api/position-policy/4", putJson(body));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { message: string }).message).toContain(missing);
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO position_policy"))).toBe(false);
  });

  test("(b) a sales rep cannot turn a Title into the full cohort or a sales director", async () => {
    const REP_ROW = { position_id: 7, cohort: "sales", profile: "rep", can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" } as const;
    const rep: Actor = { id: 31, perms: ["roles.manage"], position_id: 7, position_name: "Sales Executive", position_policy: REP_ROW, page_access: resolvePositionPolicy({ position_name: "Sales Executive", department_name: null }, REP_ROW).pageAccess };
    const db = titleDb({ ...REP_ROW, position_id: 4 });
    const call = appWith(rep, positionPolicy as never, "/api/position-policy", { DB: db.DB });
    for (const body of [
      { cohort: "full", profile: null, can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" },
      { cohort: "sales", profile: "director", can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" },
    ]) expect((await call("/api/position-policy/4", putJson(body))).status).toBe(403);
  });

  test("a non-`*` caller cannot edit the Title they hold", async () => {
    const db = titleDb(VIEWER_ROW);
    const call = appWith({ ...OPS, position_id: 4 }, positionPolicy as never, "/api/position-policy", { DB: db.DB });
    const res = await call("/api/position-policy/4", putJson(VIEWER_ROW));
    expect(((await res.json()) as { code: string }).code).toBe("own_grant");
  });

  test("(c) assigning a Title compares page access, capabilities and policy, not only keys", async () => {
    const db = titleDb(VIEWER_ROW, ["scm.do.dispatch"]);
    const r = await assignmentRefusal(ctx(OPS, db), member(null, 4));
    expect(r?.body.code).toBe("grant_exceeds_yours");
    expect(r?.body.message).toContain("scm.do.dispatch");
  });

  test("a `*` holder passes; the reach of a plain Title stays within a full-cohort operator", () => {
    const star = actorReach(actorUser({ id: 1, perms: ["*"] }) as never);
    expect(beyondActor(star, titleGrantFrom({ name: "X", departmentName: null, row: { ...FULL_ROW, can_move_money: true }, capabilities: ["scm.do.dispatch"] }))).toEqual([]);
    const ops = actorReach(actorUser(OPS) as never);
    expect(beyondActor(ops, titleGrantFrom({ name: "Calendar Viewer", departmentName: null, row: VIEWER_ROW as never, capabilities: [] }))).toEqual([]);
  });
});
