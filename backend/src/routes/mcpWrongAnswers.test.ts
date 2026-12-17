import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import mcpWrongAnswers from "./mcpWrongAnswers";
import { MCP_ADMIN_PERMISSION, purgeOldQuestions } from "../services/mcp-store";

type Seen = { sql: string; args: unknown[] };
const ROW = { id: "fb_1", created_at: "2026-12-16T03:00:00Z", staff_id: 9, kind: "number", metric_id: "erp.sales.amount_rm", question_redacted: "sales this month", mcp_value: "5000", staff_value: "5200", status: "filed", hub_ticket_code: "IT-0001", user_name: "ZZTEST Staff", user_email: "zztest@houzs.test" };

type Co = { companies: { id: number; code: string; name: string }[]; allowed: number[] };

function appAs(user: Record<string, unknown>, sessionOrigin: string | undefined, seen: Seen[], co?: Co) {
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
    if (co) {
      (c as unknown as { set(k: string, v: unknown): void }).set("companies", co.companies);
      (c as unknown as { set(k: string, v: unknown): void }).set("allowedCompanyIds", co.allowed);
    }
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

  it("the admin's everyone view keeps to the companies they are granted", async () => {
    const companies = [{ id: 1, code: "HOUZS", name: "ZZTEST Houzs" }, { id: 2, code: "2990", name: "ZZTEST 2990" }];
    const seen: Seen[] = [];
    await appAs(admin, undefined, seen, { companies, allowed: [2] })();
    expect(seen[0].sql).toMatch(/WHERE f\.company_code IN \(\?\)/);
    expect(seen[0].args).toEqual(["2990"]);
    const none: Seen[] = [];
    const body = (await (await appAs(admin, undefined, none, { companies, allowed: [] })()).json()) as { rows: unknown[] };
    expect(body.rows).toEqual([]);
    expect(none).toEqual([]);
    const own: Seen[] = [];
    await appAs(staff, undefined, own, { companies, allowed: [2] })();
    expect(own[0].args).toEqual([9]);
  });
});

describe("the 180-day purge", () => {
  it("clears the question and both values on old wrong-answer reports too", async () => {
    const seen: Seen[] = [];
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
            return { results: [{ id: "x" }] };
          },
        };
        return st;
      },
    };
    const n = await purgeOldQuestions(db as unknown as Parameters<typeof purgeOldQuestions>[0], 180, Date.parse("2026-12-17T00:00:00Z"));
    expect(n).toBe(2);
    expect(seen[1].sql).toMatch(/UPDATE mcp_feedback SET question_redacted = NULL, mcp_value = NULL, staff_value = NULL/);
    expect(seen[1].args[0]).toBe("2026-06-20T00:00:00.000Z");
  });
});
