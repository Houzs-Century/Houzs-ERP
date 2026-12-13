import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import { getUserBySession, hashPassword } from "../src/services/auth";
import { audit } from "../src/services/audit";

async function seedUser(email: string, name: string, perms: string[]): Promise<number> {
  const role = await env.DB.prepare(
    `INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'test', ?, 0)`,
  )
    .bind(`role ${email}`, JSON.stringify(perms))
    .run();
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, role_id, status, joined_at, password_hash) VALUES (?, ?, ?, 'active', datetime('now'), ?)`,
  )
    .bind(email, name, role.meta.last_row_id as number, await hashPassword("Correct-Horse-42!"))
    .run();
  return user.meta.last_row_id as number;
}

async function session(userId: number, token: string, impersonator: number | null): Promise<string> {
  await env.DB.prepare(
    `INSERT INTO sessions (token, user_id, expires_at, impersonator_user_id) VALUES (?, ?, datetime('now', '+1 day'), ?)`,
  )
    .bind(token, userId, impersonator)
    .run();
  return `Bearer ${token}`;
}

let ownerId: number;
let staffId: number;

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM audit_events`);
  await env.DB.exec(`DELETE FROM sessions`);
  await env.DB.exec(`DELETE FROM user_brands`);
  await env.DB.exec(`DELETE FROM users`);
  await env.DB.exec(`DELETE FROM roles WHERE is_system = 0`);
  ownerId = await seedUser("owner-ro@test.local", "Owner Lim", ["*"]);
  staffId = await seedUser("staff-ro@test.local", "Siti", ["*"]);
});

describe("audit trail: who really acted (owner 2026-12-13)", () => {
  test("a login-as session reads back with the owner behind it, and an ordinary one without", async () => {
    await session(staffId, `ro-imp-${staffId}`, ownerId);
    await session(staffId, `ro-plain-${staffId}`, null);
    const imp = await getUserBySession(env as never, `ro-imp-${staffId}`);
    expect(imp?.id).toBe(staffId);
    expect(imp?.impersonator).toEqual({ id: ownerId, email: "owner-ro@test.local", name: "Owner Lim" });
    const plain = await getUserBySession(env as never, `ro-plain-${staffId}`);
    expect(plain?.id).toBe(staffId);
    expect(plain?.impersonator).toBeNull();
  });

  test("an audited change in a login-as session names both people", async () => {
    await session(staffId, `ro-imp2-${staffId}`, ownerId);
    const user = await getUserBySession(env as never, `ro-imp2-${staffId}`);
    const c = { env, get: (k: string) => (k === "user" ? user : undefined), req: { header: () => undefined } };
    await audit(c as never, { action: "role.update", entityType: "role", entityId: 3, summary: "x" });
    const row = await env.DB.prepare(
      `SELECT actor_id, actor_email, impersonator_id, impersonator_email, created_at FROM audit_events WHERE action = 'role.update'`,
    ).first<{ actor_id: number; actor_email: string; impersonator_id: number; impersonator_email: string; created_at: string }>();
    expect(row).toMatchObject({ actor_id: staffId, actor_email: "staff-ro@test.local", impersonator_id: ownerId, impersonator_email: "owner-ro@test.local" });
    expect(row?.created_at).toBeTruthy();
  });

  test("a successful sign-in writes one auth.login row", async () => {
    const res = await SELF.fetch("https://test.local/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.9.8.7" },
      body: JSON.stringify({ email: "staff-ro@test.local", password: "Correct-Horse-42!" }),
    });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare(
      `SELECT actor_id, actor_email, ip, summary FROM audit_events WHERE action = 'auth.login'`,
    ).first<{ actor_id: number; actor_email: string; ip: string; summary: string }>();
    expect(row).toEqual({ actor_id: staffId, actor_email: "staff-ro@test.local", ip: "10.9.8.7", summary: "Signed in (password)" });
  });
});
