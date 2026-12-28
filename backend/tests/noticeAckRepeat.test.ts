import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, test } from "vitest";
import announcementRoutes from "../src/routes/announcements";

const USER = { id: 515, name: "ZZTEST Mei", department_id: null, position_id: null, permissions: [] as string[], permissions_set: new Set<string>() };
const app = new Hono();
app.use("*", async (c: never, next: never) => {
  (c as { set: (k: string, v: unknown) => void }).set("user", USER);
  await (next as unknown as () => Promise<void>)();
});
app.route("/api/announcements", announcementRoutes);

const PAST = new Date(Date.now() - 86_400_000).toISOString();
const FIRST = "2026-12-01T00:00:00.000Z";
const ack = async (id: string) =>
  (await (await app.request(`/api/announcements/${id}/ack`, { method: "POST" }, env as never)).json()) as { acked?: boolean };
const ackedAt = async (id: string) =>
  (await env.DB.prepare("SELECT acked_at FROM announcement_acks WHERE announcement_id = ? AND user_id = 515").bind(id).first<{ acked_at: string }>())?.acked_at ?? null;

describe("opening a machine notice again", () => {
  beforeAll(async () => {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS announcements (
         id TEXT PRIMARY KEY, title TEXT, body TEXT, body_html TEXT, is_active INTEGER,
         expires_at TEXT, reminded_at TEXT, created_by INTEGER, created_at TEXT,
         updated_at TEXT, translations TEXT, attachments TEXT, media_layout TEXT,
         target_type TEXT, target_dept_ids TEXT, target_position_ids TEXT,
         target_user_ids TEXT, target_company_ids TEXT, category TEXT,
         source TEXT, company_id INTEGER, require_ack INTEGER, scheduled_at TEXT,
         target_divisions TEXT, excluded_user_ids TEXT, escalated_at TEXT,
         approval_status TEXT, submitted_by INTEGER, submitted_at TEXT, reviewed_by INTEGER,
         reviewed_at TEXT, reject_reason TEXT, ref_no TEXT, doc_type TEXT)`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS announcement_acks (
         announcement_id TEXT, user_id INTEGER, acked_at TEXT, company_id INTEGER,
         PRIMARY KEY (announcement_id, user_id))`,
    ).run();
    const add = (id: string, source: string | null) => env.DB.prepare(
      `INSERT INTO announcements (id, title, body, is_active, expires_at, created_at, target_type, target_user_ids, category, source)
       VALUES (?, 't', 'b', 1, ?, ?, 'USER_IDS', '[515]', 'GENERAL', ?)`,
    ).bind(id, PAST, FIRST, source).run();
    await add("zz-ask", "so_amendment");
    await add("zz-post", null);
    await env.DB.prepare("INSERT INTO announcement_acks (announcement_id, user_id, acked_at) VALUES ('zz-ask', 515, ?)").bind(FIRST).run();
  });

  test("an expired approval notice is still recorded, with the latest time", async () => {
    expect((await ack("zz-ask")).acked).toBe(true);
    expect((await ackedAt("zz-ask"))! > FIRST).toBe(true);
  });

  test("an expired human post is not", async () => {
    expect((await ack("zz-post")).acked).toBe(false);
    expect(await ackedAt("zz-post")).toBeNull();
  });
});
