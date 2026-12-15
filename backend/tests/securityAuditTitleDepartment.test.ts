// Security audit re-review N1, S2, S3 (2026-12-15): a Title's access must not
// depend on whose department the check reads. Repro: "Zeta Coordinator" created
// in Sales passed the grant check as sales, then a holder in Operations logged
// in with 64 of 66 pages at full, because a Title with no position_policy row
// fell back to the name rule with the HOLDER's department. Now:
//   - every Title has a row (POST /positions writes it; a migration backfills);
//   - a Title with no row fails closed at login (restricted, calendar view);
//   - the grant check builds the member exactly as login does (Role + Title +
//     the member's own department), and a department change is checked;
//   - renaming or deleting a department is checked against its Titles;
//   - the crew PIN door takes the same rules as the POS PIN door;
//   - reach also compares a Role's PIC scope and the project-creation flag.
import { describe, expect, test, vi } from "vitest";
import { Hono } from "hono";
import fieldPinAdmin from "../src/routes/fieldPinAdmin";
import { resolveMemberPageAccess } from "../src/services/memberPageAccess";
import { resolvePositionPolicy } from "../src/services/positionPolicy";
import * as positionPolicyModule from "../src/services/positionPolicy";
import { assignmentRefusal } from "../src/routes/lib/actor-grant-gate";
import * as grantReach from "../src/routes/lib/grant-reach";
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

