import { env } from "cloudflare:test";
import { beforeAll, describe, expect, test } from "vitest";
import { __resetCompanyContextCacheForTest } from "../src/middleware/companyContext";
import { app } from "../src/index";
import type { Env } from "../src/types";


const liveEnv = env as unknown as Env;
const HOUZS = 1;
const OTHER = 2;
const ids: Record<string, number> = {};

async function role(perms: string[]): Promise<number> {
  const r = await env.DB.prepare(`INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'names', ?, 0)`)
    .bind(`names-${crypto.randomUUID()}`, JSON.stringify(perms))
    .run();
  return Number(r.meta.last_row_id);
}

async function user(key: string, roleId: number, companies: number[], status = "active"): Promise<void> {
  const r = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, status, department_id, phone, joined_at)
     VALUES (?, ?, 'unused', ?, ?, 70, '0100000000', datetime('now'))`,
  )
    .bind(`names-${key}@login.test`, `Names ${key}`, roleId, status)
    .run();
  ids[key] = Number(r.meta.last_row_id);
  for (const c of companies) {
    await env.DB.prepare(`INSERT INTO user_companies (user_id, company_id) VALUES (?, ?)`).bind(ids[key], c).run();
  }
}

async function read(path: string, key: string) {
  const token = `names-${crypto.randomUUID()}`;
  await env.DB.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`)
    .bind(token, ids[key], new Date(Date.now() + 3_600_000).toISOString())
    .run();
  __resetCompanyContextCacheForTest();
  const res = await app.request(path, { headers: { Authorization: `Bearer ${token}`, "X-Company-Id": String(HOUZS) } }, liveEnv);
  return { status: res.status, body: (await res.json()) as { people?: Array<Record<string, unknown>> } };
}

beforeAll(async () => {
  for (const statement of [
    `CREATE TABLE IF NOT EXISTS companies (id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS user_companies (user_id INTEGER NOT NULL, company_id INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS departments (id INTEGER PRIMARY KEY, name TEXT)`,
    `INSERT OR REPLACE INTO companies (id, code, name, is_active) VALUES (${HOUZS}, 'HOUZS', 'Houzs', 1), (${OTHER}, '2990', 'Other', 1)`,
    `INSERT OR REPLACE INTO departments (id, name) VALUES (70, 'Names Operations')`,
  ]) {
    await env.DB.prepare(statement).run();
  }
  const worker = await role(["dashboard.read"]);
  await user("caller", worker, [HOUZS]);
  await user("projects", await role(["projects.read", "projects.write"]), [HOUZS]);
  await user("here", worker, [HOUZS]);
  await user("elsewhere", worker, [OTHER]);
  await user("gone", worker, [HOUZS], "disabled");
  await user("nobody", worker, []);
});

for (const [path, key] of [
  ["/api/assr/people", "caller"],
  ["/api/projects/people", "projects"],
] as const) {
  describe(path, () => {
    test("lists colleagues of the company with name and department only; someone who left cannot be chosen", async () => {
      const { status, body } = await read(path, key);
      expect(status).toBe(200);
      const mine = (body.people ?? []).filter((p) => String(p.name).startsWith("Names "));
      expect(mine.map((p) => p.name)).toEqual(expect.arrayContaining(["Names caller", "Names here"]));
      expect(mine.find((p) => p.id === ids.gone)).toMatchObject({ name: "Names gone", selectable: false });
      for (const absent of ["Names elsewhere", "Names nobody"]) {
        expect(mine.map((p) => p.name)).not.toContain(absent);
      }
      expect(mine.find((p) => p.id === ids.here)).toEqual({ id: ids.here, name: "Names here", department_name: "Names Operations", selectable: true });
    });
  });
}

test("a person with no company cannot read the service case names", async () => {
  expect((await read("/api/assr/people", "nobody")).status).toBe(403);
});

test("a person without the projects page cannot read the project names", async () => {
  expect((await read("/api/projects/people", "caller")).status).toBe(403);
});

test("the member records stay closed to them", async () => {
  expect((await read("/api/users", "caller")).status).toBe(403);
});
