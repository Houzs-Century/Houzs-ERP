import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { storedTokenPair } from "../src/services/storedToken";
import authRoutes from "../src/routes/auth";
import {
  AUTHZ_ENVELOPE_VERSION,
  deleteSession,
  getUserBySession,
  type AuthUser,
} from "../src/services/auth";
import type { Env } from "../src/types";

let roleId = 0;
let userId = 0;
let managerUserId = 0;
let positionId = 0;
let departmentId = 0;
let token = "";

async function seedSession(): Promise<void> {
  token = `session-revocation-${crypto.randomUUID()}`;
  const role = await env.DB.prepare(
    `INSERT INTO roles (name, description, permissions, scope_to_pic)
     VALUES (?, 'session revocation test', ?, 0)`,
  )
    .bind(`session-role-${crypto.randomUUID()}`, JSON.stringify(["*"]))
    .run();
  roleId = Number(role.meta.last_row_id);

  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, password_hash, role_id, status, joined_at)
     VALUES (?, 'Session Test', 'unused', ?, 'active', datetime('now'))`,
  )
    .bind(`session-${crypto.randomUUID()}@test.local`, roleId)
    .run();
  userId = Number(user.meta.last_row_id);

  await env.DB.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`,
  )
    .bind(token, userId, new Date(Date.now() + 3_600_000).toISOString())
    .run();
}

async function readBefore(testEnv: Env = env as unknown as Env): Promise<AuthUser> {
  const user = await getUserBySession(testEnv, token);
  expect(user?.id).toBe(userId);
  return user!;
}

beforeEach(async () => {
  await seedSession();
});

afterEach(async () => {
  if (userId || managerUserId) {
    await env.DB.prepare(`DELETE FROM user_brands WHERE user_id IN (?, ?)`)
      .bind(userId || -1, managerUserId || -1)
      .run();
  }
  if (token) {
    await env.DB.prepare(`DELETE FROM sessions WHERE token IN (?, ?)`).bind(...(await storedTokenPair(token))).run();
  }
  if (userId) {
    await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(userId).run();
  }
  if (managerUserId) {
    await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(managerUserId).run();
  }
  if (positionId) {
    await env.DB.prepare(`DELETE FROM positions WHERE id = ?`).bind(positionId).run();
  }
  if (departmentId) {
    await env.DB.prepare(`DELETE FROM departments WHERE id = ?`).bind(departmentId).run();
  }
  if (roleId) {
    await env.DB.prepare(`DELETE FROM roles WHERE id = ?`).bind(roleId).run();
  }
  roleId = 0;
  userId = 0;
  managerUserId = 0;
  positionId = 0;
  departmentId = 0;
  token = "";
});

