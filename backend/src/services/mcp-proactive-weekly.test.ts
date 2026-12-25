import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { composeReport, gatherStats, lastWeek, reportFor, runWeeklyReport, weekOf, weeklyDue, type WeeklyStats } from "./mcp-proactive-weekly";
import { alertsRoutes, ALERTS_RUN_HEADER } from "../routes/mcpAdmin-alerts";

type Row = Record<string, unknown>;

function fakeDb(answer: (sql: string) => { first?: Row | null; all?: Row[] }) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const st = {
        bind(...a: unknown[]) {
          args = a;
          return st;
        },
        async first() {
          calls.push({ sql, args });
          return answer(sql).first ?? null;
        },
        async all() {
          calls.push({ sql, args });
          return { results: answer(sql).all ?? [] };
        },
        async run() {
          calls.push({ sql, args });
          return {};
        },
      };
      return st;
    },
  };
  return { db: db as unknown as Env["DB"], calls };
}

const RUN_KEY = "k".repeat(20);

const STATS: WeeklyStats = {
  questions: 40,
  people: 3,
  failed: 2,
  unanswered: 5,
  proposed: 4,
  changesDone: 3,
  alertsSent: 9,
  alertPeople: 2,
  topTools: [{ tool: "sales_summary", n: 12 }],
  unansweredByTool: [{ tool: "how_to", n: 5 }],
  topPeople: [{ name: "ZZTEST Person", n: 30 }],
};

describe("the week (Malaysia time)", () => {
  it("is the last full Monday-to-Sunday week", () => {
    const w = lastWeek(Date.parse("2026-12-14T02:00:00Z"));
    expect(w).toMatchObject({ id: "2026-12-07", fromDay: "2026-12-07", toDay: "2026-12-13", from: "2026-12-06T16:00:00.000Z", to: "2026-12-13T16:00:00.000Z" });
    expect(lastWeek(Date.parse("2026-12-13T15:59:00Z")).id).toBe("2026-11-30");
  });

  it("accepts only a real Monday of a finished week", () => {
    const now = Date.parse("2026-12-17T02:00:00Z");
    expect(weekOf("2026-12-07", now)?.id).toBe("2026-12-07");
    expect(weekOf("2026-12-14", now)).toBeNull();
    expect(weekOf("2026-12-08", now)).toBeNull();
    expect(weekOf("2026-02-30", now)).toBeNull();
    expect(weekOf(7, now)).toBeNull();
  });

  it("is due on Monday from 09:00", () => {
    expect(weeklyDue(Date.parse("2026-12-14T00:59:00Z"))).toBe(false);
    expect(weeklyDue(Date.parse("2026-12-14T01:00:00Z"))).toBe(true);
    expect(weeklyDue(Date.parse("2026-12-15T01:00:00Z"))).toBe(false);
  });
});

describe("the text", () => {
  it("staff see numbers only; the admin also sees tools, people and gaps by tool", () => {
    const t = composeReport({ fromDay: "2026-12-07", toDay: "2026-12-13" }, STATS);
    expect(t.staff).toContain("Questions asked: 40 (3 people)");
    expect(t.staff).toContain("Alerts sent to the person responsible: 9");
    expect(t.staff).not.toContain("ZZTEST Person");
    expect(t.staff).not.toContain("sales_summary");
    expect(t.admin).toContain("Most active people: ZZTEST Person 30 times");
    expect(t.admin).toContain("- how_to: 5");
    expect(reportFor({ id: "w", createdAt: "c", textAdmin: "A", textStaff: "S" }, false)).toEqual({ weekStart: "w", createdAt: "c", full: false, text: "S" });
  });
});

describe("gathering and storing", () => {
  it("never selects the question text and leaves out the leak check, the brief runs and rate-limited calls", async () => {
    const { db, calls } = fakeDb(() => ({ all: [] }));
    await gatherStats(db, lastWeek(Date.parse("2026-12-14T02:00:00Z")));
    const sql = calls.map((c) => c.sql).join("\n");
    expect(sql).not.toMatch(/\btarget\b/);
    expect(calls[0].args).toContain("mcpc_leak_check");
    expect(calls[0].args).toContain("mcpc_brief");
    expect(sql).toContain("<> 429");
  });

  it("keeps the first report of a week", async () => {
    const { db, calls } = fakeDb((sql) => (sql.startsWith("SELECT id FROM mcp_weekly_reports") ? { first: { id: "2026-12-07" } } : {}));
    expect(await runWeeklyReport(db, Date.parse("2026-12-14T02:00:00Z"), null)).toEqual({ ok: true, id: "2026-12-07", created: false, questions: 0 });
    expect(calls.some((c) => c.sql.startsWith("INSERT"))).toBe(false);
    expect((await runWeeklyReport(db, Date.parse("2026-12-14T02:00:00Z"), "2026-12-14")).ok).toBe(false);
  });
});

describe("weekly report routes", () => {
  const app = (admin: boolean | "manage", origin: string | undefined, rows: Row[]) => {
    const { db } = fakeDb(() => ({ all: rows }));
    const a = new Hono<{ Bindings: Env }>();
    a.use("*", async (c, next) => {
      c.set("user", { id: 7, name: "ZZTEST", permissions_set: new Set(admin === true ? ["*"] : admin ? ["ai_connector.manage"] : []), permissions: admin === true ? ["*"] : admin ? ["ai_connector.manage"] : [] } as unknown as AuthUser);
      if (origin) c.set("sessionOrigin", origin);
      await next();
    });
    a.route("/", alertsRoutes);
    return { a, env: { DB: db, MCP_ALERTS_RUN_SECRET: RUN_KEY } as unknown as Env };
  };
  const row = { id: "2026-12-07", created_at: "2026-12-14T01:00:00Z", text_admin: "ADMIN TEXT", text_staff: "STAFF TEXT" };

  it("staff read the numbers, the admin the full text", async () => {
    const staff = app(false, undefined, [row]);
    expect(await (await staff.a.request("/me/weekly-report", {}, staff.env)).json()).toEqual({ full: false, reports: [{ weekStart: "2026-12-07", createdAt: "2026-12-14T01:00:00Z", full: false, text: "STAFF TEXT" }] });
    const manage = app("manage", undefined, [row]);
    expect(((await (await manage.a.request("/me/weekly-report", {}, manage.env)).json()) as { full: boolean }).full).toBe(false);
    const admin = app(true, undefined, [row]);
    const body = (await (await admin.a.request("/me/weekly-report", {}, admin.env)).json()) as { reports: { text: string }[] };
    expect(body.reports[0].text).toBe("ADMIN TEXT");
  });

  it("the manual build needs the admin, a person and the secret", async () => {
    const run = (x: ReturnType<typeof app>, secret: string) => x.a.request("/admin/weekly-report/run", { method: "POST", headers: { [ALERTS_RUN_HEADER]: secret } }, x.env);
    expect((await run(app(false, undefined, []), RUN_KEY)).status).toBe(403);
    expect((await run(app("manage", undefined, []), RUN_KEY)).status).toBe(403);
    expect((await run(app(true, "mcp", []), RUN_KEY)).status).toBe(403);
    expect((await run(app(true, undefined, []), "wrong-secret-0000000")).status).toBe(403);
  });
});
