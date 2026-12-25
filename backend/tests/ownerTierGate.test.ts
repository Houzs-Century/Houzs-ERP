import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, test } from "vitest";
import type { Env } from "../src/types";
import type { AuthUser } from "../src/services/auth";
import { ownerTierGate } from "../src/routes/lib/owner-tier-gate";
import users, { setUserCompanies } from "../src/routes/users";
import fullAccessGranter from "../src/routes/fullAccessGranter";
import inviteLinks from "../src/routes/userInviteLinks";
import roles from "../src/routes/roles";
import positions from "../src/routes/positions";
import positionPolicy from "../src/routes/position-policy";

const FULL_ROLE = 9101, PLAIN_ROLE = 9102, FULL_TITLE = 9101, NAMED_TITLE = 9102, PLAIN_TITLE = 9103, LOWERED_TITLE = 9104;
const OWNER = 9101, BY_TITLE = 9102, CLERK = 9103, GRANTER = 9104, GONE = 9105;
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

async function send(resource: Resource, method: string, path: string, body: unknown, permissions = ["users.manage", "roles.manage"], unread = false, as: { id: number; impersonator?: { id: number } } = { id: permissions.includes("*") ? GRANTER : CLERK }) {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", { ...as, permissions_set: new Set(permissions) } as unknown as AuthUser);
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
  for (const [id, n] of [[FULL_TITLE, "zz boss"], [NAMED_TITLE, "Super Admin"], [PLAIN_TITLE, "zz clerk"], [LOWERED_TITLE, "Owner"]] as const) await run(`INSERT OR IGNORE INTO positions (id, slug, name) VALUES (?, ?, ?)`, id, `zz-${id}`, n);
  await run(`INSERT OR IGNORE INTO position_policy (position_id, cohort, can_move_money, can_write_config, is_fleet, duty) VALUES (?, 'god', 1, 1, 0, 'management')`, FULL_TITLE);
  await run(`INSERT OR IGNORE INTO position_policy (position_id, cohort, can_move_money, can_write_config, is_fleet, duty) VALUES (?, 'full', 0, 0, 0, 'management')`, LOWERED_TITLE);
  for (const [id, role, title] of [[OWNER, FULL_ROLE, null], [BY_TITLE, PLAIN_ROLE, FULL_TITLE], [CLERK, PLAIN_ROLE, PLAIN_TITLE]] as const) await run(`INSERT OR IGNORE INTO users (id, name, email, role_id, position_id, status) VALUES (?, 'zz', ?, ?, ?, 'active')`, id, `zz${id}@example.com`, role, title);
  await run(`INSERT OR IGNORE INTO users (id, name, email, role_id, status) VALUES (?, 'zz', ?, ?, 'active')`, GRANTER, `zz${GRANTER}@example.com`, FULL_ROLE);
  await run(`INSERT OR IGNORE INTO users (id, name, email, role_id, status) VALUES (?, 'zz', ?, ?, 'disabled')`, GONE, `zz${GONE}@example.com`, FULL_ROLE);
  await run(`UPDATE users SET can_grant_full_access = CASE WHEN id = ? THEN 1 ELSE 0 END, status = CASE WHEN id = ? THEN 'disabled' ELSE 'active' END`, GRANTER, GONE);
  await run(`DELETE FROM audit_events WHERE action LIKE 'user.full_access_granter.%'`);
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

const HOLDER = [["*"], false, { id: OWNER }] as const;
const holder = (resource: Resource, method: string, path: string, body: unknown) => send(resource, method, path, body, [...HOLDER[0]], HOLDER[1], HOLDER[2]);

describe("full access is given only by someone ticked to give it", () => {
  test.each<[Resource, string, string, unknown]>([
    ["users", "PATCH", `/${CLERK}`, { role_id: FULL_ROLE }],
    ["users", "PATCH", `/${CLERK}`, { position_id: FULL_TITLE }],
    ["users", "PATCH", `/${CLERK}`, { position_id: NAMED_TITLE }],
    ["users", "PATCH", `/${GONE}`, { status: "active" }],
    ["users", "PATCH", `/${GONE}`, { email: "a@example.com" }],
    ["users", "PATCH", `/${BY_TITLE}`, { email: "a@example.com" }],
    ["position-policy", "DELETE", `/${LOWERED_TITLE}`, undefined],
    ["users", "POST", `/${GONE}/resend-invite`, undefined],
    ["users", "POST", "/invite", { email: "a@example.com", role_id: FULL_ROLE }],
    ["users", "POST", "/invitations/9101/resend", undefined],
    ["users", "POST", "/invitations/9101/link", undefined],
    ["roles", "POST", "/", { name: "zz", permissions: ["*"] }],
    ["roles", "PATCH", `/${PLAIN_ROLE}`, { permissions: ["projects.read", "*"] }],
    ["positions", "POST", "/", { name: " owner " }],
    ["positions", "PATCH", `/${PLAIN_TITLE}`, { name: "Managing Director" }],
    ["position-policy", "PUT", `/${PLAIN_TITLE}`, { cohort: "god" }],
  ])("a holder who is not ticked cannot: %s %s %s %j", async (resource, method, path, body) => {
    expect(await holder(resource, method, path, body)).toBe(403);
    expect(await send(resource, method, path, body, ["*"])).toBe(200);
    expect(await send(resource, method, path, body, ["*"], false, { id: GRANTER, impersonator: { id: OWNER } })).toBe(403);
    expect(await send(resource, method, path, body, ["users.manage", "roles.manage"], false, { id: GRANTER })).toBe(403);
  });

  test.each<[string, string, unknown]>([
    ["PATCH", "", { password: "zz" }],
    ["PATCH", "", { status: "disabled" }],
    ["PATCH", "", { role_id: PLAIN_ROLE }],
    ["PATCH", "", { position_id: PLAIN_TITLE }],
    ["PATCH", "", { company_ids: [] }],
    ["POST", "/reset-password", undefined],
    ["POST", "/impersonate", undefined],
    ["POST", "/totp/disable", undefined],
    ["PUT", "/companies", { companies: [] }],
    ["DELETE", "", undefined],
  ])("a holder who is not ticked cannot take over a ticked member: %s %s %j", async (method, tail, body) => {
    expect(await holder("users", method, `/${GRANTER}${tail}`, body)).toBe(403);
    expect(await holder("users", method, `/${BY_TITLE}${tail}`, body)).toBe(200);
  });

  test.each<[Resource, string, string, unknown]>([
    ["users", "PATCH", `/${BY_TITLE}`, { name: "zz", role_id: PLAIN_ROLE, position_id: FULL_TITLE, status: "active" }],
    ["users", "PATCH", `/${GRANTER}`, { name: "zz", role_id: FULL_ROLE, status: "active", email: ` ZZ${GRANTER}@example.com ` }],
    ["users", "PATCH", `/${OWNER}`, { role_id: PLAIN_ROLE }],
    ["users", "PATCH", `/${CLERK}`, { role_id: PLAIN_ROLE, position_id: null }],
    ["users", "DELETE", "/invitations/9101", undefined],
    ["roles", "PATCH", `/${FULL_ROLE}`, { name: "zz", permissions: ["*"] }],
    ["roles", "PATCH", `/${PLAIN_ROLE}`, { permissions: ["projects.read"] }],
    ["position-policy", "PUT", `/${FULL_TITLE}`, { cohort: "full" }],
    ["position-policy", "DELETE", `/${FULL_TITLE}`, undefined],
    ["positions", "PATCH", `/${NAMED_TITLE}`, { name: "zz other" }],
    ["users", "PUT", `/${GRANTER}/brands`, { brands: [] }],
    ["users", "PUT", `/${GRANTER}/profile-pic`, undefined],
    ["position-policy", "PUT", `/${PLAIN_TITLE}`, { cohort: "sales" }],
  ])("a holder who is not ticked still does the rest: %s %s %s %j", async (resource, method, path, body) => {
    expect(await holder(resource, method, path, body)).toBe(200);
  });

  test.each<[Resource, string, string, unknown, boolean]>([
    ["roles", "PATCH", `/${FULL_ROLE}`, { permissions: ["projects.read"] }, true],
    ["roles", "DELETE", `/${FULL_ROLE}`, undefined, true],
    ["position-policy", "PUT", `/${FULL_TITLE}`, { cohort: "full" }, true],
    ["position-policy", "PUT", `/${FULL_TITLE}`, { cohort: "god", duty: "sales" }, false],
    ["position-policy", "DELETE", `/${FULL_TITLE}`, undefined, true],
    ["positions", "DELETE", `/${FULL_TITLE}`, undefined, true],
    ["positions", "PATCH", `/${FULL_TITLE}`, { name: "zz other" }, true],
    ["positions", "PATCH", `/${FULL_TITLE}`, { name: "zz boss", level: 2 }, false],
  ])("the role or Title of a ticked member keeps full access unless a ticked person takes it: %s %s %s %j", async (resource, method, path, body, refused) => {
    await env.DB.prepare(`UPDATE users SET position_id = ? WHERE id = ?`).bind(FULL_TITLE, GRANTER).run();
    try {
      expect(await holder(resource, method, path, body)).toBe(refused ? 403 : 200);
      expect(await send(resource, method, path, body, ["*"])).toBe(200);
    } finally {
      await env.DB.prepare(`UPDATE users SET position_id = NULL WHERE id = ?`).bind(GRANTER).run();
    }
  });

  test("a ticked account that is disabled gives nothing", async () => {
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(GRANTER).run();
    expect(await send("roles", "POST", "/", { name: "zz", permissions: ["*"] }, ["*"])).toBe(403);
  });

  test("the email of a ticked member is changed only by a ticked person", async () => {
    expect(await holder("users", "PATCH", `/${GRANTER}`, { email: "a@example.com" })).toBe(403);
  });

  test("a re-invite that names the email of a ticked member is refused", async () => {
    expect(await holder("users", "POST", "/invite", { email: ` ZZ${GRANTER}@Example.com `, role_id: PLAIN_ROLE })).toBe(403);
  });
});

describe("the tick itself", () => {
  const call = async (me: { id: number; impersonator?: { id: number }; permissions?: string[]; origin?: string; companies?: number[] }, target: number | string, body?: unknown) => {
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", async (c, next) => {
      const permissions = me.permissions ?? ["*"];
      c.set("user", { id: me.id, email: "zz@example.com", impersonator: me.impersonator, permissions, permissions_set: new Set(permissions) } as unknown as AuthUser);
      c.set("allowedCompanyIds", me.companies ?? [1, 2]);
      if (me.origin) c.set("sessionOrigin", me.origin);
      await next();
    });
    app.route("/api/users", fullAccessGranter);
    const init = body === undefined ? { method: "GET" } : { method: "PUT", body: JSON.stringify(body) };
    const res = await app.request(`/api/users/${target}/full-access-granter`, init, env);
    return { status: res.status, body: await res.json<Record<string, unknown>>() };
  };
  const ticked = async (id: number) => (await env.DB.prepare(`SELECT can_grant_full_access AS v FROM users WHERE id = ?`).bind(id).first<{ v: number }>())?.v;
  const trail = async () => (await env.DB.prepare(`SELECT action, actor_id, entity_id FROM audit_events WHERE action LIKE 'user.full_access_granter.%' ORDER BY id`).all()).results;

  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM user_companies WHERE user_id IN (?, ?, ?, ?)`).bind(OWNER, BY_TITLE, CLERK, GONE).run();
    for (const id of [OWNER, BY_TITLE, CLERK, GONE]) await env.DB.prepare(`INSERT INTO user_companies (user_id, company_id) VALUES (?, 1)`).bind(id).run();
  });

  test("a ticked person ticks and unticks, the next one can act at once, and both are on the record", async () => {
    expect((await call({ id: OWNER }, BY_TITLE, { ticked: true })).status).toBe(403);
    expect((await call({ id: GRANTER }, OWNER, { ticked: true })).status).toBe(200);
    expect((await call({ id: OWNER }, BY_TITLE, { ticked: true })).status).toBe(200);
    expect((await call({ id: GRANTER }, OWNER, { ticked: true })).status).toBe(200);
    expect((await call({ id: GRANTER }, OWNER, { ticked: false })).status).toBe(200);
    expect((await call({ id: OWNER }, BY_TITLE, { ticked: false })).status).toBe(403);
    expect([await ticked(OWNER), await ticked(BY_TITLE)]).toEqual([0, 1]);
    expect(await trail()).toEqual([
      { action: "user.full_access_granter.tick", actor_id: GRANTER, entity_id: `zz${OWNER}@example.com` },
      { action: "user.full_access_granter.tick", actor_id: OWNER, entity_id: `zz${BY_TITLE}@example.com` },
      { action: "user.full_access_granter.untick", actor_id: GRANTER, entity_id: `zz${OWNER}@example.com` },
    ]);
  });

  test.each<[string, Parameters<typeof call>[0], number, unknown, number]>([
    ["a member without full access", { id: GRANTER }, CLERK, { ticked: true }, 409],
    ["a disabled member", { id: GRANTER }, GONE, { ticked: true }, 409],
    ["yourself, so one is always left", { id: GRANTER }, GRANTER, { ticked: false }, 409],
    ["through log in as", { id: GRANTER, impersonator: { id: OWNER } }, OWNER, { ticked: true }, 403],
    ["through the AI", { id: GRANTER, origin: "mcp" }, OWNER, { ticked: true }, 403],
    ["ticked, but full access is gone", { id: GRANTER, permissions: ["users.manage"] }, OWNER, { ticked: true }, 403],
    ["a member of another company", { id: GRANTER, companies: [2] }, OWNER, { ticked: true }, 403],
    ["a value that is not true or false", { id: GRANTER }, OWNER, { ticked: 1 }, 400],
    ["a member who does not exist", { id: GRANTER }, 999999, { ticked: true }, 404],
  ])("refused: %s", async (_why, me, target, body, status) => {
    const before = await ticked(target);
    expect((await call(me, target, body)).status).toBe(status);
    expect(await ticked(target)).toBe(before);
    expect(await trail()).toEqual([]);
  });

  test("the page is told who is ticked and whether this viewer may change it", async () => {
    expect((await call({ id: GRANTER }, OWNER)).body).toEqual({ ticked: false, hasFullAccess: true, canChange: true });
    expect((await call({ id: OWNER }, GRANTER)).body).toEqual({ ticked: true, hasFullAccess: true, canChange: false });
    expect((await call({ id: GRANTER }, GRANTER)).body).toEqual({ ticked: true, hasFullAccess: true, canChange: false });
    expect((await call({ id: GRANTER }, CLERK)).body).toEqual({ ticked: false, hasFullAccess: false, canChange: true });
  });
});