describe("authoritative session revocation on the next request", () => {
  test("a disabled user is rejected right after being active", async () => {
    await readBefore();
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`)
      .bind(userId)
      .run();

    expect(await getUserBySession(env as unknown as Env, token)).toBeNull();
  });

  test("a completed user deletion ends the session", async () => {
    await readBefore();
    await env.DB.prepare(`DELETE FROM sessions WHERE token IN (?, ?)`).bind(...(await storedTokenPair(token))).run();
    await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(userId).run();

    expect(await getUserBySession(env as unknown as Env, token)).toBeNull();
    userId = 0;
  });

  test("logout invalidates the next request ", async () => {
    await readBefore();
    const response = await authRoutes.request(
      "/logout",
      { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      env as unknown as Env,
    );

    expect(response.status).toBe(200);
    expect(await getUserBySession(env as unknown as Env, token)).toBeNull();
  });

  test("expiry is authoritative and removes the expired session", async () => {
    await readBefore();
    await env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE token IN (?, ?)`)
      .bind(new Date(Date.now() - 60_000).toISOString(), ...(await storedTokenPair(token)))
      .run();

    expect(await getUserBySession(env as unknown as Env, token)).toBeNull();
    const row = await env.DB.prepare(`SELECT token FROM sessions WHERE token IN (?, ?)`).bind(...(await storedTokenPair(token)))
      .first();
    expect(row).toBeNull();
  });

  test("a KV failure cannot keep a deleted session authenticated", async () => {
    await readBefore();
    const down = async () => {
      throw new Error("injected KV failure");
    };
    const failingEnv = {
      DB: env.DB,
      SESSION_CACHE: { get: down, put: down, delete: down } as unknown as KVNamespace,
    } as unknown as Env;

    await deleteSession(failingEnv, token);
    expect(await getUserBySession(failingEnv, token)).toBeNull();
  });

  test("role permissions and scope changes reach the next request", async () => {
    const before = await readBefore();
    expect(before.permissions_set.has("*")).toBe(true);
    expect(before.scope_to_pic).toBe(false);

    await env.DB.prepare(
      `UPDATE roles SET permissions = ?, scope_to_pic = 1 WHERE id = ?`,
    )
      .bind(JSON.stringify([]), roleId)
      .run();

    const after = await getUserBySession(env as unknown as Env, token);
    expect(after?.permissions).toEqual([]);
    expect(after?.permissions_set.has("*")).toBe(false);
    expect(after?.scope_to_pic).toBe(true);
  });

  test("ticking or unticking Can open projects reaches the next request (owner 2026-12-10)", async () => {
    const before = await readBefore();
    expect(before.can_create_projects).toBe(false);

    await env.DB.prepare(`UPDATE users SET can_create_projects = 1 WHERE id = ?`)
      .bind(userId)
      .run();
    expect((await getUserBySession(env as unknown as Env, token))?.can_create_projects).toBe(true);

    await env.DB.prepare(`UPDATE users SET can_create_projects = 0 WHERE id = ?`)
      .bind(userId)
      .run();
    expect((await getUserBySession(env as unknown as Env, token))?.can_create_projects).toBe(false);
  });

  test("ticking or unticking the other-salespersons view reaches the next request (2990-0089)", async () => {
    const before = await readBefore();
    expect(before.can_view_other_sales).toBe(false);

    await env.DB.prepare(`UPDATE users SET can_view_other_sales = 1 WHERE id = ?`)
      .bind(userId)
      .run();
    expect((await getUserBySession(env as unknown as Env, token))?.can_view_other_sales).toBe(true);

    await env.DB.prepare(`UPDATE users SET can_view_other_sales = 0 WHERE id = ?`)
      .bind(userId)
      .run();
    expect((await getUserBySession(env as unknown as Env, token))?.can_view_other_sales).toBe(false);
  });

  test("position and department renames reach the next request", async () => {
    const department = await env.DB.prepare(
      `INSERT INTO departments (name) VALUES (?)`,
    )
      .bind(`Warehouse-${crypto.randomUUID()}`)
      .run();
    departmentId = Number(department.meta.last_row_id);
    const position = await env.DB.prepare(
      `INSERT INTO positions (department_id, slug, name) VALUES (?, ?, 'Storekeeper')`,
    )
      .bind(departmentId, `storekeeper-${crypto.randomUUID()}`)
      .run();
    positionId = Number(position.meta.last_row_id);
    await env.DB.prepare(
      `UPDATE users SET position_id = ?, department_id = ? WHERE id = ?`,
    )
      .bind(positionId, departmentId, userId)
      .run();

    const before = await readBefore();
    expect(before.position_name).toBe("Storekeeper");

    const renamedDepartment = `Operations-${crypto.randomUUID()}`;
    await env.DB.prepare(`UPDATE positions SET name = 'Operations Manager' WHERE id = ?`)
      .bind(positionId)
      .run();
    await env.DB.prepare(`UPDATE departments SET name = ? WHERE id = ?`)
      .bind(renamedDepartment, departmentId)
      .run();

    const after = await getUserBySession(env as unknown as Env, token);
    expect(after?.position_name).toBe("Operations Manager");
    expect(after?.department_name).toBe(renamedDepartment);
  });

  test("email, name, and email alias changes reach the next request", async () => {
    const oldAlias = `old-${crypto.randomUUID()}@test.local`;
    await env.DB.prepare(`UPDATE users SET email_alias = ? WHERE id = ?`)
      .bind(oldAlias, userId)
      .run();
    const before = await readBefore();
    expect(before.email_alias).toBe(oldAlias);

    const newEmail = `renamed-${crypto.randomUUID()}@test.local`;
    const newAlias = `new-${crypto.randomUUID()}@test.local`;
    await env.DB.prepare(
      `UPDATE users SET email = ?, email_alias = ?, name = 'Renamed Session User' WHERE id = ?`,
    )
      .bind(newEmail, newAlias, userId)
      .run();

    const changed = await getUserBySession(env as unknown as Env, token);
    expect(changed?.email).toBe(newEmail);
    expect(changed?.email_alias).toBe(newAlias);
    expect(changed?.name).toBe("Renamed Session User");

    await env.DB.prepare(`UPDATE users SET email_alias = NULL WHERE id = ?`)
      .bind(userId)
      .run();
    const removed = await getUserBySession(env as unknown as Env, token);
    expect(removed?.email_alias).toBeNull();
  });

  test("HC-0305: the envelope carries scm_finance_configured and the current version", async () => {
    const user = await readBefore();
    expect(typeof user.scm_finance_configured).toBe("boolean");
    expect(JSON.parse(user.authz_fingerprint!).version).toBe(AUTHZ_ENVELOPE_VERSION);
  });
});
