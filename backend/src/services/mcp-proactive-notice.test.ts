// Who the morning brief and an urgent alert tell: only the person who opted in,
// with a notice in the app, never by mail.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const notices = vi.fn(async (..._args: unknown[]) => undefined);
const mail = vi.fn();

vi.mock("./personalNotice", () => ({ postPersonalNotice: (...a: unknown[]) => notices(...a) }));
vi.mock("./email", () => ({ sendEmail: (...a: unknown[]) => mail(...a) }));
vi.mock("../routes/mcp", () => ({ mcpIdentity: async () => ({ user: { id: 9, name: "Lee", email: "" } }), readAs: async () => ({ ok: false }) }));
vi.mock("./mcp-inner", () => ({ rememberVerified: () => {} }));
vi.mock("./mcp-store", () => ({ issueTokens: async () => ({ accessToken: "a", tokenId: "t" }), logCall: async () => {}, randomToken: () => "x".repeat(24), revokeToken: async () => {} }));
vi.mock("./mcp-round3", () => ({ runRound3Tool: async () => ({ result: { content: [{ text: JSON.stringify({ waitingForYou: [{ title: "Approvals", count: 2 }], sections: [] }) }] } }) }));
vi.mock("./mcp-faq", () => ({ openSalesOrders: async () => ({ ok: false }), pagedRows: async () => ({ ok: false }) }));
vi.mock("./mcp-alerts-run", () => ({ runOwnerAlerts: async () => ({ done: 0, problems: [] }) }));
vi.mock("./mcp-proactive-weekly", () => ({ weeklyReportIfDue: async () => null }));

const { runAlerts, runBriefs } = await import("./mcp-proactive-run");

function env(subs: unknown[]): Env {
  const db = {
    prepare(sql: string) {
      const stmt = {
        bind: () => stmt,
        first: async () => (sql.includes("RETURNING") ? { user_id: 9, alert_key: "k" } : null),
        all: async () => ({ results: sql.startsWith("SELECT user_id") ? subs : [] }),
        run: async () => ({}),
      };
      return stmt;
    },
  };
  return { DB: db } as unknown as Env;
}

const sub = { user_id: 9, brief_enabled: true, brief_time: "08:00", brief_days: "weekdays", alerts_enabled: true, last_brief_day: null };

beforeEach(() => {
  notices.mockClear();
  mail.mockClear();
});

describe("brief and alerts are notices", () => {
  it("the brief tells that one person, with where to go, and sends no mail", async () => {
    const r = await runBriefs(env([sub]), undefined, Date.parse("2026-11-27T00:05:00Z"));
    expect(r.sent).toBe(1);
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0]![1]).toMatchObject({ userIds: [9], source: "ai_brief", title: "Your morning brief is ready, 2026/11/27", body: expect.stringContaining("AI Connector") });
    expect(mail).not.toHaveBeenCalled();
  });

  it("nobody opted in, nobody told", async () => {
    await runBriefs(env([]), undefined, Date.parse("2026-11-27T00:05:00Z"));
    await runAlerts(env([]), undefined, Date.now());
    expect(notices).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
  });
});
