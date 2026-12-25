// The tables a personal notice needs that the D1 test schema does not carry.
import { env } from "cloudflare:test";

export async function createNoticeTables(): Promise<void> {
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS user_companies (user_id INTEGER, company_id INTEGER)",
    "CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, title TEXT, body TEXT, is_active INTEGER, expires_at TEXT, created_by INTEGER, created_at TEXT, translations TEXT, attachments TEXT, target_type TEXT, target_dept_ids TEXT, target_position_ids TEXT, target_user_ids TEXT, category TEXT, source TEXT)",
    "CREATE TABLE IF NOT EXISTS announcement_acks (announcement_id TEXT, user_id INTEGER)",
  ]) {
    await env.DB.prepare(sql).run();
  }
}

export async function seedPerson(id: number, roleId: number, managerId: number | null = null): Promise<void> {
  await env.DB.prepare("INSERT INTO users (id, email, name, role_id, status, manager_id) VALUES (?, ?, ?, ?, 'active', ?)")
    .bind(id, `p${id}@test.local`, `Person ${id}`, roleId, managerId)
    .run();
}

export async function seedRole(id: number, permissions: string[]): Promise<void> {
  await env.DB.prepare("INSERT INTO roles (id, name, permissions) VALUES (?, ?, ?)")
    .bind(id, `notice-role-${id}`, JSON.stringify(permissions))
    .run();
}

export async function notices(): Promise<Array<{ title: string; body: string; source: string; to: number[] }>> {
  const rows = await env.DB.prepare("SELECT title, body, source, target_user_ids FROM announcements ORDER BY rowid")
    .all<{ title: string; body: string; source: string; target_user_ids: string }>();
  return rows.results.map((r) => ({ title: r.title, body: r.body, source: r.source, to: JSON.parse(r.target_user_ids) as number[] }));
}