const SALES_REP_ROW = { position_id: 7, cohort: "sales", profile: "rep", can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" } as const;
const salesAccess = resolvePositionPolicy({ position_name: "Sales Executive", department_name: "Sales" }, SALES_REP_ROW).pageAccess;

type Actor = Record<string, unknown> & { id: number; perms: string[] };
function user(a: Actor) {
  return {
    id: a.id, email: `u${a.id}@test.local`, name: null, role_id: 3, role_name: "Sales", status: "active",
    position_id: 7, position_name: "Sales Executive", position_policy: SALES_REP_ROW, department_name: "Sales",
    permissions: a.perms, permissions_set: new Set(a.perms), page_access: salesAccess, position_capabilities: [],
    scope_to_pic: false, can_create_projects: false, ...a,
  };
}
const ctx = (a: Actor, db: ReturnType<typeof fakeDb>) => {
  const vars: Record<string, unknown> = { user: user(a), allowedCompanyIds: [1] };
  return { env: { DB: db.DB }, get: (k: string) => vars[k], json: (b: unknown, s?: number) => new Response(JSON.stringify(b), { status: s ?? 200 }), req: { header: () => undefined } } as never;
};
const pagesAtFull = (m: Record<string, string>) => Object.values(m).filter((v) => v === "full").length;

const REP: Actor = { id: 40, perms: ["users.manage", "roles.manage", "users.read"] };

/** The reviewer's Title: "Zeta Coordinator", created in Sales, no policy row, held by a member of Operations. */
function zetaDb(policyRow: Row) {
  return fakeDb((sql) => {
    if (sql.includes("FROM roles WHERE id")) return { name: "Staff", permissions: "[]", scope_to_pic: 0 };
    if (sql.includes("FROM role_page_access")) return [];
    if (sql.includes("FROM positions p LEFT JOIN departments d")) return { name: "Zeta Coordinator", department_name: "Sales Department" };
    if (sql.includes("FROM position_policy WHERE position_id")) return policyRow;
    if (sql.includes("FROM position_capabilities")) return [];
    if (sql.includes("SELECT name FROM departments WHERE id")) return { name: "Operation Department" };
    return null;
  });
}

describe("N1: a Title's access does not depend on which department is read", () => {
  test("login with a Title that has no policy row fails closed: never full access", () => {
    const m = resolveMemberPageAccess({
      permissionsSet: new Set(), positionId: 55, positionName: "Zeta Coordinator",
      departmentName: "Operation Department", positionPolicy: null, roleRows: [],
    });
    expect(pagesAtFull(m.pageAccess)).toBe(0);
    expect(m.pageAccess["projects.list"]).toBe("none");
    expect(m.pageAccess["projects.calendar"]).toBe("view");
  });

  test("the reviewer's repro: Zeta Coordinator (row written as sales rep) given to an Operations member stays a sales rep", async () => {
    const db = zetaDb({ ...SALES_REP_ROW, position_id: 55, can_move_money: 0, can_write_config: 0, is_fleet: 0 });
    const state = { roleId: 3, positionId: 55, departmentId: 9, canCreateProjects: null };
    expect(await assignmentRefusal(ctx(REP, db), state)).toBeNull();
    const grant = await grantReach.memberGrant({ DB: db.DB } as never, state);
    const rep = Object.fromEntries(Object.entries(salesAccess).filter(([, v]) => v !== "none"));
    expect(grant!.pageAccess).toEqual(rep);
    expect(pagesAtFull(grant!.pageAccess ?? {})).toBeLessThan(5);
  });

  test("a Title with no row is checked as it will run: fail-closed, never full", async () => {
    const grant = await grantReach.memberGrant({ DB: zetaDb(null).DB } as never, { roleId: 3, positionId: 55, departmentId: 9, canCreateProjects: null });
    expect(pagesAtFull(grant!.pageAccess ?? {})).toBe(0);
  });


  test("the check builds the member the way login does (Role + Title + the member's own department)", async () => {
    const FULL = { position_id: 55, cohort: "full", profile: null, can_move_money: 0, can_write_config: 0, is_fleet: 0, duty: "other" };
    const db = zetaDb(FULL);
    const grant = await grantReach.memberGrant({ DB: db.DB } as never, { roleId: 3, positionId: 55, departmentId: 9, canCreateProjects: null });
    const login = resolveMemberPageAccess({
      permissionsSet: new Set(), positionId: 55, positionName: "Zeta Coordinator", departmentName: "Operation Department",
      positionPolicy: { ...FULL, can_move_money: false, can_write_config: false, is_fleet: false } as never, roleRows: [],
    });
    const nonNone = Object.fromEntries(Object.entries(login.pageAccess).filter(([, v]) => v !== "none"));
    expect(grant!.pageAccess).toEqual(nonNone);
    const r = await assignmentRefusal(ctx(REP, db), { roleId: 3, positionId: 55, departmentId: 9, canCreateProjects: null });
    expect(r?.body.code).toBe("grant_exceeds_yours");
  });

  test("every Title gets a row: the default row is what the name rule gives today", () => {
    const cases: Array<[string, string | null]> = [
      ["Zeta Coordinator", "Sales Department"], ["Zeta Coordinator", "Operation Department"], ["Sales Director", null],
      ["Regional Sales Manager", "Sales"], ["Finance Manager", "Finance"], ["Procurement/Purchasing", null], ["Logistic Admin", null],
      ["Driver", null], ["Helper", null], ["Outsource Transporter", null], ["Storekeeper", null], ["Storekeeper Supervisor", null],
      ["Warehouse Crew Penang", null], ["Calendar Viewer", null], ["Operation Executive", null], ["HR Manager", "HR"],
    ];
    for (const [name, dept] of cases) {
      const row = positionPolicyModule.defaultPolicyRow(1, name, [dept]);
      const viaRow = resolvePositionPolicy({ position_name: name, department_name: dept }, row);
      const viaName = resolvePositionPolicy({ position_name: name, department_name: dept }, null);
      expect(viaRow.pageAccess, name).toEqual(viaName.pageAccess);
      expect(viaRow.flags, name).toEqual(viaName.flags);
    }
    expect(positionPolicyModule.defaultPolicyRow(1, "Super Admin", []).cohort).toBe("god");
    expect(positionPolicyModule.defaultPolicyRow(1, "Zeta Coordinator", ["Operations", "Sales Department"]).cohort).toBe("sales");
  });
});

const sources = import.meta.glob(["../src/routes/positions.ts", "../src/routes/users.ts", "../src/routes/departments.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const src = (name: string) => Object.entries(sources).find(([k]) => k.endsWith(name))![1];
const handler = (file: string, reg: string) => {
  const s = src(file);
  const i = s.indexOf(reg);
  expect(i, reg).toBeGreaterThan(-1);
  const rest = s.slice(i + 1);
  const next = rest.search(/\napp\.(post|get|patch|put|delete)\(/);
  return next === -1 ? rest : rest.slice(0, next);
};

describe("N1: the write paths", () => {
  test("(a) POST /positions writes the Title's policy row and checks reach on that row", () => {
    const body = handler("positions.ts", 'app.post("/"');
    expect(body).toContain("defaultPolicyRow(0, name, [deptName])");
    expect(body).toContain("row: policy");
    expect(body).toContain("writePolicyRow(c.env, { ...policy, position_id: inserted[0].id }");
  });

  test("(b) a department change on PATCH /users/:id is privileged and checked on the member as they will stand", () => {
    const body = handler("users.ts", 'app.patch("/:id"');
    expect(body).toMatch(/body\.department_id !== undefined;\n/);
    expect(body).toContain("assignmentRefusal(c, await memberAfterPatch(c.env, current[0], body))");
  });

  test("(c) renaming or deleting a department runs the reach check on its Titles", async () => {
    expect(handler("departments.ts", 'app.patch("/:id"')).toContain("departmentEditRefusal(c, id)");
    expect(handler("departments.ts", 'app.delete("/:id"')).toContain("departmentEditRefusal(c, id)");
    const db = fakeDb((sql) => {
      if (sql.includes("SELECT id FROM positions WHERE department_id")) return [{ id: 55 }];
      if (sql.includes("FROM positions p LEFT JOIN departments d")) return { name: "Finance Lead", department_name: "Finance" };
      if (sql.includes("FROM position_policy WHERE position_id")) return { position_id: 55, cohort: "full", profile: null, can_move_money: 1, can_write_config: 0, is_fleet: 0, duty: "finance" };
      if (sql.includes("FROM position_capabilities")) return [];
      return null;
    });
    const r = await grantReach.departmentEditRefusal(ctx(REP, db), 4);
    expect(r?.body.code).toBe("grant_exceeds_yours");
    expect(await grantReach.departmentEditRefusal(ctx({ ...REP, perms: ["*"] }, db), 4)).toBeNull();
  });
});

describe("S3: a Role's PIC scope and the project-creation flag are part of reach", () => {
  test("a PIC-scoped caller cannot give an unscoped Role, nor project creation they lack", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM roles WHERE id")) return { name: "Staff", permissions: "[]", scope_to_pic: 0 };
      if (sql.includes("FROM role_page_access")) return [];
      return null;
    });
    const scoped = ctx({ ...REP, scope_to_pic: true, position_id: null, position_policy: null, page_access: {} }, db);
    expect((await assignmentRefusal(scoped, { roleId: 3, positionId: null, departmentId: null, canCreateProjects: null }))?.body.message).toContain("PIC-scoped");
    const plain = ctx({ ...REP, position_id: null, position_policy: null, page_access: {} }, db);
    expect((await assignmentRefusal(plain, { roleId: 3, positionId: null, departmentId: null, canCreateProjects: true }))?.body.message).toContain("can_create_projects");
    expect(await assignmentRefusal(plain, { roleId: 3, positionId: null, departmentId: null, canCreateProjects: false })).toBeNull();
  });
});

describe("S2: the crew PIN door follows the POS PIN rules", () => {
  const admin = { id: 20, email: "a@test.local", role_name: "HR", position_name: null, position_policy: null, permissions: ["users.manage"], permissions_set: new Set(["users.manage"]), page_access: {} };
  async function call(actor: Record<string, unknown>, body: unknown, db: ReturnType<typeof fakeDb>) {
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("user" as never, actor as never); c.set("allowedCompanyIds" as never, [1] as never); await next(); });
    app.route("/api/field-pin", fieldPinAdmin as never);
    return app.request("/api/field-pin/42", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, { DB: db.DB } as never);
  }
  const crewDb = async () => {
    const hash = await hashPassword("admin-own-password");
    return fakeDb((sql) => {
      if (sql.includes("FROM user_companies")) return [{ company_id: 1 }];
      if (sql.includes("FROM users u")) return { role_name: "Crew", role_permissions: "[]", position_name: "Driver", policy_cohort: "restricted" };
      if (sql.includes("SELECT password_hash")) return { password_hash: hash, totp_enabled: 0, totp_secret: null, totp_last_step: null };
      if (sql.includes("scm.reserve_attempt")) return { allowed: true, retry_after: 0, newly_locked: false };
      return null;
    });
  };

  test("an impersonation session is refused", async () => {
    const db = await crewDb();
    expect((await call({ ...admin, impersonator: { id: 1 } }, { pin: "482913", confirm_password: "admin-own-password" }, db)).status).toBe(403);
  });

  test("without the admin's own password it asks for it and writes nothing", async () => {
    const db = await crewDb();
    const res = await call(admin, { pin: "482913" }, db);
    expect(res.status).toBe(428);
    expect(db.calls.some((c) => /field_pin/i.test(c.sql) && /INSERT|UPDATE/.test(c.sql))).toBe(false);
  });

  test("the full takeover rule runs: a target holding keys the admin lacks is refused", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM user_companies")) return [{ company_id: 1 }];
      if (sql.includes("FROM users u")) return { role_name: "Finance", role_permissions: '["settings.manage"]', position_name: "Driver", policy_cohort: "restricted" };
      return null;
    });
    const res = await call(admin, { pin: "482913", confirm_password: "admin-own-password" }, db);
    expect(res.status).toBe(403);
    expect(db.calls.some((c) => c.sql.includes("SELECT password_hash"))).toBe(false);
  });
});

vi.restoreAllMocks();
