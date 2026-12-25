import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, test } from "vitest";
import type { Env } from "../src/types";
import type { AuthUser } from "../src/services/auth";
import { ownerTierGate } from "../src/routes/lib/owner-tier-gate";
import users, { setUserCompanies } from "../src/routes/users";
import inviteLinks from "../src/routes/userInviteLinks";
import roles from "../src/routes/roles";
import positions from "../src/routes/positions";
import positionPolicy from "../src/routes/position-policy";

const FULL_ROLE = 9101, PLAIN_ROLE = 9102, FULL_TITLE = 9101, NAMED_TITLE = 9102, PLAIN_TITLE = 9103;
const OWNER = 9101, BY_TITLE = 9102, CLERK = 9103;
type Resource = Parameters<typeof ownerTierGate>[0];

const ROUTES = { users, roles, positions, "position-policy": positionPolicy };

async function refusedByRoute(resource: Resource, method: string, path: string, body: unknown) {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: CLERK, permissions: [], permissions_set: new Set(["users.manage", "roles.manage"]) } as unknown as AuthUser);
    await next();
  });
  app.route(`/api/${resource}`, ROUTES[resource]);
  const res = await app.request(`/api/${resource}${path}`, body === undefined ? { method } : { method, body: JSON.stringify(body) }, env);
  return { status: res.status, code: (await res.json<{ code?: string }>()).code };
}

async function send(resource: Resource, method: string, path: string, body: unknown, permissions = ["users.manage", "roles.manage"], unread = false) {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: CLERK, permissions_set: new Set(permissions) } as unknown as AuthUser);
    if (unread) c.set("companyGrantsUnread", true);
    await next();
  });
  app.use(`/api/${resource}/*`, ownerTierGate(resource));
  app.all("*", (c) => c.text("reached"));
  const init = body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { "content-type": "text/plain" } };
  return (await app.request(`/api/${resource}${path}`, init, env)).status;
}

beforeEach(async () => {
  const run = (sql: string, ...a: unknown[]) => env.DB.prepare(sql).bind(...a).run();
  for (const [id, p] of [[FULL_ROLE, '["*"]'], [PLAIN_ROLE, '["projects.read"]']] as const) await run(`INSERT OR IGNORE INTO roles (id, name, permissions) VALUES (?, ?, ?)`, id, `zz-role-${id}`, p);
  for (const [id, n] of [[FULL_TITLE, "zz boss"], [NAMED_TITLE, "Super Admin"], [PLAIN_TITLE, "zz clerk"]] as const) await run(`INSERT OR IGNORE INTO positions (id, slug, name) VALUES (?, ?, ?)`, id, `zz-${id}`, n);
  await run(`INSERT OR IGNORE INTO position_policy (position_id, cohort, can_move_money, can_write_config, is_fleet, duty) VALUES (?, 'god', 1, 1, 0, 'management')`, FULL_TITLE);
  for (const [id, role, title] of [[OWNER, FULL_ROLE, null], [BY_TITLE, PLAIN_ROLE, FULL_TITLE], [CLERK, PLAIN_ROLE, PLAIN_TITLE]] as const) await run(`INSERT OR IGNORE INTO users (id, name, email, role_id, position_id, status) VALUES (?, 'zz', ?, ?, ?, 'active')`, id, `zz${id}@example.com`, role, title);
  await run(`INSERT OR IGNORE INTO invitations (id, email, role_id, token, invited_by, expires_at) VALUES (9101, 'zzi@example.com', ?, 'zz', ?, '2099-01-01')`, FULL_ROLE, OWNER);
  await run(`INSERT OR IGNORE INTO invitations (id, email, role_id, token, invited_by, expires_at) VALUES (9102, ?, ?, 'zz2', ?, '2099-01-01')`, `zz${OWNER}@example.com`, PLAIN_ROLE, OWNER);
});

