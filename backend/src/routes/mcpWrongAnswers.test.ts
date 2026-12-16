import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import mcpWrongAnswers from "./mcpWrongAnswers";
import { MCP_ADMIN_PERMISSION } from "../services/mcp-store";

type Seen = { sql: string; args: unknown[] };
const ROW = { id: "fb_1", created_at: "2026-12-16T03:00:00Z", staff_id: 9, kind: "number", metric_id: "erp.sales.amount_rm", question_redacted: "sales this month", mcp_value: "5000", staff_value: "5200", status: "filed", hub_ticket_code: "IT-0001", user_name: "ZZTEST Staff", user_email: "zztest@houzs.test" };

function appAs(user: Record<string, unknown>, sessionOrigin: string | undefined, seen: Seen[]) {
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const st = {
        bind(...a: unknown[]) {
          args = a;
          return st;
        },
        all: async () => {
          seen.push({ sql, args });
          return { results: [ROW] };
        },
      };
      return st;
    },
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
    (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", sessionOrigin);
    await next();
  });
  app.route("/", mcpWrongAnswers);
  return () => app.request("/", { method: "GET" }, { DB: db });
}

const staff = { id: 9, name: "ZZTEST Staff", email: "zztest@houzs.test", permissions: [], permissions_set: new Set<string>() };
const admin = { ...staff, id: 1, permissions: [MCP_ADMIN_PERMISSION], permissions_set: new Set<string>([MCP_ADMIN_PERMISSION]) };

describe("Activity > Wrong answers", () => {
  it("staff read only their own reports", async () => {
    const seen: Seen[] = [];
    const res = await appAs(staff, undefined, seen)();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { everyone: boolean; rows: Record<string, unknown>[] };
    expect(body.everyone).toBe(false);
    expect(body.rows[0]).toMatchObject({ id: "fb_1", name: "ZZTEST Staff", question: "sales this month", mcpValue: "5000", staffValue: "5200", ticket: "IT-0001" });
    expect(seen[0].sql).toMatch(/WHERE f\.staff_id = \?/);
    expect(seen[0].args).toEqual([9]);
  });

  it("the AI Connector admin reads everyone's", async () => {
    const seen: Seen[] = [];
    const body = (await (await appAs(admin, undefined, seen)()).json()) as { everyone: boolean };
    expect(body.everyone).toBe(true);
    expect(seen[0].sql).not.toMatch(/WHERE/);
  });

  it("an AI token or a view-as session reads nothing", async () => {
    const seen: Seen[] = [];
    expect((await appAs(staff, "mcp", seen)()).status).toBe(403);
    expect((await appAs({ ...admin, impersonator: { id: 2 } }, undefined, seen)()).status).toBe(403);
    expect(seen).toEqual([]);
  });
});
