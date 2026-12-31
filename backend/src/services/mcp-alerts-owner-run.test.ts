import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const calls = { asPerson: [] as number[] };
vi.mock("../routes/mcp", () => ({ connectorUser: async (_env: unknown, id: number) => (id === 7 ? { id } : null) }));
vi.mock("./personalNotice", () => ({ postPersonalNotice: async () => {} }));
vi.mock("./mcp-proactive-run", () => ({
  cronOrigin: () => "https://erp.example",
  asPerson: async (_k: unknown, id: number) => (calls.asPerson.push(id), { ok: true, value: { send: [], deferred: 0, hidden: 0 } }),
}));

const { runOwnerAlerts } = await import("./mcp-alerts-run");

function env(done: number[]): Env {
  const rows = (sql: string): Record<string, unknown>[] => {
    if (sql.includes("FROM mcp_alert_types")) return [{ alert_type: "so_overdue", enabled: true }];
    if (sql.includes("FROM mcp_alert_runs")) return done.map((user_id) => ({ user_id }));
    if (sql.includes("scm.mfg_sales_orders")) {
      return [7, 8].map((user_id) => ({ doc_no: `ZZ-${user_id}`, company_id: 1, status: "CONFIRMED", debtor_name: "ZZ", due: "2026-12-01", user_id }));
    }
    return [];
  };
  const prepare = (sql: string) => ({
    bind: () => ({ all: async () => ({ results: rows(sql) }), first: async () => ({ user_id: 1 }), run: async () => ({}) }),
  });
  return { DB: { prepare } } as unknown as Env;
}

const nowMs = Date.parse("2026-12-17T02:00:00Z");
const run = async (done: number[]) => {
  const record = vi.fn(async (send: () => Promise<void>) => send());
  const out = await runOwnerAlerts(env(done), undefined, nowMs, { dryRun: false, anyHour: false, record });
  return { out, record };
};

beforeEach(() => {
  calls.asPerson.length = 0;
});

describe("the daily alert send", () => {
  it("is timed as its own run, and signs in only for people who may use the connector", async () => {
    const { out, record } = await run([]);
    expect(record).toHaveBeenCalledTimes(1);
    expect(calls.asPerson).toEqual([7]);
    expect(out).toMatchObject({ done: 2, noAccess: 1, left: 0 });
  });

  it("records nothing once everyone is done for the day", async () => {
    const { record } = await run([7, 8]);
    expect(record).not.toHaveBeenCalled();
  });
});