describe("full access is handled only by someone who holds it", () => {
  test.each<[Resource, string, string, unknown]>([
    ["users", "PATCH", `/${CLERK}`, { role_id: FULL_ROLE }],
    ["users", "PATCH", `/${CLERK}`, { role_id: String(FULL_ROLE) }],
    ["users", "PATCH", `/${CLERK}`, { position_id: FULL_TITLE }],
    ["users", "PATCH", `/${CLERK}`, { position_id: NAMED_TITLE }],
    ["users", "POST", "/invite", { email: "a@example.com", role_id: FULL_ROLE }],
    ["users", "PATCH", `/${OWNER}`, { password: "zz" }],
    ["users", "PATCH", `/%20${OWNER}`, { email: "a@example.com" }],
    ["users", "POST", `/${OWNER}/reset-password`, undefined],
    ["users", "POST", `/${BY_TITLE}/totp/disable`, undefined],
    ["users", "PUT", `/${OWNER}/companies`, { companies: [] }],
    ["users", "DELETE", `/${OWNER}`, undefined],
    ["users", "POST", "/invitations/9101/resend", undefined],
    ["users", "POST", "/invitations/9102/resend", undefined],
    ["users", "DELETE", "/invitations/9102", undefined],
    ["users", "POST", "/invite", { email: ` ZZ${OWNER}@Example.com `, role_id: PLAIN_ROLE }],
    ["roles", "POST", "/", { name: "zz", permissions: ["*"] }],
    ["roles", "PATCH", `/${PLAIN_ROLE}`, { permissions: ["projects.read", "*"] }],
    ["roles", "PATCH", `/${FULL_ROLE}`, { name: "zz" }],
    ["roles", "DELETE", `/${FULL_ROLE}`, undefined],
    ["positions", "POST", "/", { name: " owner " }],
    ["positions", "PATCH", `/${PLAIN_TITLE}`, { name: "Managing Director" }],
    ["positions", "PATCH", `/${FULL_TITLE}`, { active: false }],
    ["position-policy", "PUT", `/${PLAIN_TITLE}`, { cohort: "god" }],
    ["position-policy", "PUT", `/${FULL_TITLE}`, { cohort: "full" }],
    ["position-policy", "DELETE", `/${NAMED_TITLE}`, undefined],
  ])("%s %s %s %j is refused, and an owner may", async (resource, method, path, body) => {
    expect(await send(resource, method, path, body)).toBe(403);
    expect(await send(resource, method, path, body, ["*"])).toBe(200);
    expect(await refusedByRoute(resource, method, path, body)).toEqual({ status: 403, code: "owner_only" });
  });

  test.each<[Resource, string, string, unknown]>([
    ["users", "PATCH", `/${CLERK}`, { role_id: PLAIN_ROLE, position_id: PLAIN_TITLE }],
    ["users", "PATCH", `/${CLERK}`, { position_id: null }],
    ["users", "POST", `/${CLERK}/reset-password`, undefined],
    ["users", "POST", "/invite", { email: "a@example.com", role_id: PLAIN_ROLE }],
    ["users", "GET", `/${OWNER}`, undefined],
    ["roles", "PATCH", `/${PLAIN_ROLE}`, { permissions: ["projects.read"] }],
    ["positions", "PATCH", `/${PLAIN_TITLE}`, { name: "zz senior clerk" }],
    ["position-policy", "PUT", `/${PLAIN_TITLE}`, { cohort: "full" }],
    ["position-policy", "DELETE", `/${PLAIN_TITLE}`, undefined],
  ])("everyday work goes on: %s %s %s", async (resource, method, path, body) => {
    expect(await send(resource, method, path, body)).toBe(200);
  });

  test("Copy Link on an invitation, which has its own file, is held to the same rule", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", async (c, next) => {
      c.set("user", { id: CLERK, permissions: ["users.manage"], permissions_set: new Set(["users.manage"]) } as unknown as AuthUser);
      await next();
    });
    app.route("/api/users", inviteLinks);
    for (const id of [9101, 9102]) {
      const res = await app.request(`/api/users/invitations/${id}/link`, { method: "POST" }, env);
      expect([res.status, (await res.json<{ code?: string }>()).code]).toEqual([403, "owner_only"]);
    }
  });

  test("an id that is not a number is refused, not guessed at", async () => {
    for (const id of ["9_101", "9101e0", "0x238d", 9101.5, true, [9101], " 9101", -1]) {
      expect(await send("users", "PATCH", `/${CLERK}`, { role_id: id }), String(id)).toBe(400);
      expect(await send("users", "PATCH", `/${CLERK}`, { position_id: id }), String(id)).toBe(400);
    }
  });

  test.each(["users", "roles", "positions", "position-policy"])("%s mounts the gate before any route", (f) => {
    const src = (import.meta.glob("../src/routes/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>)[`../src/routes/${f}.ts`]!;
    const gate = src.indexOf(`app.use("*", ownerTierGate("${f}"))`);
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(src.search(/\napp\.(get|on|post|put|patch|delete)\(/));
  });
});

test("a company list is not changed while the editor's own companies cannot be read", async () => {
  const perms = ["users.manage"];
  expect(await send("users", "PUT", `/${CLERK}/companies`, { companies: [1] }, perms, true)).toBe(503);
  expect(await send("users", "PATCH", `/${CLERK}`, { company_ids: [1] }, perms, true)).toBe(503);
  expect(await send("users", "POST", "/invite", { email: "a@example.com" }, perms, true)).toBe(503);
  expect(await send("users", "PATCH", `/${CLERK}`, { name: "zz" }, perms, true)).toBe(200);
});

describe("company access is given and taken only for companies the giver holds", () => {
  const set = async (mine: number[] | undefined, want: number[]) => {
    const vars: Record<string, unknown> = { allowedCompanyIds: mine };
    return setUserCompanies({ env, get: (k: string) => vars[k] } as unknown as Parameters<typeof setUserCompanies>[0], CLERK, want);
  };
  beforeEach(async () => {
    await env.DB.exec(`CREATE TABLE IF NOT EXISTS user_companies (user_id INTEGER, company_id INTEGER)`);
    await env.DB.exec(`DELETE FROM user_companies WHERE user_id = ${CLERK}`);
    await env.DB.exec(`INSERT INTO user_companies (user_id, company_id) VALUES (${CLERK}, 1), (${CLERK}, 2)`);
  });

  test("clearing the list keeps the other company", async () => expect(await set([1], [])).toEqual([2]));
  test("another company is not added or removed", async () => expect(await set([1], [1, 3])).toEqual([1, 2]));
  test("a giver with both replaces both", async () => expect(await set([1, 2], [2])).toEqual([2]));
  test("a giver with none changes nothing", async () => expect(await set([], [])).toEqual([1, 2]));
});
